import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { startServer } from '../src/server.ts'
import type { App } from '../src/server.ts'
import { verifySlackSignature } from '../src/slack.ts'
import { testConfig, waitFor } from './helpers.ts'

const T1 = { price_per_unit: 380, units: 30, warranty_months: 12, delivery_date: '2026-12-29' }
const T2 = { price_per_unit: 460, units: 30, warranty_months: 18, delivery_date: '2026-12-28' }
const RESPONSE_URL = 'https://hooks.slack.com/actions/T1/1/abc'

let app: App
const posts: Array<{ url: string; body: any }> = []
const responses = () => posts.filter((p) => p.url === RESPONSE_URL).map((p) => p.body)

before(async () => {
  const config = testConfig({ slack: { clientId: 'cid', clientSecret: 'csec', signingSecret: 'sec' }, publicUrl: 'https://market.test' })
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    posts.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) })
    return new Response('ok')
  }) as typeof fetch
  app = await startServer(config, async () => ({ ok: true }), undefined, fetchFn)
})
after(() => app.close())
beforeEach(() => {
  app.store.clear()
  posts.length = 0
  // One person approves for both sides, as in the real test.
  app.store.saveSlack('a', { webhookUrl: 'https://hooks.slack.test/A', channel: '#deals', teamId: 'T1', approver: 'U1' })
  app.store.saveSlack('b', { webhookUrl: 'https://hooks.slack.test/B', channel: '#deals', teamId: 'T1', approver: 'U1' })
})

const agree = (): string => {
  const { negotiation } = app.market.open('a', T1)
  app.market.send('b', { negotiation, move: 2, type: 'counter', terms: T2 })
  app.market.send('a', { negotiation, move: 3, type: 'accept', terms: T2 })
  return negotiation
}

const sign = (body: string, ts: string, secret = 'sec') => 'v0=' + createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex')
const nowTs = () => String(Math.floor(Date.now() / 1000))

const postAction = (body: string, headers: Record<string, string>) =>
  fetch(`${app.url}/slack/actions`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body })

const click = (o: { action: string; value: string; user: string; team: string }, ts = nowTs(), secret = 'sec') => {
  const payload = {
    type: 'block_actions',
    user: { id: o.user },
    team: { id: o.team },
    response_url: RESPONSE_URL,
    actions: [{ action_id: o.action, value: o.value }],
  }
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString()
  return postAction(body, { 'x-slack-request-timestamp': ts, 'x-slack-signature': sign(body, ts, secret) })
}

const decided = () => app.store.events().filter((e) => e.type === 'decided').length

test('verifySlackSignature', () => {
  const body = 'payload=%7B%7D'
  const ts = '1700000000'
  const sig = sign(body, ts)
  assert.equal(verifySlackSignature('sec', ts, body, sig, 1700000100), true)
  assert.equal(verifySlackSignature('sec', ts, body, sig, 1700000400), false)
  assert.equal(verifySlackSignature('other', ts, body, sig, 1700000100), false)
  assert.equal(verifySlackSignature('sec', ts, body + 'x', sig, 1700000100), false)
  assert.equal(verifySlackSignature('sec', ts, body, 'v0=short', 1700000100), false)
})

test('bad signature is refused', async () => {
  const id = agree()
  const res = await click({ action: 'approve', value: `${id}:a`, user: 'U1', team: 'T1' }, nowTs(), 'wrong')
  assert.equal(res.status, 401)
  assert.equal(decided(), 0)
  assert.deepEqual(responses(), [])
})

test('stale timestamp is refused', async () => {
  const id = agree()
  const res = await click({ action: 'approve', value: `${id}:a`, user: 'U1', team: 'T1' }, String(Math.floor(Date.now() / 1000) - 600))
  assert.equal(res.status, 401)
  assert.equal(decided(), 0)
})

test('click decides only the party named in the button', async () => {
  const id = agree()
  assert.equal((await click({ action: 'approve', value: `${id}:a`, user: 'U1', team: 'T1' })).status, 200)
  assert.deepEqual(app.market.inbox('a').negotiations[0].approvals, { a: 'approve' })
  const r = responses().at(-1)
  assert.equal(r.replace_original, true)
  assert.match(r.text, /^Deal agreed on neg_[0-9a-f]{6} with Seller: £460 × 30 \(£13,800\), 18-month warranty, delivery 2026-12-28\. — Approved by <@U1> \(\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\)\. Status: awaiting_approval\.$/)
  assert.equal(app.store.events().find((e) => e.type === 'decided')!.detail, 'approve via slack by U1')
})

test('both clicks close the deal; a reject says Rejected', async () => {
  const id = agree()
  await click({ action: 'approve', value: `${id}:a`, user: 'U1', team: 'T1' })
  await click({ action: 'reject', value: `${id}:b`, user: 'U1', team: 'T1' })
  assert.equal(app.store.negotiation(id)!.status, 'rejected')
  assert.match(responses().at(-1).text, /Rejected by <@U1> .*Status: rejected\.$/)
})

test('someone other than the approver is told so', async () => {
  const id = agree()
  assert.equal((await click({ action: 'reject', value: `${id}:b`, user: 'U2', team: 'T1' })).status, 200)
  assert.deepEqual(app.market.inbox('b').negotiations[0].approvals, {})
  const r = responses().at(-1)
  assert.equal(r.response_type, 'ephemeral')
  assert.equal(r.replace_original, false)
  assert.match(r.text, /Only <@U1> can decide this deal/)
})

test('the approver in another workspace is refused', async () => {
  const id = agree()
  await click({ action: 'approve', value: `${id}:a`, user: 'U1', team: 'T2' })
  assert.equal(decided(), 0)
  assert.match(responses().at(-1).text, /Only <@U1>/)
})

test('a click on a closed deal gets the error privately', async () => {
  const id = agree()
  app.market.decide('b', { negotiation: id, decision: 'reject', source: 'chat' })
  await click({ action: 'approve', value: `${id}:a`, user: 'U1', team: 'T1' })
  const r = responses().at(-1)
  assert.equal(r.response_type, 'ephemeral')
  assert.match(r.text, /not awaiting approval \(rejected\)/)
})

test('the approval message reaches each party with its own buttons', async () => {
  const id = agree()
  await waitFor(() => posts.filter((p) => p.body.blocks).length === 2)
  const approvals = posts.filter((p) => p.body.blocks)
  assert.deepEqual(approvals.map((p) => p.url).sort(), ['https://hooks.slack.test/A', 'https://hooks.slack.test/B'])
  const forA = approvals.find((p) => p.url === 'https://hooks.slack.test/A')!.body
  assert.deepEqual(forA.blocks[1].elements.map((e: { value: string }) => e.value), [`${id}:a`, `${id}:a`])
})
