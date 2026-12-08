// Local rehearsal: plays both parties over MCP against a running marketplace.
// Usage: pnpm play [--open-only]
import { existsSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

if (existsSync('.env')) process.loadEnvFile('.env')
const base = `http://127.0.0.1:${process.env.MARKET_PORT ?? 4317}/mcp/`

async function connect(token: string | undefined, name: string): Promise<Client> {
  if (!token) throw new Error('PARTY_A_TOKEN and PARTY_B_TOKEN must be set in .env')
  const client = new Client({ name, version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(base + token)))
  return client
}

async function call(client: Client, tool: string, args: Record<string, unknown> = {}): Promise<any> {
  const res: any = await client.callTool({ name: tool, arguments: args })
  const text = res.content[0].text
  if (res.isError) throw new Error(`${tool}: ${text}`)
  return JSON.parse(text)
}

const terms = (price: number, warranty: number, date: string) => ({ price_per_unit: price, units: 30, warranty_months: warranty, delivery_date: date })

const a = await connect(process.env.PARTY_A_TOKEN, 'play-buyer')
const b = await connect(process.env.PARTY_B_TOKEN, 'play-seller')

const { negotiation } = await call(a, 'open_negotiation', { terms: terms(380, 12, '2026-12-29'), note: '30 laptops, 12-month warranty.' })
console.log(`1 propose  a→b  ${negotiation}`)
if (process.argv.includes('--open-only')) process.exit(0)

const step = async (from: Client, label: string, move: number, type: string, t?: object, note?: string) => {
  const { moves } = await call(from, 'inbox')
  const incoming = moves.find((m: { negotiation: string }) => m.negotiation === negotiation)
  const r = await call(from, 'send_move', { negotiation, move, type, ...(t && { terms: t }), ...(note && { note }) })
  if (incoming) await call(from, 'ack', { negotiation, move: incoming.move })
  console.log(`${move} ${type.padEnd(8)} ${label}  status ${r.status}`)
}

await step(b, 'b→a', 2, 'counter', terms(495, 6, '2026-12-22'), 'List is £520; £495 with 6 months.')
await step(a, 'a→b', 3, 'counter', terms(460, 12, '2026-12-29'), 'Need 12 months.')
await step(b, 'b→a', 4, 'accept', terms(460, 12, '2026-12-29'))
const { moves } = await call(a, 'inbox')
for (const m of moves) await call(a, 'ack', { negotiation: m.negotiation, move: m.move })
await a.close()
await b.close()
