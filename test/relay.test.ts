import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Relay, RelayError } from '../src/relay.ts'
import { Store } from '../src/store.ts'
import type { Config, PartyConfig } from '../src/types.ts'

const party = (n: string): PartyConfig => ({
  label: `Party ${n}`,
  vendor: 'Test',
  token: `t${n.toLowerCase()}`,
  tokenVar: `PARTY_${n}_TOKEN`,
  env: [],
  brief: `brief for ${n}`,
  cwd: `agents/${n.toLowerCase()}`,
  command: ['agent', '{prompt}'],
})

const cfg: Config = {
  parties: { a: party('A'), b: party('B') },
  limits: { maxMessages: 4, maxMessageChars: 10, wakeTimeoutSeconds: 120, maxWakeRetries: 2 },
  port: 0,
  adminToken: 'adm',
  dbPath: ':memory:',
}

const make = () => {
  const store = new Store(':memory:')
  return { store, relay: new Relay(cfg, store) }
}

const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    assert.ok(e instanceof RelayError)
    return e
  }
  assert.fail('expected RelayError')
}

test('empty thread: both your_turn, whoseTurn null, last_message_id null', () => {
  const { relay } = make()
  for (const p of ['a', 'b'] as const) {
    const v = relay.checkMessages(p)
    assert.equal(v.your_turn, true)
    assert.equal(v.closed, false)
    assert.equal(v.last_message_id, null)
    assert.deepEqual(v.thread, [])
  }
  assert.equal(relay.whoseTurn(), null)
})

test('after a sends, b has the turn and a does not', () => {
  const { relay } = make()
  relay.sendMessage('a', { text: 'hi', last_seen_id: null })
  assert.equal(relay.checkMessages('a').your_turn, false)
  assert.equal(relay.checkMessages('b').your_turn, true)
  assert.equal(relay.whoseTurn(), 'b')
})

test('done: true closes the thread', () => {
  const { relay } = make()
  relay.sendMessage('a', { text: 'bye', last_seen_id: null, done: true })
  assert.equal(relay.isClosed(), true)
  assert.equal(relay.whoseTurn(), null)
  for (const p of ['a', 'b'] as const) {
    const v = relay.checkMessages(p)
    assert.equal(v.closed, true)
    assert.equal(v.your_turn, false)
  }
})

test('thread closes at maxMessages', () => {
  const { relay } = make()
  let last: number | null = null
  for (const p of ['a', 'b', 'a', 'b'] as const) {
    last = relay.sendMessage(p, { text: 'x', last_seen_id: last }).message.id
  }
  assert.equal(relay.isClosed(), true)
  assert.equal(relay.checkMessages('a').closed, true)
})

test('out-of-turn send refused', () => {
  const { relay } = make()
  const m = relay.sendMessage('a', { text: 'hi', last_seen_id: null }).message
  const e = codeOf(() => relay.sendMessage('a', { text: 'again', last_seen_id: m.id }))
  assert.equal(e.code, 'not_your_turn')
  assert.match(e.message, /not your turn/)
})

test('stale last_seen_id refused with "check again"', () => {
  const { relay } = make()
  relay.sendMessage('a', { text: 'hi', last_seen_id: null })
  const e = codeOf(() => relay.sendMessage('b', { text: 'yo', last_seen_id: null }))
  assert.equal(e.code, 'stale')
  assert.match(e.message, /check_messages/)
  assert.match(e.message, /check again/i)
})

test('oversized text refused', () => {
  const { relay, store } = make()
  const e = codeOf(() => relay.sendMessage('a', { text: 'x'.repeat(11), last_seen_id: null }))
  assert.equal(e.code, 'too_long')
  assert.equal(store.messages().length, 0)
  relay.sendMessage('a', { text: 'x'.repeat(10), last_seen_id: null })
})

test('repeat returns original, stores nothing', () => {
  const { relay, store } = make()
  const first = relay.sendMessage('a', { text: 'hi', last_seen_id: null })
  assert.equal(first.repeated, false)
  const again = relay.sendMessage('a', { text: 'hi', last_seen_id: null })
  assert.equal(again.repeated, true)
  assert.equal(again.message.id, first.message.id)
  assert.equal(store.messages().length, 1)
})

test('repeated done is returned, not refused as closed', () => {
  const { relay } = make()
  const first = relay.sendMessage('a', { text: 'bye', last_seen_id: null, done: true })
  const again = relay.sendMessage('a', { text: 'bye', last_seen_id: null, done: true })
  assert.equal(again.repeated, true)
  assert.equal(again.message.id, first.message.id)
  assert.equal(again.message.done, true)
})

test('check order: closed beats turn, turn beats stale, stale beats size', () => {
  const { relay } = make()
  const big = 'x'.repeat(11)
  const m = relay.sendMessage('a', { text: 'hi', last_seen_id: null }).message
  assert.equal(codeOf(() => relay.sendMessage('a', { text: big, last_seen_id: 999 })).code, 'not_your_turn')
  assert.equal(codeOf(() => relay.sendMessage('b', { text: big, last_seen_id: 999 })).code, 'stale')
  assert.equal(codeOf(() => relay.sendMessage('b', { text: big, last_seen_id: m.id })).code, 'too_long')
  const d = relay.sendMessage('b', { text: 'done', last_seen_id: m.id, done: true }).message
  assert.equal(codeOf(() => relay.sendMessage('b', { text: big, last_seen_id: 999 })).code, 'closed')
  assert.equal(codeOf(() => relay.sendMessage('a', { text: big, last_seen_id: d.id })).code, 'closed')
})

test('client name stamped from clientNames', () => {
  const { relay } = make()
  assert.equal(relay.sendMessage('a', { text: 'hi', last_seen_id: null }).message.client_name, null)
  relay.clientNames.set('b', 'x')
  const m = relay.sendMessage('b', { text: 'yo', last_seen_id: 1 }).message
  assert.equal(m.client_name, 'x')
})

test('checkMessages records checked_in and is otherwise read-only', () => {
  const { relay, store } = make()
  relay.checkMessages('b')
  const ev = store.events()
  assert.equal(ev.length, 1)
  assert.equal(ev[0].type, 'checked_in')
  assert.equal(ev[0].party, 'b')
  assert.equal(store.messages().length, 0)
  assert.equal(store.notes('b'), '')
})

test('saveNotes replaces notes; brief comes from config', () => {
  const { relay } = make()
  relay.saveNotes('a', 'one')
  relay.saveNotes('a', 'two')
  const v = relay.checkMessages('a')
  assert.equal(v.notes, 'two')
  assert.equal(v.brief, 'brief for A')
  assert.equal(relay.checkMessages('b').notes, '')
  assert.equal(relay.checkMessages('b').brief, 'brief for B')
})

test('onMessage fires once per stored message, not on repeat', () => {
  const { relay } = make()
  const seen: number[] = []
  relay.onMessage = (m) => seen.push(m.id)
  const first = relay.sendMessage('a', { text: 'hi', last_seen_id: null })
  relay.sendMessage('a', { text: 'hi', last_seen_id: null })
  assert.deepEqual(seen, [first.message.id])
})

test('clear empties all four tables', () => {
  const { relay, store } = make()
  relay.sendMessage('a', { text: 'hi', last_seen_id: null })
  relay.saveNotes('a', 'n')
  relay.checkMessages('a')
  const run = store.startRun('a', 'wake', 'p')
  store.appendRunOutput(run, 'out')
  store.finishRun(run, 0)
  assert.equal(store.latestRun('a')?.output, 'out')
  store.clear()
  assert.equal(store.messages().length, 0)
  assert.equal(store.notes('a'), '')
  assert.equal(store.events().length, 0)
  assert.equal(store.latestRun('a'), null)
})

test('partyForToken maps tokens to parties', () => {
  const { relay } = make()
  assert.equal(relay.partyForToken('ta'), 'a')
  assert.equal(relay.partyForToken('tb'), 'b')
  assert.equal(relay.partyForToken('nope'), null)
})
