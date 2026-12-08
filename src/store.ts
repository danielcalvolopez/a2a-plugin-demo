import { DatabaseSync } from 'node:sqlite'
import type { EventType, MarketEvent, MoveType, Negotiation, NegotiationStatus, PartyId, Terms } from './types.ts'

export interface MoveRow {
  negotiation: string
  move: number
  sender: PartyId
  recipient: PartyId
  type: MoveType
  fingerprint: string
  terms_hash: string | null
  terms: Terms | null
  note: string | null
  sent_at: string
  leased_until: number | null
  acked_at: string | null
}

const iso = () => new Date().toISOString()

export class Store {
  private db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode=WAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS negotiations (
        id TEXT PRIMARY KEY,
        initiator TEXT NOT NULL,
        counterparty TEXT NOT NULL,
        status TEXT NOT NULL,
        moves INTEGER NOT NULL,
        final_terms TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS moves (
        negotiation TEXT NOT NULL,
        move INTEGER NOT NULL,
        sender TEXT NOT NULL,
        recipient TEXT NOT NULL,
        type TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        terms_hash TEXT,
        terms TEXT,
        note TEXT,
        sent_at TEXT NOT NULL,
        leased_until INTEGER,
        acked_at TEXT,
        PRIMARY KEY (negotiation, move)
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        negotiation TEXT,
        party TEXT,
        type TEXT NOT NULL,
        detail TEXT
      );
    `)
    // Databases created before terms_hash existed.
    if (!this.db.prepare('SELECT name FROM pragma_table_info(?) WHERE name = ?').get('moves', 'terms_hash')) {
      this.db.exec('ALTER TABLE moves ADD COLUMN terms_hash TEXT')
    }
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  addEvent(type: EventType, party: PartyId | null, negotiation: string | null = null, detail: string | null = null): void {
    this.db.prepare('INSERT INTO events (at, negotiation, party, type, detail) VALUES (?, ?, ?, ?, ?)').run(iso(), negotiation, party, type, detail)
  }

  events(limit = 100): MarketEvent[] {
    const rows = this.db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT ?').all(limit) as unknown as MarketEvent[]
    return rows.reverse()
  }

  insertNegotiation(n: Negotiation): void {
    this.db
      .prepare('INSERT INTO negotiations VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(n.id, n.initiator, n.counterparty, n.status, n.moves, n.final_terms && JSON.stringify(n.final_terms), n.created_at, n.updated_at)
  }

  updateNegotiation(id: string, status: NegotiationStatus, moves: number, finalTerms: Terms | null): void {
    this.db
      .prepare('UPDATE negotiations SET status = ?, moves = ?, final_terms = ?, updated_at = ? WHERE id = ?')
      .run(status, moves, finalTerms && JSON.stringify(finalTerms), iso(), id)
  }

  negotiation(id: string): Negotiation | undefined {
    const row = this.db.prepare('SELECT * FROM negotiations WHERE id = ?').get(id)
    return row && parseNegotiation(row)
  }

  negotiations(party?: PartyId): Negotiation[] {
    const rows = party
      ? this.db.prepare('SELECT * FROM negotiations WHERE initiator = ? OR counterparty = ? ORDER BY created_at').all(party, party)
      : this.db.prepare('SELECT * FROM negotiations ORDER BY created_at').all()
    return rows.map(parseNegotiation)
  }

  insertMove(m: Omit<MoveRow, 'leased_until' | 'acked_at'>): void {
    this.db
      .prepare('INSERT INTO moves (negotiation, move, sender, recipient, type, fingerprint, terms_hash, terms, note, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(m.negotiation, m.move, m.sender, m.recipient, m.type, m.fingerprint, m.terms_hash, m.terms && JSON.stringify(m.terms), m.note, m.sent_at)
  }

  rawMove(negotiation: string, move: number): MoveRow | undefined {
    const row = this.db.prepare('SELECT * FROM moves WHERE negotiation = ? AND move = ?').get(negotiation, move)
    return row && parseMove(row)
  }

  // Unacked moves for a recipient (all of them, or only those free to lease at `now`).
  unacked(recipient: PartyId, leasableAt?: number): MoveRow[] {
    const rows =
      leasableAt === undefined
        ? this.db.prepare('SELECT * FROM moves WHERE recipient = ? AND acked_at IS NULL ORDER BY sent_at, move').all(recipient)
        : this.db
            .prepare('SELECT * FROM moves WHERE recipient = ? AND acked_at IS NULL AND (leased_until IS NULL OR leased_until <= ?) ORDER BY sent_at, move')
            .all(recipient, leasableAt)
    return rows.map(parseMove)
  }

  allUnacked(): MoveRow[] {
    return this.db.prepare('SELECT * FROM moves WHERE acked_at IS NULL ORDER BY sent_at, move').all().map(parseMove)
  }

  lease(negotiation: string, move: number, until: number | null): void {
    this.db.prepare('UPDATE moves SET leased_until = ? WHERE negotiation = ? AND move = ?').run(until, negotiation, move)
  }

  expireLeases(recipient: PartyId): void {
    this.db.prepare('UPDATE moves SET leased_until = NULL WHERE recipient = ? AND acked_at IS NULL').run(recipient)
  }

  // Ack drops the content; only metadata and the fingerprint remain.
  ackMove(negotiation: string, move: number): void {
    this.db
      .prepare('UPDATE moves SET acked_at = ?, terms = NULL, note = NULL, leased_until = NULL WHERE negotiation = ? AND move = ?')
      .run(iso(), negotiation, move)
  }

  clear(): void {
    this.db.exec('DELETE FROM negotiations; DELETE FROM moves; DELETE FROM events;')
  }

  close(): void {
    this.db.close()
  }
}

function parseNegotiation(row: any): Negotiation {
  return { ...row, final_terms: row.final_terms ? JSON.parse(row.final_terms) : null }
}

function parseMove(row: any): MoveRow {
  return { ...row, terms: row.terms ? JSON.parse(row.terms) : null }
}
