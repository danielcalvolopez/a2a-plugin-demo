import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Parties } from '../src/parties.ts'
import { Store } from '../src/store.ts'
import { testConfig } from './helpers.ts'

const URL1 = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire'

test('registered wake wins over config', () => {
  const store = new Store(':memory:')
  const parties = new Parties(testConfig(), store)
  assert.deepEqual(parties.wake('a'), { kind: 'none' })
  assert.equal(parties.wakeSource('a'), 'none')
  store.saveWake('a', URL1, 'tok')
  assert.deepEqual(parties.wake('a'), { kind: 'claude-task', url: URL1, token: 'tok' })
  assert.equal(parties.wakeSource('a'), 'registered')
})

test('a config wake is reported as config', () => {
  const c = testConfig()
  c.parties.b.wake = { kind: 'github-dispatch', repo: 'me/repo', token: 'x' }
  assert.equal(new Parties(c, new Store(':memory:')).wakeSource('b'), 'config')
})

test('registered Slack wins and mentions the approver', () => {
  const store = new Store(':memory:')
  const c = testConfig()
  c.parties.b.notify = { kind: 'slack', webhookUrl: 'https://hooks.slack.test/config', mention: 'U0' }
  const parties = new Parties(c, store)
  assert.deepEqual(parties.slack('b'), { webhookUrl: 'https://hooks.slack.test/config', mention: 'U0' })
  assert.equal(parties.slackSettings('b'), undefined)
  store.saveSlack('b', { webhookUrl: 'https://hooks.slack.test/B', channel: '#deals', teamId: 'T1', approver: 'U9' })
  assert.deepEqual(parties.slack('b'), { webhookUrl: 'https://hooks.slack.test/B', mention: 'U9' })
  assert.deepEqual(parties.slackSettings('b'), { webhookUrl: 'https://hooks.slack.test/B', channel: '#deals', teamId: 'T1', approver: 'U9' })
})

test('role and folder come from config', () => {
  const parties = new Parties(testConfig(), new Store(':memory:'))
  assert.equal(parties.role('a'), 'buyer')
  assert.equal(parties.folder('a'), 'Negotiations (Buyer)')
  assert.equal(parties.folder('b'), 'Negotiations (Seller)')
})

test('saving Slack keeps the wake and vice versa', () => {
  const store = new Store(':memory:')
  store.saveWake('a', URL1, 'tok')
  store.saveSlack('a', { webhookUrl: 'https://hooks.slack.test/A', channel: '#a', teamId: 'T1', approver: 'U1' })
  const s = store.partySettings('a')!
  assert.equal(s.wake?.token, 'tok')
  assert.equal(s.slack?.approver, 'U1')
  assert.equal(store.partySettings('b'), undefined)
})

test('settings persist across Store instances', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'mkt-')), 'm.db')
  const s1 = new Store(file)
  s1.saveWake('a', URL1, 'tok')
  s1.close()
  assert.equal(new Store(file).partySettings('a')?.wake?.token, 'tok')
})

test('clear removes party settings', () => {
  const store = new Store(':memory:')
  store.saveWake('a', URL1, 'tok')
  store.clear()
  assert.equal(store.partySettings('a'), undefined)
})
