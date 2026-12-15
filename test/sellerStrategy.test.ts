import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sellerReply, toApprove } from '../scripts/sellerStrategy.ts'
import type { MoveType, PendingMove, Terms } from '../src/types.ts'

const terms = (price: number): Terms => ({ price_per_unit: price, units: 30, warranty_months: 12, delivery_date: '2026-12-29' })
const incoming = (move: number, type: MoveType, price?: number): PendingMove => ({
  negotiation: 'neg_x', move, from: 'a', type, terms: price ? terms(price) : null, note: null, sent_at: '',
})

test('seller counters a low opening at its first ask, keeping the buyer’s other terms', () => {
  assert.deepEqual(sellerReply(incoming(1, 'propose', 380), 8)?.terms, terms(495))
  assert.equal(sellerReply(incoming(1, 'propose', 380), 8)?.type, 'counter')
})

test('seller concedes step by step and accepts once the buyer meets its ask', () => {
  assert.deepEqual(sellerReply(incoming(3, 'counter', 460), 8), { type: 'counter', terms: terms(475), note: sellerReply(incoming(3, 'counter', 460), 8)!.note })
  assert.equal(sellerReply(incoming(5, 'counter', 460), 8)?.type, 'accept')
  assert.deepEqual(sellerReply(incoming(5, 'counter', 460), 8)?.terms, terms(460))
})

test('seller rejects on its last move when the buyer stays below the floor', () => {
  const r = sellerReply(incoming(7, 'counter', 440), 8)
  assert.equal(r?.type, 'reject')
  assert.equal(r?.terms, undefined)
})

test('seller has nothing to answer after an accept or reject', () => {
  assert.equal(sellerReply(incoming(3, 'accept', 495), 8), null)
  assert.equal(sellerReply(incoming(3, 'reject'), 8), null)
})

test('toApprove picks deals awaiting approval the seller hasn’t decided', () => {
  const negotiations = [
    { id: 'neg_1', status: 'awaiting_approval', approvals: {} },
    { id: 'neg_2', status: 'awaiting_approval', approvals: { b: 'approve' } },
    { id: 'neg_3', status: 'awaiting_b', approvals: {} },
    { id: 'neg_4', status: 'awaiting_approval', approvals: { a: 'approve' } },
  ]
  assert.deepEqual(toApprove(negotiations, 'b'), ['neg_1', 'neg_4'])
  assert.deepEqual(toApprove(negotiations, 'a'), ['neg_1', 'neg_2'])
})
