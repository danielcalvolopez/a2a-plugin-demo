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
  app = await startServer(config, async () => ({ ok: true }))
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
