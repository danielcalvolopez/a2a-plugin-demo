import type { Parties } from './parties.ts'
import type { Store } from './store.ts'
import type { Config, Notice, PartyId } from './types.ts'

const TIMEOUT_MS = 15_000

// Metadata only: never terms or notes.
function message(config: Config, n: Exclude<Notice, { kind: 'approval' }>): string {
  return n.kind === 'move'
    ? `New move on ${n.negotiation} from ${config.parties[n.from].label}: move ${n.move}, ${n.type}. Your agent is on it.`
    : `${n.negotiation} closed: ${n.status}.`
}

export function makeNotify(config: Config, parties: Parties, store: Store, fetchFn: typeof fetch = fetch): (n: Notice) => Promise<void> {
  return async (n) => {
    if (n.kind === 'approval') return
    const recipients: PartyId[] = n.kind === 'move' ? [n.to] : ['a', 'b']
    // One post per distinct webhook; the first party using it decides the @mention.
    const targets = new Map<string, string | undefined>()
    for (const p of recipients) {
      const notify = parties.slack(p)
      if (notify && !targets.has(notify.webhookUrl)) targets.set(notify.webhookUrl, notify.mention)
    }
    const party = n.kind === 'move' ? n.to : null
    await Promise.all(
      [...targets].map(async ([url, mention]) => {
        const text = (mention ? `<@${mention}> ` : '') + message(config, n)
        try {
          const res = await fetchFn(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
          })
          if (res.ok) return store.addEvent('notify_sent', party, n.negotiation)
          store.addEvent('notify_failed', party, n.negotiation, `${res.status} ${(await res.text()).slice(0, 200)}`.trim())
        } catch (err) {
          store.addEvent('notify_failed', party, n.negotiation, (err instanceof Error ? err.message : String(err)).slice(0, 200))
        }
      }),
    )
  }
}
