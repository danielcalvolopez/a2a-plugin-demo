import fs from 'node:fs'
import path from 'node:path'
import type { Config, Limits, PartyConfig, PartyId } from './types.ts'

type RawParty = Omit<PartyConfig, 'tokenVar'>

interface RawConfig {
  parties: Record<PartyId, RawParty>
  limits: Limits
}

const PARTY_IDS: PartyId[] = ['a', 'b']

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]
  if (!value) throw new Error(`Missing required environment variable ${name}`)
  return value
}

function loadParty(id: PartyId, raw: RawParty, dir: string, env: NodeJS.ProcessEnv): PartyConfig {
  if (!raw.token.startsWith('env:')) {
    throw new Error(`Party ${id}: token must use the env:NAME form`)
  }
  if (!raw.command.some((arg) => arg.includes('{prompt}'))) {
    throw new Error(`Party ${id}: command must contain {prompt}`)
  }
  const tokenVar = raw.token.slice('env:'.length)
  return {
    ...raw,
    token: requireEnv(env, tokenVar),
    tokenVar,
    cwd: path.resolve(dir, raw.cwd),
    ...(raw.home && { home: path.resolve(dir, raw.home) }),
  }
}

export function loadConfig(file: string, env: NodeJS.ProcessEnv): Config {
  const dir = path.dirname(path.resolve(file))
  const raw: RawConfig = JSON.parse(fs.readFileSync(file, 'utf8'))
  const [a, b] = PARTY_IDS.map((id) => loadParty(id, raw.parties[id], dir, env))
  if (a.token === b.token) throw new Error('Party tokens must be distinct')
  const adminToken = requireEnv(env, 'ADMIN_TOKEN')
  const observerToken = env.OBSERVER_TOKEN || undefined
  if (observerToken && [a.token, b.token, adminToken].includes(observerToken)) {
    throw new Error('OBSERVER_TOKEN must be distinct from ADMIN_TOKEN and the party tokens')
  }
  return {
    parties: { a, b },
    limits: raw.limits,
    port: Number(env.RELAY_PORT ?? 4317),
    adminToken,
    ...(observerToken && { observerToken }),
    dbPath: path.resolve(dir, env.RELAY_DB ?? path.basename(file).replace(/(\.config)?\.json$/, '.db')),
  }
}
