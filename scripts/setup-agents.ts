import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { PartyId } from '../src/types.ts'

const fail = (msg: string): never => {
  console.error(msg)
  process.exit(1)
}

if (!existsSync('.env')) fail('Missing .env. Copy .env.example to .env and fill in the tokens.')
process.loadEnvFile('.env')

const tokenVars: Record<PartyId, string> = { a: 'PARTY_A_TOKEN', b: 'PARTY_B_TOKEN' }
for (const v of Object.values(tokenVars)) if (!process.env[v]) fail(`${v} is not set in .env. Nothing written.`)

const port = process.env.RELAY_PORT || '4317'

const templates: string[] = []
const walk = (dir: string) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (entry.name.endsWith('.template.json')) templates.push(full)
  }
}
walk('agents')

const outputs = templates.map((file) => {
  const party = path.relative('agents', file).split(path.sep)[0]
  if (party !== 'a' && party !== 'b') return fail(`Template ${file} is not under agents/a or agents/b.`)
  const url = `http://127.0.0.1:${port}/mcp/${process.env[tokenVars[party]]}`
  return { out: file.replace('.template.json', '.json'), text: readFileSync(file, 'utf8').replaceAll('{{RELAY_URL}}', url) }
})

for (const { out, text } of outputs) {
  writeFileSync(out, text)
  console.log(`Wrote ${out}`)
}

// A party with a private home still needs the macOS login keychain for its subscription sign-in.
const parties: { home?: string }[] = Object.values(JSON.parse(readFileSync('relay.config.json', 'utf8')).parties)
for (const { home } of parties) {
  if (!home || process.platform !== 'darwin') continue
  const link = path.join(home, 'Library', 'Keychains')
  if (existsSync(link)) continue
  mkdirSync(path.dirname(link), { recursive: true })
  symlinkSync(path.join(process.env.HOME ?? '', 'Library', 'Keychains'), link)
  console.log(`Linked ${link} to the login keychain`)
}
