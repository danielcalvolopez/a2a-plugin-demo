import type { Fire, FireResult } from './waker.ts'
import type { Parties } from './parties.ts'

const TIMEOUT_MS = 15_000

const claudeText = (wakeId: string) => {
  const why = wakeId.startsWith('wk_test_')
    ? 'This is a setup test from the negotiation marketplace.'
    : wakeId.startsWith('wk_out_')
      ? 'A deal you were negotiating was decided.'
      : 'Pending negotiation moves are waiting at the marketplace.'
  return `Wake ${wakeId}. ${why} Follow the negotiate skill in unattended mode.`
}

async function failure(res: Response): Promise<FireResult> {
  const retryAfterSeconds = Number(res.headers.get('retry-after')) || undefined
  const error = (await res.text()).slice(0, 200)
  return { ok: false, status: res.status, error, ...(retryAfterSeconds && { retryAfterSeconds }) }
}

export function makeFire(parties: Parties, fetchFn: typeof fetch = fetch): Fire {
  return async (party, wakeId) => {
    const wake = parties.wake(party)
    if (wake.kind === 'none') return { ok: true }

    if (wake.kind === 'claude-task') {
      const res = await fetchFn(wake.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${wake.token}`,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'experimental-cc-routine-2026-04-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ text: claudeText(wakeId) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!res.ok) return failure(res)
      const body = (await res.json()) as { claude_code_session_url?: string }
      return { ok: true, ...(body.claude_code_session_url && { link: body.claude_code_session_url }) }
    }

    const res = await fetchFn(`https://api.github.com/repos/${wake.repo}/dispatches`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${wake.token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ event_type: 'negotiation-wake', client_payload: { wake_id: wakeId } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) return failure(res)
    return { ok: true, link: `https://github.com/${wake.repo}/actions` }
  }
}
