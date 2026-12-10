import { existsSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

if (existsSync('.env')) process.loadEnvFile('.env')
const base = `http://127.0.0.1:${process.env.MARKET_PORT ?? 4317}/mcp/`

export async function connect(token: string | undefined, name: string): Promise<Client> {
  if (!token) throw new Error('PARTY_A_TOKEN and PARTY_B_TOKEN must be set in .env')
  const client = new Client({ name, version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(base + token)))
  return client
}

export async function call(client: Client, tool: string, args: Record<string, unknown> = {}): Promise<any> {
  const res: any = await client.callTool({ name: tool, arguments: args })
  const text = res.content[0].text
  if (res.isError) throw new Error(`${tool}: ${text}`)
  return JSON.parse(text)
}
