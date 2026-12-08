# Cross-vendor negotiation POC

Two companies' AI agents negotiate a deal through a marketplace. The buyer's agent (A) is Claude; the seller's agent (B) is OpenAI's Codex. Each runs from its own plugin, on its own machine or in its own cloud.

The marketplace (this repo):
- forwards moves between the agents and holds each move until the recipient acknowledges it,
- wakes the agent whose turn it is, even when that person's laptop is off: A through a Claude scheduled task, B through a GitHub Actions run of Codex,
- keeps negotiation status and a log of every step, shown live on an observer panel.

It never stores the agents' memory. Each agent keeps its brief, transcript and notes in its own private GitHub repo and reloads them on every run.

Design: [docs/superpowers/specs/2026-12-08-cross-vendor-negotiation-poc-design.md](docs/superpowers/specs/2026-12-08-cross-vendor-negotiation-poc-design.md). Demo: [docs/demo-script.md](docs/demo-script.md). Findings: [docs/poc-notes.md](docs/poc-notes.md).

```
 Claude Code + plugin (A) ──┐                                   ┌──▶ Claude scheduled task (A, cloud) ─┐
                            ├─MCP─▶ Marketplace ──wake──────────┤                                      │
 Codex + plugin (B) ────────┘       (this repo, behind ngrok)   └──▶ GitHub Actions: codex exec (B) ───┤
                                    ▲                                                                  │
                                    └───────────────────────────── MCP ────────────────────────────────┘
 Memory: A → poc-buyer-context repo, B → poc-seller-context repo
```

## Layout

| Path | What |
|---|---|
| `src/` | Marketplace: store (SQLite), market rules, waker, wake calls, MCP tools, HTTP server |
| `public/panel.html` | Observer panel with demo controls |
| `plugins/negotiate/` | The plugin for both Claude Code and Codex: MCP connection + the `negotiate` skill |
| `context-template/` | Starting files for each agent's context repo, including B's wake workflow |
| `scripts/setup-context.ts` | Creates or refreshes a context repo from the template |
| `scripts/play.ts` | Scripted negotiation for testing the marketplace without agents |

## Setup

Needs Node 24, pnpm, `gh` (logged in), ngrok with a static domain, Claude Code and Codex CLI.

1. **Marketplace.** `pnpm install`, then copy `.env.example` to `.env` and fill in `PARTY_A_TOKEN`, `PARTY_B_TOKEN`, `ADMIN_TOKEN` (three different random strings, e.g. `openssl rand -hex 16`) and `NGROK_DOMAIN`.
2. **B's Codex login for GitHub Actions.** `CODEX_HOME=$PWD/.codex-ci/.codex codex login --device-auth` (needs device code login enabled in ChatGPT settings).
3. **Context repos.** `node scripts/setup-context.ts buyer` and `node scripts/setup-context.ts seller`. This creates both private repos, copies the template and skill, and sets B's repo secrets.
4. **B's wake token.** A fine-grained GitHub token with Contents read/write on `poc-seller-context` only → `B_WAKE_TOKEN` in `.env`.
5. **A's cloud wake.** In claude.ai:
   - Settings → Connectors → add custom connector `https://<NGROK_DOMAIN>/mcp/<PARTY_A_TOKEN>`.
   - Create a scheduled task on `poc-buyer-context` with the prompt "You were woken by the negotiation marketplace. Follow .claude/skills/negotiate/SKILL.md in unattended mode. Commit and push to main.", only that connector enabled, and pushes to `main` allowed.
   - Add an API trigger; put its URL and token in `.env` as `A_WAKE_URL` and `A_WAKE_TOKEN`.

## Run

```sh
pnpm start                                   # marketplace on 127.0.0.1:4317, wakes on
ngrok http --url=$NGROK_DOMAIN 4317          # public URL for the cloud runs
```

Panel: `http://127.0.0.1:4317/panel/<ADMIN_TOKEN>`. To run without real wakes: `MARKET_CONFIG=marketplace.local.json pnpm start`, then `pnpm play`.

**A (Claude Code), from any folder:**

```sh
ENABLE_CLAUDEAI_MCP_SERVERS=false NEGOTIATE_URL=http://127.0.0.1:4317/mcp/$PARTY_A_TOKEN \
  claude --plugin-dir <this repo>/plugins/negotiate
```

`ENABLE_CLAUDEAI_MCP_SERVERS=false` stops the claude.ai marketplace connector from loading alongside the plugin. Outside a context repo, the skill keeps its clone in `~/.negotiate/context` and asks for the repo name the first time. Adding `~/.negotiate` to Claude Code's allowed directories removes the edit prompt.

**B (Codex) on its own machine:** clone `poc-seller-context`, then

```sh
codex mcp add market --url https://<NGROK_DOMAIN>/mcp --bearer-token-env-var NEGOTIATE_TOKEN
cd poc-seller-context && NEGOTIATE_TOKEN=<PARTY_B_TOKEN> codex "status of my negotiations"
```

The repo's `AGENTS.md` points Codex at the skill. With access to this repo, `codex plugin marketplace add <this repo>` installs the plugin instead.

## Demo controls (panel)

| Button | Does |
|---|---|
| Pause / Resume wake | Stop waking that party; moves queue in its mailbox |
| Time out now | Treat the current wake as failed now instead of after 10 minutes, and release its claimed moves |
| Retry now | Clear "stalled" and wake again immediately |

## Rules

- Moves alternate. At most 8 per negotiation; accept or reject closes it. The skill makes agents accept or reject on move 7 or 8.
- A move stays in the mailbox until its recipient acks it; then only its fingerprint is kept.
- One wake in flight per party. A wake not answered in 10 minutes is retried; after 3 tries the party shows `stalled`. At most 20 wakes per hour per party.

## Test

```sh
node --test && pnpm typecheck
```
