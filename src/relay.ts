import type { Store } from './store.ts'
import type { Config, Message, PartyId, ThreadView } from './types.ts'

export class RelayError extends Error {
  code: 'closed' | 'not_your_turn' | 'stale' | 'too_long'

  constructor(code: RelayError['code'], message: string) {
    super(message)
    this.code = code
  }
}

interface SendArgs {
  text: string
  last_seen_id: number | null
  done?: boolean
}

export class Relay {
  clientNames: Map<PartyId, string> = new Map()
  onMessage: (m: Message) => void = () => {}
  private config: Config
  private store: Store

  constructor(config: Config, store: Store) {
    this.config = config
    this.store = store
  }

  partyForToken(token: string): PartyId | null {
    if (token === this.config.parties.a.token) return 'a'
    if (token === this.config.parties.b.token) return 'b'
    return null
  }

  isClosed(): boolean {
    const thread = this.store.messages()
    return this.closedFor(thread)
  }

  whoseTurn(): PartyId | null {
    const thread = this.store.messages()
    if (this.closedFor(thread) || thread.length === 0) return null
    return thread[thread.length - 1].sender === 'a' ? 'b' : 'a'
  }

  checkMessages(p: PartyId): ThreadView {
    this.store.addEvent('checked_in', p)
    const thread = this.store.messages()
    const closed = this.closedFor(thread)
    const last = thread.at(-1)
    return {
      thread,
      brief: this.config.parties[p].brief,
      notes: this.store.notes(p),
      your_turn: !closed && (!last || last.sender !== p),
      closed,
      last_message_id: last?.id ?? null,
    }
  }

  sendMessage(p: PartyId, args: SendArgs): { message: Message; repeated: boolean } {
    const thread = this.store.messages()
    const original = thread.find(
      (m) => m.sender === p && m.text === args.text && m.last_seen_id === args.last_seen_id,
    )
    if (original) return { message: original, repeated: true }

    const last = thread.at(-1)
    if (this.closedFor(thread)) {
      throw new RelayError('closed', 'The thread is closed. No more messages can be sent.')
    }
    if (last && last.sender === p) {
      throw new RelayError('not_your_turn', 'It is not your turn. Wait for the other party to reply.')
    }
    if (args.last_seen_id !== (last?.id ?? null)) {
      throw new RelayError(
        'stale',
        'last_seen_id is out of date. Please check again: call check_messages, read the new thread, then send using its last_message_id.',
      )
    }
    if (args.text.length > this.config.limits.maxMessageChars) {
      throw new RelayError(
        'too_long',
        `Message is too long (${args.text.length} characters). The limit is ${this.config.limits.maxMessageChars}.`,
      )
    }

    const message = this.store.addMessage({
      sender: p,
      text: args.text,
      last_seen_id: args.last_seen_id,
      done: args.done ?? false,
      client_name: this.clientNames.get(p) ?? null,
    })
    this.onMessage(message)
    return { message, repeated: false }
  }

  saveNotes(p: PartyId, text: string): void {
    this.store.setNotes(p, text)
  }

  private closedFor(thread: Message[]): boolean {
    return thread.some((m) => m.done) || thread.length >= this.config.limits.maxMessages
  }
}
