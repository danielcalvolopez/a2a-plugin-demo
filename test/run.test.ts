import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { startServer } from '../src/server.ts'
import { agentEnv } from '../src/waker.ts'
import type { App } from '../src/types.ts'
import { call, connect, fakeConfig, testConfig, waitFor, writeMcpJson } from './helpers.ts'

let app: App | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})

const start = async (modeA: string, modeB = 'silent', limits = {}) => {
  process.env.FAKE_VENDOR_KEY = 'k'
  app = await startServer(fakeConfig(modeA, modeB, limits))
  writeMcpJson(app)
  return app
}
const finished = (a: App, p: 'a' | 'b' = 'a') => waitFor(() => a.store.latestRun(p)?.finished_at != null, 10000)

test('agentEnv: own token, PATH, HOME, listed vars only', () => {
  const cfg = fakeConfig('silent', 'silent')
  cfg.parties.a.env.push('ADMIN_TOKEN', 'OBSERVER_TOKEN', 'PARTY_B_TOKEN', 'VENDOR_AUTH_TOKEN')
  const e = agentEnv(cfg, 'a', { PATH: 'p', HOME: 'h', PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm', OBSERVER_TOKEN: 'obs', VENDOR_AUTH_TOKEN: 'v', FAKE_VENDOR_KEY: 'k', OTHER: 'x' })
  assert.deepEqual(Object.keys(e).sort(), ['FAKE_VENDOR_KEY', 'HOME', 'PARTY_A_TOKEN', 'PATH', 'VENDOR_AUTH_TOKEN'])
  assert.equal(e.PARTY_A_TOKEN, 'ta')
  assert.equal(e.VENDOR_AUTH_TOKEN, 'v')
})

test('agentEnv: party home replaces HOME', () => {
  const cfg = fakeConfig('silent', 'silent')
  cfg.parties.b.home = '/private/home'
  assert.equal(agentEnv(cfg, 'b', { PATH: 'p', HOME: 'h' }).HOME, '/private/home')
  assert.equal(agentEnv(cfg, 'a', { PATH: 'p', HOME: 'h' }).HOME, 'h')
})

test('fake agent process sees only its env', async () => {
  const a = await start('silent')
  process.env.ADMIN_TOKEN = 'leak'
  a.waker.runParty('a', 'Start please', 'prompt')
  await finished(a)
  delete process.env.ADMIN_TOKEN
  const run = a.store.latestRun('a')!
  assert.equal(run.exit_code, 0)
  assert.ok(run.output.includes('ENV_KEYS=FAKE_VENDOR_KEY,HOME,PARTY_A_TOKEN,PATH'), run.output)
})

test('output streams into runs.output while running', async () => {
  const a = await start('hang-once')
  a.waker.runParty('a', 'Start', 'prompt')
  await waitFor(() => a.store.latestRun('a')!.output.includes('ENV_KEYS'))
  assert.ok(a.waker.isRunning('a'))
  assert.equal(a.store.latestRun('a')!.finished_at, null)
})

test('second run for a busy party returns { busy: true }', async () => {
  const a = await start('silent')
  const first = a.waker.runParty('a', 'FAKE:sleep:1500', 'prompt')
  assert.ok('runId' in first)
  assert.deepEqual(a.waker.runParty('a', 'Start', 'prompt'), { busy: true })
  assert.equal(a.store.latestRun('a')!.id, (first as { runId: number }).runId)
})

test('timeout kills run and its child process group', async () => {
  const a = await start('hang-once', 'silent', { wakeTimeoutSeconds: 1 })
  const ended: unknown[][] = []
  a.waker.onRunEnd = (...args) => ended.push(args)
  a.waker.runParty('a', 'Start', 'wake')
  await finished(a)
  const run = a.store.latestRun('a')!
  assert.equal(run.exit_code, null)
  const pid = Number(/CHILD_PID=(\d+)/.exec(run.output)?.[1])
  assert.ok(pid > 0, run.output)
  await waitFor(() => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  })
  assert.deepEqual(ended, [['a', 'wake', false, false]])
  assert.deepEqual(a.store.events().filter((e) => e.type !== 'checked_in').map((e) => [e.type, e.detail]), [['wake_failed', 'timeout']])
})

test('kill(p) kills the run; exit_code null', async () => {
  const a = await start('silent')
  assert.equal(a.waker.kill('a'), false)
  a.waker.runParty('a', 'FAKE:sleep:30000', 'wake')
  assert.equal(a.waker.kill('a'), true)
  await finished(a)
  assert.equal(a.store.latestRun('a')!.exit_code, null)
  assert.equal(a.waker.isRunning('a'), false)
  assert.deepEqual(a.store.events().filter((e) => e.type !== 'checked_in').map((e) => [e.type, e.detail]), [['wake_failed', 'killed']])
})

test('missing command records failure, relay keeps serving', async () => {
  const cfg = testConfig()
  cfg.parties.a.command = ['no-such-cmd-xyz', '{prompt}']
  app = await startServer(cfg)
  const ended: unknown[][] = []
  app.waker.onRunEnd = (...args) => ended.push(args)
  app.waker.runParty('a', 'Start', 'wake')
  await finished(app)
  assert.equal(app.store.latestRun('a')!.exit_code, null)
  assert.deepEqual(ended, [['a', 'wake', false, false]])
  assert.deepEqual(app.store.events().map((e) => [e.type, e.detail]), [['wake_failed', 'spawn error']])
  const client = await connect(`${app.url}/mcp/ta`, 'x')
  assert.equal((await call(client, 'check_messages')).your_turn, true)
  await client.close()
})
