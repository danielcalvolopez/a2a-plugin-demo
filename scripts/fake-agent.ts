import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { WAKE_PROMPT } from '../src/waker.ts'

const [mode, prompt = ''] = process.argv.slice(2)
console.log(`ENV_KEYS=${Object.keys(process.env).sort().join(',')}`)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const sleepMatch = /^FAKE:sleep:(\d+)/.exec(prompt)
if (sleepMatch) {
  await sleep(Number(sleepMatch[1]))
  process.exit(0)
}

const relayConfig = JSON.parse(fs.readFileSync(fs.existsSync('mcp.json') ? 'mcp.json' : '.agents/mcp_config.json', 'utf8')).mcpServers.relay
const url = (relayConfig.url ?? relayConfig.serverUrl) as string
const client = new Client({ name: `fake-${mode}`, version: '1.0.0' })
await client.connect(new StreamableHTTPClientTransport(new URL(url)))
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const res: any = await client.callTool({ name, arguments: args })
  return JSON.parse(res.content[0].text)
}

const reply = async () => {
  const view = await call('check_messages')
  if (!view.your_turn) return
  const n = view.thread.length + 1
  await call('send_message', { text: `reply ${n}`, last_seen_id: view.last_message_id, done: view.thread.length >= 4 })
  await call('save_notes', { text: `replied ${n}` })
}

if (prompt !== WAKE_PROMPT && !prompt.startsWith('Start')) {
  const view = await call('check_messages')
  console.log(`SUMMARY: ${view.thread.length} messages`)
} else if (mode === 'reply') {
  await reply()
} else if (mode === 'silent') {
  await call('check_messages')
} else if (mode === 'hang-once') {
  if (fs.existsSync('.hung')) {
    await reply()
  } else {
    fs.writeFileSync('.hung', '')
    await call('check_messages')
    const child = spawn('sleep', ['600'], { stdio: 'ignore' })
    console.log(`CHILD_PID=${child.pid}`)
    setInterval(() => {}, 1000)
    await new Promise(() => {})
  }
}
await client.close()
process.exit(0)
