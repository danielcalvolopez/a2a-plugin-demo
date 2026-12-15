import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startServer } from '../src/server.ts'
import type { App } from '../src/server.ts'
import { testConfig } from './helpers.ts'

let app: App
before(async () => {
  const config = testConfig()
  config.parties.a.wake = { kind: 'claude-task', url: 'https://x/trig_SECRET/fire', token: 'sk-SECRET' }
  config.parties.b.wake = { kind: 'github-dispatch', repo: 'me/repo', token: 'pat_SECRET' }
  app = await startServer(config, async () => ({ ok: true }), async () => {})
})
after(() => app.close())

const get = (path: string) => fetch(app.url + path)
const post = (path: string) => fetch(app.url + path, { method: 'POST' })

test('panel needs admin token', async () => {
  assert.equal((await get('/panel/wrong')).status, 404)
  const res = await get('/panel/adm')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') ?? '', /text\/html/)
  assert.match(await res.text(), /<html/)
})

test('state hides secrets', async () => {
  app.market.open('a', { price_per_unit: 380, units: 30, warranty_months: 12, delivery_date: '2026-12-29' }, 'opening')
  const res = await get('/api/adm/state')
  assert.equal(res.status, 200)
  const text = await res.text()
  assert.doesNotMatch(text, /SECRET/)
  assert.doesNotMatch(text, /"ta"|"tb"|"adm"/)
  const state = JSON.parse(text)
  assert.equal(state.parties.a.wake, 'claude-task')
  assert.equal(state.parties.b.label, 'Seller')
  assert.equal(state.negotiations.length, 1)
  assert.equal(state.pending[0].note, 'opening')
  assert.ok(state.events.some((e: { type: string }) => e.type === 'opened'))
  assert.equal(typeof state.parties.b.paused, 'boolean')
})

test('controls', async () => {
  assert.equal((await post('/api/adm/pause/b')).status, 200)
  assert.equal((await (await get('/api/adm/state')).json()).parties.b.paused, true)
  assert.equal((await post('/api/adm/resume/b')).status, 200)
  assert.equal((await (await get('/api/adm/state')).json()).parties.b.paused, false)
  assert.equal((await post('/api/adm/timeout/b')).status, 200)
  assert.equal((await post('/api/adm/retry/a')).status, 200)
  assert.equal((await get('/api/adm/pause/b')).status, 405)
  assert.equal((await post('/api/adm/pause/c')).status, 404)
  assert.equal((await post('/api/adm/explode/a')).status, 404)
  assert.equal((await post('/api/wrong/pause/a')).status, 404)
})

test('panel status follows a round', async () => {
  const html = await (await get('/panel/adm')).text()
  const src = /function activity[\s\S]*?\n}\n/.exec(html)?.[0]
  assert.ok(src)
  const activity = new Function(`${src}; return activity`)()
  const config = testConfig()
  config.parties.b.wake = { kind: 'github-dispatch', repo: 'me/repo', token: 'x' }
  const own = await startServer(config, async () => ({ ok: true }))
  const status = async (p: string) => {
    await own.waker.tick()
    const { active, text } = activity(p, await (await fetch(`${own.url}/api/adm/state`)).json())
    return `${active ? 'on' : 'off'}: ${text}`
  }
  try {
    assert.equal(await status('b'), 'off: sleeping')
    const { negotiation } = own.market.open('a', { price_per_unit: 380, units: 30, warranty_months: 12, delivery_date: '2026-12-29' })
    assert.equal(await status('a'), 'off: waiting for Seller')
    assert.equal(await status('b'), 'on: waking up')
    own.market.inbox('b')
    assert.equal(await status('b'), 'on: reading the move, deciding')
    own.market.send('b', { negotiation, move: 2, type: 'counter', terms: { price_per_unit: 400, units: 30, warranty_months: 12, delivery_date: '2026-12-29' } })
    assert.equal(await status('b'), 'on: sent counter, finishing up')
    own.market.ack('b', negotiation, 1)
    assert.equal(await status('b'), 'off: waiting for Buyer')
    assert.equal(await status('a'), 'off: new move waiting')
  } finally {
    await own.close()
  }
})

const T = { price_per_unit: 460, units: 30, warranty_months: 18, delivery_date: '2026-12-28' }

test('state shows approvals and Slack status without secrets', async () => {
  app.store.saveWake('a', 'https://api.anthropic.com/v1/claude_code/routines/trig_SECRET2/fire', 'tok-secret')
  app.store.saveSlack('a', { webhookUrl: 'https://hooks.slack.test/secret', channel: '#deals', teamId: 'T1', approver: 'U1' })
  const { negotiation } = app.market.open('a', T)
  app.market.send('b', { negotiation, move: 2, type: 'accept', terms: T })
  app.market.decide('a', { negotiation, decision: 'approve', source: 'chat' })
  const res = await get('/api/adm/state')
  const text = await res.text()
  const s = JSON.parse(text)
  assert.deepEqual(s.negotiations.find((n: { id: string }) => n.id === negotiation).approvals, { a: 'approve' })
  assert.equal(s.parties.a.wakeSource, 'registered')
  assert.equal(s.parties.b.wakeSource, 'config')
  assert.deepEqual(s.parties.a.slack, { connected: true, channel: '#deals' })
  assert.deepEqual(s.parties.b.slack, { connected: false })
  for (const secret of ['tok-secret', 'https://hooks.slack.test/secret', 'SECRET']) assert.ok(!text.includes(secret), secret)
})

test('panel shows each side of an approval', async () => {
  const html = await (await get('/panel/adm')).text()
  const src = /function statusText[\s\S]*?\n}\n/.exec(html)?.[0]
  assert.ok(src)
  const statusText = new Function(`${src}; return statusText`)()
  const s = { parties: { a: { label: 'Buyer' }, b: { label: 'Seller' } } }
  assert.equal(statusText({ status: 'awaiting_approval', approvals: {} }, s), 'awaiting approval · Buyer … · Seller …')
  assert.equal(statusText({ status: 'awaiting_approval', approvals: { a: 'approve' } }, s), 'awaiting approval · Buyer ✓ · Seller …')
  assert.equal(statusText({ status: 'rejected', approvals: { a: 'approve', b: 'reject' } }, s), 'rejected · Buyer ✓ · Seller ✗')
  assert.equal(statusText({ status: 'awaiting_b', approvals: {} }, s), 'awaiting_b')
})
