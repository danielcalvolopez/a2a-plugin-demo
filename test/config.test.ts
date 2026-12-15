import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { loadConfig } from '../src/config.ts'

const write = (raw: unknown) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-cfg-')), 'marketplace.config.json')
  fs.writeFileSync(file, JSON.stringify(raw))
  return file
}

const limits = { maxMoves: 8, noteMaxChars: 1000, leaseSeconds: 600, wakeTimeoutSeconds: 600, maxWakeAttempts: 3, maxWakesPerHour: 20 }
const raw = (wakeA: unknown = { kind: 'claude-task', url: 'env:A_WAKE_URL', token: 'env:A_WAKE_TOKEN' }) => ({
  parties: {
    a: { label: 'Buyer', vendor: 'Claude', role: 'buyer', token: 'env:PARTY_A_TOKEN', wake: wakeA },
    b: { label: 'Seller', vendor: 'Codex', role: 'seller', token: 'env:PARTY_B_TOKEN', wake: { kind: 'none' } },
  },
  limits,
})
const env = { PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm', A_WAKE_URL: 'https://x/fire', A_WAKE_TOKEN: 'sk-x' }

test('resolves env: references', () => {
  const c = loadConfig(write(raw()), env)
  assert.equal(c.parties.a.token, 'ta')
  assert.deepEqual(c.parties.a.wake, { kind: 'claude-task', url: 'https://x/fire', token: 'sk-x' })
  assert.equal(c.adminToken, 'adm')
  assert.equal(c.port, 4317)
  assert.deepEqual(c.limits, limits)
  assert.equal(path.basename(c.dbPath), 'marketplace.db')
})

test('missing env var throws', () => {
  const { A_WAKE_TOKEN, ...rest } = env
  assert.throws(() => loadConfig(write(raw()), rest), /Missing required environment variable A_WAKE_TOKEN/)
})

test('party tokens must differ', () => {
  assert.throws(() => loadConfig(write(raw()), { ...env, PARTY_B_TOKEN: 'ta' }), /distinct/)
})

test('wake kind none needs no env', () => {
  const c = loadConfig(write(raw({ kind: 'none' })), { PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm' })
  assert.deepEqual(c.parties.a.wake, { kind: 'none' })
})

test('a Slack notify whose webhook env var is unset is dropped, not an error', () => {
  const withNotify = raw()
  Object.assign(withNotify.parties.a, { notify: { kind: 'slack', webhookUrl: 'env:A_SLACK_WEBHOOK' } })
  assert.equal(loadConfig(write(withNotify), env).parties.a.notify, undefined)
  assert.deepEqual(loadConfig(write(withNotify), { ...env, A_SLACK_WEBHOOK: 'https://hooks/x' }).parties.a.notify, { kind: 'slack', webhookUrl: 'https://hooks/x' })
})

test('a Slack mention whose env var is unset is dropped, keeping the webhook', () => {
  const withNotify = raw()
  Object.assign(withNotify.parties.a, { notify: { kind: 'slack', webhookUrl: 'env:A_SLACK_WEBHOOK', mention: 'env:A_SLACK_MEMBER_ID' } })
  const e = { ...env, A_SLACK_WEBHOOK: 'https://hooks/x' }
  assert.deepEqual(loadConfig(write(withNotify), e).parties.a.notify, { kind: 'slack', webhookUrl: 'https://hooks/x' })
  assert.equal(loadConfig(write(withNotify), { ...e, A_SLACK_MEMBER_ID: 'U1' }).parties.a.notify?.mention, 'U1')
})

test('a party without a role is an error', () => {
  const r = raw()
  delete (r.parties.b as { role?: string }).role
  assert.throws(() => loadConfig(write(r), env), /role/)
})

test('roles are read from config', () => {
  const c = loadConfig(write(raw()), env)
  assert.equal(c.parties.a.role, 'buyer')
  assert.equal(c.parties.b.role, 'seller')
})

test('Slack app settings: all three or none', () => {
  const slackEnv = { SLACK_CLIENT_ID: 'cid', SLACK_CLIENT_SECRET: 'csec', SLACK_SIGNING_SECRET: 'sec' }
  assert.equal(loadConfig(write(raw()), env).slack, undefined)
  assert.deepEqual(loadConfig(write(raw()), { ...env, ...slackEnv }).slack, { clientId: 'cid', clientSecret: 'csec', signingSecret: 'sec' })
  const { SLACK_CLIENT_SECRET, ...partial } = slackEnv
  assert.throws(() => loadConfig(write(raw()), { ...env, ...partial }), /SLACK_CLIENT_SECRET/)
})

test('PUBLIC_URL is read without a trailing slash', () => {
  assert.equal(loadConfig(write(raw()), env).publicUrl, undefined)
  assert.equal(loadConfig(write(raw()), { ...env, PUBLIC_URL: 'https://market.test/' }).publicUrl, 'https://market.test')
})
