import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { loadConfig } from '../src/config.ts'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-config-'))
const file = path.join(dir, 'relay.config.json')

const party = (n: string, command: string[]) => ({
  label: `Party ${n}`,
  vendor: 'Test',
  token: `env:PARTY_${n}_TOKEN`,
  env: [],
  brief: 'brief',
  cwd: `agents/${n.toLowerCase()}`,
  command,
})

const write = (command: string[]) =>
  fs.writeFileSync(
    file,
    JSON.stringify({
      parties: { a: party('A', command), b: party('B', command) },
      limits: { maxMessages: 8, maxMessageChars: 2000, wakeTimeoutSeconds: 120, maxWakeRetries: 2 },
    }),
  )

write(['agent', '-p', '{prompt}'])

test('resolves env: tokens, tokenVar, absolute cwd, defaults', () => {
  const c = loadConfig(file, { PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm' })
  assert.equal(c.parties.a.token, 'ta')
  assert.equal(c.parties.a.tokenVar, 'PARTY_A_TOKEN')
  assert.equal(c.parties.b.cwd, path.join(dir, 'agents/b'))
  assert.equal(c.port, 4317)
  assert.equal(c.dbPath, path.join(dir, 'relay.db'))
  assert.equal(c.limits.maxMessages, 8)
})

test('resolves an optional home against the config folder', () => {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  raw.parties.b.home = 'agents/b/home'
  const homeFile = path.join(dir, 'home.config.json')
  fs.writeFileSync(homeFile, JSON.stringify(raw))
  const c = loadConfig(homeFile, { PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm' })
  assert.equal(c.parties.b.home, path.join(dir, 'agents/b/home'))
  assert.equal(c.parties.a.home, undefined)
})

test('throws on missing token env var', () =>
  assert.throws(() => loadConfig(file, { PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm' }), /PARTY_A_TOKEN/))

test('throws on missing ADMIN_TOKEN', () =>
  assert.throws(() => loadConfig(file, { PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb' }), /ADMIN_TOKEN/))

test('throws when both parties share a token', () =>
  assert.throws(() => loadConfig(file, { PARTY_A_TOKEN: 'x', PARTY_B_TOKEN: 'x', ADMIN_TOKEN: 'adm' }), /distinct/))

test('OBSERVER_TOKEN is optional and must be distinct', () => {
  const env = { PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm' }
  assert.equal(loadConfig(file, env).observerToken, undefined)
  assert.equal(loadConfig(file, { ...env, OBSERVER_TOKEN: 'obs' }).observerToken, 'obs')
  for (const clash of ['ta', 'tb', 'adm']) {
    assert.throws(() => loadConfig(file, { ...env, OBSERVER_TOKEN: clash }), /OBSERVER_TOKEN must be distinct/)
  }
})

test('throws when a command has no {prompt}', () => {
  write(['agent', '-p', 'hello'])
  assert.throws(() => loadConfig(file, { PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm' }), /\{prompt\}/)
})

test('db defaults to a name derived from the config file', () => {
  const env = { PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm' }
  write(['agent', '-p', '{prompt}'])
  const fake = path.join(dir, 'relay.fake.config.json')
  fs.copyFileSync(file, fake)
  assert.equal(loadConfig(fake, env).dbPath, path.join(dir, 'relay.fake.db'))
  assert.equal(loadConfig(file, { ...env, RELAY_DB: 'x.db' }).dbPath, path.join(dir, 'x.db'))
})

test('shipped configs point at agent folders that hold an MCP template', () => {
  const env = { PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm' }
  const root = path.resolve(import.meta.dirname, '..')
  for (const name of ['relay.config.json', 'relay.fake.config.json']) {
    const config = loadConfig(path.join(root, name), env)
    for (const [id, p] of Object.entries(config.parties)) {
      const hasTemplate = ['mcp.template.json', '.agents/mcp_config.template.json'].some((t) => fs.existsSync(path.join(p.cwd, t)))
      assert.ok(hasTemplate, `${name} party ${id}: no MCP template in ${p.cwd}`)
    }
  }
})
