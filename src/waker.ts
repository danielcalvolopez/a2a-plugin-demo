import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import type { Relay } from './relay.ts'
import type { Store } from './store.ts'
import type { Config, PartyConfig, PartyId, Run } from './types.ts'

export const WAKE_PROMPT = 'Check the relay. If it is your turn, reply. Then save your notes.'

export function agentEnv(p: PartyConfig, env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of ['PATH', 'HOME', ...p.env]) {
    const value = env[name]
    if (value !== undefined) out[name] = value
  }
  out[p.tokenVar] = p.token
  return out
}

interface Active {
  child: ChildProcess
  reason: 'killed' | 'timeout' | null
  ended: Promise<void>
  markEnded: () => void
}

export class Waker {
  paused = false
  onRunEnd: (p: PartyId, trigger: Run['trigger'], ok: boolean, newMessage: boolean) => void = () => {}
  config: Config
  private store: Store
  private relay: Relay
  private env: NodeJS.ProcessEnv
  private active: Map<PartyId, Active> = new Map()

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
    const [cmd, ...args] = party.command.map((part) => part.replaceAll('{prompt}', prompt))
    const child = spawn(cmd, args, {
      cwd: party.cwd,
      env: agentEnv(party, this.env),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    })
    let markEnded = () => {}
    const ended = new Promise<void>((resolve) => (markEnded = resolve))
    const entry: Active = { child, reason: null, ended, markEnded }
    this.active.set(p, entry)
    if (child.pid !== undefined) this.store.setRunPid(runId, child.pid)

    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', (chunk: string) => this.store.appendRunOutput(runId, chunk))
    }
    const timer = setTimeout(() => {
      entry.reason = 'timeout'
      this.killGroup(child)
    }, this.config.limits.wakeTimeoutSeconds * 1000)

    let isFinished = false
    const finish = (code: number | null, spawnFailed: boolean) => {
      if (isFinished) return
      isFinished = true
      clearTimeout(timer)
      this.active.delete(p)
      const exitCode = entry.reason || spawnFailed ? null : code
      this.store.finishRun(runId, exitCode)
      const newMessage = this.store.messages().length > before
      const ok = exitCode === 0
      if (trigger === 'wake') {
        if (ok) this.store.addEvent('wake_finished', p, 'exit 0')
        else this.store.addEvent('wake_failed', p, entry.reason ?? (spawnFailed ? 'spawn error' : `exit ${code}`))
      }
      this.onRunEnd(p, trigger, ok, newMessage)
      entry.markEnded()
    }
    child.on('error', () => finish(null, true))
    child.on('close', (code) => finish(code, false))
    return { runId }
  }

  kill(p: PartyId): boolean {
    const entry = this.active.get(p)
    if (!entry) return false
    entry.reason = 'killed'
    this.killGroup(entry.child)
    return true
  }

  async killAll(): Promise<void> {
    const entries = [...this.active.values()]
    for (const p of [...this.active.keys()]) this.kill(p)
    await Promise.all(entries.map((e) => e.ended))
  }

  private killGroup(child: ChildProcess): void {
    if (child.pid === undefined) return
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      // group already gone
    }
  }
}
