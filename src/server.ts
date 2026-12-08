import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { makeFire } from './fire.ts'
import { Market } from './market.ts'
import { handleMcp } from './mcp.ts'
import { Store } from './store.ts'
import type { Config, PartyId } from './types.ts'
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

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

export async function startServer(config: Config, fire: Fire = makeFire(config)): Promise<App> {
  const store = new Store(config.dbPath)
  const market = new Market(config, store)
  const waker = new Waker(config, store, market, fire)
  const partyForToken = (token: string | undefined): PartyId | null =>
    !token ? null : token === config.parties.a.token ? 'a' : token === config.parties.b.token ? 'b' : null

  const server = http.createServer(async (req, res) => {
    try {
      const segments = new URL(req.url ?? '/', 'http://localhost').pathname.split('/')
      const [, root, token] = segments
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
      await handleMcp(req, res, body, market, party)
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
