import { readFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handleMcp, handleObserver } from './mcp.ts'
import { Relay } from './relay.ts'
import { Store } from './store.ts'
import { Waker } from './waker.ts'
import type { App, Config, ObserverState, PartyId } from './types.ts'

const send = (res: ServerResponse, status: number, text = '') => {
  res.writeHead(status, { 'content-type': 'text/plain' }).end(text)
}

const PANEL_PATH = path.resolve(import.meta.dirname, '../public/panel.html')

const pick = ({ label, vendor }: { label: string; vendor: string }) => ({ label, vendor })

const sendJson = (res: ServerResponse, body: unknown) => {
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body))
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

export async function startServer(config: Config): Promise<App> {
  const store = new Store(config.dbPath)
  const relay = new Relay(config, store)
  const waker = new Waker(config, store, relay)
  relay.onMessage = () => waker.messageStored()

  const partyIds = Object.keys(config.parties) as PartyId[]

  const state = () => ({
    paused: waker.paused,
    closed: relay.isClosed(),
    parties: Object.fromEntries(
      partyIds.map((p) => {
        const { label, vendor, brief } = config.parties[p]
        const entry = { label, vendor, brief, notes: store.notes(p), running: waker.isRunning(p), run: store.latestRun(p) }
        return [p, entry]
      }),
    ),
    messages: store.messages(),
    events: store.events(),
  })

  // Read-only: no tokens, briefs or notes, and no events recorded.
  const observerState = (): ObserverState => ({
    thread: store.messages().map(({ id, sender, text, done, created_at }) => ({ id, from: sender, text, done, created_at })),
    closed: relay.isClosed(),
    turn: relay.whoseTurn(),
    paused: waker.paused,
    running: partyIds.filter((p) => waker.isRunning(p)),
    events: store.events().slice(-20),
    parties: { a: pick(config.parties.a), b: pick(config.parties.b) },
  })

  const actions: Record<string, () => void> = {
    reset: () => waker.reset(),
    pause: () => waker.pause(),
    resume: () => waker.resume(),
  }

  // Returns true when the request was a panel route (handled, or answered with 404/405).
  async function handlePanel(req: IncomingMessage, res: ServerResponse, segments: string[]): Promise<boolean> {
    const [, root, token, action, arg] = segments
    if (root !== 'panel' && root !== 'api') return false
    if (token !== config.adminToken) return send(res, 404, 'Not found'), true

    const expected = root === 'panel' ? 'GET' : action === 'state' ? 'GET' : 'POST'
    const known =
      root === 'panel'
        ? segments.length === 3
        : (segments.length === 4 && (action === 'state' || Object.hasOwn(actions, action))) ||
          (segments.length === 5 && (action === 'kill' || action === 'prompt') && partyIds.includes(arg as PartyId))
    if (!known) return send(res, 404, 'Not found'), true
    if (req.method !== expected) return send(res, 405, 'Method not allowed'), true

    if (root === 'panel') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(await readFile(PANEL_PATH))
    } else if (action === 'state') {
      sendJson(res, state())
    } else if (action === 'prompt') {
      let text: unknown
      try {
        text = (JSON.parse(await readBody(req)) as { text?: unknown }).text
      } catch {
        return send(res, 400, 'Invalid JSON'), true
      }
      const prompt = typeof text === 'string' ? text.trim() : ''
      if (!prompt) return send(res, 400, 'prompt must not be empty'), true
      if (prompt.startsWith('-')) return send(res, 400, 'prompt must not start with "-"'), true
      const p = arg as PartyId
      if (waker.isRunning(p)) return res.writeHead(409, { 'content-type': 'application/json' }).end('{"busy":true}'), true
      store.addEvent('prompt', p, prompt)
      sendJson(res, waker.runParty(p, prompt, 'prompt'))
    } else {
      if (action === 'kill') waker.kill(arg as PartyId)
      else actions[action]()
      sendJson(res, { ok: true })
    }
    return true
  }

  const server = http.createServer(async (req, res) => {
    try {
      const segments = new URL(req.url ?? '/', 'http://localhost').pathname.split('/')
      if (await handlePanel(req, res, segments)) return
      const [, root, token] = segments
      const party = segments.length === 3 && root === 'mcp' ? relay.partyForToken(token) : null
      // The observer token comes in the path (/observe/<token>) or, for clients that cannot template a URL, as a bearer header on /observe.
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
      const observerToken = root !== 'observe' ? undefined : segments.length === 3 ? token : segments.length === 2 ? bearer : undefined
      const isObserver = !!config.observerToken && observerToken === config.observerToken
      if (!party && !isObserver) return send(res, 404, 'Not found')
      if (req.method !== 'POST') return send(res, 405, 'Method not allowed')

      let body: unknown
      try {
        body = JSON.parse(await readBody(req))
      } catch {
        return send(res, 400, 'Invalid JSON')
      }
      if (party) await handleMcp(req, res, body, relay, party)
      else await handleObserver(req, res, body, observerState)
    } catch (err) {
      console.error('Request failed:', err)
      if (!res.headersSent) send(res, 500, 'Internal server error')
    }
  })

  await new Promise<void>((resolve) => server.listen(config.port, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  return {
    url: `http://127.0.0.1:${port}`,
    store,
    relay,
    waker,
    close: async () => {
      await waker.killAll()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
      store.close()
    },
  }
}
