import fs from 'node:fs'
import path from 'node:path'
import type { Config } from './types.ts'

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]
  if (!value) throw new Error(`Missing required environment variable ${name}`)
  return value
}

// Replaces every "env:NAME" string, at any depth, with env[NAME].
function resolveEnv(value: unknown, env: NodeJS.ProcessEnv): unknown {
  if (typeof value === 'string') return value.startsWith('env:') ? requireEnv(env, value.slice(4)) : value
  if (Array.isArray(value)) return value.map((v) => resolveEnv(v, env))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveEnv(v, env)]))
  }
  return value
}

export function loadConfig(file: string, env: NodeJS.ProcessEnv): Config {
  const dir = path.dirname(path.resolve(file))
  const raw = resolveEnv(JSON.parse(fs.readFileSync(file, 'utf8')), env) as Pick<Config, 'parties' | 'limits'>
  if (raw.parties.a.token === raw.parties.b.token) throw new Error('Party tokens must be distinct')
  const adminToken = requireEnv(env, 'ADMIN_TOKEN')
  if ([raw.parties.a.token, raw.parties.b.token].includes(adminToken)) {
    throw new Error('ADMIN_TOKEN must be distinct from the party tokens')
  }
  return {
    parties: raw.parties,
    limits: raw.limits,
    port: Number(env.MARKET_PORT ?? 4317),
    adminToken,
    dbPath: path.resolve(dir, env.MARKET_DB ?? 'marketplace.db'),
  }
}
