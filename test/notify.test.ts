import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeNotify } from '../src/notify.ts'
import { Parties } from '../src/parties.ts'
import { Store } from '../src/store.ts'
import type { Config, Notice } from '../src/types.ts'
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

const config = (urlA?: string, urlB?: string): Config => {
  const c = testConfig()
  c.parties.a.label = 'Buyer (Northgate Design)'
  c.parties.b.label = 'Seller (Brightside Refurb)'
  if (urlA) c.parties.a.notify = { kind: 'slack', webhookUrl: urlA }
  if (urlB) c.parties.b.notify = { kind: 'slack', webhookUrl: urlB }
  return c
}

const notifier = (c: Config, store: Store, fetchFn: typeof fetch) => makeNotify(c, new Parties(c, store), store, fetchFn)

const MOVE: Notice = { kind: 'move', to: 'b', from: 'a', negotiation: 'neg_8f3a', move: 3, type: 'counter' }
const CLOSED: Notice = { kind: 'closed', negotiation: 'neg_8f3a', status: 'accepted' }

test("move notice posts metadata-only text to the recipient's webhook", async () => {
  const store = new Store(':memory:')
  const { calls, fetchFn } = capture(() => new Response('ok'))
  await notifier(config(undefined, 'https://hooks.slack.test/B'), store, fetchFn)(MOVE)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://hooks.slack.test/B')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(new Headers(calls[0].init.headers).get('content-type'), 'application/json')
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    text: 'New move on neg_8f3a from Buyer (Northgate Design): move 3, counter. Your agent is on it.',
  })
  const e = store.events().at(-1)!
  assert.equal(e.type, 'notify_sent')
  assert.equal(e.party, 'b')
  assert.equal(e.negotiation, 'neg_8f3a')
})

test('closed notice posts to each distinct webhook once', async () => {
  const shared = capture(() => new Response('ok'))
  await notifier(config('https://hooks.slack.test/shared', 'https://hooks.slack.test/shared'), new Store(':memory:'), shared.fetchFn)(CLOSED)
  assert.equal(shared.calls.length, 1)
  assert.deepEqual(JSON.parse(String(shared.calls[0].init.body)), { text: 'neg_8f3a closed: accepted.' })

  const separate = capture(() => new Response('ok'))
  await notifier(config('https://hooks.slack.test/A', 'https://hooks.slack.test/B'), new Store(':memory:'), separate.fetchFn)(CLOSED)
  assert.deepEqual(separate.calls.map((c) => c.url).sort(), ['https://hooks.slack.test/A', 'https://hooks.slack.test/B'])
})

test('no notify config means no fetch and no event', async () => {
  const store = new Store(':memory:')
  const { calls, fetchFn } = capture(() => new Response('ok'))
  await notifier(config(), store, fetchFn)(MOVE)
  await notifier(config(), store, fetchFn)(CLOSED)
  assert.equal(calls.length, 0)
  assert.deepEqual(store.events(), [])
})

test('non-2xx logs notify_failed and resolves', async () => {
  const store = new Store(':memory:')
  const { fetchFn } = capture(() => new Response('no_service', { status: 404 }))
  await notifier(config(undefined, 'https://hooks.slack.test/B'), store, fetchFn)(MOVE)
  const e = store.events().at(-1)!
  assert.equal(e.type, 'notify_failed')
  assert.match(e.detail ?? '', /404/)
})

test('fetch throwing logs notify_failed and resolves', async () => {
  const store = new Store(':memory:')
  const fetchFn = (async () => {
    throw new Error('getaddrinfo ENOTFOUND')
  }) as typeof fetch
  await notifier(config(undefined, 'https://hooks.slack.test/B'), store, fetchFn)(MOVE)
  const e = store.events().at(-1)!
  assert.equal(e.type, 'notify_failed')
  assert.match(e.detail ?? '', /ENOTFOUND/)
})

test('a configured member ID is @mentioned at the start of each message', async () => {
  const c = config('https://hooks.slack.test/A')
  c.parties.a.notify = { kind: 'slack', webhookUrl: 'https://hooks.slack.test/A', mention: 'U012ABCDEF' }
  const { calls, fetchFn } = capture(() => new Response('ok'))
  await notifier(c, new Store(':memory:'), fetchFn)({ ...MOVE, to: 'a', from: 'b' })
  await notifier(c, new Store(':memory:'), fetchFn)(CLOSED)
  assert.deepEqual(calls.map((x) => JSON.parse(String(x.init.body)).text), [
    '<@U012ABCDEF> New move on neg_8f3a from Seller (Brightside Refurb): move 3, counter. Your agent is on it.',
    '<@U012ABCDEF> neg_8f3a closed: accepted.',
  ])
})
