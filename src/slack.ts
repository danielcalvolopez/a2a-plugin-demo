import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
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

const INSTALL_MINUTES = 15
const EXPIRED = 'This Add to Slack link has expired. Ask your agent for a new one.'
const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const page = (status: number, message: string) => ({
  status,
  html: `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Negotiation marketplace</title></head>` +
    `<body style="font:16px/1.5 system-ui,sans-serif;margin:3rem auto;max-width:36rem;padding:0 1rem"><h1 style="font-size:1.3rem">Negotiation marketplace</h1><p>${escHtml(message)}</p></body></html>`,
})

// Add to Slack: one operator-owned app; the person who installs it for a party becomes that party's approver.
export class SlackApp {
  private config: Config
  private store: Store
  private fetchFn: typeof fetch
  private now: () => number
  // Install states live in memory: a restart just means asking for a new link.
  private states = new Map<string, { party: PartyId; expires: number }>()

  constructor(config: Config, store: Store, fetchFn: typeof fetch, now: () => number = Date.now) {
    this.config = config
    this.store = store
    this.fetchFn = fetchFn
    this.now = now
  }

  private redirectUri(): string {
    return `${this.config.publicUrl}/slack/oauth`
  }

  installLink(p: PartyId): { url: string; expires_in_minutes: typeof INSTALL_MINUTES } {
    if (!this.config.slack || !this.config.publicUrl) throw new MarketError('Slack is not set up on this marketplace')
    const now = this.now()
    for (const [k, v] of this.states) if (v.expires <= now) this.states.delete(k)
    const state = randomBytes(16).toString('hex')
    this.states.set(state, { party: p, expires: now + INSTALL_MINUTES * 60_000 })
    const url = new URL('https://slack.com/oauth/v2/authorize')
    url.search = new URLSearchParams({
      client_id: this.config.slack.clientId, scope: 'incoming-webhook', redirect_uri: this.redirectUri(), state,
    }).toString()
    return { url: url.toString(), expires_in_minutes: INSTALL_MINUTES }
  }

  async handleOAuth(query: URLSearchParams): Promise<{ status: number; html: string }> {
    const entry = this.states.get(query.get('state') ?? '')
    this.states.delete(query.get('state') ?? '')
    if (!this.config.slack || !entry || entry.expires <= this.now()) return page(400, EXPIRED)
    if (query.get('error')) return page(400, `Slack was not connected (${query.get('error')}). Ask your agent for a new link to try again.`)

    const res = await this.fetchFn('https://slack.com/api/oauth.v2.access', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.config.slack.clientId, client_secret: this.config.slack.clientSecret,
        code: query.get('code') ?? '', redirect_uri: this.redirectUri(),
      }).toString(),
      signal: AbortSignal.timeout(10_000),
    })
    const body = (await res.json()) as any
    const hook = body?.incoming_webhook
    if (!body?.ok || !hook?.url || !body?.team?.id || !body?.authed_user?.id) {
      return page(400, `Slack refused the connection (${body?.error ?? res.status}). Ask your agent for a new link to try again.`)
    }
    const channel = String(hook.channel ?? '')
    this.store.saveSlack(entry.party, { webhookUrl: hook.url, channel, teamId: body.team.id, approver: body.authed_user.id })
    this.store.addEvent('slack_connected', entry.party, null, channel)
    return page(200, `Slack connected to ${channel}. You can close this tab.`)
  }
}
