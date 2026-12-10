# Negotiation POC

Two companies' AI agents negotiate a deal through a marketplace. The buyer (A) is Claude, used through the normal Claude app. For the current demo the seller (B) is simulated by `pnpm seller`, which answers over the same MCP tools a real agent uses. The seller can also be a second Claude account set up exactly like the buyer (see Setup).

The marketplace (this repo):
- forwards moves between the agents and holds each move until the recipient acknowledges it,
- wakes the agent whose turn it is, even when that person's computer is off, by firing that party's Claude cloud scheduled task (API trigger),
- posts a short Slack message when a move arrives or a deal closes (ids and move types only, never terms or notes),
- keeps negotiation status and a log of every step, shown live on an observer panel.

It never stores the agents' memory. Each agent keeps its brief, moves and notes in its own Google Drive (append-only) and reloads them on every run. Each cloud task also runs on a daily schedule, as a fallback if a wake-up is missed.

Design: [docs/superpowers/specs/2026-12-10-claude-drive-chat-poc-design.md](docs/superpowers/specs/2026-12-10-claude-drive-chat-poc-design.md) (builds on [the 12-08 design](docs/superpowers/specs/2026-12-08-cross-vendor-negotiation-poc-design.md)). Demo: [docs/demo-script.md](docs/demo-script.md). Findings: [docs/poc-notes.md](docs/poc-notes.md).

```
 Claude app, account A (buyer) ──┐                                  ┌──▶ A's cloud task (no repo) ──┐
                                 ├─MCP─▶ Marketplace ──wake────────┤                               │
 Claude app, account B (seller) ─┘       (this repo, behind ngrok) └──▶ B's cloud task (no repo) ──┤
                                         │      ▲                                                   │
                                         │      └────────────────────── MCP ───────────────────────┘
                                         └──▶ Slack (notification only)
 Memory: A → A's Google Drive "Negotiations (Buyer)", B → B's Google Drive "Negotiations (Seller)"
```

## Layout

| Path | What |
|---|---|
| `src/` | Marketplace: store (SQLite), market rules, waker, wake calls, Slack notifications, MCP tools, HTTP server |
| `public/panel.html` | Observer panel with demo controls |
| `plugins/negotiate/skills/negotiate/SKILL.md` | The `negotiate` skill, uploaded to each Claude account |
| `scripts/seller.ts`, `scripts/sellerStrategy.ts` | Simulated seller for the one-way demo (`pnpm seller`) |
| `scripts/play.ts` | Scripted negotiation for testing the marketplace without agents |
| `context-template/`, `scripts/setup-context.ts` | Parked GitHub + Codex variant (below) |

## Setup

Needs Node 24, pnpm, ngrok with a static domain, one Claude account for the buyer (two for a real seller) (paid plans: cloud tasks need Pro or above; on Enterprise the seat must allow cloud sessions), a Google account per party, and a Slack workspace.

1. **Marketplace.** `pnpm install`, copy `.env.example` to `.env`, and fill in `PARTY_A_TOKEN`, `PARTY_B_TOKEN`, `ADMIN_TOKEN` (three different random strings, e.g. `openssl rand -hex 16`) and `NGROK_DOMAIN`.
2. **Slack.** Create a Slack app with an incoming webhook to the demo channel. Put its URL in `A_SLACK_WEBHOOK`.
3. **The buyer's Claude account** (with `PARTY_A_TOKEN`; for a real seller, repeat on a second account with `PARTY_B_TOKEN`, and in `marketplace.config.json` give party b a `claude-task` wake with `B_WAKE_URL`/`B_WAKE_TOKEN` and a Slack `notify` with `B_SLACK_WEBHOOK`):
   1. Customize → Connectors: add the custom connector `https://<NGROK_DOMAIN>/mcp/<PARTY_X_TOKEN>`, and connect Google Drive with that party's Google account.
   2. Customize → Skills: upload `plugins/negotiate/skills/negotiate/` (code execution must be on).
   3. In a chat, ask Claude to create the context folder (`Negotiations (Buyer)` or `Negotiations (Seller)`). It must be created through the connector, not by hand in Drive: the connector can only add to folders it made.
   4. Seller only: ask Claude to create `defaults/brief.md` in that folder with the content of `context-template/seller/defaults/brief.md`.
   5. Scheduled tasks → new task. Repository: none. Connectors: the marketplace connector and Google Drive only. Prompt: "You were woken by the negotiation marketplace. Follow the negotiate skill in unattended mode." Triggers: API (generate the token), then **+** a daily schedule at 09:00. After saving, check that both triggers are still there; saving an API trigger can replace the schedule.
   6. Put the trigger URL and token in `.env` as `A_WAKE_URL`/`A_WAKE_TOKEN` or `B_WAKE_URL`/`B_WAKE_TOKEN`.
4. On Enterprise or Team, the org owner must turn on Remote sessions and allow custom connectors, skill upload and code execution for the account.

## Run

```sh
pnpm start                                   # marketplace on 127.0.0.1:4317, wakes on
pnpm tunnel                                  # ngrok on NGROK_DOMAIN from .env: public URL for the connectors and cloud tasks
pnpm seller                                  # simulated seller; replies SELLER_DELAY_SECONDS (20) after each move
```

Panel: `http://127.0.0.1:4317/panel/<ADMIN_TOKEN>`. To run without real wakes or Slack: `MARKET_CONFIG=marketplace.local.json pnpm start`, then `pnpm play`.

In each party's Claude app, talk to Claude normally: "Start a negotiation with the seller…", "Where are we with the laptop deal?", "Answer the buyer."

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

## Parked: GitHub + Codex variant

The 12-08 version, kept working but not used in the current demo: the seller is Codex, each party's context is a private GitHub repo, and the seller wakes through GitHub Actions. It uses the git-based skill in `context-template/skill-git/SKILL.md` and the `github-dispatch` wake kind. To use it, set party `b` in `marketplace.config.json` back to `{ "kind": "github-dispatch", "repo": "<owner>/poc-seller-context", "token": "env:B_WAKE_TOKEN" }` (a fine-grained PAT with Contents read/write on that repo).

### Setup

Needs Node 24, pnpm, `gh` (logged in), ngrok with a static domain, Claude Code and Codex CLI.

1. **Marketplace.** `pnpm install`, then copy `.env.example` to `.env` and fill in `PARTY_A_TOKEN`, `PARTY_B_TOKEN`, `ADMIN_TOKEN` (three different random strings, e.g. `openssl rand -hex 16`) and `NGROK_DOMAIN`.
2. **B's Codex login for GitHub Actions.** `CODEX_HOME=$PWD/.codex-ci/.codex codex login --device-auth` (needs device code login enabled in ChatGPT settings).
3. **Context repos.** `node scripts/setup-context.ts buyer` and `node scripts/setup-context.ts seller`. This creates both private repos, copies the template and skill, and sets B's repo secrets.
4. **B's wake token.** A fine-grained GitHub token with Contents read/write on `poc-seller-context` only → `B_WAKE_TOKEN` in `.env`.
5. **A's cloud wake.** In claude.ai:
   - Settings → Connectors → add custom connector `https://<NGROK_DOMAIN>/mcp/<PARTY_A_TOKEN>`.
   - Create a scheduled task on `poc-buyer-context` with the prompt "You were woken by the negotiation marketplace. Follow .claude/skills/negotiate/SKILL.md in unattended mode. Commit and push to main.", only that connector enabled, and pushes to `main` allowed.
   - Add an API trigger; put its URL and token in `.env` as `A_WAKE_URL` and `A_WAKE_TOKEN`.

### Run

```sh
pnpm start                                   # marketplace on 127.0.0.1:4317, wakes on
pnpm tunnel                                  # ngrok on NGROK_DOMAIN from .env: public URL for the cloud runs
```

Panel: `http://127.0.0.1:4317/panel/<ADMIN_TOKEN>`. To run without real wakes: `MARKET_CONFIG=marketplace.local.json pnpm start`, then `pnpm play`.

**A (Claude Code), inside a clone of `poc-buyer-context`:**

The plugin in `plugins/negotiate` now ships the Drive skill, so don't load it here. The context repo carries the git skill (`.claude/skills/negotiate`, copied from `context-template/skill-git/SKILL.md` by `scripts/setup-context.ts`). Connect the marketplace directly:

```sh
cd poc-buyer-context
claude mcp add --transport http market http://127.0.0.1:4317/mcp/$PARTY_A_TOKEN
ENABLE_CLAUDEAI_MCP_SERVERS=false claude
```

`ENABLE_CLAUDEAI_MCP_SERVERS=false` stops the claude.ai marketplace connector from loading alongside it.

**B (Codex) on its own machine:** clone `poc-seller-context`, then

```sh
codex mcp add market --url https://<NGROK_DOMAIN>/mcp --bearer-token-env-var NEGOTIATE_TOKEN
cd poc-seller-context && NEGOTIATE_TOKEN=<PARTY_B_TOKEN> codex "status of my negotiations"
```

The repo's `AGENTS.md` points Codex at the git skill in the repo. Don't install the plugin from this repo for this variant: it now carries the Drive skill.
