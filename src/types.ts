import type { Relay } from './relay.ts'
import type { Store } from './store.ts'
import type { Waker } from './waker.ts'

export type PartyId = 'a' | 'b'

export type EventType =
  | 'wake_sent'
  | 'wake_skipped'
  | 'checked_in'
  | 'wake_finished'
  | 'wake_failed'
  | 'prompt'
  | 'paused'
  | 'resumed'
  | 'reset'

export interface PartyConfig {
  label: string
  vendor: string
  token: string
  tokenVar: string
  env: string[]
  brief: string
  cwd: string
  home?: string
  command: string[]
}

export interface Limits {
  maxMessages: number
  maxMessageChars: number
  wakeTimeoutSeconds: number
  maxWakeRetries: number
}

export interface Config {
  parties: Record<PartyId, PartyConfig>
  limits: Limits
  port: number
  adminToken: string
  observerToken?: string
  dbPath: string
}

export interface Message {
  id: number
  sender: PartyId
  text: string
  last_seen_id: number | null
  done: boolean
  client_name: string | null
  created_at: string
}

export interface RelayEvent {
  id: number
  type: EventType
  party: PartyId | null
  detail: string | null
  created_at: string
}

export interface Run {
  id: number
  party: PartyId
  trigger: 'wake' | 'prompt'
  pid: number | null
  prompt: string
  output: string
  exit_code: number | null
  started_at: string
  finished_at: string | null
}

export interface ThreadView {
  thread: Message[]
  brief: string
  notes: string
  your_turn: boolean
  closed: boolean
  last_message_id: number | null
}

export interface ObserverState {
  thread: { id: number; from: PartyId; text: string; done: boolean; created_at: string }[]
  closed: boolean
  turn: PartyId | null
  paused: boolean
  running: PartyId[]
  events: RelayEvent[]
  parties: Record<PartyId, { label: string; vendor: string }>
}

export interface App {
  url: string
  store: Store
  relay: Relay
  waker: Waker
  close(): Promise<void>
}
