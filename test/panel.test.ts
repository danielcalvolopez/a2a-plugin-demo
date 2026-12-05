import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, test } from 'node:test'
import { startServer } from '../src/server.ts'
import type { App } from '../src/types.ts'
import { fakeConfig, testConfig, waitFor, writeMcpJson } from './helpers.ts'

let app: App | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})

const post = (path: string) => fetch(`${app!.url}${path}`, { method: 'POST' })

test('panel and api 404 on wrong admin token', async () => {
  app = await startServer(testConfig())
  for (const path of ['/panel/nope', '/api/nope/state', '/api/adm/nothing', '/panel/adm/extra']) {
    assert.equal((await fetch(`${app.url}${path}`)).status, 404, path)
  }
  assert.equal((await post('/api/nope/pause')).status, 404)
  assert.equal((await post('/api/adm/kill/c')).status, 404)
  assert.equal((await fetch(`${app.url}/api/adm/pause`)).status, 405)
  assert.equal((await post('/api/adm/state')).status, 405)
  const panel = await fetch(`${app.url}/panel/adm`)
  assert.equal(panel.status, 200)
  assert.match(panel.headers.get('content-type')!, /^text\/html; charset=utf-8/)
  assert.match(await panel.text(), /<h1>/)
})

test('state shape: briefs, notes, running, run.output', async () => {
  app = await startServer(fakeConfig('reply', 'reply'))
  writeMcpJson(app)
  app.store.setNotes('a', 'my notes')
  assert.ok('runId' in app.waker.runParty('a', 'hello', 'prompt'))
  await waitFor(() => !app!.waker.isRunning('a'))

  const res = await fetch(`${app.url}/api/adm/state`)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const state: any = await res.json()
  assert.equal(state.paused, false)
  assert.equal(state.closed, false)
  assert.equal(state.parties.a.label, 'Party A')
  assert.equal(state.parties.a.vendor, 'Test')
  assert.equal(state.parties.a.brief, 'brief for A')
  assert.equal(state.parties.a.notes, 'my notes')
  assert.equal(state.parties.a.running, false)
  assert.match(state.parties.a.run.output, /ENV_KEYS=/)
  assert.equal(state.parties.b.run, null)
  assert.ok(Array.isArray(state.messages))
  assert.doesNotMatch(JSON.stringify(state), /"token"/)
})

test('pause/resume/reset/kill endpoints act on waker', async () => {
  app = await startServer(fakeConfig('reply', 'reply'))
  writeMcpJson(app)
  const state = async (): Promise<any> => (await fetch(`${app!.url}/api/adm/state`)).json()

  assert.deepEqual(await (await post('/api/adm/pause')).json(), { ok: true })
  let s = await state()
  assert.equal(s.paused, true)
  assert.ok(s.events.some((e: any) => e.type === 'paused'))
  await post('/api/adm/resume')
  s = await state()
  assert.equal(s.paused, false)
  assert.ok(s.events.some((e: any) => e.type === 'resumed'))

  assert.deepEqual(await (await post('/api/adm/kill/a')).json(), { ok: true })

  app.waker.runParty('b', 'FAKE:sleep:30000', 'prompt')
  await waitFor(() => app!.waker.isRunning('b'))
  assert.equal((await state()).parties.b.running, true)
  assert.deepEqual(await (await post('/api/adm/kill/b')).json(), { ok: true })
  await waitFor(() => !app!.waker.isRunning('b'))

  assert.deepEqual(await (await post('/api/adm/reset')).json(), { ok: true })
  s = await state()
  assert.deepEqual(s.events.map((e: any) => e.type), ['reset'])
  assert.equal(s.parties.b.run, null)
})

test('panel.html never uses innerHTML/outerHTML/insertAdjacentHTML', () => {
  assert.doesNotMatch(readFileSync('public/panel.html', 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/)
})

test('hostile text is returned verbatim and panel.html builds DOM safely', async () => {
  app = await startServer(testConfig())
  const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>'
  app.store.setNotes('a', evil)
  const view = app.relay.checkMessages('a')
  app.relay.clientNames.set('a', 'x<b>')
  app.relay.sendMessage('a', { text: evil, last_seen_id: view.last_message_id })
  const state: any = await (await fetch(`${app.url}/api/adm/state`)).json()
  assert.equal(state.parties.a.notes, evil)
  assert.equal(state.messages[0].text, evil)
  assert.equal(state.messages[0].client_name, 'x<b>')
  assert.doesNotMatch(readFileSync('public/panel.html', 'utf8'), /setAttribute\(\s*['"](href|style|on)/i)
})

test('panel.html keeps the [hidden] attribute effective and Kill run hidden when idle', () => {
  const html = readFileSync('public/panel.html', 'utf8')
  assert.match(html, /\[hidden\]\s*\{\s*display:\s*none\s*!important/)
  assert.match(html, /col\.kill\.hidden = !p\.run \|\| !p\.running\n\s*if \(!p\.run\) return/)
})
