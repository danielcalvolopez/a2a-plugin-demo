import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { Market } from '../src/market.ts'
import { Store } from '../src/store.ts'
import type { Limits, PartyId, Terms } from '../src/types.ts'
import { Waker } from '../src/waker.ts'
import type { FireResult } from '../src/waker.ts'
import { testConfig } from './helpers.ts'

const T1: Terms = { price_per_unit: 380, units: 30, warranty_months: 12, delivery_date: '2026-12-29' }
const TIMEOUT = 600_001

let t: number
let store: Store
let market: Market
let waker: Waker
let fires: Array<{ party: PartyId; wakeId: string }>
let result: () => Promise<FireResult>

const make = (limits: Partial<Limits> = {}) => {
  t = Date.parse('2026-12-09T10:00:00Z')
  fires = []
  result = async () => ({ ok: true })
  const config = testConfig({ limits })
  store = new Store(':memory:')
  market = new Market(config, store, () => t)
  waker = new Waker(config, store, market, async (party, wakeId) => {
    fires.push({ party, wakeId })
    return result()
  }, () => t)
}
beforeEach(() => make())

const count = (type: string) => store.events().filter((e) => e.type === type).length

test('wakes recipient once for pending moves', async () => {
  market.open('a', T1)
  await waker.tick()
  await waker.tick()
  assert.equal(fires.length, 1)
  assert.equal(fires[0].party, 'b')
  assert.match(fires[0].wakeId, /^wk_[0-9a-f]{6}$/)
  assert.equal(count('wake_sent'), 1)
})

test('batches', async () => {
  market.open('a', T1)
  market.open('a', T1)
  await waker.tick()
  assert.equal(fires.length, 1)
})

test('no wake while locally leased', async () => {
  market.open('a', T1)
  market.inbox('b')
  await waker.tick()
  assert.equal(fires.length, 0)
})

test('wakes once the local lease expires unacked', async () => {
  market.open('a', T1)
  market.inbox('b')
  t += TIMEOUT
  await waker.tick()
  assert.equal(fires.length, 1)
})

test('rewakes after timeout', async () => {
  market.open('a', T1)
  await waker.tick()
  t += TIMEOUT
  await waker.tick()
  assert.equal(fires.length, 2)
  assert.equal(count('wake_retry'), 1)
})

test('stalls after max attempts', async () => {
  market.open('a', T1)
  await waker.tick()
  for (let i = 0; i < 3; i++) {
    t += TIMEOUT
    await waker.tick()
  }
  assert.equal(fires.length, 3)
  assert.equal(waker.state('b').stalled, true)
  t += TIMEOUT
  await waker.tick()
  assert.equal(fires.length, 3)
  assert.equal(count('stalled'), 1)
})

test('new move resets a stall', async () => {
  const { negotiation } = market.open('a', T1)
  await waker.tick()
  for (let i = 0; i < 3; i++) {
    t += TIMEOUT
    await waker.tick()
  }
  assert.equal(waker.state('b').stalled, true)
  market.open('a', T1)
  await waker.tick()
  assert.equal(waker.state('b').stalled, false)
  assert.equal(fires.length, 4)
  assert.ok(negotiation)
})

test('ack clears in-flight', async () => {
  const { negotiation } = market.open('a', T1)
  await waker.tick()
  market.inbox('b')
  market.ack('b', negotiation, 1)
  await waker.tick()
  assert.equal(waker.state('b').inFlight, null)
  assert.equal(waker.state('b').attempts, 0)
})

test('fire failure is logged and retried', async () => {
  result = async () => {
    throw new Error('ECONNREFUSED')
  }
  market.open('a', T1)
  await waker.tick()
  const failed = store.events().find((e) => e.type === 'wake_failed')
  assert.match(failed?.detail ?? '', /ECONNREFUSED/)
  t += TIMEOUT
  await waker.tick()
  assert.equal(fires.length, 2)
})

test('rate cap defers', async () => {
  make({ maxWakesPerHour: 2 })
  market.open('a', T1)
  await waker.tick()
  await waker.timeoutNow('b')
  await waker.timeoutNow('b')
  assert.equal(fires.length, 2)
  assert.equal(count('wake_deferred'), 1)
})

test('429 Retry-After honoured', async () => {
  result = async () => ({ ok: false, status: 429, error: 'rate limited', retryAfterSeconds: 120 })
  market.open('a', T1)
  await waker.tick()
  t += 60_000
  await waker.timeoutNow('b')
  assert.equal(fires.length, 1)
  t += 61_000
  await waker.tick()
  assert.equal(fires.length, 2)
})

test('pause holds and resume releases', async () => {
  waker.pause('b')
  market.open('a', T1)
  await waker.tick()
  assert.equal(fires.length, 0)
  assert.equal(count('wake_paused'), 1)
  await waker.resume('b')
  assert.equal(fires.length, 1)
  assert.equal(count('wake_resumed'), 1)
})

test('timeoutNow fires immediately', async () => {
  market.open('a', T1)
  await waker.tick()
  await waker.timeoutNow('b')
  assert.equal(fires.length, 2)
  assert.equal(count('wake_timeout_forced'), 1)
})

test('retryNow clears a stall and fires', async () => {
  market.open('a', T1)
  await waker.tick()
  for (let i = 0; i < 3; i++) {
    t += TIMEOUT
    await waker.tick()
  }
  await waker.retryNow('b')
  assert.equal(fires.length, 4)
  assert.equal(waker.state('b').stalled, false)
})

test('wake_sent detail carries wake id and link', async () => {
  result = async () => ({ ok: true, link: 'https://github.com/x/y/actions' })
  market.open('a', T1)
  await waker.tick()
  const sent = store.events().find((e) => e.type === 'wake_sent')
  assert.equal(sent?.detail, `${fires[0].wakeId} https://github.com/x/y/actions`)
  assert.equal(sent?.party, 'b')
})

test('no retry while a timed-out run still holds the lease', async () => {
  market.open('a', T1)
  await waker.tick()
  t += 60_000
  market.inbox('b')
  t += 541_000
  await waker.tick()
  assert.equal(fires.length, 1)
  t += 60_000
  await waker.tick()
  assert.equal(fires.length, 2)
})

test('nudge fires with nothing pending and does not set inFlight', async () => {
  const r = await waker.nudge('a', 'test')
  assert.deepEqual(r, { ok: true })
  assert.equal(fires.length, 1)
  assert.match(fires[0].wakeId, /^wk_test_[0-9a-f]{6}$/)
  assert.equal(waker.state('a').inFlight, null)
  assert.equal(waker.state('a').wakesLastHour, 1)
  assert.match(store.events().at(-1)!.detail!, /^wk_test_[0-9a-f]{6} test$/)
  await waker.nudge('b', 'outcome')
  assert.match(fires[1].wakeId, /^wk_out_[0-9a-f]{6}$/)
})

test('nudge failure is logged and returned', async () => {
  result = async () => ({ ok: false, status: 401, error: 'bad token' })
  assert.deepEqual(await waker.nudge('a', 'test'), { ok: false, status: 401, error: 'bad token' })
  assert.equal(store.events().at(-1)!.type, 'wake_failed')
  assert.match(store.events().at(-1)!.detail!, /^wk_test_[0-9a-f]{6} test 401 bad token$/)
})

test('nudge respects the hourly cap', async () => {
  make({ maxWakesPerHour: 1 })
  assert.equal((await waker.nudge('a', 'test')).ok, true)
  assert.deepEqual(await waker.nudge('a', 'test'), { ok: false, error: 'hourly cap' })
  assert.equal(fires.length, 1)
})
