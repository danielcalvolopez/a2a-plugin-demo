import { existsSync } from 'node:fs'
import { loadConfig } from './config.ts'
import { startServer } from './server.ts'

if (existsSync('.env')) process.loadEnvFile('.env')

const config = loadConfig(process.env.RELAY_CONFIG ?? 'relay.config.json', process.env)
const app = await startServer(config)
console.log(`Relay listening. Panel: ${app.url}/panel/${config.adminToken}`)
app.waker.wakeNext()
