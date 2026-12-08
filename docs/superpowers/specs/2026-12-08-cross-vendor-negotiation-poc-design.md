# Cross-vendor negotiation POC: design

Date: 2026-12-08. Demo due: Thursday 2026-12-10.

## Why

At the 2026-12-08 standup, Gedi, Anand and Daniel agreed that the current relay demo no longer fits. The relay runs both agents on one laptop and owns the thread. The team wants a proof of concept of the real flow instead. Two agents from different vendors (Claude and OpenAI) negotiate through a marketplace middleman. Each agent keeps its own context, wakes itself when a move arrives, and carries on after being fully closed. This demo is the evidence for that architecture, built while the real marketplace APIs are still pending.

The loop it must show (from the meeting):

1. Agent A (Claude) sends a proposal through the marketplace.
2. The marketplace logs the proposal and shows it waiting for a response.
3. Agent B (Codex, OpenAI) wakes itself and responds.
4. Agent A is fully closed, reopened, gets its context back, and continues.

It must also show these cases: a party's machine is off, a run is cut off mid-move, and context survives across sessions.

## Goals

- Two parties on different vendors: A = Claude Code (buyer), B = Codex CLI (seller). Each has its own plugin, built from one shared skill.
- A marketplace that holds negotiation IDs, parties, status, a lifecycle log, and each party's mailbox of moves not yet acknowledged. A web page shows all of this live.
- Waking with every laptop off. The marketplace wakes A through a Claude scheduled task's API trigger, and wakes B through GitHub `repository_dispatch` running Codex in GitHub Actions.
- Context in each party's own storage: a private GitHub repo per party under Daniel's GitHub account. It holds the brief, the transcript and the notes per negotiation.
- A human can open either agent locally at any time, ask where things stand, and continue from the repo.
- Batching: one wake handles every pending move for that party, across negotiations.
- Recovery: a run that dies before acknowledging is woken again, and a repeated move is never applied twice.

## Non-goals (for Thursday)

- A storage picker (Drive, Gmail, Claude Projects). The team deferred the choice. Both sides use git for Thursday because both woken environments (a Claude scheduled task and GitHub Actions) already start from a repo, so context is there with no connector or extra login. Git also gives move-by-move history and catches write conflicts. Drive on B would need a Google Cloud project, a service account and a Drive MCP server or API script, roughly half a day. The skill keeps "load context" and "save context" in one place so the storage can be swapped later. See the Drive check under Party A.
- A guided setup or onboarding skill. Gedi wants one later. For Thursday, setup is a scripted checklist.
- ChatGPT app or ChatGPT scheduled tasks. Writes through custom connectors need Business or Enterprise. Gemini is also out.
- Hash chains, encryption of moves, multiple tenants, a party registration UI, and deploying the marketplace to a cloud host.
- A scripted check of terms against the brief's limits. Codex once broke a seller brief in the old demo. Add the check if that happens again in rehearsal.

## Anti-goals

- A demo that only works because a laptop secretly stays on to run an agent. Every unattended move must come from a cloud run, either Claude's or GitHub's.
- The marketplace holding context: briefs, notes or full transcripts. It holds moves only until they are acknowledged, plus metadata.
- API keys. Both vendors use subscription logins: Claude Pro/Max, and the ChatGPT login for Codex.

## Constraints

- Deadline: Thursday 10 Dec. That leaves about 1.5 working days, with one builder (Daniel with Claude). Anand is not building. The plan is sequential.
- Format: the demo may be live or recorded, which hasn't been decided. Build for live: the observer page has controls to make each scenario quick (below), and some negotiations can be set up in advance.
- Two real machines: machine 1 (Daniel: marketplace and local Claude) and machine 2 (local Codex for B's human).
- Stack: Node 24 with native TypeScript (`node src/main.ts`), `node:sqlite`, `@modelcontextprotocol/sdk` and `zod`, as already used in this repo. No new dependencies without asking.
- Claude scheduled tasks (research preview, Pro or above):
  - API trigger: `POST https://api.anthropic.com/v1/claude_code/routines/{trig_id}/fire` with a Bearer token scoped to the task.
  - Body `{"text": ...}`, up to 65,536 characters, delivered as untrusted payload. No idempotency key.
  - Limits: 30 fires per hour per task, 100 per hour per account. Over the limit returns 429 with `Retry-After`.
  - API triggers and tokens can only be created in the claude.ai web UI.
  - The run clones the listed repo from its default branch. It loads `CLAUDE.md`, `.claude/skills/`, `.claude/settings.json` and `.mcp.json` from the repo, plus every claude.ai connector. User-level plugins are not loaded.
  - It pushes to a `claude/` branch unless the prompt names another branch.
  - Network access is "Limited" by default. Connector traffic doesn't go through that allowlist.
- Codex in GitHub Actions:
  - Logged in with ChatGPT by copying `~/.codex/auth.json` into a repo secret. This is the headless method in OpenAI's docs.
  - The copied login can expire. It should hold for two days. Refresh it by logging in again locally and updating the secret.
  - Each run takes roughly 30 to 60 seconds before Codex starts.
- Marketplace hosting: Daniel's laptop behind ngrok, which is already installed, with a static domain so connector URLs stay fixed. The laptop running the marketplace has to stay on. This only constrains the marketplace, never an agent.

## Approaches considered (how B wakes with its machine off)

| Option | Trade-off | Decision |
|---|---|---|
| Codex CLI in GitHub Actions, woken by `repository_dispatch` | Real cloud wake, ChatGPT login, same shape as Claude's (URL plus token, repo-based). Risks: login expiry, start-up delay | **Chosen** |
| Codex cloud woken by an `@codex` GitHub mention | Most native, but unproven: bot-account mentions, free plan, saving context through a PR | Rejected for Thursday |
| ChatGPT scheduled task (Gedi's hourly scan) | Hourly at best, and writes through custom connectors need Business or Enterprise | Rejected |
| Codex desktop automations or a local watcher | Only run with the machine on, which avoids the actual question | Rejected |

A uses the same pattern natively: a Claude scheduled task with an API trigger on A's repo.

## Architecture

```
 Machine 1 (Daniel)                      Marketplace (Daniel's laptop + ngrok)        GitHub (Daniel's account)
 Claude Code + negotiate plugin  ──MCP──▶ /mcp/<A token>                                poc-buyer-context  (A's context)
   cwd: clone of poc-buyer-context        - negotiations, status, lifecycle log         poc-seller-context (B's context
                                          - mailbox per party (until acked)                + wake workflow)
 Claude scheduled task (cloud)   ──MCP──▶ - wake engine ──fire──▶ Claude task API
   repo: poc-buyer-context                                 ──dispatch──▶ GitHub API ──▶ Actions: codex exec
 Machine 2 (optional, B's human)          /  (observer page)                                       ──MCP──▶ /mcp/<B token>
 Codex CLI + negotiate plugin
```

### Marketplace (this repo, rebuilt)

Rewrite `src/`. Keep the patterns of the existing MCP server code (streamable HTTP transport, guarded tool errors) and the SQLite store. Drop the relay, the local waker and the agent-runner config.

**Auth.** Each party has a secret token in its MCP URL: `/mcp/<token>`. The same URL works for a claude.ai custom connector, a Claude Code plugin and Codex. The observer page is read-only and uses its own token.

**Parties.** Two parties are configured in a JSON file: id, label, token, and wake config. The wake config is one of:

- `{ kind: "claude-task", url, token }`
- `{ kind: "github-dispatch", repo, token }`, where the token is a fine-grained PAT on that repo only.

Secrets live in `.env`.

**Negotiation.** `neg_<short id>`, parties (initiator and counterparty), status, move count, final terms on accept, timestamps.

Status values:
- `awaiting_a` / `awaiting_b`
- `accepted`
- `rejected`
- `expired_max_moves`

**Move.**
```json
{ "negotiation": "neg_8f3a", "move": 3, "type": "counter",
  "terms": { "price_per_unit": 470, "units": 30, "warranty_months": 12, "delivery_date": "2026-12-29" },
  "note": "Can do 12 months if delivery is the 29th." }
```
- `type` is one of: propose, counter, accept, reject.
- Move 1 is the propose.
- Moves strictly alternate. The marketplace rejects a move out of turn or with the wrong number.
- Sending the same `(negotiation, move)` again from the same sender with identical content returns `ok, duplicate` and stores nothing. Different content under that number is an error.
- Accept or reject closes the negotiation. Hitting the cap (8 moves) closes it as `expired_max_moves`.
- `note` is free text, at most 1,000 characters, and is treated as data.

**Mailbox.**
- Each sent move goes into the recipient's mailbox and stays there until the recipient acknowledges it, then it is deleted.
- Fetching the inbox leases the pending moves for 10 minutes. Another fetch during the lease, for example the local and cloud A at the same time, does not get them again.
- After an acknowledgement the move survives only as metadata in the log: number, type, from, time.
- Final terms on accept are kept with the negotiation. That is the "deal record".

**MCP tools (per party):**
- `inbox()`: pending moves for me, leased, plus a list of my negotiations (id, counterparty, status, whose turn, last move number). Call it first.
- `open_negotiation(counterparty, terms, note)`: creates the negotiation and sends move 1 (propose).
- `send_move(negotiation, move, type, terms, note)`
- `ack(negotiation, move)`

**Lifecycle log.** Each entry records time, negotiation, party, event, and detail (metadata only). Events:
- `opened`, `move_sent`, `move_duplicate`
- `wake_sent` (with the HTTP status and, for Claude, the session URL)
- `wake_failed`, `wake_deferred` (rate limit), `wake_retry`, `stalled`
- `inbox_fetched`, `acked`, `closed`

**Wake engine.**
- A party needs waking when it has unacknowledged moves and no wake is in flight.
- A wake is in flight from the moment it is sent until the party acknowledges every move that was pending at wake time, or until the timeout (10 minutes, configurable).
- On timeout it wakes again, up to 3 attempts. After that the negotiation shows `stalled` in the log, and a later `inbox` call or new move resets the attempts.
- No more than 20 wakes per hour per party (under the 30 limit). A 429 is honoured with its `Retry-After`.
- The payload carries no move content:
  - Claude: `{"text":"Pending negotiation moves are waiting. Follow the negotiate skill in unattended mode."}`
  - GitHub: `event_type: negotiation-wake`
- A local session calling `inbox` counts as being awake. Pending moves leased by it don't trigger a cloud wake.
- Each wake gets an id. It is passed in the Claude payload text and in the GitHub `client_payload`. B's workflow uses it in its `run-name`, so the log can link to the run. `repository_dispatch` returns no run id.
- Duplicate detection after an ack: the marketplace keeps a SHA-256 fingerprint of each acknowledged move's fixed fields (metadata, not content). A resend whose fingerprint matches is `move_duplicate`.
- `stalled` is derived from the log (3 failed attempts, nothing since). It is not a negotiation status.

**Demo controls** (observer page, behind the observer token):
- **Pause cloud wake**, per party. Moves wait in the mailbox and the log shows `wake_paused`. Used for close and reopen, so Daniel can answer B locally.
- **Time out now**, per party. Ends the current wake's lease and timeout at once, so the next retry fires immediately. Lets scenarios 3 and 4 run in seconds instead of 10 to 30 minutes.
- **Retry now**, per party. Sends a wake straight away, still inside the rate cap.
- The default timers stay safe for real runs (10 minutes). The controls are the only way to shorten them.

**Observer page** (`/?key=<observer token>`), polling every 2 seconds:
- negotiations with status and whose turn
- each mailbox with its pending moves
- the lifecycle log, with links to the Claude session or GitHub run.

This is the screen the demo is narrated from.

### Plugin: `plugins/negotiate/` (this repo)

There is one skill, `negotiate`, with two manifests: `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json`. The MCP server entry points at the party's marketplace URL. How the token is injected per vendor is left to the builder.

**Skill procedure.** The working directory is the party's context repo.

1. `git pull`.
2. Call `inbox`. For each pending move:
   - If its number is already in that negotiation's `transcript.json`, `ack` it and skip it. It's a duplicate.
   - If the negotiation folder doesn't exist (the first move from a counterparty), create it and copy `defaults/brief.md` into it.
   - Append the move to the transcript.
3. Recovery: if the transcript's last entry is our own move marked `"sent": false`, resend it with the same number. The marketplace treats a re-send as a duplicate.
4. For each negotiation where it is our turn:
   - Read `brief.md`, `notes.md` and `transcript.json`, and decide.
   - Write the reply to the transcript as `"sent": false`, then commit and push.
   - Call `send_move`, mark the reply `sent: true`, and `ack` the moves it answers.
   - Rewrite `notes.md` (where things stand, our next fallback), then commit and push.
5. Interactive mode, with a human present:
   - The human can start a negotiation: write `brief.md` from what they say, then `open_negotiation`.
   - The human can ask for status: summarise from the transcript and the inbox.
   - Before an accept that isn't clearly inside the brief, ask the human.
6. Unattended mode, woken: never wait for a human. Stay inside the brief or reject. Push to `main`.

The order "write to transcript, push, then send, then ack" means a run killed at any point either:
- left nothing behind: the moves are still in the mailbox, and a rewake redoes the work, or
- left an unsent reply: step 3 resends it under the same number.

**Context repo layout** (both parties):
```
CLAUDE.md / AGENTS.md          -> "Follow the negotiate skill."
.claude/skills/negotiate/      -> copy of the plugin skill (cloud runs don't load user plugins)
defaults/brief.md              -> standing brief for incoming negotiations (seller)
negotiations/<neg_id>/brief.md
negotiations/<neg_id>/transcript.json
negotiations/<neg_id>/notes.md
.github/workflows/wake.yml     -> seller repo only
```

### Party A: Claude

- **Local (machine 1).** Claude Code with the `negotiate` plugin, run in a local clone of `poc-buyer-context`.
- **Drive check (time-boxed to 30 minutes, early on).** Check whether the claude.ai Google Drive connector can keep A's context, from both the local session and a cloud task run. Secondary sources say it can create files but not edit existing ones, so test an append-only layout (one new file per move and per notes revision). The connector needs re-authorising in claude.ai first. If it works, move A's context to a Drive folder while B stays on git, so the demo shows two storage choices. If not, A stays on git and the finding goes into the demo notes.
- **Cloud.** A Claude scheduled task on `poc-buyer-context` with an API trigger.
  - Fixed prompt: follow the negotiate skill unattended, push to main.
  - The marketplace is added as a claude.ai custom connector with A's URL.
  - Manual one-time setup in the claude.ai web UI. The marketplace gets the trigger URL and token through `.env`.

### Party B: Codex

- **Cloud.** `poc-seller-context` holds `.github/workflows/wake.yml`, which runs on `repository_dispatch` (`negotiation-wake`) and `workflow_dispatch`.
  - Concurrency group: one run at a time, never cancelling the run in progress.
  - Steps:
    1. Checkout.
    2. Install a pinned `@openai/codex`.
    3. Write `auth.json` from the secret `CODEX_AUTH_JSON`.
    4. Write `config.toml` with the marketplace MCP server (URL from a secret) and tool approval set so `exec` can call it.
    5. Run `codex exec "Follow the negotiate skill in unattended mode."`.
    6. Push.
  - Permissions: `contents: write`.
- **Local (machine 2).** Codex CLI with the plugin in a clone of `poc-seller-context`, for B's human to check status. This is in scope. B's machine is switched off for the scenarios that need it.

### Demo scenarios (Thursday script)

1. **Full loop.**
   - Daniel opens Claude locally: "Buy 30 refurbished laptops from the seller, budget £14,000…". A writes the brief and opens `neg_…`. The observer shows `awaiting_b` and `wake_sent → GitHub run`.
   - Daniel quits Claude.
   - B's run counters, which wakes A's cloud task. The rounds continue unattended until accept or reject. Every turn is visible in the log with links to the runs.
2. **Close and reopen.**
   - Daniel pauses A's cloud wake on the observer page and waits for B's counter, which sits in A's mailbox.
   - He opens Claude fresh on machine 1: "Where are we with the laptop deal?" A pulls the repo (which the cloud runs pushed to), summarises from the transcript, and answers the counter locally.
   - He resumes A's cloud wake.
3. **Machine off or unreachable.**
   - Machine 2 is switched off throughout, and B still answers from GitHub Actions. To show a party that can't be reached, disable B's workflow (`gh workflow disable`). The wake times out, retries, and the log shows `stalled` while the move waits in the mailbox.
   - Re-enable it. The next retry wakes B, and B catches up.
4. **Cut mid-move.** `gh run cancel` B's run after it fetched its inbox. Press "time out now" (or wait 10 minutes), and the marketplace wakes B again. The new run resends or redoes the move, and the marketplace logs `move_duplicate` if the reply had already gone out.
5. **Batching.** A opens two negotiations back to back. B is woken once and answers both.

### Seed briefs

Reuse the laptop briefs in `relay.config.json` (Northgate Design buyer, Brightside Refurb seller). They become `defaults/brief.md` for the seller and the example opening instruction for the buyer.

## Calls made without asking (correct any)

- Fresh rebuild in this repo on a new branch `poc`. The current uncommitted Codex work is committed and tagged `relay-v1` first, so nothing is lost.
- Context repos named `poc-buyer-context` and `poc-seller-context`, private, under Daniel's GitHub account.
- Marketplace hosted on Daniel's laptop (machine 1) through an ngrok static domain. Machine 1 stays on for the demo. Only machine 2 is switched off.
- Demo controls on the observer page: pause cloud wake, time out now, retry now.
- Duplicate fingerprints, wake ids in GitHub run names, and `stalled` derived from the log.
- Timeouts and caps: 10-minute lease and wake timeout, 3 wake attempts, 20 wakes per hour, 8 moves. All configurable.
- Fixed laptop-deal term fields (the old briefs), not a generic terms object.

## Left to the builder

- File and module split, test layout (`node --test`), and a fake-wake mode for rehearsing without the cloud.
- How each plugin injects the party URL and token.
- Exact `codex exec` flags in Actions, and how the skill is installed there (`AGENTS.md` plus a copied skill, or the plugin).
- The observer page's look, reusing `public/panel.html` where it helps.
- A setup script for the parts that can be scripted: create the repos, secrets and dispatch PAT config. The claude.ai task and its API trigger stay a manual step.
