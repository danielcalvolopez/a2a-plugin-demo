import { createHash, randomBytes } from 'node:crypto'
import { folderFor } from './parties.ts'
import type { MoveRow, Store } from './store.ts'
import type { Config, Decision, MoveType, Negotiation, NegotiationStatus, Notice, PartyId, PendingMove, Role, Terms } from './types.ts'

export class MarketError extends Error {}

export interface DecideInput {
  negotiation: string
  decision: Decision
  source: 'slack' | 'chat'
  by?: string
  reason?: string
}

export type Approvals = Partial<Record<PartyId, Decision>>

export interface SendInput {
  negotiation: string
  move: number
  type: MoveType
  terms?: Terms
  note?: string
}

const other = (p: PartyId): PartyId => (p === 'a' ? 'b' : 'a')

export function termsHash(terms: Terms): string {
  return createHash('sha256').update(JSON.stringify([terms.price_per_unit, terms.units, terms.warranty_months, terms.delivery_date])).digest('hex')
}

export function fingerprint(type: MoveType, terms: Terms | null | undefined, note: string | null | undefined): string {
  const t = terms ? [terms.price_per_unit, terms.units, terms.warranty_months, terms.delivery_date] : null
  return createHash('sha256').update(JSON.stringify([type, t, note ?? null])).digest('hex')
}

const toPending = (m: MoveRow): PendingMove => ({
  negotiation: m.negotiation,
  move: m.move,
  from: m.sender,
  type: m.type,
  terms: m.terms,
  note: m.note,
  sent_at: m.sent_at,
})

export class Market {
  onChange: () => void = () => {}
  onNotice: (n: Notice) => void = () => {}
  onDecided: (negotiation: string, status: NegotiationStatus) => void = () => {}
  private config: Config
  private store: Store
  private now: () => number
  private inboxAt: Partial<Record<PartyId, number>> = {}

  constructor(config: Config, store: Store, now: () => number = Date.now) {
    this.config = config
    this.store = store
    this.now = now
  }

  open(party: PartyId, terms: Terms, note?: string): { negotiation: string; move: 1 } {
    this.checkNote(note)
    const id = `neg_${randomBytes(3).toString('hex')}`
    const at = new Date(this.now()).toISOString()
    const counterparty = other(party)
    this.store.transaction(() => {
      this.store.insertNegotiation({
        id, initiator: party, counterparty, status: `awaiting_${counterparty}`, moves: 1, final_terms: null, created_at: at, updated_at: at,
      })
      this.store.insertMove({
        negotiation: id, move: 1, sender: party, recipient: counterparty, type: 'propose',
        fingerprint: fingerprint('propose', terms, note), terms_hash: termsHash(terms), terms, note: note ?? null, sent_at: at,
      })
      this.store.addEvent('opened', party, id)
      this.store.addEvent('move_sent', party, id, `1 propose ${party}→${counterparty}`)
    })
    this.onChange()
    this.onNotice({ kind: 'move', to: counterparty, from: party, negotiation: id, move: 1, type: 'propose' })
    return { negotiation: id, move: 1 }
  }

  send(party: PartyId, input: SendInput): { ok: true; duplicate: boolean; status: NegotiationStatus } {
    const result = this.store.transaction(() => {
      const n = this.store.negotiation(input.negotiation)
      if (!n || (n.initiator !== party && n.counterparty !== party)) throw new MarketError(`unknown negotiation ${input.negotiation}`)

      const existing = this.store.rawMove(n.id, input.move)
      if (existing && existing.sender === party) {
        if (existing.fingerprint !== fingerprint(input.type, input.terms, input.note)) {
          throw new MarketError(`move ${input.move} was already sent with different content; if you sent it, record it as sent`)
        }
        this.store.addEvent('move_duplicate', party, n.id, `${input.move} ${input.type}`)
        return { ok: true as const, duplicate: true, status: n.status }
      }

      if (n.status === 'awaiting_approval') throw new MarketError(`negotiation ${n.id} is awaiting approval; no more moves`)
      if (n.status !== 'awaiting_a' && n.status !== 'awaiting_b') throw new MarketError(`negotiation ${n.id} is closed (${n.status})`)
      if (n.status !== `awaiting_${party}`) throw new MarketError('not your turn')
      if (input.move !== n.moves + 1) throw new MarketError(`expected move ${n.moves + 1}`)
      if (input.type === 'propose') throw new MarketError('propose is only allowed as move 1, via open_negotiation')
      if (input.type === 'reject' && input.terms) throw new MarketError('a reject carries no terms')
      if (input.type !== 'reject' && !input.terms) throw new MarketError(`a ${input.type} needs terms`)
      this.checkNote(input.note)
      if (input.type === 'accept') {
        const prev = this.store.rawMove(n.id, n.moves)
        const prevHash = prev?.terms_hash ?? (prev?.terms ? termsHash(prev.terms) : null)
        if (prevHash && prevHash !== termsHash(input.terms!)) throw new MarketError(`accept must repeat move ${n.moves}'s terms exactly`)
      }

      const recipient = other(party)
      const status: NegotiationStatus =
        input.type === 'accept' ? 'awaiting_approval'
        : input.type === 'reject' ? 'rejected'
        : input.move >= this.config.limits.maxMoves ? 'expired_max_moves'
        : `awaiting_${recipient}`
      this.store.insertMove({
        negotiation: n.id, move: input.move, sender: party, recipient, type: input.type,
        fingerprint: fingerprint(input.type, input.terms, input.note),
        terms_hash: input.terms ? termsHash(input.terms) : null,
        terms: input.terms ?? null, note: input.note ?? null, sent_at: new Date(this.now()).toISOString(),
      })
      this.store.updateNegotiation(n.id, status, input.move, input.type === 'accept' ? input.terms! : null)
      this.store.addEvent('move_sent', party, n.id, `${input.move} ${input.type} ${party}→${recipient}`)
      if (status === 'awaiting_approval') this.store.addEvent('agreed', null, n.id)
      else if (!status.startsWith('awaiting_')) this.store.addEvent('closed', null, n.id, status)
      return { ok: true as const, duplicate: false, status }
    })
    if (!result.duplicate) {
      this.onChange()
      this.onNotice({ kind: 'move', to: other(party), from: party, negotiation: input.negotiation, move: input.move, type: input.type })
      if (result.status === 'awaiting_approval') this.onNotice({ kind: 'approval', negotiation: input.negotiation, terms: input.terms! })
      else if (!result.status.startsWith('awaiting_')) this.onNotice({ kind: 'closed', negotiation: input.negotiation, status: result.status })
    }
    return result
  }

  inbox(party: PartyId): {
    you: PartyId
    role: Role
    folder: string
    moves: PendingMove[]
    negotiations: Array<Negotiation & { your_turn: boolean; approvals: Approvals }>
  } {
    const now = this.now()
    this.inboxAt[party] = now
    const until = now + this.config.limits.leaseSeconds * 1000
    const moves = this.store.unacked(party, now)
    for (const m of moves) this.store.lease(m.negotiation, m.move, until)
    if (moves.length > 0) {
      this.store.addEvent('inbox_fetched', party, null, String(moves.length))
      this.onChange()
    }
    // A move leased by another session (and not handed out now) isn't this session's to answer.
    const mine = new Set(moves.map((m) => `${m.negotiation}:${m.move}`))
    const heldElsewhere = new Set(
      this.store.unacked(party).filter((m) => m.leased_until !== null && m.leased_until > now && !mine.has(`${m.negotiation}:${m.move}`)).map((m) => m.negotiation),
    )
    const negotiations = this.store
      .negotiations(party)
      .map((n) => ({ ...n, your_turn: n.status === `awaiting_${party}` && !heldElsewhere.has(n.id), approvals: this.approvals(n.id) }))
    const role = this.config.parties[party].role
    return { you: party, role, folder: folderFor(role), moves: moves.map(toPending), negotiations }
  }

  // A human's decision on an agreed deal. Both approve → accepted; one reject → rejected.
  decide(party: PartyId, input: DecideInput): { status: NegotiationStatus; approvals: Approvals } {
    if (input.reason && input.reason.length > this.config.limits.noteMaxChars) {
      throw new MarketError(`reason is longer than ${this.config.limits.noteMaxChars} characters`)
    }
    const result = this.store.transaction(() => {
      const n = this.store.negotiation(input.negotiation)
      if (!n || (n.initiator !== party && n.counterparty !== party)) throw new MarketError(`unknown negotiation ${input.negotiation}`)
      const before = this.approvals(n.id)
      if (before[party] === input.decision) return { status: n.status, approvals: before, changed: false }
      if (before[party]) throw new MarketError(`you already decided: ${before[party]}`)
      if (n.status !== 'awaiting_approval') throw new MarketError(`negotiation ${n.id} is not awaiting approval (${n.status})`)

      this.store.saveApproval(n.id, {
        party, decision: input.decision, source: input.source, by: input.by ?? null, reason: input.reason ?? null,
        at: new Date(this.now()).toISOString(),
      })
      const approvals = this.approvals(n.id)
      const status: NegotiationStatus =
        input.decision === 'reject' ? 'rejected' : approvals.a === 'approve' && approvals.b === 'approve' ? 'accepted' : 'awaiting_approval'
      const detail = `${input.decision} via ${input.source}${input.by ? ` by ${input.by}` : ''}${input.reason ? `: ${input.reason}` : ''}`
      this.store.addEvent('decided', party, n.id, detail)
      if (status !== 'awaiting_approval') {
        this.store.updateNegotiation(n.id, status, n.moves, n.final_terms)
        this.store.addEvent('closed', null, n.id, status)
      }
      return { status, approvals, changed: true }
    })
    if (result.changed) {
      this.onChange()
      if (result.status !== 'awaiting_approval') {
        this.onNotice({ kind: 'closed', negotiation: input.negotiation, status: result.status })
        this.onDecided(input.negotiation, result.status)
      }
    }
    return { status: result.status, approvals: result.approvals }
  }

  // When the party last called inbox (in memory: a restart forgets it).
  lastInboxAt(party: PartyId): number | null {
    return this.inboxAt[party] ?? null
  }

  ack(party: PartyId, negotiation: string, move: number): { ok: true } {
    const m = this.store.rawMove(negotiation, move)
    if (!m || m.recipient !== party) throw new MarketError(`no move ${move} in ${negotiation} for you; only the recipient can ack`)
    if (m.acked_at) return { ok: true }
    this.store.ackMove(negotiation, move)
    this.store.addEvent('acked', party, negotiation, String(move))
    this.onChange()
    return { ok: true }
  }

  pending(party: PartyId): Array<{ negotiation: string; move: number; leased_until: number | null }> {
    return this.store.unacked(party).map(({ negotiation, move, leased_until }) => ({ negotiation, move, leased_until }))
  }

  expireLeases(party: PartyId): void {
    this.store.expireLeases(party)
  }

  snapshot(): { negotiations: Array<Negotiation & { approvals: Approvals }>; pending: PendingMove[] } {
    return {
      negotiations: this.store.negotiations().map((n) => ({ ...n, approvals: this.approvals(n.id) })),
      pending: this.store.allUnacked().map(toPending),
    }
  }

  private approvals(negotiation: string): Approvals {
    return Object.fromEntries(this.store.approvals(negotiation).map((a) => [a.party, a.decision]))
  }

  private checkNote(note: string | undefined): void {
    if (note && note.length > this.config.limits.noteMaxChars) {
      throw new MarketError(`note is longer than ${this.config.limits.noteMaxChars} characters`)
    }
  }
}
