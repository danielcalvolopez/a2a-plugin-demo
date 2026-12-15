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
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  // Slack is optional: a party whose webhook env var is unset just gets no notifications.
  const unset = (ref?: string) => ref?.startsWith('env:') && !env[ref.slice(4)]
  for (const p of Object.values(parsed.parties) as Array<{ notify?: { webhookUrl?: string; mention?: string } }>) {
    if (unset(p.notify?.webhookUrl)) delete p.notify
    if (unset(p.notify?.mention)) delete p.notify!.mention
  }
  const raw = resolveEnv(parsed, env) as Pick<Config, 'parties' | 'limits'>
  for (const [id, p] of Object.entries(raw.parties)) {
    if (p.role !== 'buyer' && p.role !== 'seller') throw new Error(`Party ${id} needs a role: "buyer" or "seller"`)
  }
  if (raw.parties.a.token === raw.parties.b.token) throw new Error('Party tokens must be distinct')
  const adminToken = requireEnv(env, 'ADMIN_TOKEN')
  if ([raw.parties.a.token, raw.parties.b.token].includes(adminToken)) {
    throw new Error('ADMIN_TOKEN must be distinct from the party tokens')
  }
  const slackVars = ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET', 'SLACK_SIGNING_SECRET'] as const
  const slackSet = slackVars.filter((v) => env[v])
  if (slackSet.length > 0 && slackSet.length < slackVars.length) {
    throw new Error(`Set all of ${slackVars.join(', ')} or none; missing ${slackVars.filter((v) => !env[v]).join(', ')}`)
  }
  return {
    ...(slackSet.length > 0 && {
      slack: { clientId: env.SLACK_CLIENT_ID!, clientSecret: env.SLACK_CLIENT_SECRET!, signingSecret: env.SLACK_SIGNING_SECRET! },
    }),
    ...(env.PUBLIC_URL && { publicUrl: env.PUBLIC_URL.replace(/\/+$/, '') }),
    parties: raw.parties,
    limits: raw.limits,
    port: Number(env.MARKET_PORT ?? 4317),
    adminToken,
    dbPath: path.resolve(dir, env.MARKET_DB ?? 'marketplace.db'),
  }
}
