import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { startServer } from '../src/server.ts'
import type { App } from '../src/types.ts'
import { call, connect, testConfig } from './helpers.ts'

let app: App
before(async () => {
  app = await startServer(testConfig())
})
after(() => app.close())

const withClients = async (fn: (a: Client, b: Client) => Promise<void>) => {
  app.store.clear()
  const a = await connect(`${app.url}/mcp/ta`, 'play-a')
  const b = await connect(`${app.url}/mcp/tb`, 'play-b')
  try {
    await fn(a, b)
  } finally {
    await a.close()
    await b.close()
  }
}

const status = async (path: string, init?: RequestInit) => (await fetch(app.url + path, init)).status
const post = (path: string, body: string) =>
  fetch(app.url + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body,
  })

test('two clients exchange over MCP; client name stamped', () =>
  withClients(async (a, b) => {
    const view = await call(a, 'check_messages')
    await call(a, 'send_message', { text: 'hello', last_seen_id: view.last_message_id })
    const seen = await call(b, 'check_messages')
    assert.equal(seen.your_turn, true)
    assert.equal(seen.thread[0].client_name, 'play-a')
  }))

test('unknown token → 404; /mcp/ → 404; /mcp/ta/x → 404', async () => {
  assert.equal((await post('/mcp/nope', '{}')).status, 404)
  assert.equal((await post('/mcp/', '{}')).status, 404)
  assert.equal((await post('/mcp/ta/x', '{}')).status, 404)
})

test('GET /.well-known/oauth-protected-resource → 404', async () => {
  assert.equal(await status('/.well-known/oauth-protected-resource'), 404)
})

test('GET /mcp/ta → 405', async () => {
  assert.equal(await status('/mcp/ta'), 405)
  assert.equal(await status('/mcp/ta', { method: 'DELETE' }), 405)
})

test('non-JSON body → 400, server still answers next request', () =>
  withClients(async (a) => {
    assert.equal((await post('/mcp/ta', 'not json')).status, 400)
    assert.equal((await call(a, 'check_messages')).your_turn, true)
  }))

test('RelayError becomes isError result with readable text', () =>
  withClients(async (a) => {
    const view = await call(a, 'check_messages')
    await call(a, 'send_message', { text: 'one', last_seen_id: view.last_message_id })
    await assert.rejects(
      call(a, 'send_message', { text: 'two', last_seen_id: 1 }),
      /not your turn/i,
    )
  }))

test('listTools returns exactly the three tools; instructions mention check_messages first', () =>
  withClients(async (a) => {
    const { tools } = await a.listTools()
    assert.deepEqual(tools.map((t) => t.name).sort(), ['check_messages', 'save_notes', 'send_message'])
    assert.match(a.getInstructions() ?? '', /check_messages/)
  }))

test('server listens on 127.0.0.1', () => {
  assert.equal(new URL(app.url).hostname, '127.0.0.1')
})
