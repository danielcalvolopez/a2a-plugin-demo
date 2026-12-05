import { DatabaseSync } from 'node:sqlite'
import type { EventType, Message, PartyId, RelayEvent, Run } from './types.ts'

interface MessageRow {
  id: number
  sender: PartyId
  text: string
  last_seen_id: number | null
  done: number
  client_name: string | null
  created_at: string
}

const now = () => new Date().toISOString()

export class Store {
  private db: DatabaseSync

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode=WAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sender TEXT NOT NULL,
        text TEXT NOT NULL,
        last_seen_id INTEGER,
        done INTEGER NOT NULL DEFAULT 0,
        client_name TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notes (
        party TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        party TEXT,
        detail TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        party TEXT NOT NULL,
        trigger TEXT NOT NULL,
        pid INTEGER,
        prompt TEXT NOT NULL,
        output TEXT NOT NULL DEFAULT '',
        exit_code INTEGER,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );
    `)
  }

  messages(): Message[] {
    const rows = this.db.prepare('SELECT * FROM messages ORDER BY id').all() as unknown as MessageRow[]
    return rows.map((r) => ({ ...r, done: r.done === 1 }))
  }

  addMessage(m: Omit<Message, 'id' | 'created_at'>): Message {
    const created_at = now()
    const res = this.db
      .prepare(
        'INSERT INTO messages (sender, text, last_seen_id, done, client_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(m.sender, m.text, m.last_seen_id, m.done ? 1 : 0, m.client_name, created_at)
    return { ...m, id: Number(res.lastInsertRowid), created_at }
  }

  notes(p: PartyId): string {
    const row = this.db.prepare('SELECT text FROM notes WHERE party = ?').get(p) as { text: string } | undefined
    return row?.text ?? ''
  }

  setNotes(p: PartyId, text: string): void {
    this.db
      .prepare(
        'INSERT INTO notes (party, text, updated_at) VALUES (?, ?, ?) ON CONFLICT(party) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at',
      )
      .run(p, text, now())
  }

  addEvent(type: EventType, party: PartyId | null, detail: string | null = null): void {
    this.db
      .prepare('INSERT INTO events (type, party, detail, created_at) VALUES (?, ?, ?, ?)')
      .run(type, party, detail, now())
  }

  events(): RelayEvent[] {
    return this.db.prepare('SELECT * FROM events ORDER BY id').all() as unknown as RelayEvent[]
  }

  startRun(p: PartyId, trigger: Run['trigger'], prompt: string): number {
    const res = this.db
      .prepare('INSERT INTO runs (party, trigger, prompt, started_at) VALUES (?, ?, ?, ?)')
      .run(p, trigger, prompt, now())
    return Number(res.lastInsertRowid)
  }

  setRunPid(id: number, pid: number): void {
    this.db.prepare('UPDATE runs SET pid = ? WHERE id = ?').run(pid, id)
  }

  appendRunOutput(id: number, chunk: string): void {
    this.db.prepare('UPDATE runs SET output = output || ? WHERE id = ?').run(chunk, id)
  }

  finishRun(id: number, exitCode: number | null): void {
    this.db.prepare('UPDATE runs SET exit_code = ?, finished_at = ? WHERE id = ?').run(exitCode, now(), id)
  }

  latestRun(p: PartyId): Run | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE party = ? ORDER BY id DESC LIMIT 1').get(p)
    return (row as unknown as Run | undefined) ?? null
  }

  close(): void {
    this.db.close()
  }

  clear(): void {
    this.db.exec('DELETE FROM messages; DELETE FROM notes; DELETE FROM events; DELETE FROM runs;')
  }
}
