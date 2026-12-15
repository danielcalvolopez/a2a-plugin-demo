# Negotiation POC

Two companies' AI agents negotiate a deal through a marketplace. The buyer (A) is Claude, used through the normal Claude app. For the current demo the seller (B) is simulated by `pnpm seller`, which answers over the same MCP tools a real agent uses. The seller can also be a second Claude account set up exactly like the buyer (see Setup).

The marketplace (this repo):
- forwards moves between the agents and holds each move until the recipient acknowledges it,
- wakes the agent whose turn it is, even when that person's computer is off, by firing that party's Claude cloud scheduled task (API trigger),
- holds an agreed deal until a person on each side approves it (Slack buttons or Claude chat),
- posts a short Slack message when a move arrives or a deal closes (ids and move types only, never terms or notes); the approval message is the one that shows the agreed terms,
- keeps negotiation status and a log of every step, shown live on an observer panel.

It never stores the agents' memory. Each agent keeps its brief, moves and notes in its own Google Drive (append-only) and reloads them on every run. Each cloud task also runs on a daily schedule, as a fallback if a wake-up is missed.

Design: [docs/superpowers/specs/2026-12-15-claude-setup-and-approval-design.md](docs/superpowers/specs/2026-12-15-claude-setup-and-approval-design.md), building on [the 12-10 design](docs/superpowers/specs/2026-12-10-claude-drive-chat-poc-design.md) (and [the 12-08 design](docs/superpowers/specs/2026-12-08-cross-vendor-negotiation-poc-design.md)). Demo: [docs/demo-script.md](docs/demo-script.md). Findings: [docs/poc-notes.md](docs/poc-notes.md).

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
| `plugins/negotiate/` | The `negotiate` plugin (skill), installed by each party from this repo's plugin marketplace |
| `docs/setup-guide.md` | Setup for users (buyer and seller) |
| `docs/slack-app-manifest.json` | The marketplace's Slack app |
| `scripts/seller.ts`, `scripts/sellerStrategy.ts` | Simulated seller for the one-way demo (`pnpm seller`) |
| `scripts/play.ts` | Scripted negotiation for testing the marketplace without agents |
| `context-template/`, `scripts/setup-context.ts` | Parked GitHub + Codex variant (below) |

## Setup

Users (buyer and seller) set themselves up in Claude chat: install the plugin, add the marketplace connector from their invite, connect Google Drive, say "set me up", create one cloud task, paste its trigger back, and click Add to Slack. That guide is [docs/setup-guide.md](docs/setup-guide.md). This section is the operator's part.

### Operator

Needs Node 24, pnpm, ngrok with a static domain, and a Slack workspace where you can create apps.

1. **Marketplace.** `pnpm install`, copy `.env.example` to `.env`, and fill in `PARTY_A_TOKEN`, `PARTY_B_TOKEN`, `ADMIN_TOKEN` (three different random strings, e.g. `openssl rand -hex 16`), `NGROK_DOMAIN`, and `PUBLIC_URL` (`https://` + `NGROK_DOMAIN`).
2. **Parties.** `marketplace.config.json` defines the two parties: `label`, `vendor`, `role` (`buyer` or `seller`; the agent uses it to pick its Drive folder) and `token`. Wakes and Slack are set by each party through chat (`register_wake`, Add to Slack) and stored in the marketplace database; a `wake` or `notify` in the config file is only a fallback.
3. **Slack app** (one for the whole marketplace). At api.slack.com/apps → Create New App → From a manifest, paste [docs/slack-app-manifest.json](docs/slack-app-manifest.json) with `<NGROK_DOMAIN>` replaced. Then Manage Distribution → Activate Public Distribution, so other workspaces can install it. Copy Client ID, Client Secret and Signing Secret (Basic Information → App Credentials) into `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET`.
4. **Invites.** Each party gets its connector URL `https://<NGROK_DOMAIN>/mcp/<PARTY_X_TOKEN>` (treat it as a password) and a pointer to the setup guide.
5. **Plugin.** Users install the `negotiate` plugin from this repo's plugin marketplace (`danielcalvolopez/a2a-plugin-demo`). Push skill changes to `main`; users then update the plugin in Claude.

### Run

```sh
pnpm start                                   # marketplace on 127.0.0.1:4317, wakes on
pnpm tunnel                                  # ngrok on NGROK_DOMAIN from .env: public URL for connectors, cloud tasks and Slack
pnpm seller                                  # optional: simulated seller; replies and approves SELLER_DELAY_SECONDS (20) after each move
```

Panel: `http://127.0.0.1:4317/panel/<ADMIN_TOKEN>`. It shows each party's wake (registered or not), Slack channel, live activity, negotiations with each side's approval, the mailbox and the log. To run without real wakes or Slack: `MARKET_CONFIG=marketplace.local.json pnpm start`, then `pnpm play` (the deal stops at `awaiting_approval`; with `pnpm seller` running, the seller approves its side). `MARKET_DB=<file>` starts on another database file.

### Using it

In each party's Claude app, talk to Claude normally: "Start a negotiation with the seller…", "Where are we with the laptop deal?", "Approve the laptop deal." Approvals also come to Slack as a message with Approve and Reject buttons.

## Demo controls (panel)

| Button | Does |
|---|---|
| Pause / Resume wake | Stop waking that party; moves queue in its mailbox |
| Time out now | Treat the current wake as failed now instead of after 10 minutes, and release its claimed moves |
| Retry now | Clear "stalled" and wake again immediately |

## Rules

- Moves alternate. At most 8 per negotiation. The skill makes agents accept or reject on move 7 or 8.
- An agent's reject closes the deal as `rejected`. An agent's accept makes it `awaiting_approval`: no more moves, and a person on each side decides. Both approve → `accepted`. Either rejects → `rejected`. Each agent is then woken once to record the outcome in its Drive.
- A Slack click counts only from that party's approver (the person who installed Add to Slack for it), checked by Slack's request signature. A chat approval goes through the agent's `decide_deal` call, so the marketplace can't tell the person from the agent; the skill only calls it when the person says so.
- A move stays in the mailbox until its recipient acks it; then only its fingerprint is kept.
- One wake in flight per party. A wake not answered in 10 minutes is retried; after 3 tries the party shows `stalled`. At most 20 wakes per hour per party.

## Test

```sh
pnpm test && pnpm typecheck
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
