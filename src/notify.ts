import type { Store } from './store.ts'
import type { Config, Notice, PartyId } from './types.ts'

const TIMEOUT_MS = 15_000

// Metadata only: never terms or notes.
function message(config: Config, n: Notice): string {
  return n.kind === 'move'
    ? `New move on ${n.negotiation} from ${config.parties[n.from].label}: move ${n.move}, ${n.type}. Your agent is on it.`
    : `${n.negotiation} closed: ${n.status}.`
}

export function makeNotify(config: Config, store: Store, fetchFn: typeof fetch = fetch): (n: Notice) => Promise<void> {
  return async (n) => {
    const parties: PartyId[] = n.kind === 'move' ? [n.to] : ['a', 'b']
    const urls = [...new Set(parties.flatMap((p) => config.parties[p].notify?.webhookUrl ?? []))]
    const party = n.kind === 'move' ? n.to : null
    const text = message(config, n)
    await Promise.all(
      urls.map(async (url) => {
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
