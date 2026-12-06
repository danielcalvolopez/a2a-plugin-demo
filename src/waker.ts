import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import type { Relay } from './relay.ts'
import type { Store } from './store.ts'
import type { Config, PartyConfig, PartyId, Run } from './types.ts'

export const WAKE_PROMPT = 'Check the relay. If it is your turn, reply. Then save your notes.'

export function agentEnv(config: Config, id: PartyId, env: NodeJS.ProcessEnv): Record<string, string> {
  const p = config.parties[id]
  const other = config.parties[id === 'a' ? 'b' : 'a']
  const out: Record<string, string> = {}
  for (const name of ['PATH', 'HOME', ...p.env]) {
    if (name === 'ADMIN_TOKEN' || name === 'OBSERVER_TOKEN' || name === other.tokenVar) continue
    const value = env[name]
    if (value !== undefined) out[name] = value
  }
  if (p.home) out.HOME = p.home
  out[p.tokenVar] = p.token
  return out
}

interface Active {
  child: ChildProcess | null
  reason: 'killed' | 'timeout' | null
  ended: Promise<void>
  markEnded: () => void
}

export class Waker {
  paused = false
  onRunEnd: (p: PartyId, trigger: Run['trigger'], ok: boolean, newMessage: boolean) => void = (p, trigger, _ok, newMessage) => {
    if (trigger === 'wake' && !newMessage) this.failedWakes[p]++
    this.wakeNext()
  }
  config: Config
  private store: Store
  private relay: Relay
  private env: NodeJS.ProcessEnv
  private active: Map<PartyId, Active> = new Map()
  private generation = 0
  private isClosing = false
  private failedWakes: Record<PartyId, number> = { a: 0, b: 0 }

  constructor(config: Config, store: Store, relay: Relay, env: NodeJS.ProcessEnv = process.env) {
    this.config = config
    this.store = store
    this.relay = relay
    this.env = env
  }

  isRunning(p: PartyId): boolean {
    return this.active.has(p)
  }

  runParty(p: PartyId, prompt: string, trigger: Run['trigger']): { runId: number } | { busy: true } {
    if (this.active.has(p)) return { busy: true }
    const party = this.config.parties[p]
    const runId = this.store.startRun(p, trigger, prompt)
    const before = this.store.messages().length
    const generation = this.generation
    const [cmd, ...args] = party.command.map((part) => part.replaceAll('{prompt}', prompt))
    let markEnded = () => {}
    const ended = new Promise<void>((resolve) => (markEnded = resolve))
    const entry: Active = { child: null, reason: null, ended, markEnded }
    this.active.set(p, entry)

    let timer: NodeJS.Timeout | undefined
    let isFinished = false
    const finish = (code: number | null, spawnFailed: boolean) => {
      if (isFinished) return
      isFinished = true
      clearTimeout(timer)
      if (generation !== this.generation) return markEnded()
      this.active.delete(p)
      const exitCode = entry.reason || spawnFailed ? null : code
      this.store.finishRun(runId, exitCode)
      const newMessage = this.store.messages().length > before
      const ok = exitCode === 0
      if (trigger === 'wake') {
        if (ok) this.store.addEvent('wake_finished', p, 'exit 0')
        else this.store.addEvent('wake_failed', p, entry.reason ?? (spawnFailed ? 'spawn error' : `exit ${code}`))
      }
      markEnded()
      try {
        this.onRunEnd(p, trigger, ok, newMessage)
      } catch (err) {
        console.error('onRunEnd failed:', err)
      }
    }

    let child: ChildProcess
    try {
      child = spawn(cmd, args, {
        cwd: party.cwd,
        env: agentEnv(this.config, p, this.env),
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      })
    } catch {
      finish(null, true)
      return { runId }
    }
    entry.child = child
    if (child.pid !== undefined) this.store.setRunPid(runId, child.pid)
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue
      stream.setEncoding('utf8')
      stream.on('data', (chunk: string) => {
        if (generation === this.generation) this.store.appendRunOutput(runId, chunk)
      })
    }
    timer = setTimeout(() => {
      entry.reason = 'timeout'
      this.killGroup(child)
    }, this.config.limits.wakeTimeoutSeconds * 1000)
    child.on('error', () => finish(null, true))
    child.on('exit', () => this.killGroup(child))
    child.on('close', (code) => finish(code, false))
    return { runId }
  }

  wakeNext(): void {
    if (this.isClosing) return
    const last = this.store.messages().at(-1)
    if (!last) return
    if (this.relay.isClosed()) {
      this.store.addEvent('wake_skipped', last.sender === 'a' ? 'b' : 'a', 'closed')
      return
    }
    const p = this.relay.whoseTurn()
    if (!p) return
    const skip = this.paused
      ? 'paused'
      : this.isRunning(p)
        ? 'busy'
        : this.failedWakes[p] >= this.config.limits.maxWakeRetries
          ? 'retries_exhausted'
          : null
    if (skip) return void this.store.addEvent('wake_skipped', p, skip)
    this.store.addEvent('wake_sent', p)
    this.runParty(p, WAKE_PROMPT, 'wake')
  }

  messageStored(): void {
    this.failedWakes = { a: 0, b: 0 }
    this.wakeNext()
  }

  pause(): void {
    this.paused = true
    this.store.addEvent('paused', null)
  }

  resume(): void {
    this.paused = false
    this.failedWakes = { a: 0, b: 0 }
    this.store.addEvent('resumed', null)
    this.wakeNext()
  }

  reset(): void {
    this.generation++
    for (const entry of this.active.values()) {
      entry.reason = 'killed'
      this.killGroup(entry.child)
    }
    this.active.clear()
    this.store.clear()
    this.failedWakes = { a: 0, b: 0 }
    this.store.addEvent('reset', null)
  }

  kill(p: PartyId): boolean {
    const entry = this.active.get(p)
    if (!entry) return false
    entry.reason = 'killed'
    this.killGroup(entry.child)
    return true
  }

  async killAll(): Promise<void> {
    this.isClosing = true
    const entries = [...this.active.values()]
    for (const p of [...this.active.keys()]) this.kill(p)
    await Promise.all(entries.map((e) => e.ended))
  }

  private killGroup(child: ChildProcess | null): void {
    if (!child || child.pid === undefined) return
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      // group already gone
    }
  }
}
