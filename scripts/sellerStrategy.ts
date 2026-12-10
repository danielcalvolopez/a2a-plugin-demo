import type { PendingMove, Terms } from '../src/types.ts'

// Price-only seller: concedes along ASKS, never below FLOOR, mirrors the buyer's other terms.
const ASKS = [495, 475]
const FLOOR = 460

export interface SellerReply {
  type: 'counter' | 'accept' | 'reject'
  terms?: Terms
  note: string
}

export function sellerReply(m: PendingMove, maxMoves: number): SellerReply | null {
  if (!m.terms || m.type === 'accept' || m.type === 'reject') return null
  const ask = ASKS[m.move >> 1] ?? FLOOR
  if (m.terms.price_per_unit >= ask) return { type: 'accept', terms: m.terms, note: `Deal at £${m.terms.price_per_unit} per unit.` }
  if (m.move + 1 >= maxMoves) return { type: 'reject', note: `We can't go below £${FLOOR} per unit.` }
  const note = ask === FLOOR ? `£${FLOOR} per unit is our floor.` : `List is £520; we can do £${ask} per unit.`
  return { type: 'counter', terms: { ...m.terms, price_per_unit: ask }, note }
}
