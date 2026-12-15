import { randomBytes } from 'node:crypto'
import type { Market } from './market.ts'
import type { Store } from './store.ts'
import type { Config, PartyId } from './types.ts'

export type FireResult = { ok: true; link?: string } | { ok: false; status?: number; error: string; retryAfterSeconds?: number }
export type Fire = (party: PartyId, wakeId: string) => Promise<FireResult>

export interface WakeState {
  paused: boolean
  inFlight: { wakeId: string; sentAt: number } | null
  attempts: number
  stalled: boolean
  wakesLastHour: number
}

interface PartyState {
  paused: boolean
  inFlight: { wakeId: string; sentAt: number; keys: string[] } | null
  attempts: number
  stalled: boolean
  wakeTimes: number[]
  retryAfterUntil: number
  deferredLogged: boolean
  lastKey: string
  chain: Promise<void>
}

const PARTIES: PartyId[] = ['a', 'b']
const HOUR = 3_600_000

export class Waker {
  private config: Config
  private store: Store
  private market: Market
  private fire: Fire
  private now: () => number
  private parties: Record<PartyId, PartyState>
  private timer: NodeJS.Timeout | undefined
  private tests: Partial<Record<PartyId, { at: number; ok: boolean; wakeId: string }>> = {}

  constructor(config: Config, store: Store, market: Market, fire: Fire, now: () => number = Date.now) {
    this.config = config
    this.store = store
    this.market = market
    this.fire = fire
    this.now = now
    const fresh = (): PartyState => ({
      paused: false, inFlight: null, attempts: 0, stalled: false, wakeTimes: [],
      retryAfterUntil: 0, deferredLogged: false, lastKey: '', chain: Promise.resolve(),
    })
    this.parties = { a: fresh(), b: fresh() }
  }

  async tick(): Promise<void> {
    await Promise.all(PARTIES.map((p) => this.tickParty(p)))
  }

  start(intervalMs = 5000): void {
    this.market.onChange = () => void this.tick()
    this.timer = setInterval(() => void this.tick(), intervalMs)
  }

  stop(): void {
    clearInterval(this.timer)
    this.market.onChange = () => {}
  }

  pause(p: PartyId): void {
    this.parties[p].paused = true
    this.store.addEvent('wake_paused', p)
  }

  async resume(p: PartyId): Promise<void> {
    this.parties[p].paused = false
    this.store.addEvent('wake_resumed', p)
    await this.tickParty(p)
  }

  async timeoutNow(p: PartyId): Promise<void> {
    const s = this.parties[p]
    if (s.inFlight) s.inFlight.sentAt = -Infinity
    this.market.expireLeases(p)
    this.store.addEvent('wake_timeout_forced', p)
    await this.tickParty(p)
  }

  async retryNow(p: PartyId): Promise<void> {
    const s = this.parties[p]
    s.attempts = 0
    s.stalled = false
    s.inFlight = null
    await this.tickParty(p)
  }

  // One wake outside the pending-move cycle: a setup test, or telling the agent a deal was decided.
  async nudge(p: PartyId, reason: 'test' | 'outcome'): Promise<FireResult> {
    const s = this.parties[p]
    const now = this.now()
    const wakeId = `wk_${reason === 'test' ? 'test' : 'out'}_${randomBytes(3).toString('hex')}`
    s.wakeTimes = s.wakeTimes.filter((w) => now - w < HOUR)
    let result: FireResult
    if (s.wakeTimes.length >= this.config.limits.maxWakesPerHour) {
      result = { ok: false, error: 'hourly cap' }
      this.store.addEvent('wake_deferred', p, null, `${wakeId} ${reason} hourly cap`)
    } else {
      s.wakeTimes.push(now)
      result = await this.fireSafely(p, wakeId)
      this.logFire(p, `${wakeId} ${reason}`, result)
    }
    if (reason === 'test') this.tests[p] = { at: now, ok: result.ok, wakeId }
    return result
  }

  lastTest(p: PartyId): { at: number; ok: boolean; wakeId: string } | undefined {
    return this.tests[p]
  }

  state(p: PartyId): WakeState {
    const s = this.parties[p]
    const now = this.now()
    return {
      paused: s.paused,
      inFlight: s.inFlight && { wakeId: s.inFlight.wakeId, sentAt: s.inFlight.sentAt },
      attempts: s.attempts,
      stalled: s.stalled,
      wakesLastHour: s.wakeTimes.filter((w) => now - w < HOUR).length,
    }
  }

  // Ticks for one party run one after another, never overlapping.
  private tickParty(p: PartyId): Promise<void> {
    const s = this.parties[p]
    s.chain = s.chain.then(() => this.evaluate(p)).catch((err) => console.error(`Wake check for ${p} failed:`, err))
    return s.chain
  }

  private async evaluate(p: PartyId): Promise<void> {
    const s = this.parties[p]
    const { limits } = this.config
    const now = this.now()
    const pending = this.market.pending(p)

    if (pending.length === 0) {
      Object.assign(s, { inFlight: null, attempts: 0, stalled: false, lastKey: '' })
      return
    }
    // A new move or a fetch (lease change) means someone is making progress: start counting again.
    const key = pending.map((m) => `${m.negotiation}:${m.move}:${m.leased_until ?? ''}`).join(',')
    if (key !== s.lastKey) {
      s.lastKey = key
      s.attempts = 0
      s.stalled = false
    }
    const keys = new Set(pending.map((m) => `${m.negotiation}:${m.move}`))
    if (s.inFlight && !s.inFlight.keys.some((k) => keys.has(k))) s.inFlight = null

    if (s.paused) return
    if (s.inFlight) {
      if (now - s.inFlight.sentAt < limits.wakeTimeoutSeconds * 1000) return
      this.store.addEvent('wake_retry', p, null, s.inFlight.wakeId)
      s.inFlight = null
    }
    // A run that fetched the moves still holds them: wait for its lease to lapse before waking again.
    if (pending.some((m) => m.leased_until !== null && m.leased_until > now)) return
    if (s.attempts >= limits.maxWakeAttempts) {
      if (!s.stalled) {
        s.stalled = true
        this.store.addEvent('stalled', p, null, `${s.attempts} wakes without an ack`)
      }
      return
    }
    s.wakeTimes = s.wakeTimes.filter((w) => now - w < HOUR)
    if (s.wakeTimes.length >= limits.maxWakesPerHour || now < s.retryAfterUntil) {
      if (!s.deferredLogged) {
        s.deferredLogged = true
        this.store.addEvent('wake_deferred', p, null, now < s.retryAfterUntil ? 'retry-after' : 'hourly cap')
      }
      return
    }

    s.deferredLogged = false
    s.attempts++
    const wakeId = `wk_${randomBytes(3).toString('hex')}`
    s.inFlight = { wakeId, sentAt: now, keys: [...keys] }
    s.wakeTimes.push(now)
    const result = await this.fireSafely(p, wakeId)
    this.logFire(p, wakeId, result)
    if (!result.ok && result.retryAfterSeconds) s.retryAfterUntil = now + result.retryAfterSeconds * 1000
  }

  private async fireSafely(p: PartyId, wakeId: string): Promise<FireResult> {
    try {
      return await this.fire(p, wakeId)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  private logFire(p: PartyId, label: string, result: FireResult): void {
    if (result.ok) this.store.addEvent('wake_sent', p, null, `${label} ${result.link ?? ''}`.trim())
    else this.store.addEvent('wake_failed', p, null, `${label} ${result.status ?? ''} ${result.error}`.replace(/\s+/g, ' ').trim())
  }
}
