import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { App, Config, Limits } from '../src/types.ts'

type Overrides = Partial<Omit<Config, 'limits'>> & { limits?: Partial<Limits> }

export function testConfig(overrides: Overrides = {}): Config {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-test-'))
  const party = (n: 'A' | 'B') => ({
    label: `Party ${n}`,
    vendor: 'Test',
    token: `t${n.toLowerCase()}`,
    tokenVar: `PARTY_${n}_TOKEN`,
    env: [],
    brief: `brief for ${n}`,
    cwd: tmp,
    command: ['agent', '{prompt}'],
  })
  return {
    parties: { a: party('A'), b: party('B') },
    port: 0,
    adminToken: 'adm',
    dbPath: ':memory:',
    ...overrides,
    limits: { maxMessages: 8, maxMessageChars: 2000, wakeTimeoutSeconds: 120, maxWakeRetries: 2, ...overrides.limits },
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

const FAKE_AGENT = path.resolve(import.meta.dirname, '../scripts/fake-agent.ts')

export function fakeConfig(modeA: string, modeB: string, limits: Partial<Limits> = {}): Config {
  const config = testConfig({ limits })
  for (const [id, mode] of [['a', modeA], ['b', modeB]] as const) {
    const p = config.parties[id]
    p.cwd = fs.mkdtempSync(path.join(os.tmpdir(), `relay-agent-${id}-`))
    p.env = ['FAKE_VENDOR_KEY']
    p.command = [process.execPath, FAKE_AGENT, mode, '{prompt}']
  }
  return config
}

export function writeMcpJson(app: App): void {
  for (const p of Object.values(app.waker.config.parties)) {
    const mcp = { mcpServers: { relay: { type: 'http', url: `${app.url}/mcp/${p.token}` } } }
    fs.writeFileSync(path.join(p.cwd, 'mcp.json'), JSON.stringify(mcp))
  }
}
