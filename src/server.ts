import { readFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { makeFire } from './fire.ts'
import { Market } from './market.ts'
import { makeNotify } from './notify.ts'
import { handleMcp } from './mcp.ts'
import { Parties } from './parties.ts'
import { handleSlackAction, SlackApp } from './slack.ts'
import { Store } from './store.ts'
import type { Config, Notice, PartyId } from './types.ts'
import { Waker } from './waker.ts'
import type { Fire } from './waker.ts'

export interface App {
  url: string
  store: Store
  market: Market
  waker: Waker
  close(): Promise<void>
}

const send = (res: ServerResponse, status: number, text = '') => {
  res.writeHead(status, { 'content-type': 'text/plain' }).end(text)
}

const PANEL_PATH = path.resolve(import.meta.dirname, '../public/panel.html')
const PARTIES: PartyId[] = ['a', 'b']

const sendJson = (res: ServerResponse, body: unknown) => {
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body))
}

class BodyTooLarge extends Error {}

async function readBody(req: IncomingMessage, maxBytes = Infinity): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > maxBytes) throw new BodyTooLarge()
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

// Slack interaction payloads are a few KB; this route is public, so cap what it reads.
const SLACK_BODY_MAX = 64 * 1024

export async function startServer(
  config: Config,
  fire?: Fire,
  notify?: (n: Notice) => Promise<void>,
  fetchFn: typeof fetch = fetch,
): Promise<App> {
  const store = new Store(config.dbPath)
  const parties = new Parties(config, store)
  const market = new Market(config, store)
  const sendNotice = notify ?? makeNotify(config, parties, store, fetchFn)
  market.onNotice = (n) => void sendNotice(n)
  const waker = new Waker(config, store, market, fire ?? makeFire(parties))
  const slack = new SlackApp(config, store, fetchFn)
  // Each agent is woken once to record how the deal ended.
  market.onDecided = () => {
    for (const p of PARTIES) void waker.nudge(p, 'outcome')
  }
  const partyForToken = (token: string | undefined): PartyId | null =>
    !token ? null : token === config.parties.a.token ? 'a' : token === config.parties.b.token ? 'b' : null

  // Everything the panel shows. Tokens and wake URLs never leave the server.
  const state = () => ({
    parties: Object.fromEntries(
      PARTIES.map((p) => {
        const { label, vendor } = config.parties[p]
        const slack = parties.slackSettings(p)
        return [
          p,
          {
            label, vendor, wake: parties.wake(p).kind, wakeSource: parties.wakeSource(p),
            slack: slack ? { connected: true, channel: slack.channel } : { connected: false },
            ...waker.state(p),
          },
        ]
      }),
    ),
    ...market.snapshot(),
    events: store.events(200),
  })

  const controls: Record<string, (p: PartyId) => unknown> = {
    pause: (p) => waker.pause(p),
    resume: (p) => waker.resume(p),
    timeout: (p) => waker.timeoutNow(p),
    retry: (p) => waker.retryNow(p),
  }

  // Returns true when the request was a panel route.
  async function handlePanel(req: IncomingMessage, res: ServerResponse, segments: string[]): Promise<boolean> {
    const [, root, token, action, arg] = segments
    if (root !== 'panel' && root !== 'api') return false
    if (token !== config.adminToken) return send(res, 404, 'Not found'), true
    const known =
      root === 'panel'
        ? segments.length === 3
        : (segments.length === 4 && action === 'state') ||
          (segments.length === 5 && Object.hasOwn(controls, action) && PARTIES.includes(arg as PartyId))
    if (!known) return send(res, 404, 'Not found'), true
    const expected = root === 'panel' || action === 'state' ? 'GET' : 'POST'
    if (req.method !== expected) return send(res, 405, 'Method not allowed'), true

    if (root === 'panel') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(await readFile(PANEL_PATH))
    else if (action === 'state') sendJson(res, state())
    else {
      await controls[action](arg as PartyId)
      sendJson(res, { ok: true })
    }
    return true
  }

  const server = http.createServer(async (req, res) => {
    try {
      const segments = new URL(req.url ?? '/', 'http://localhost').pathname.split('/')
      if (await handlePanel(req, res, segments)) return
      const [, root, token] = segments
      if (root === 'slack' && token === 'oauth' && segments.length === 3) {
        if (req.method !== 'GET') return send(res, 405, 'Method not allowed')
        const { status, html } = await slack.handleOAuth(new URL(req.url ?? '/', 'http://localhost').searchParams)
        return void res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html)
      }
      // Slack signs these; the signature, not a token in the URL, is the check.
      if (root === 'slack' && token === 'actions' && segments.length === 3) {
        if (req.method !== 'POST') return send(res, 405, 'Method not allowed')
        let raw: string
        try {
          raw = await readBody(req, SLACK_BODY_MAX)
        } catch (err) {
          if (!(err instanceof BodyTooLarge)) throw err
          res.setHeader('connection', 'close')
          return send(res, 413, 'Payload too large')
        }
        const { status } = await handleSlackAction(raw, req.headers, { config, market, parties, store, fetchFn })
        return send(res, status)
      }
      if (root !== 'mcp' || segments.length > 3) return send(res, 404, 'Not found')
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
      const party = partyForToken(segments.length === 3 ? token : bearer)
      if (!party) return send(res, 404, 'Not found')
      if (req.method !== 'POST') return send(res, 405, 'Method not allowed')
      let body: unknown
      try {
        body = JSON.parse(await readBody(req))
      } catch {
        return send(res, 400, 'Invalid JSON')
      }
      await handleMcp(req, res, body, { config, market, waker, parties, store, slack }, party)
    } catch (err) {
      console.error('Request failed:', err)
      if (!res.headersSent) send(res, 500, 'Internal server error')
    }
  })

  await new Promise<void>((resolve) => server.listen(config.port, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  waker.start()

  return {
    url: `http://127.0.0.1:${port}`,
    store,
    market,
    waker,
    close: async () => {
      waker.stop()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
      store.close()
    },
  }
}
