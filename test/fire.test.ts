import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeFire } from '../src/fire.ts'
import { Parties } from '../src/parties.ts'
import { Store } from '../src/store.ts'
import { testConfig } from './helpers.ts'

type Captured = { url: string; init: RequestInit }

const capture = (response: () => Response) => {
  const calls: Captured[] = []
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return response()
  }) as typeof fetch
  return { calls, fetchFn }
}

// a: a registered Claude task; b: a config-file GitHub dispatch.
const config = () => {
  const c = testConfig()
  c.parties.b.wake = { kind: 'github-dispatch', repo: 'danielcalvolopez/poc-seller-context', token: 'github_pat_x' }
  const store = new Store(':memory:')
  store.saveWake('a', 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire', 'sk-ant-oat01-x')
  return new Parties(c, store)
}

test('claude task call shape', async () => {
  const { calls, fetchFn } = capture(() => Response.json({ type: 'routine_fire', claude_code_session_url: 'https://claude.ai/code/session_1' }))
  const r = await makeFire(config(), fetchFn)('a', 'wk_abc123')
  assert.deepEqual(r, { ok: true, link: 'https://claude.ai/code/session_1' })
  const { url, init } = calls[0]
  assert.equal(url, 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire')
  assert.equal(init.method, 'POST')
  const h = new Headers(init.headers)
  assert.equal(h.get('authorization'), 'Bearer sk-ant-oat01-x')
  assert.equal(h.get('anthropic-version'), '2023-06-01')
  const text: string = JSON.parse(String(init.body)).text
  assert.match(text, /wk_abc123/)
  assert.match(text, /unattended/)
  assert.doesNotMatch(text, /push|main|git/i)
})

test('github dispatch call shape', async () => {
  const { calls, fetchFn } = capture(() => new Response(null, { status: 204 }))
  const r = await makeFire(config(), fetchFn)('b', 'wk_def456')
  assert.deepEqual(r, { ok: true, link: 'https://github.com/danielcalvolopez/poc-seller-context/actions' })
  const { url, init } = calls[0]
  assert.equal(url, 'https://api.github.com/repos/danielcalvolopez/poc-seller-context/dispatches')
  const h = new Headers(init.headers)
  assert.equal(h.get('authorization'), 'Bearer github_pat_x')
  assert.equal(h.get('x-github-api-version'), '2022-11-28')
  assert.deepEqual(JSON.parse(String(init.body)), { event_type: 'negotiation-wake', client_payload: { wake_id: 'wk_def456' } })
})

test('429 maps retry-after', async () => {
  const { fetchFn } = capture(() => new Response('slow down', { status: 429, headers: { 'retry-after': '90' } }))
  const r = await makeFire(config(), fetchFn)('a', 'wk_1')
  assert.deepEqual(r, { ok: false, status: 429, error: 'slow down', retryAfterSeconds: 90 })
})

test('non-2xx without retry-after', async () => {
  const { fetchFn } = capture(() => new Response('bad token', { status: 401 }))
  const r = await makeFire(config(), fetchFn)('b', 'wk_1')
  assert.deepEqual(r, { ok: false, status: 401, error: 'bad token' })
})

test('none makes no call', async () => {
  const { calls, fetchFn } = capture(() => new Response(null, { status: 204 }))
  const r = await makeFire(new Parties(testConfig(), new Store(':memory:')), fetchFn)('a', 'wk_1')
  assert.deepEqual(r, { ok: true })
  assert.equal(calls.length, 0)
})

test('test and outcome wakes say why they woke the task', async () => {
  const { calls, fetchFn } = capture(() => Response.json({}))
  const fire = makeFire(config(), fetchFn)
  await fire('a', 'wk_test_abc123')
  await fire('a', 'wk_out_abc123')
  const [test, outcome] = calls.map((c) => JSON.parse(String(c.init.body)).text)
  assert.equal(test, 'Wake wk_test_abc123. This is a setup test from the negotiation marketplace. Follow the negotiate skill in unattended mode.')
  assert.equal(outcome, 'Wake wk_out_abc123. A deal you were negotiating was decided. Follow the negotiate skill in unattended mode.')
})
