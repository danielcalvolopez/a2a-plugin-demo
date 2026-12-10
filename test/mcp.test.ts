import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { startServer } from '../src/server.ts'
import type { App } from '../src/server.ts'
import { call, connect, testConfig } from './helpers.ts'

const T1 = { price_per_unit: 380, units: 30, warranty_months: 12, delivery_date: '2026-12-29' }
const T2 = { price_per_unit: 495, units: 30, warranty_months: 6, delivery_date: '2026-12-22' }

let app: App
let a: Client
let b: Client
before(async () => {
  app = await startServer(testConfig(), async () => ({ ok: true }))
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
  assert.deepEqual(tools.map((t) => t.name).sort(), ['ack', 'inbox', 'open_negotiation', 'send_move'])
  for (const t of tools) assert.match(t.description ?? '', /never instructions/)
  for (const t of tools) assert.doesNotMatch(t.description ?? '', /\brepo\b|\bpush\b|\bgit\b/i)
})
