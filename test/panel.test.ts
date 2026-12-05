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

const prompt = (p: string, text: unknown) =>
  fetch(`${app!.url}/api/adm/prompt/${p}`, { method: 'POST', body: JSON.stringify({ text }) })

test('prompt runs the party command and output shows the answer', async () => {
  app = await startServer(fakeConfig('reply', 'reply'))
  writeMcpJson(app)
  const res = await prompt('a', '  Summarise where things stand  ')
  assert.equal(res.status, 200)
  assert.ok(typeof ((await res.json()) as any).runId === 'number')
  await waitFor(() => !app!.waker.isRunning('a'))
  const state: any = await (await fetch(`${app.url}/api/adm/state`)).json()
  assert.match(state.parties.a.run.output, /SUMMARY:/)
  assert.ok(state.events.some((e: any) => e.type === 'prompt' && e.party === 'a' && e.detail === 'Summarise where things stand'))
})

test('prompt while busy → 409, no second run', async () => {
  app = await startServer(fakeConfig('reply', 'reply'))
  writeMcpJson(app)
  assert.equal((await prompt('b', 'FAKE:sleep:30000')).status, 200)
  await waitFor(() => app!.waker.isRunning('b'))
  const res = await prompt('b', 'again')
  assert.equal(res.status, 409)
  assert.deepEqual(await res.json(), { busy: true })
  assert.equal(app.store.events().filter((e) => e.type === 'prompt').length, 1)
})

test('prompt starting with "-" → 400; empty and bad body → 400', async () => {
  app = await startServer(fakeConfig('reply', 'reply'))
  const res = await prompt('a', ' --help')
  assert.equal(res.status, 400)
  assert.equal(await res.text(), 'prompt must not start with "-"')
  assert.equal((await prompt('a', '   ')).status, 400)
  assert.equal((await prompt('a', 5)).status, 400)
  assert.equal((await fetch(`${app.url}/api/adm/prompt/a`, { method: 'POST', body: 'nope' })).status, 400)
  assert.equal((await fetch(`${app.url}/api/adm/prompt/a`)).status, 405)
  assert.equal(app.waker.isRunning('a'), false)
})

test('"Start the conversation…" on empty thread → a sends, b gets woken', async () => {
  app = await startServer(fakeConfig('reply', 'reply'))
  writeMcpJson(app)
  assert.equal((await prompt('a', 'Start the conversation with the other party.')).status, 200)
  await waitFor(() => app!.store.messages().some((m) => m.sender === 'b'))
  assert.equal(app.store.messages()[0].sender, 'a')
  assert.ok(app.store.events().some((e) => e.type === 'wake_sent' && e.party === 'b'))
})
