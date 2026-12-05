import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handleMcp } from './mcp.ts'
import { Relay } from './relay.ts'
import { Store } from './store.ts'
import { Waker } from './waker.ts'
import type { App, Config } from './types.ts'

const send = (res: ServerResponse, status: number, text = '') => {
  res.writeHead(status, { 'content-type': 'text/plain' }).end(text)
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

  const server = http.createServer(async (req, res) => {
    try {
      const segments = new URL(req.url ?? '/', 'http://localhost').pathname.split('/')
      const party = segments.length === 3 && segments[1] === 'mcp' ? relay.partyForToken(segments[2]) : null
      if (!party) return send(res, 404, 'Not found')
      if (req.method !== 'POST') return send(res, 405, 'Method not allowed')

      let body: unknown
      try {
        body = JSON.parse(await readBody(req))
      } catch {
        return send(res, 400, 'Invalid JSON')
      }
      await handleMcp(req, res, body, relay, party)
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
