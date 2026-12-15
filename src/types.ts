export type PartyId = 'a' | 'b'

export type Role = 'buyer' | 'seller'

export type MoveType = 'propose' | 'counter' | 'accept' | 'reject'

export interface Terms {
  price_per_unit: number
  units: number
  warranty_months: number
  delivery_date: string
}

export type NegotiationStatus = 'awaiting_a' | 'awaiting_b' | 'awaiting_approval' | 'accepted' | 'rejected' | 'expired_max_moves'

export type Decision = 'approve' | 'reject'

export interface Approval {
  party: PartyId
  decision: Decision
  source: 'slack' | 'chat'
  by: string | null
  reason: string | null
  at: string
}

export interface Negotiation {
  id: string
  initiator: PartyId
  counterparty: PartyId
  status: NegotiationStatus
  moves: number
  final_terms: Terms | null
  created_at: string
  updated_at: string
}

export interface PendingMove {
  negotiation: string
  move: number
  from: PartyId
  type: MoveType
  terms: Terms | null
  note: string | null
  sent_at: string
}

export type EventType =
  | 'opened'
  | 'move_sent'
  | 'move_duplicate'
  | 'inbox_fetched'
  | 'acked'
  | 'closed'
  | 'wake_sent'
  | 'wake_failed'
  | 'wake_deferred'
  | 'wake_retry'
  | 'stalled'
  | 'wake_paused'
  | 'wake_resumed'
  | 'wake_timeout_forced'
  | 'notify_sent'
  | 'notify_failed'
  | 'wake_registered'
  | 'wake_test'
  | 'agreed'
  | 'decided'
  | 'slack_connected'

export interface MarketEvent {
  id: number
  at: string
  negotiation: string | null
  party: PartyId | null
  type: EventType
  detail: string | null
}

export type WakeConfig =
  | { kind: 'claude-task'; url: string; token: string }
  | { kind: 'github-dispatch'; repo: string; token: string }
  | { kind: 'none' }

export type NotifyConfig = { kind: 'slack'; webhookUrl: string; mention?: string }

export interface PartyConfig {
  label: string
  vendor: string
  role: Role
  token: string
  wake: WakeConfig
  notify?: NotifyConfig
}

export interface SlackSettings {
  webhookUrl: string
  channel: string
  teamId: string
  approver: string
}

export interface PartySettings {
  wake?: { url: string; token: string }
  slack?: SlackSettings
  updated_at: string
}

export type Notice =
  | { kind: 'move'; to: PartyId; from: PartyId; negotiation: string; move: number; type: MoveType }
  | { kind: 'approval'; negotiation: string; terms: Terms }
  | { kind: 'closed'; negotiation: string; status: NegotiationStatus }

export interface Limits {
  maxMoves: number
  noteMaxChars: number
  leaseSeconds: number
  wakeTimeoutSeconds: number
  maxWakeAttempts: number
  maxWakesPerHour: number
}

export interface Config {
  parties: Record<PartyId, PartyConfig>
  limits: Limits
  port: number
  adminToken: string
  dbPath: string
  // The operator's one Slack app (Add to Slack and button clicks).
  slack?: { clientId: string; clientSecret: string; signingSecret: string }
  // Where this marketplace is reachable from outside, e.g. https://<NGROK_DOMAIN>.
  publicUrl?: string
}
