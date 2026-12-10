// Local rehearsal: plays both parties over MCP against a running marketplace.
// Usage: pnpm play [--open-only]
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { call, connect } from './mcpClient.ts'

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
