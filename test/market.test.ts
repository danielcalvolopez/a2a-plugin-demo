import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { Market, MarketError } from '../src/market.ts'
import { Store } from '../src/store.ts'
import type { Limits, Notice, Terms } from '../src/types.ts'
import { testConfig } from './helpers.ts'

const T1: Terms = { price_per_unit: 380, units: 30, warranty_months: 12, delivery_date: '2026-12-29' }
const T2: Terms = { price_per_unit: 495, units: 30, warranty_months: 6, delivery_date: '2026-12-22' }
const T3: Terms = { price_per_unit: 430, units: 30, warranty_months: 12, delivery_date: '2026-12-29' }

let t: number
let store: Store
let market: Market
const make = (limits: Partial<Limits> = {}) => {
  t = Date.parse('2026-12-09T10:00:00Z')
  store = new Store(':memory:')
  market = new Market(testConfig({ limits }), store, () => t)
}
beforeEach(() => make())

const types = () => store.events().map((e) => e.type)

test('open creates negotiation awaiting counterparty', () => {
  const { negotiation, move } = market.open('a', T1, 'opening')
  assert.match(negotiation, /^neg_[0-9a-f]{6}$/)
  assert.equal(move, 1)
  assert.equal(market.snapshot().negotiations[0].status, 'awaiting_b')
  const m = market.inbox('b').moves[0]
  assert.deepEqual({ move: m.move, type: m.type, from: m.from, terms: m.terms, note: m.note }, {
    move: 1, type: 'propose', from: 'a', terms: T1, note: 'opening',
  })
  assert.ok(types().includes('opened'))
})

test('moves alternate', () => {
  const { negotiation } = market.open('a', T1)
  assert.throws(() => market.send('a', { negotiation, move: 2, type: 'counter', terms: T1 }), (e) => e instanceof MarketError && /not your turn/.test(e.message))
  assert.throws(() => market.send('b', { negotiation, move: 3, type: 'counter', terms: T2 }), /expected move 2/)
})

test('accept closes with final terms', () => {
  const { negotiation } = market.open('a', T1)
  market.send('b', { negotiation, move: 2, type: 'counter', terms: T2 })
  const r = market.send('a', { negotiation, move: 3, type: 'accept', terms: T2 })
  assert.equal(r.status, 'accepted')
  const n = market.snapshot().negotiations[0]
  assert.equal(n.status, 'accepted')
  assert.deepEqual(n.final_terms, T2)
  assert.throws(() => market.send('b', { negotiation, move: 4, type: 'counter', terms: T3 }), /closed/)
  assert.ok(types().includes('closed'))
})

test('reject carries no terms', () => {
  const { negotiation } = market.open('a', T1)
  assert.throws(() => market.send('b', { negotiation, move: 2, type: 'reject', terms: T1 }), /reject.*terms/)
  assert.equal(market.send('b', { negotiation, move: 2, type: 'reject' }).status, 'rejected')
})

test('counter and accept need terms', () => {
  const { negotiation } = market.open('a', T1)
  assert.throws(() => market.send('b', { negotiation, move: 2, type: 'counter' }), /terms/)
})

test('propose only as move 1', () => {
  const { negotiation } = market.open('a', T1)
  assert.throws(() => market.send('b', { negotiation, move: 2, type: 'propose', terms: T2 }), /propose/)
})

test('unknown negotiation', () => {
  assert.throws(() => market.send('b', { negotiation: 'neg_000000', move: 2, type: 'counter', terms: T2 }), /unknown negotiation/)
})

test('max moves expires', () => {
  make({ maxMoves: 4 })
  const { negotiation } = market.open('a', T1)
  market.send('b', { negotiation, move: 2, type: 'counter', terms: T2 })
  market.send('a', { negotiation, move: 3, type: 'counter', terms: T3 })
  const r = market.send('b', { negotiation, move: 4, type: 'counter', terms: T3 })
  assert.equal(r.status, 'expired_max_moves')
})

test('note too long', () => {
  assert.throws(() => market.open('a', T1, 'x'.repeat(1001)), /note/)
})

test('inbox leases moves', () => {
  market.open('a', T1)
  assert.equal(market.inbox('b').moves.length, 1)
  t += 1000
  assert.equal(market.inbox('b').moves.length, 0)
  t += 600_000
  assert.equal(market.inbox('b').moves.length, 1)
})

test('inbox lists negotiations with your_turn', () => {
  const { negotiation } = market.open('a', T1)
  const b = market.inbox('b').negotiations
  assert.deepEqual(b.map((n) => [n.id, n.your_turn]), [[negotiation, true]])
  assert.equal(market.inbox('a').negotiations[0].your_turn, false)
})

test('ack deletes content', () => {
  const { negotiation } = market.open('a', T1)
  market.inbox('b')
  assert.deepEqual(market.ack('b', negotiation, 1), { ok: true })
  t += 700_000
  assert.equal(market.inbox('b').moves.length, 0)
  assert.equal(market.pending('b').length, 0)
  assert.equal(market.snapshot().pending.length, 0)
  assert.equal(store.rawMove(negotiation, 1)?.terms, null)
  assert.equal(store.rawMove(negotiation, 1)?.note, null)
  assert.deepEqual(market.ack('b', negotiation, 1), { ok: true })
})

test('only recipient can ack', () => {
  const { negotiation } = market.open('a', T1)
  assert.throws(() => market.ack('a', negotiation, 1), /recipient/)
})

test('resend before ack is duplicate', () => {
  const { negotiation } = market.open('a', T1)
  const input = { negotiation, move: 2, type: 'counter' as const, terms: T2, note: 'n' }
  assert.equal(market.send('b', input).duplicate, false)
  assert.equal(market.send('b', input).duplicate, true)
  assert.equal(store.events().filter((e) => e.type === 'move_sent' && e.detail?.startsWith('2 ')).length, 1)
  assert.equal(types().filter((x) => x === 'move_duplicate').length, 1)
})

test('resend after ack', () => {
  const { negotiation } = market.open('a', T1)
  const input = { negotiation, move: 2, type: 'counter' as const, terms: T2 }
  market.send('b', input)
  market.ack('a', negotiation, 2)
  assert.equal(market.send('b', input).duplicate, true)
  assert.throws(() => market.send('b', { ...input, terms: { ...T2, price_per_unit: 480 } }), /already sent with different content/)
})

test('onChange fires on open, send, ack and leasing inbox', () => {
  let n = 0
  market.onChange = () => n++
  const { negotiation } = market.open('a', T1)
  market.inbox('b')
  market.inbox('b')
  market.send('b', { negotiation, move: 2, type: 'counter', terms: T2 })
  market.ack('b', negotiation, 1)
  assert.equal(n, 4)
})

test('inbox says who you are', () => {
  assert.equal(market.inbox('a').you, 'a')
  assert.equal(market.inbox('b').you, 'b')
})

test('accept must repeat the previous terms', () => {
  const { negotiation } = market.open('a', T1)
  market.send('b', { negotiation, move: 2, type: 'counter', terms: T2 })
  market.ack('a', negotiation, 2)
  assert.throws(
    () => market.send('a', { negotiation, move: 3, type: 'accept', terms: { ...T2, warranty_months: 12 } }),
    /accept must repeat move 2's terms exactly/,
  )
  assert.equal(market.send('a', { negotiation, move: 3, type: 'accept', terms: T2 }).status, 'accepted')
})

test('your_turn is false while another session holds the move', () => {
  market.open('a', T1)
  assert.equal(market.inbox('b').negotiations[0].your_turn, true)
  t += 1000
  const second = market.inbox('b')
  assert.equal(second.moves.length, 0)
  assert.equal(second.negotiations[0].your_turn, false)
  t += 600_000
  assert.equal(market.inbox('b').negotiations[0].your_turn, true)
})

test('notices: a new move notifies the recipient, a close notifies once', () => {
  const notices: Notice[] = []
  market.onNotice = (n) => notices.push(n)
  const { negotiation } = market.open('a', T1)
  market.send('b', { negotiation, move: 2, type: 'accept', terms: T1 })
  assert.deepEqual(notices, [
    { kind: 'move', to: 'b', from: 'a', negotiation, move: 1, type: 'propose' },
    { kind: 'move', to: 'a', from: 'b', negotiation, move: 2, type: 'accept' },
    { kind: 'closed', negotiation, status: 'accepted' },
  ])
})

test('notices: a duplicate resend notifies nothing', () => {
  const { negotiation } = market.open('a', T1)
  market.send('b', { negotiation, move: 2, type: 'counter', terms: T2 })
  const notices: Notice[] = []
  market.onNotice = (n) => notices.push(n)
  market.send('b', { negotiation, move: 2, type: 'counter', terms: T2 })
  assert.deepEqual(notices, [])
})
