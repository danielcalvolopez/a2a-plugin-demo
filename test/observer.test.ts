import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startServer } from '../src/server.ts'
import type { App } from '../src/types.ts'
import { call, connect, testConfig } from './helpers.ts'

const OBS = 'observer-secret-token'
let app: App
before(async () => {
  const config = testConfig({ adminToken: 'admin-secret-token', observerToken: OBS })
  config.parties.a.token = 'party-a-secret-token'
  config.parties.b.token = 'party-b-secret-token'
  app = await startServer(config)
})
after(() => app.close())

const status = async (path: string, init?: RequestInit) => (await fetch(app.url + path, init)).status

test('get_state returns thread and turn, and no tokens, briefs or notes', async () => {
  app.store.clear()
  const a = await connect(`${app.url}/mcp/party-a-secret-token`, 'play-a')
  const view = await call(a, 'check_messages')
  await call(a, 'send_message', { text: 'hello', last_seen_id: view.last_message_id })
  await call(a, 'save_notes', { text: 'private-note-xyz' })
  await a.close()

  const obs = await connect(`${app.url}/observe/${OBS}`, 'observer')
  const { tools } = await obs.listTools()
  assert.deepEqual(tools.map((t) => t.name), ['get_state'])
  assert.match(obs.getInstructions() ?? '', /read-only/i)
  const state = await call(obs, 'get_state')
  await obs.close()

  assert.deepEqual(
    state.thread.map((m: { from: string; text: string; done: boolean }) => [m.from, m.text, m.done]),
    [['a', 'hello', false]],
  )
  assert.equal(state.turn, 'b')
  assert.equal(state.closed, false)
  assert.equal(state.paused, false)
  assert.deepEqual(state.running, [])
  assert.deepEqual(state.parties.a, { label: 'Party A', vendor: 'Test' })
  const json = JSON.stringify(state)
  for (const secret of ['secret-token', 'private-note-xyz', 'brief for', 'notes', 'brief']) {
    assert.ok(!json.includes(secret), `get_state leaks ${secret}`)
  }
})

test('calling get_state records no event', async () => {
  const before = app.store.events().length
  const obs = await connect(`${app.url}/observe/${OBS}`, 'observer')
  await call(obs, 'get_state')
  await obs.close()
  assert.equal(app.store.events().length, before)
  assert.ok(![...app.relay.clientNames.values()].includes('observer'))
})

test('wrong observer token → 404; GET/DELETE → 405', async () => {
  const post = { method: 'POST', body: '{}' }
  assert.equal(await status('/observe/nope', post), 404)
  assert.equal(await status('/observe/', post), 404)
  assert.equal(await status(`/observe/${OBS}/x`, post), 404)
  assert.equal(await status('/observe/admin-secret-token', post), 404)
  assert.equal(await status(`/observe/${OBS}`), 405)
  assert.equal(await status(`/observe/${OBS}`, { method: 'DELETE' }), 405)
})

test('no OBSERVER_TOKEN configured → route disabled', async () => {
  const plain = await startServer(testConfig())
  try {
    for (const token of ['', 'undefined']) {
      assert.equal((await fetch(`${plain.url}/observe/${token}`, { method: 'POST', body: '{}' })).status, 404)
    }
  } finally {
    await plain.close()
  }
})
