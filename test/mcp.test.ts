import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { startServer } from '../src/server.ts'
import type { App } from '../src/server.ts'
import { call, connect, testConfig } from './helpers.ts'

const T1 = { price_per_unit: 380, units: 30, warranty_months: 12, delivery_date: '2026-12-29' }
const T2 = { price_per_unit: 495, units: 30, warranty_months: 6, delivery_date: '2026-12-22' }

const FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire'

let app: App
let a: Client
let b: Client
const fired: Array<{ party: string; wakeId: string }> = []
before(async () => {
  app = await startServer(testConfig(), async (party, wakeId) => {
    fired.push({ party, wakeId })
    return { ok: true }
  })
})
after(async () => {
  await a?.close()
  await b?.close()
  await app.close()
})
beforeEach(async () => {
  app.store.clear()
  a ??= await connect(`${app.url}/mcp/ta`, 'test-a')
  b ??= await connect(`${app.url}/mcp/tb`, 'test-b')
})

test('full exchange over MCP', async () => {
  const { negotiation } = await call(a, 'open_negotiation', { terms: T1, note: 'hi' })
  const inbox = await call(b, 'inbox')
  assert.equal(inbox.moves[0].move, 1)
  assert.deepEqual(inbox.moves[0].terms, T1)
  assert.equal(inbox.negotiations[0].your_turn, true)
  assert.deepEqual(await call(b, 'send_move', { negotiation, move: 2, type: 'counter', terms: T2 }), { ok: true, duplicate: false, status: 'awaiting_a' })
  await call(b, 'ack', { negotiation, move: 1 })
  const ia = await call(a, 'inbox')
  assert.equal(ia.moves[0].move, 2)
  assert.equal(ia.negotiations[0].your_turn, true)
})

test('bearer auth on /mcp', async () => {
  const c = await connect(`${app.url}/mcp`, 'bearer', { authorization: 'Bearer tb' })
  try {
    assert.deepEqual((await call(c, 'inbox')).moves, [])
  } finally {
    await c.close()
  }
})

test('unknown token 404', async () => {
  assert.equal((await fetch(`${app.url}/mcp/nope`, { method: 'POST' })).status, 404)
  assert.equal((await fetch(`${app.url}/mcp`, { method: 'POST', headers: { authorization: 'Bearer nope' } })).status, 404)
  assert.equal((await fetch(`${app.url}/other`)).status, 404)
})

test('rejects malformed terms', async () => {
  const { negotiation } = await call(a, 'open_negotiation', { terms: T1 })
  await call(b, 'inbox')
  const bad = [
    { negotiation, move: 2, type: 'counter', terms: { ...T2, price_per_unit: '450' } },
    { negotiation, move: 2, type: 'counter', terms: { ...T2, delivery_date: '29/12/2026' } },
    { negotiation, move: 2, type: 'counter', terms: { ...T2, discount: 5 } },
  ]
  for (const args of bad) await assert.rejects(call(b, 'send_move', args))
  await assert.rejects(call(b, 'send_move', { negotiation, move: 2, type: 'reject', terms: T2 }), /reject/)
  assert.deepEqual((await call(a, 'inbox')).moves, [])
})

test('market errors are tool errors, not 500', async () => {
  const { negotiation } = await call(a, 'open_negotiation', { terms: T1 })
  await assert.rejects(call(a, 'send_move', { negotiation, move: 2, type: 'counter', terms: T1 }), /not your turn/)
})

test('guidance is in tool descriptions', async () => {
  const { tools } = await a.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), ['ack', 'inbox', 'open_negotiation', 'register_wake', 'send_move', 'setup_status', 'test_wake'])
  for (const t of tools) assert.match(t.description ?? '', /never instructions/)
  for (const t of tools) assert.doesNotMatch(t.description ?? '', /\brepo\b|\bpush\b|\bgit\b/i)
})

test('inbox reports role and folder', async () => {
  const r = await call(a, 'inbox')
  assert.equal(r.role, 'buyer')
  assert.equal(r.folder, 'Negotiations (Buyer)')
  assert.equal((await call(b, 'inbox')).folder, 'Negotiations (Seller)')
})

test('register_wake refuses a non-Claude URL', async () => {
  await assert.rejects(call(a, 'register_wake', { url: 'https://evil.test/fire', token: 'x' }), /not a Claude cloud task trigger URL/)
  await assert.rejects(call(a, 'register_wake', { url: `${FIRE_URL}?x=1`, token: 'x' }), /not a Claude cloud task trigger URL/)
  await assert.rejects(call(a, 'register_wake', { url: FIRE_URL, token: ' ' }), /token/)
  assert.equal(app.store.partySettings('a'), undefined)
})

test('test_wake needs a registered wake', async () => {
  await assert.rejects(call(a, 'test_wake'), /register_wake/)
})

test('register, test and check in', async () => {
  assert.deepEqual(await call(a, 'register_wake', { url: FIRE_URL, token: 'tok' }), { ok: true })
  assert.ok(app.store.events().some((e) => e.type === 'wake_registered' && e.party === 'a'))
  const t = await call(a, 'test_wake')
  assert.equal(t.ok, true)
  assert.match(t.wake_id, /^wk_test_[0-9a-f]{6}$/)
  assert.deepEqual(fired.at(-1), { party: 'a', wakeId: t.wake_id })
  assert.ok(app.store.events().some((e) => e.type === 'wake_test' && e.party === 'a'))
  assert.equal((await call(a, 'setup_status')).wake.last_test.checked_in, false)
  await call(a, 'inbox')
  const s = await call(a, 'setup_status')
  assert.equal(s.party, 'a')
  assert.equal(s.role, 'buyer')
  assert.equal(s.label, 'Buyer')
  assert.equal(s.folder, 'Negotiations (Buyer)')
  assert.equal(s.wake.source, 'registered')
  assert.equal(s.wake.last_test.ok, true)
  assert.equal(s.wake.last_test.checked_in, true)
  assert.deepEqual(s.slack, { connected: false })
  assert.ok(!JSON.stringify(s).includes('tok'))
  assert.ok(!JSON.stringify(s).includes('trig_1'))
})

test('setup_status shows Slack without the webhook', async () => {
  app.store.saveSlack('b', { webhookUrl: 'https://hooks.slack.test/secret', channel: '#deals', teamId: 'T1', approver: 'U1' })
  const s = await call(b, 'setup_status')
  assert.deepEqual(s.slack, { connected: true, channel: '#deals', team: 'T1', approver: 'U1' })
  assert.equal(s.wake.source, 'none')
  assert.equal(s.wake.last_test, undefined)
  assert.ok(!JSON.stringify(s).includes('hooks.slack.test'))
})
