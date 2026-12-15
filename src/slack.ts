import { createHmac, timingSafeEqual } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import { MarketError } from './market.ts'
import type { Market } from './market.ts'
import type { Parties } from './parties.ts'
import type { Store } from './store.ts'
import type { Config, Decision, PartyId, Terms } from './types.ts'

const TIMEOUT_MS = 2500
const MAX_AGE_SECONDS = 300

export function verifySlackSignature(signingSecret: string, timestamp: string, rawBody: string, signature: string, nowSeconds: number): boolean {
  const ts = Number(timestamp)
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > MAX_AGE_SECONDS) return false
  const expected = Buffer.from('v0=' + createHmac('sha256', signingSecret).update(`v0:${timestamp}:${rawBody}`).digest('hex'))
  const given = Buffer.from(signature)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

const money = (n: number) => `£${n.toLocaleString('en-GB', { maximumFractionDigits: 2 })}`
const other = (p: PartyId): PartyId => (p === 'a' ? 'b' : 'a')

// The one Slack message that shows terms: the deal both agents agreed, for this party's human.
export function agreedText(config: Config, party: PartyId, negotiation: string, t: Terms): string {
  const total = money(t.price_per_unit * t.units)
  return `Deal agreed on ${negotiation} with ${config.parties[other(party)].label}: ${money(t.price_per_unit)} × ${t.units} (${total}), ` +
    `${t.warranty_months}-month warranty, delivery ${t.delivery_date}.`
}

export function approvalMessage(config: Config, party: PartyId, negotiation: string, terms: Terms, mention: string | undefined, withButtons: boolean) {
  const text = `${mention ? `<@${mention}> ` : ''}${agreedText(config, party, negotiation, terms)} ` +
    (withButtons ? 'Approve?' : 'Approve or reject in Claude chat.')
  if (!withButtons) return { text }
  const value = `${negotiation}:${party}`
  return {
    text,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text } },
      {
        type: 'actions',
        elements: [
          { type: 'button', action_id: 'approve', style: 'primary', text: { type: 'plain_text', text: 'Approve' }, value },
          { type: 'button', action_id: 'reject', style: 'danger', text: { type: 'plain_text', text: 'Reject' }, value },
        ],
      },
    ],
  }
}

export interface SlackContext {
  config: Config
  market: Market
  parties: Parties
  store: Store
  fetchFn: typeof fetch
}

const header = (headers: IncomingHttpHeaders, name: string) => {
  const v = headers[name]
  return Array.isArray(v) ? v[0] : v
}

const utc = (d: Date) => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`

// An Approve/Reject click. Only the clicking party's approver, in its own workspace, can decide.
export async function handleSlackAction(rawBody: string, headers: IncomingHttpHeaders, ctx: SlackContext): Promise<{ status: number }> {
  const { config, market, parties, store, fetchFn } = ctx
  if (!config.slack) return { status: 404 }
  const timestamp = header(headers, 'x-slack-request-timestamp') ?? ''
  const signature = header(headers, 'x-slack-signature') ?? ''
  if (!verifySlackSignature(config.slack.signingSecret, timestamp, rawBody, signature, Math.floor(Date.now() / 1000))) return { status: 401 }

  let payload: any
  try {
    payload = JSON.parse(new URLSearchParams(rawBody).get('payload') ?? '')
  } catch {
    return { status: 400 }
  }
  const action = payload?.actions?.[0]
  const decision: Decision | undefined = action?.action_id === 'approve' || action?.action_id === 'reject' ? action.action_id : undefined
  const [negotiation, party] = String(action?.value ?? '').split(':')
  const responseUrl = String(payload?.response_url ?? '')
  if (!decision || (party !== 'a' && party !== 'b') || !responseUrl.startsWith('https://hooks.slack.com/')) return { status: 200 }

  const respond = (body: object) =>
    fetchFn(responseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((err) => console.error('Slack response failed:', err instanceof Error ? err.message : err))
  const privately = (text: string) => respond({ response_type: 'ephemeral', replace_original: false, text })

  const settings = parties.slackSettings(party)
  const user = String(payload?.user?.id ?? '')
  if (!settings) {
    await privately('This side has no Slack approver. Decide in Claude chat.')
    return { status: 200 }
  }
  if (user !== settings.approver || payload?.team?.id !== settings.teamId) {
    await privately(`Only <@${settings.approver}> can decide this deal.`)
    return { status: 200 }
  }
  try {
    const { status } = market.decide(party, { negotiation, decision, source: 'slack', by: user })
    const terms = store.negotiation(negotiation)!.final_terms!
    const verb = decision === 'approve' ? 'Approved' : 'Rejected'
    await respond({
      replace_original: true,
      text: `${agreedText(config, party, negotiation, terms)} — ${verb} by <@${user}> (${utc(new Date())}). Status: ${status}.`,
    })
  } catch (err) {
    if (!(err instanceof MarketError)) throw err
    await privately(err.message)
  }
  return { status: 200 }
}
