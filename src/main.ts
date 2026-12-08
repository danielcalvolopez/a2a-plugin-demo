import { existsSync } from 'node:fs'
import { loadConfig } from './config.ts'
import { startServer } from './server.ts'

if (existsSync('.env')) process.loadEnvFile('.env')

const config = loadConfig(process.env.MARKET_CONFIG ?? 'marketplace.config.json', process.env)
const app = await startServer(config)
console.log(`Marketplace on ${app.url}. Panel: ${app.url}/panel/${config.adminToken}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().finally(() => process.exit(0)))
}
