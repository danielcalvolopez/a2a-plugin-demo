import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { startServer } from '../src/server.ts'
import type { App } from '../src/server.ts'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SlackApp, verifySlackSignature } from '../src/slack.ts'
import { Store } from '../src/store.ts'
import { call, connect, testConfig, waitFor } from './helpers.ts'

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

test('an oversized body is refused before anything else', async () => {
  const res = await postAction('payload=' + 'x'.repeat(100_000), { 'x-slack-request-timestamp': nowTs(), 'x-slack-signature': 'v0=x' })
  assert.equal(res.status, 413)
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

// Add to Slack

const OAUTH_OK = {
  ok: true,
  team: { id: 'T1' },
  authed_user: { id: 'U1' },
  incoming_webhook: { url: 'https://hooks.slack.test/A', channel: '#deals' },
}

let oauthReply: object = OAUTH_OK
const oauthCalls: Array<{ url: string; body: string }> = []
let oauthApp: App
let client: Client
before(async () => {
  const config = testConfig({ slack: { clientId: 'cid', clientSecret: 'csec', signingSecret: 'sec' }, publicUrl: 'https://market.test' })
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    oauthCalls.push({ url: String(url), body: String(init?.body) })
    return Response.json(oauthReply)
  }) as typeof fetch
  oauthApp = await startServer(config, async () => ({ ok: true }), async () => {}, fetchFn)
  client = await connect(`${oauthApp.url}/mcp/ta`, 'oauth-a')
})
after(async () => {
  await client?.close()
  await oauthApp?.close()
})

const stateFrom = async () => new URL((await call(client, 'slack_install_link')).url).searchParams.get('state')!

test('install link carries client id, scope, redirect and state', async () => {
  const r = await call(client, 'slack_install_link')
  assert.equal(r.expires_in_minutes, 15)
  const u = new URL(r.url)
  assert.equal(u.origin + u.pathname, 'https://slack.com/oauth/v2/authorize')
  assert.equal(u.searchParams.get('client_id'), 'cid')
  assert.equal(u.searchParams.get('scope'), 'incoming-webhook')
  assert.equal(u.searchParams.get('redirect_uri'), 'https://market.test/slack/oauth')
  assert.match(u.searchParams.get('state')!, /^[0-9a-f]{32}$/)
})

test('OAuth callback saves the webhook and approver for that party', async () => {
  oauthReply = OAUTH_OK
  const state = await stateFrom()
  const res = await fetch(`${oauthApp.url}/slack/oauth?code=c1&state=${state}`)
  assert.equal(res.status, 200)
  assert.match(await res.text(), /Slack connected to #deals/)
  assert.deepEqual(oauthApp.store.partySettings('a')?.slack, { webhookUrl: 'https://hooks.slack.test/A', channel: '#deals', teamId: 'T1', approver: 'U1' })
  const exchange = oauthCalls.at(-1)!
  assert.equal(exchange.url, 'https://slack.com/api/oauth.v2.access')
  assert.deepEqual(Object.fromEntries(new URLSearchParams(exchange.body)), {
    client_id: 'cid', client_secret: 'csec', code: 'c1', redirect_uri: 'https://market.test/slack/oauth',
  })
  const e = oauthApp.store.events().at(-1)!
  assert.deepEqual([e.type, e.party, e.detail], ['slack_connected', 'a', '#deals'])
})

test('a state can be used once', async () => {
  oauthReply = OAUTH_OK
  const state = await stateFrom()
  assert.equal((await fetch(`${oauthApp.url}/slack/oauth?code=c1&state=${state}`)).status, 200)
  const again = await fetch(`${oauthApp.url}/slack/oauth?code=c1&state=${state}`)
  assert.equal(again.status, 400)
  assert.match(await again.text(), /expired/)
})

test('an unknown state is refused without calling Slack', async () => {
  const before = oauthCalls.length
  const res = await fetch(`${oauthApp.url}/slack/oauth?code=c1&state=${'0'.repeat(32)}`)
  assert.equal(res.status, 400)
  assert.equal(oauthCalls.length, before)
})

test('Slack refusing the code is shown, nothing saved', async () => {
  oauthApp.store.clear()
  oauthReply = { ok: false, error: 'invalid_code' }
  const res = await fetch(`${oauthApp.url}/slack/oauth?code=c1&state=${await stateFrom()}`)
  assert.equal(res.status, 400)
  assert.match(await res.text(), /invalid_code/)
  assert.equal(oauthApp.store.partySettings('a'), undefined)
})

test('expired state is refused', async () => {
  let t = Date.parse('2026-12-15T10:00:00Z')
  const store = new Store(':memory:')
  const config = testConfig({ slack: { clientId: 'cid', clientSecret: 'csec', signingSecret: 'sec' }, publicUrl: 'https://market.test' })
  const slack = new SlackApp(config, store, (async () => Response.json(OAUTH_OK)) as unknown as typeof fetch, () => t)
  const state = new URL(slack.installLink('a').url).searchParams.get('state')!
  t += 16 * 60_000
  const r = await slack.handleOAuth(new URLSearchParams({ code: 'c1', state }))
  assert.equal(r.status, 400)
  assert.match(r.html, /expired/)
  assert.equal(store.partySettings('a'), undefined)
})

test('the channel name is escaped on the page', async () => {
  const store = new Store(':memory:')
  const config = testConfig({ slack: { clientId: 'cid', clientSecret: 'csec', signingSecret: 'sec' }, publicUrl: 'https://market.test' })
  const reply = { ...OAUTH_OK, incoming_webhook: { url: 'https://hooks.slack.test/A', channel: '<script>' } }
  const slack = new SlackApp(config, store, (async () => Response.json(reply)) as unknown as typeof fetch)
  const state = new URL(slack.installLink('a').url).searchParams.get('state')!
  const r = await slack.handleOAuth(new URLSearchParams({ code: 'c1', state }))
  assert.doesNotMatch(r.html, /<script>/)
})

test('slack_install_link without Slack config is a clear error', async () => {
  const plain = await startServer(testConfig(), async () => ({ ok: true }), async () => {})
  const c = await connect(`${plain.url}/mcp/ta`, 'plain-a')
  try {
    await assert.rejects(call(c, 'slack_install_link'), /Slack is not set up on this marketplace/)
  } finally {
    await c.close()
    await plain.close()
  }
})
