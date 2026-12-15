// Simulated seller for the one-way demo: plays party B over MCP and answers the buyer on its own.
// Usage: pnpm seller   (SELLER_DELAY_SECONDS, default 20: time to close the buyer's chat on camera)
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { call, connect } from './mcpClient.ts'
import { sellerReply, toApprove } from './sellerStrategy.ts'
import type { PendingMove } from '../src/types.ts'

const delayMs = Number(process.env.SELLER_DELAY_SECONDS ?? 20) * 1000
const { maxMoves } = JSON.parse(readFileSync(process.env.MARKET_CONFIG ?? 'marketplace.config.json', 'utf8')).limits
const seller = await connect(process.env.PARTY_B_TOKEN, 'simulated-seller')
console.log(`Simulated seller ready; replies ${delayMs / 1000}s after each move.`)

for (;;) {
  try {
    const { moves, negotiations } = (await call(seller, 'inbox')) as { moves: PendingMove[]; negotiations: Parameters<typeof toApprove>[0] }
    for (const m of moves) {
      const reply = sellerReply(m, maxMoves)
      if (reply) {
        await sleep(delayMs)
        // A refused move would be refused again, so log it and ack rather than retry.
        await call(seller, 'send_move', { negotiation: m.negotiation, move: m.move + 1, ...reply })
          .then((r) => console.log(`${m.negotiation} ${m.move + 1} ${reply.type} ${reply.terms?.price_per_unit ?? ''} → ${r.status}`))
          .catch((err) => console.error(err.message))
      }
      await call(seller, 'ack', { negotiation: m.negotiation, move: m.move })
    }
    // Stands in for the seller's human: approves each agreed deal after the same delay.
    for (const id of toApprove(negotiations, 'b')) {
      await sleep(delayMs)
      await call(seller, 'decide_deal', { negotiation: id, decision: 'approve' })
        .then((r) => console.log(`${id} approved → ${r.status}`))
        .catch((err) => console.error(err.message))
    }
  } catch (err) {
    console.error('Poll failed:', err instanceof Error ? err.message : err)
  }
  await sleep(3000)
}
