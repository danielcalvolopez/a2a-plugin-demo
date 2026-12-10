# Negotiation POC, iteration 2: chat app, Google Drive, no GitHub

Date: 2026-12-10. Demo video due: Monday 2026-12-14.
Builds on [2026-12-08-cross-vendor-negotiation-poc-design.md](2026-12-08-cross-vendor-negotiation-poc-design.md), which still holds for the marketplace rules (moves, mailbox, leases, wake engine, demo controls). This document covers only what changes.

## Why

At the 2026-12-09 standup, Daniel showed the two-machine POC: a Claude buyer and a Codex seller negotiating through the marketplace, with each side's context in a private GitHub repo and the seller woken by GitHub Actions. Gedi's feedback was about who will actually use this. Salespeople won't use a command-line tool, and requiring GitHub is a hard sell: it means extra accounts and possibly per-seat costs for people who never open it.

The team agreed that the next iteration should:

- keep context in Google Drive instead of GitHub (GitHub parked as an option, not the default),
- have people use the normal chat app, not a CLI,
- wake agents with Slack or email hooks,
- keep a scheduled fallback (hourly or daily) in case a wake-up is missed,
- be shown as a short screen-recorded video with no voiceover, ready for Monday.

## What we found before designing (2026-12-10)

**OpenAI side.** On ChatGPT Plus, ChatGPT itself can't connect to our marketplace. OpenAI's help centre lists custom MCP servers for Business, Enterprise and Edu only, on the web. That one limit also blocks the other ChatGPT wake paths: a `@ChatGPT`/`@Codex` mention in Slack needs a Business workspace, and ChatGPT scheduled tasks can't use our tools without it. On Plus, the only OpenAI agent that can reach the marketplace is Codex, and running it with the laptop off needs GitHub Actions. That fails both of the team's main asks.

**Claude side (tested).** A Claude cloud scheduled task with no repository attached:
- sees all four marketplace tools through the claude.ai connector,
- creates files in Google Drive with nobody approving (file made 8 s after the run started),
- accepts an API trigger (the same `/fire` call the marketplace already makes for the buyer). A fire started a run within about 1 s,
- can hold an API trigger and a schedule at the same time.

Test task: `trig_01N4mR61opZNGqbUZCnYdfBA` ("TEST repo-free wake"), paused.

Gotchas found:
- In the web UI, saving an API trigger replaced the existing schedule. The schedule has to be added back with **+**.
- A paused task refuses API fires (`400 routine_paused`).
- API tokens can only be generated in the claude.ai web UI.

Known since 2026-12-08 ([poc-notes.md](../../poc-notes.md)): the claude.ai Drive connector can create files but can't change an existing file's content. Drive storage must be append-only.

## Decisions

| Question | Decision | Decided by |
|---|---|---|
| Who is the seller? | Claude, on a second Claude account: Alkimi's Enterprise plan, standard seat, with its own Google account. Runs on Daniel's personal PC. | Daniel |
| What do Slack/email do? | Slack tells the person a move arrived. It does not run the agent. | Daniel |
| Cross-vendor? | Dropped for Monday. ChatGPT Business is named in the video/notes as the path for an OpenAI party. | Gedi suggested Claude to Claude |

## Approaches considered (seller)

| Option | Trade-off | Picked |
|---|---|---|
| Seller on a second Claude account: chat app, Drive, cloud task with no repo | Meets every standup ask on both sides and has been tested. Loses cross-vendor. Seller needs a paid Claude plan for unattended replies. | **Yes** |
| Seller on Codex (ChatGPT Plus): Codex desktop app, GitHub repo, GitHub Actions wake | Keeps cross-vendor. Seller side still needs GitHub, no Drive, and Slack can't start it. Only "app, not CLI" improves. | No |
| Seller on ChatGPT Business | Would allow ChatGPT chat and Slack wake, but nobody has a Business seat, and unattended writes (confirmation prompts) are undocumented. | No, named as future path |

## Goals

1. **Both parties are Claude, on separate accounts.** Buyer (a) = Daniel's current Claude account. Seller (b) = an Alkimi Enterprise account (standard seat). Each has its own claude.ai connectors, its own Google account and Drive, and its own cloud task. Neither can see the other's.
2. **People use the Claude app**, desktop or claude.ai, never a CLI. Each account has the marketplace added as a custom connector (its own party URL), the Google Drive connector, and the `negotiate` skill uploaded.
3. **Context lives in each party's own Google Drive**, in an append-only layout (below). No GitHub anywhere in the demo.
4. **Unattended turns run in each party's own Claude cloud task, with no repository.** The task has two triggers:
   - an **API trigger** the marketplace fires when a move arrives (instant),
   - a **schedule** as the fallback, in case a wake-up is missed.
5. **Slack notification.** When a move lands in a party's mailbox, or a negotiation closes, the marketplace posts a short message to that party's Slack channel.
6. **A short video** (target 2–3 minutes, no voiceover) showing the full loop, close and reopen, and the fallback.

## Non-goals

- Any OpenAI party for Monday. The Codex/GitHub seller stays in the repo, working but unused (see Parked).
- Slack or email starting the agent.
- Email notifications. Only add them if a Slack incoming webhook can't be created in the workspace.
- A storage picker, onboarding skill, or setup wizard. Setup stays a manual checklist.
- Re-recording the 12-08 failure scenarios (unreachable party, run cut mid-move, batching). The marketplace logic behind them hasn't changed and is covered by tests.
- Deploying the marketplace. It stays on Daniel's laptop behind the ngrok static domain.

## Anti-goals

- A laptop secretly staying on to run an agent. Every unattended move comes from a Claude cloud task.
- The marketplace holding context, or sending move content anywhere. Slack messages carry metadata only (negotiation id, move number, type, counterparty label). No terms, no notes.
- API keys. Both parties use Claude subscription logins.
- GitHub reappearing in the demo flow.

## Changes

### 1. Marketplace config: seller wakes like the buyer

`marketplace.config.json`, party `b`:
- `vendor`: `"Claude"`
- `wake`: `{ "kind": "claude-task", "url": "env:B_WAKE_URL", "token": "env:B_WAKE_TOKEN" }`

`.env.example` gains `B_WAKE_URL` and `B_WAKE_TOKEN`, and drops the B GitHub entries from the active setup. No wake-engine code changes: `claude-task` already exists in [src/fire.ts](../../../src/fire.ts).

The wake text in `fire.ts` still says "push to main". Change it to storage-neutral wording, e.g. "Pending negotiation moves are waiting at the marketplace. Follow the negotiate skill in unattended mode." The task's own prompt decides what to do. The fire text is untrusted data to the task anyway.

### 2. Marketplace: Slack notification

- New optional per-party config: `notify: { "kind": "slack", "webhookUrl": "env:A_SLACK_WEBHOOK" }` (same for b). This is a Slack incoming webhook, created in a Slack app in the team's workspace. No new npm dependency; post with `fetch`.
- When: a move is stored for that party (not on duplicates), and when a negotiation closes (to both parties).
- Message, metadata only:
  - `New move on neg_8f3a from Northgate Design: move 3, counter. Your agent is on it.`
  - `neg_8f3a closed: accepted.`
- A failed post is logged (new event `notify_failed`) and never blocks or fails the move.
- Shown on the panel log like other events (`notify_sent`, `notify_failed`).

Both parties can post to the same demo channel for the video. Real use would be one channel per company.

### 3. The `negotiate` skill: Drive instead of git

Rewrite the "Files", "Load context" and "Save context" sections of [SKILL.md](../../../plugins/negotiate/skills/negotiate/SKILL.md). The procedure (inbox once, duplicates, recovery, decide, send, ack, the move 7/8 rule, human vs unattended mode) stays as it is.

**Drive layout** (in each party's own Drive):

```
Negotiations/
  defaults/brief.md                  seller's standing brief (made once at setup)
  <neg_id>/
    brief.md                         written once, when the deal starts
    001-a-propose.json               one file per move, never changed
    002-b-counter.json
    002-sent                         empty marker: our own move 002 reached the marketplace
    notes-002.md                     notes after move 2; the highest number is current
```

- **Move file:** `{move, from, type, terms, note, at}`, the same fields as today's transcript entries. The transcript is the move files read in order.
- **Own moves:**
  1. Write the move file.
  2. `send_move`.
  3. On success (including `duplicate: true`), write the `NNN-sent` marker.
- **Recovery:** an own move file with no `-sent` marker is resent with the same number and content. The marketplace treats it as a duplicate if it already went through.
- **Duplicates:** an incoming move whose `NNN-…json` file already exists is acked and skipped.
- **Notes:** write a new `notes-NNN.md` (NNN = last move number) instead of editing. Read only the highest one.
- **New negotiation started by the human:**
  1. Write `brief.md` into a folder named `_new-<UTC time>`.
  2. Call `open_negotiation`.
  3. Rename the folder to the returned id. Renaming is a metadata change, which the connector allows on files it created.
  4. Write move 001 and its marker.
  This keeps the 12-08 rule that a negotiation never exists without a brief.
- **New negotiation from the other side:** create `<neg_id>/`, copy `defaults/brief.md` to `brief.md`, then proceed. No default brief: don't answer, say so.
- **Root folder name differs per party:** `Negotiations (Buyer)` and `Negotiations (Seller)`, so the two never collide even if they share a Google account. The old `Negotiations/neg_test` folder from the 12-08 test is ignored. (Builder's call.)
- **Finding files:** look up the party's root folder by name in the party's Drive, then list children. The builder picks the exact connector calls (`search_files` / `list…`).
- **Reading content:** use `download_file_content` for JSON, which returns exact bytes. `read_file_content` escapes markdown.

### 4. Cloud task per party (no repo)

One task per Claude account, created in claude.ai → Scheduled tasks:
- **Repository:** none ("Without selecting").
- **Connectors:** that party's marketplace connector and Google Drive, nothing else.
- **Triggers:**
  - API (token → `A_WAKE_*` / `B_WAKE_*` in `.env`),
  - plus a schedule added with **+**: daily at 09:00 Europe/London (builder's call; see the video section for showing it).
- **Prompt:** "You were woken by the negotiation marketplace. Follow the negotiate skill in unattended mode."
- **Open: how the task gets the skill.** The task has no repo, so `.claude/skills/` is gone. Test first whether an uploaded account skill is available in a cloud task run (the task config has an `account_skills` field). If it isn't, paste the skill's unattended procedure into the task's prompt instead. This is the first thing to build, because it decides where the skill lives.

The buyer's existing task (`trig_01Gc9cZCL57h25xrdEMGnU6s`, on `poc-buyer-context`) is replaced by a repo-free one, or edited to drop the repo.

### 5. Chat app setup per party

For each Claude account:
- Add the custom connector `https://<NGROK_DOMAIN>/mcp/<PARTY_X_TOKEN>`. Free accounts get one custom connector, which is enough.
- Connect Google Drive.
- Upload the `negotiate` skill (Customize → Skills; needs code execution on).
- Optional: a Project called "Negotiations" to keep the chats together.

The person then talks to Claude normally: "Start a negotiation with the seller…", "Where are we with the laptop deal?", "Answer the buyer."

Daniel's account currently has both the buyer connector and a stale "Agent Hub (Buyer)" connector. Remove the stale one so the app doesn't offer the wrong tools.

### 6. Seed data

- Seller's `Negotiations/defaults/brief.md` = today's `context-template/seller/defaults/brief.md` (Brightside Refurb, floor £440, 12 months only at ≥ £460).
- Buyer opening request: unchanged from [demo-script.md](../../demo-script.md).

### 7. Docs

- README: rewrite setup for two Claude accounts, Drive and Slack. Move the GitHub/Codex setup under "Parked: GitHub + Codex variant".
- `demo-script.md`: rewrite for the video (below).
- `poc-notes.md`: add the 2026-12-10 findings (repo-free task, ChatGPT plan limits).

## Parked (kept, not used Monday)

- `github-dispatch` wake kind in `fire.ts`, `context-template/`, `scripts/setup-context.ts`, the Codex plugin manifest and B's GitHub workflow.
- They keep working and their tests stay. Nothing is deleted.
- `scripts/setup-context.ts` copies the shared `SKILL.md` into the context repo. Before the Drive rewrite, copy today's git-based skill to `context-template/skill-git/SKILL.md` and point the script at it, so the parked variant stays runnable. (Builder's call.)

## Build order

Vendor-neutral parts first, so nothing is wasted if the seller account hits a blocker:
0. On the seller's Enterprise account: confirm it can add the marketplace connector, upload the skill, and create a repo-free scheduled task with an API trigger (owner settings above). This is the biggest unknown, so it goes first.
1. Test whether a repo-free task can load an uploaded skill (decides where the skill lives).
2. Drive rewrite of the skill, tested on the buyer account.
3. Slack notify in the marketplace.
4. Repo-free buyer task with API + schedule triggers.
5. Seller account setup (connector, Drive, skill, task), seller config change.
6. Demo script, rehearsal, video.

## Video (Monday)

2–3 minutes, screen recording, no voiceover. Short on-screen captions name each step. Layout: buyer's Claude app on one side, the panel on the other. Cut to the seller's Slack/Drive when relevant.

1. **Start.** Buyer in the Claude app pastes the opening request. Caption: "Buyer asks its agent to negotiate."
2. **Marketplace.** Panel shows `move_sent 1`, `wake_sent (b)`. Slack shows "New move… from Northgate Design".
3. **Seller answers, laptop off.** The seller's PC is off or its app closed. The seller's cloud task run appears (claude.ai link in the panel log) and the counter arrives. The seller's Drive folder fills with move files.
4. **Unattended back and forth** until `closed accepted` (fast-forward through it).
5. **Close and reopen.** Pause the buyer's wake on the panel; the buyer has a counter waiting. Open a fresh buyer chat: "Where are we with the laptop deal?" Claude reads its Drive folder, summarises, and answers. Resume wake.
6. **Fallback.** Pause the seller's wake on the panel so the marketplace doesn't fire. Show the seller's scheduled run picking up the waiting move. Use "Run now" on the task, captioned "daily scheduled check", rather than waiting for 09:00.

## Risks and checks

| Risk | Check / mitigation |
|---|---|
| A repo-free cloud task can't load an uploaded skill | First build step (see 4). Fallback: put the procedure in the task's prompt. |
| A newly created Drive file doesn't show up in search straight away | Test while building the skill. If it's slow, list the folder's children by id instead of searching by name. |
| The second Claude account's Drive writes ask for approval in the cloud task | The test on account 1 needed none. Repeat the test on account 2 during setup. |
| **The seller's Enterprise standard seat can't run cloud tasks.** Anthropic's docs list cloud sessions for Enterprise *premium* or *Chat + Claude Code* seats, and Enterprise scheduled tasks are a research preview. A repo-free task is a "claude.ai chat" task, which may not need a Claude Code seat, but that's untested. | Test first (build step 0). If it fails: ask the org owner for a premium seat, or put the seller on a personal Pro account. |
| Enterprise owner settings | The org owner must turn on "Remote sessions" and allow the custom connector, skill upload and code execution for the seller account. Ask on day one. |
| 30 API fires per hour per task | The marketplace already caps at 20 wakes per hour per party. |
| The seller's Claude in the app and the cloud task answer the same move | Unchanged: the marketplace's inbox lease (10 min) gives the moves to one of them. |

## Calls made without asking (correct any)

- Slack notifications carry metadata only, never terms or notes.
- Email is out unless Slack webhooks are blocked.
- Fallback schedule: daily at 09:00 Europe/London, shown in the video with "Run now".
- Drive layout and file names as above, including the `NNN-sent` marker and numbered notes.
- The buyer's existing repo-based task is replaced, not kept alongside.
- The GitHub/Codex variant is parked, not deleted.
- One shared Slack channel for the video.

## Left to the builder

- The exact Drive connector calls for finding, listing and reading files.
- Slack message wording and whether to add a link to the panel.
- Test layout for the notify feature (`node --test`, fake `fetch` as in `test/fire.test.ts`).
- Caption wording and the editing of the video.
