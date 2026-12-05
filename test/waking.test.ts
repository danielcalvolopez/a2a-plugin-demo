import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { startServer } from '../src/server.ts'
import type { App } from '../src/types.ts'
import { call, connect, fakeConfig, waitFor, writeMcpJson } from './helpers.ts'

let app: App | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})

const start = async (modeA: string, modeB: string, limits = {}) => {
  process.env.FAKE_VENDOR_KEY = 'k'
  app = await startServer(fakeConfig(modeA, modeB, limits))
  writeMcpJson(app)
  return app
}
const seed = (a: App) => a.relay.sendMessage('a', { text: 'hi', last_seen_id: null })
const evs = (a: App) =>
  a.store.events().filter((e) => e.type !== 'checked_in').map((e) => [e.type, e.party, e.detail])
const has = (a: App, type: string, party: string | null, detail: string | null = null) =>
  evs(a).some((e) => e[0] === type && e[1] === party && e[2] === detail)
const settle = () => new Promise((r) => setTimeout(r, 1000))
const done = (a: App) => waitFor(() => a.relay.isClosed() && !a.waker.isRunning('a') && !a.waker.isRunning('b'), 20000)

test('seed → automatic exchange ends at done; no wakes after', async () => {
  const a = await start('reply', 'reply')
  seed(a)
  await waitFor(() => has(a, 'wake_skipped', 'b', 'closed'), 20000)
  await done(a)
  const before = evs(a)
  assert.ok(a.store.messages().at(-1)!.done)
  const firstClosed = before.findIndex((e) => e[0] === 'wake_skipped' && e[2] === 'closed')
  assert.ok(!before.slice(firstClosed).some((e) => e[0] === 'wake_sent'))
  await settle()
  assert.deepEqual(evs(a), before)
})

test('killed before reply → woken again, exchange completes', async () => {
  const a = await start('reply', 'hang-once')
  seed(a)
  await waitFor(() => a.store.events().some((e) => e.type === 'checked_in' && e.party === 'b'), 15000)
  assert.ok(a.waker.kill('b'))
  await waitFor(() => has(a, 'wake_failed', 'b', 'killed'), 5000)
  await waitFor(() => a.store.messages().at(-1)?.done === true, 20000)
  const sent = evs(a).filter((e) => e[0] === 'wake_sent' && e[1] === 'b')
  assert.ok(sent.length >= 2)
})

test('busy wake not lost', async () => {
  const a = await start('reply', 'reply')
  a.waker.runParty('b', 'FAKE:sleep:500', 'prompt')
  seed(a)
  assert.ok(has(a, 'wake_skipped', 'b', 'busy'))
  await waitFor(() => has(a, 'wake_sent', 'b'), 10000)
  await waitFor(() => a.store.messages().at(-1)?.done === true, 20000)
})

test('pause stops waking; resume wakes whoever\'s turn (offline delivery)', async () => {
  const a = await start('reply', 'reply')
  a.waker.pause()
  seed(a)
  await settle()
  assert.ok(has(a, 'wake_skipped', 'b', 'paused'))
  assert.equal(a.store.latestRun('b'), null)
  a.waker.resume()
  assert.ok(has(a, 'resumed', null))
  await waitFor(() => has(a, 'wake_sent', 'b'), 10000)
})

test('silent agent: exactly maxWakeRetries wakes then retries_exhausted', async () => {
  const a = await start('reply', 'silent')
  seed(a)
  await waitFor(() => has(a, 'wake_skipped', 'b', 'retries_exhausted'), 15000)
  const before = evs(a)
  assert.equal(before.filter((e) => e[0] === 'wake_sent' && e[1] === 'b').length, 2)
  await settle()
  assert.deepEqual(evs(a), before)
})

test('never wakes on empty thread', async () => {
  const a = await start('reply', 'reply')
  a.waker.wakeNext()
  assert.deepEqual(a.store.events(), [])
})

test('reset mid-run: run killed, tables empty, nothing written after', async () => {
  const a = await start('reply', 'hang-once')
  seed(a)
  await waitFor(() => a.store.events().some((e) => e.type === 'checked_in' && e.party === 'b'), 15000)
  a.waker.reset()
  assert.deepEqual(evs(a), [['reset', null, null]])
  await new Promise((r) => setTimeout(r, 500))
  assert.deepEqual(evs(a), [['reset', null, null]])
  assert.equal(a.store.latestRun('b'), null)
  assert.equal(a.store.messages().length, 0)
})

test('spawn throwing synchronously finishes the run, party not busy', async () => {
  const a = await start('silent', 'silent')
  const r = a.waker.runParty('a', 'bad\0prompt', 'prompt')
  assert.ok('runId' in r)
  assert.ok(a.store.latestRun('a')!.finished_at != null)
  assert.equal(a.waker.isRunning('a'), false)
})

test('missing command: two failed wakes then retries_exhausted, relay keeps serving', async () => {
  process.env.FAKE_VENDOR_KEY = 'k'
  const cfg = fakeConfig('reply', 'reply')
  cfg.parties.b.command = ['no-such-cmd-xyz', '{prompt}']
  app = await startServer(cfg)
  seed(app)
  await waitFor(() => has(app!, 'wake_skipped', 'b', 'retries_exhausted'), 10000)
  const before = evs(app)
  assert.equal(before.filter((e) => e[0] === 'wake_sent' && e[1] === 'b').length, 2)
  assert.equal(before.filter((e) => e[0] === 'wake_failed' && e[1] === 'b' && e[2] === 'spawn error').length, 2)
  await settle()
  assert.deepEqual(evs(app), before)
  const client = await connect(`${app.url}/mcp/ta`, 'x')
  assert.equal((await call(client, 'check_messages')).thread.length, 1)
  await client.close()
})
