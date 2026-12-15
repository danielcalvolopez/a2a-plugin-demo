import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Config, Limits } from '../src/types.ts'

type Overrides = Partial<Omit<Config, 'limits'>> & { limits?: Partial<Limits> }

export const DEFAULT_LIMITS: Limits = {
  maxMoves: 8,
  noteMaxChars: 1000,
  leaseSeconds: 600,
  wakeTimeoutSeconds: 600,
  maxWakeAttempts: 3,
  maxWakesPerHour: 20,
}

export function testConfig(overrides: Overrides = {}): Config {
  return {
    parties: {
      a: { label: 'Buyer', vendor: 'Claude', role: 'buyer', token: 'ta', wake: { kind: 'none' } },
      b: { label: 'Seller', vendor: 'Codex', role: 'seller', token: 'tb', wake: { kind: 'none' } },
    },
    port: 0,
    adminToken: 'adm',
    dbPath: ':memory:',
    ...overrides,
    limits: { ...DEFAULT_LIMITS, ...overrides.limits },
  }
}

export async function connect(url: string, name: string, headers?: Record<string, string>): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }))
  return client
}

export async function call(client: Client, tool: string, args: Record<string, unknown> = {}): Promise<any> {
  const res: any = await client.callTool({ name: tool, arguments: args })
  const text = res.content[0].text
  if (res.isError) throw new Error(text)
  return JSON.parse(text)
}

export async function waitFor(fn: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error('waitFor timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}
