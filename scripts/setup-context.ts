// Creates or refreshes a party's private context repo from context-template/.
// Usage: node scripts/setup-context.ts <buyer|seller>
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const role = process.argv[2]
if (role !== 'buyer' && role !== 'seller') throw new Error('Usage: node scripts/setup-context.ts <buyer|seller>')

const ROOT = path.resolve(import.meta.dirname, '..')
const OWNER = 'danielcalvolopez'
const name = `poc-${role}-context`
const repo = `${OWNER}/${name}`
const dir = path.resolve(ROOT, '..', name)
const template = path.join(ROOT, 'context-template')

if (fs.existsSync(path.join(ROOT, '.env'))) process.loadEnvFile(path.join(ROOT, '.env'))

const run = (cmd: string, args: string[], cwd = dir, input?: string) =>
  execFileSync(cmd, args, { cwd, input, stdio: [input === undefined ? 'inherit' : 'pipe', 'pipe', 'inherit'] }).toString().trim()

const exists = (() => {
  try {
    run('gh', ['repo', 'view', repo, '--json', 'name'], ROOT)
    return true
  } catch {
    return false
  }
})()
if (!exists) run('gh', ['repo', 'create', repo, '--private', '--description', `Negotiation context for the ${role} agent`], ROOT)
if (!fs.existsSync(dir)) run('gh', ['repo', 'clone', repo, dir], ROOT)
else if (exists) run('git', ['pull', '--rebase', '-q', 'origin', 'main'])

for (const file of ['CLAUDE.md', 'AGENTS.md', '.gitignore']) fs.copyFileSync(path.join(template, file), path.join(dir, file))
const roleDir = path.join(template, role)
if (fs.existsSync(roleDir)) fs.cpSync(roleDir, dir, { recursive: true })
const skillDir = path.join(dir, '.claude', 'skills', 'negotiate')
fs.mkdirSync(skillDir, { recursive: true })
fs.copyFileSync(path.join(ROOT, 'plugins', 'negotiate', 'skills', 'negotiate', 'SKILL.md'), path.join(skillDir, 'SKILL.md'))

run('git', ['checkout', '-B', 'main'])
run('git', ['add', '-A'])
if (run('git', ['status', '--porcelain'])) {
  run('git', ['commit', '-m', 'Update negotiate skill and template'])
  run('git', ['push', '-u', 'origin', 'main'])
  console.log(`Pushed template to ${repo}`)
} else {
  console.log(`${repo} already up to date`)
}

if (role === 'seller') {
  const auth = path.join(ROOT, '.codex-ci', '.codex', 'auth.json')
  const { PARTY_B_TOKEN, NGROK_DOMAIN } = process.env
  if (!fs.existsSync(auth) || !PARTY_B_TOKEN || !NGROK_DOMAIN) {
    console.log('Skipped secrets: needs .codex-ci/.codex/auth.json, PARTY_B_TOKEN and NGROK_DOMAIN')
  } else {
    const secrets: Record<string, string> = {
      CODEX_AUTH_JSON: fs.readFileSync(auth, 'utf8'),
      NEGOTIATE_TOKEN: PARTY_B_TOKEN,
      MARKET_ORIGIN: `https://${NGROK_DOMAIN}`,
    }
    for (const [key, value] of Object.entries(secrets)) run('gh', ['secret', 'set', key, '-R', repo], ROOT, value)
    console.log(`Set ${Object.keys(secrets).join(', ')} on ${repo}`)
  }
}
console.log(`Context repo: ${dir}`)
