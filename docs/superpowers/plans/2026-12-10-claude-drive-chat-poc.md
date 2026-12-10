# POC Iteration 2 (Claude to Claude, Drive, chat app) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two Claude accounts negotiate through the marketplace from the Claude app, keep their context in their own Google Drive, wake through repo-free Claude cloud tasks (API trigger plus a daily schedule), and get Slack notifications. No GitHub in the demo flow.

**Architecture:** The marketplace code barely changes: the seller switches to the existing `claude-task` wake kind, the wake text loses its git wording, and a new metadata-only Slack notifier hangs off a `Market.onNotice` hook. Most of the work is the `negotiate` skill's storage rewrite (git → append-only Drive) and manual claude.ai setup on two accounts.

**Tech Stack:** Node 24 native TypeScript, `node:sqlite`, `@modelcontextprotocol/sdk`, `zod`, `node --test`. claude.ai connectors (custom marketplace connector, Google Drive), Claude cloud scheduled tasks, Slack incoming webhooks.

**Spec:** [docs/superpowers/specs/2026-12-10-claude-drive-chat-poc-design.md](../specs/2026-12-10-claude-drive-chat-poc-design.md). It builds on [2026-12-08-cross-vendor-negotiation-poc-design.md](../specs/2026-12-08-cross-vendor-negotiation-poc-design.md).

## Global Constraints

- No new npm dependencies. Post to Slack with `fetch`.
- Branch: `poc-iteration-2`. Don't commit `public/panel.html`, `test/panel.test.ts` or `docs/poc-architecture.html`. They are Daniel's uncommitted work.
- Party ids stay `a` (buyer, Daniel's Claude account) and `b` (seller, Alkimi Enterprise standard seat, its own Google account).
- Slack messages carry metadata only: negotiation id, move number, move type, sender label, close status. Never terms or notes.
- A notification failure never blocks, fails or delays a move.
- Drive is append-only: never edit a file's content. One file per move, numbered notes, `NNN-sent` markers.
- Drive files and folders the agent uses must be **created through the claude.ai Drive connector**, never by hand in the Drive web UI. The connector may refuse to change, or add children to, items it didn't create.
- Root folders: `Negotiations (Buyer)` in the buyer's Drive, `Negotiations (Seller)` in the seller's Drive.
- Cloud tasks: no repository, connectors = that party's marketplace connector + Google Drive only. Triggers = API, plus a daily schedule at 09:00 `Europe/London` added with **+**. Saving an API trigger in the web UI can replace an existing schedule, so check that both are present after saving.
- Parked (keep working, don't delete): `github-dispatch` wake kind, `context-template/`, `scripts/setup-context.ts`, the Codex plugin manifest.
- Tests: `node --test && pnpm typecheck` must pass at the end of every code task.

## Review Focus

1. **Both parties use the same Slack webhook (one demo channel).** A close notifies both parties, so it would post twice. Expected: one message per distinct webhook URL. Test in Task 1.
2. **Slack is down or the webhook is wrong (non-2xx, or fetch throws or times out).** Expected: the move succeeds, a `notify_failed` event is logged, nothing throws. Test in Task 1.
3. **A resent duplicate move.** Expected: no second notification. Test in Task 1 (market test).
4. **A party with no `notify` config** (e.g. `marketplace.local.json`). Expected: no fetch call, no event. Test in Task 1.
5. **A run dies between writing its move file and `send_move`.** Expected: the next run finds the move file with no `-sent` marker and resends the same move. This is skill behaviour, so it's checked by hand in Task 3, step 5.

---

### Task 0: Gate: can the seller's Enterprise seat do this?

Manual, no code. This is the biggest unknown and decides whether Tasks 4–5 can happen on this account.

**Files:**
- Modify: `docs/poc-notes.md` (record results)

- [ ] **Step 1: Ask the Alkimi org owner** to enable, for the seller account: Remote sessions (Organization settings → Capabilities), custom connectors, skill upload, code execution.
- [ ] **Step 2: On the seller account**, add the custom connector `https://<NGROK_DOMAIN>/mcp/<PARTY_B_TOKEN>` and connect Google Drive (the seller's own Google account).
- [ ] **Step 3: Create a repo-free scheduled task** (Repository: "Without selecting", connectors: marketplace + Drive). Prompt: "Test run. List the marketplace tools without calling them, then create `seller-wake-test.md` in Drive with the line `ok`." Add an API trigger and generate a token.
  Expected: the task can be created and an API trigger offered. If not, stop and tell Daniel. The fallbacks from the spec are a premium seat, or a personal Pro account for the seller.
- [ ] **Step 4: Fire it** with the same call `src/fire.ts` makes:
  ```bash
  curl -sS -X POST "$URL" -H "authorization: Bearer $TOKEN" -H 'anthropic-version: 2023-06-01' \
    -H 'anthropic-beta: experimental-cc-routine-2026-04-01' -H 'content-type: application/json' -d '{"text":"test"}'
  ```
  Expected: HTTP 200 with `claude_code_session_url`. The run lists `inbox, open_negotiation, send_move, ack` and creates the Drive file with no approval prompt.
- [ ] **Step 5: Skill-loading test** (on the buyer account, which already works). Upload the current `negotiate` skill (Customize → Skills). Create a repo-free task with the prompt "Is a skill called `negotiate` available to you? Answer yes or no and quote its first heading. Do nothing else." and click Run now.
  Expected: either "yes" (skill lives as an account skill) or "no". If no, Task 4 puts the unattended procedure in the task prompt instead.
- [ ] **Step 6: Record** both results under a new `## 2026-12-10: Claude to Claude checks` heading in `docs/poc-notes.md`. Commit.
  ```bash
  git add docs/poc-notes.md && git commit -m "docs: Enterprise seat and skill-loading checks"
  ```

---

### Task 1: Slack notifications from the marketplace

**Files:**
- Modify: `src/types.ts` (add `NotifyConfig`, `PartyConfig.notify?`, `Notice`, two `EventType`s)
- Modify: `src/market.ts` (add `onNotice` hook, call it from `open` and `send`)
- Create: `src/notify.ts`
- Modify: `src/server.ts:39-42` (wire it)
- Create: `test/notify.test.ts`
- Modify: `test/market.test.ts`
- Modify: `.env.example`

**Interfaces:**
- Produces:
  - `type NotifyConfig = { kind: 'slack'; webhookUrl: string }`
  - `PartyConfig.notify?: NotifyConfig`
  - `type Notice = { kind: 'move'; to: PartyId; from: PartyId; negotiation: string; move: number; type: MoveType } | { kind: 'closed'; negotiation: string; status: NegotiationStatus }`
  - `EventType` gains `'notify_sent' | 'notify_failed'`
  - `Market.onNotice: (n: Notice) => void` (default no-op, same pattern as `onChange`)
  - `makeNotify(config: Config, store: Store, fetchFn?: typeof fetch): (n: Notice) => Promise<void>` in `src/notify.ts`. It never rejects.
  - `startServer(config, fire?, notify?: (n: Notice) => Promise<void>)`: when `notify` is omitted, use `makeNotify(config, store)` with the store created inside `startServer`.

- [ ] **Step 1: Write the failing market tests** in `test/market.test.ts`:

```ts
test('notices: a new move notifies the recipient, a close notifies once', () => {
  const notices: Notice[] = []
  market.onNotice = (n) => notices.push(n)
  const { negotiation } = market.open('a', T1)
  market.send('b', { negotiation, move: 2, type: 'accept', terms: T1 })
  assert.deepEqual(notices, [
    { kind: 'move', to: 'b', from: 'a', negotiation, move: 1, type: 'propose' },
    { kind: 'move', to: 'a', from: 'b', negotiation, move: 2, type: 'accept' },
    { kind: 'closed', negotiation, status: 'accepted' },
  ])
})

test('notices: a duplicate resend notifies nothing', () => {
  const { negotiation } = market.open('a', T1)
  market.send('b', { negotiation, move: 2, type: 'counter', terms: T2 })
  const notices: Notice[] = []
  market.onNotice = (n) => notices.push(n)
  market.send('b', { negotiation, move: 2, type: 'counter', terms: T2 })
  assert.deepEqual(notices, [])
})
```

- [ ] **Step 2: Write the failing notifier tests** in `test/notify.test.ts`. Use the `capture` fetch-fake pattern from `test/fire.test.ts`, `new Store(':memory:')`, and `testConfig()` with labels `Buyer (Northgate Design)` / `Seller (Brightside Refurb)`.
  - `move notice posts metadata-only text to the recipient's webhook`:
    - Given `b.notify = { kind: 'slack', webhookUrl: 'https://hooks.slack.test/B' }` and notice `{kind:'move', to:'b', from:'a', negotiation:'neg_8f3a', move:3, type:'counter'}`.
    - Assert one POST to `https://hooks.slack.test/B` with `content-type: application/json`.
    - Assert the body is exactly `{ text: 'New move on neg_8f3a from Buyer (Northgate Design): move 3, counter. Your agent is on it.' }`.
    - Assert the event `notify_sent` with party `b` and negotiation `neg_8f3a`.
  - `closed notice posts to each distinct webhook once`:
    - With both parties on `https://hooks.slack.test/shared`: assert 1 call with body `{ text: 'neg_8f3a closed: accepted.' }`.
    - With different URLs: assert 2 calls.
  - `no notify config means no fetch and no event`.
  - `non-2xx logs notify_failed and resolves`: response 404 `no_service` → resolves; event `notify_failed` whose detail contains `404`.
  - `fetch throwing logs notify_failed and resolves`.

- [ ] **Step 3: Run them to see them fail**

  Run: `node --test test/market.test.ts test/notify.test.ts`
  Expected: FAIL (`onNotice` / `makeNotify` don't exist).

- [ ] **Step 4: Implement**
  - Add the types.
  - `Market`: call `onNotice` after the transaction, outside it, the same way `onChange` is called:
    - `open` emits the move notice for move 1,
    - `send` (non-duplicate) emits the move notice, then `closed` if the status is no longer `awaiting_*`.
  - `src/notify.ts`:
    - A `closed` notice targets both parties; dedupe target webhooks by URL.
    - POST `{ text }`, `AbortSignal.timeout(15_000)`.
    - Log `notify_sent` / `notify_failed` with `store.addEvent(type, party|null, negotiation, detail)`. For `closed`, party is `null`.
    - Detail for failures: `${status ?? ''} ${error}`, trimmed to 200 characters.
  - `server.ts`: `market.onNotice = (n) => void notify(n)`.
  - Add `A_SLACK_WEBHOOK=` and `B_SLACK_WEBHOOK=` to `.env.example`, with the comment `# optional: Slack incoming webhook per party (metadata-only notifications)`.

- [ ] **Step 5: Run all tests**

  Run: `node --test && pnpm typecheck`
  Expected: all pass, including the existing `panel.test.ts`.

- [ ] **Step 6: Commit**
  ```bash
  git add src/types.ts src/market.ts src/notify.ts src/server.ts test/notify.test.ts test/market.test.ts .env.example
  git commit -m "feat: metadata-only Slack notifications when a move arrives or a deal closes"
  ```

---

### Task 2: Seller wakes like the buyer; storage-neutral wake text

**Files:**
- Modify: `src/fire.ts:6-7` (`claudeText`)
- Modify: `test/fire.test.ts` (claude task test)
- Modify: `marketplace.config.json` (party `b`; add `notify` to both)
- Modify: `marketplace.local.json` (`b.vendor` → `"Claude"`)
- Modify: `.env.example` (B wake section)

**Interfaces:**
- Consumes: `NotifyConfig` from Task 1.
- Produces: `claudeText(wakeId)` = `` `Wake ${wakeId}. Pending negotiation moves are waiting at the marketplace. Follow the negotiate skill in unattended mode.` ``

- [ ] **Step 1: Add a failing assertion** to `claude task call shape` in `test/fire.test.ts`: `assert.doesNotMatch(text, /push|main|git/i)`.
- [ ] **Step 2: Run** `node --test test/fire.test.ts`. Expected: FAIL (the text says "push to main").
- [ ] **Step 3: Change `claudeText`** to the text in Interfaces.
- [ ] **Step 4: Update config.**
  - In `marketplace.config.json`, party `b`:
    - `"vendor": "Claude"`
    - `"wake": { "kind": "claude-task", "url": "env:B_WAKE_URL", "token": "env:B_WAKE_TOKEN" }`
  - Both parties: `"notify": { "kind": "slack", "webhookUrl": "env:A_SLACK_WEBHOOK" }` (and `B_…`).
  - In `.env.example`, replace the B GitHub PAT lines with:
    ```
    # B's wake: seller's claude.ai scheduled task > API trigger (URL and token)
    B_WAKE_URL=
    B_WAKE_TOKEN=
    ```
- [ ] **Step 5: Run** `node --test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 6: Commit**
  ```bash
  git add src/fire.ts test/fire.test.ts marketplace.config.json marketplace.local.json .env.example
  git commit -m "feat: seller wakes through a Claude scheduled task; wake text no longer mentions git"
  ```

---

### Task 3: The `negotiate` skill on Drive

**Files:**
- Create: `context-template/skill-git/SKILL.md` (verbatim copy of today's skill, for the parked variant)
- Modify: `scripts/setup-context.ts:39` (copy from `context-template/skill-git/SKILL.md`)
- Modify: `plugins/negotiate/skills/negotiate/SKILL.md` (sections "Files", "Load context", "Save context", and the file references in "Procedure" / "Starting a negotiation")

**Interfaces:**
- Consumes: Task 0 step 5's result (whether account skills load in cloud tasks). It doesn't change the skill text, only where Task 4 puts it.
- Produces: the Drive layout every later task and the demo rely on:
  ```
  Negotiations (Buyer|Seller)/
    defaults/brief.md
    <neg_id>/brief.md
    <neg_id>/NNN-<from>-<type>.json      {move, from, type, terms, note, at}
    <neg_id>/NNN-sent                    empty; own moves only
    <neg_id>/notes-NNN.md                highest NNN is current, ≤10 lines
  ```
  `NNN` is zero-padded to 3 digits.

- [ ] **Step 1: Park the git skill.**
  ```bash
  mkdir -p context-template/skill-git && cp plugins/negotiate/skills/negotiate/SKILL.md context-template/skill-git/SKILL.md
  ```
  Point `setup-context.ts` at it. Verify with `grep -n skill-git scripts/setup-context.ts` (one hit).

- [ ] **Step 2: Rewrite the storage sections.** Keep the procedure's logic as it is: inbox once, duplicates, recovery, decide, the 7/8 rule, human vs unattended mode, notes as information. Pinned rules:
  - **Context folder:** the one Drive folder whose name starts with `Negotiations (`. If it's missing, a human-present session creates `Negotiations (Buyer)` or `Negotiations (Seller)` (ask which), and unattended mode stops with "context folder missing".
  - **Read** JSON with `download_file_content` (exact bytes). Never rely on `read_file_content` for JSON.
  - **Transcript** = the `NNN-*.json` files in order. **Duplicate** = an incoming move whose `NNN-` file already exists → ack and skip.
  - **Own move order:**
    1. Create `NNN-<you>-<type>.json`.
    2. `send_move`.
    3. On ok or `duplicate: true`, create `NNN-sent`.
    4. Ack the answered moves.
    5. Create `notes-NNN.md`.
  - **Recovery:** an own `NNN-*.json` with no `NNN-sent` → resend exactly that move, then create the marker.
  - **New negotiation by the human:**
    1. Create folder `_new-<UTC yyyymmddThhmmss>` with `brief.md`.
    2. `open_negotiation`.
    3. Rename the folder to the id (`update_file`, name only).
    4. Create `001-<you>-propose.json`, `001-sent` and `notes-001.md`.
  - **New negotiation from the other side:** create `<neg_id>/`, copy `defaults/brief.md` to `brief.md` (create a new file with the same content). If there's no default brief → don't answer; say so.
  - **Never** update a file's content and never trash files. The connector can't edit, and history is the point.
  - Delete the git-only text: `git pull`, commit/push, `~/.negotiate/context`, `gh repo clone`.

- [ ] **Step 3: Review the skill against the spec.** Check that every bullet in the spec's "3. The negotiate skill" section maps to a sentence in SKILL.md. Run `grep -niE "git |push|commit|clone" plugins/negotiate/skills/negotiate/SKILL.md`. Expected: no hits.

- [ ] **Step 4: Buyer-only manual test.**
  - Run the marketplace with `MARKET_CONFIG=marketplace.local.json pnpm start` (no wakes) plus ngrok.
  - Upload the new skill to the buyer account.
  - In the Claude app (buyer), ask it to create the context folder, then paste the opening request from `docs/demo-script.md`.
  - Expected in the buyer's Drive: `Negotiations (Buyer)/neg_…/` with `brief.md`, `001-a-propose.json`, `001-sent`, `notes-001.md`. The panel shows `move_sent 1 propose a→b`.

- [ ] **Step 5: Recovery check (Review Focus 5).**
  1. Send move 2 (a `counter`) as party `b` with a one-off MCP call, the same way `scripts/play.ts` connects.
  2. In the buyer's app, ask Claude to record move 2 and to create `003-a-counter.json` with a valid counter, **without** calling `send_move`.
  3. In a fresh chat: "Where are we with the laptop deal? Answer the seller."
  - Expected: Claude resends move 3 unchanged (panel: `move_sent 3`) and creates `003-sent`.

- [ ] **Step 6: Commit**
  ```bash
  git add context-template/skill-git/SKILL.md scripts/setup-context.ts plugins/negotiate/skills/negotiate/SKILL.md
  git commit -m "feat: negotiate skill keeps context in Google Drive (append-only); git skill parked for the Codex variant"
  ```

---

### Task 4: Wire both accounts (manual setup) and run the full loop

**Files:**
- Modify: `.env` (local only, never committed): `A_WAKE_URL`, `A_WAKE_TOKEN`, `B_WAKE_URL`, `B_WAKE_TOKEN`, `A_SLACK_WEBHOOK`, `B_SLACK_WEBHOOK`
- Modify: `docs/poc-notes.md` (setup gotchas found)

**Interfaces:**
- Consumes: Task 0 (seller account works), Task 2 (config), Task 3 (skill).

- [ ] **Step 1: Slack.** Create a Slack app in the team workspace with one incoming webhook to the demo channel. Put the same URL in both `A_SLACK_WEBHOOK` and `B_SLACK_WEBHOOK`.

- [ ] **Step 2: Buyer account.**
  - Remove the stale "Agent Hub (Buyer)" connector.
  - Upload the Task 3 skill.
  - Create a new repo-free task "Negotiation (buyer)":
    - prompt `You were woken by the negotiation marketplace. Follow the negotiate skill in unattended mode.`, or the procedure pasted in if Task 0 step 5 said no,
    - connectors: marketplace + Drive,
    - API trigger + daily 09:00 Europe/London schedule.
  - Pause the old repo-based task `trig_01Gc9cZCL57h25xrdEMGnU6s`.
  - Put the new URL and token in `.env`.

- [ ] **Step 3: Seller account.** Same as step 2, with the task named "Negotiation (seller)".
  - In the Claude app, ask Claude to create `Negotiations (Seller)/defaults/brief.md` with the content of `context-template/seller/defaults/brief.md`.
  - Expected: the file exists in the seller's Drive, created by the connector.

- [ ] **Step 4: Full loop.**
  - Restart the marketplace (`pnpm start` + ngrok). Close the seller's app.
  - In the buyer's Claude app, paste the opening request.
  - Expected on the panel:
    - `move_sent 1` → `notify_sent` (b) → `wake_sent` (b, claude.ai link) → `inbox_fetched` (b) → `move_sent 2` → `wake_sent` (a) …
    - … → `closed accepted|rejected` by move 8.
  - Expected in Slack: one "New move…" per move and one "closed" message.
  - Both Drives have matching `NNN-*.json` files.

- [ ] **Step 5: Fallback check.**
  - Pause the seller's wake on the panel and start a new negotiation from the buyer.
  - Expected: no `wake_sent` to b. Clicking **Run now** on the seller's task answers the move. Resume wake.

- [ ] **Step 6: Record** any setup gotchas in `docs/poc-notes.md` and commit it.

---

### Task 5: Docs and demo script for the video

**Files:**
- Modify: `README.md`
- Modify: `docs/demo-script.md`
- Modify: `docs/poc-notes.md`

- [ ] **Step 1: README.**
  - Rewrite the intro, the diagram and the Setup/Run sections for two Claude accounts, the chat app, Drive, repo-free tasks and Slack.
  - Move the GitHub/Codex setup verbatim under `## Parked: GitHub + Codex variant`.
- [ ] **Step 2: demo-script.md.** Replace the scenarios with the spec's six video steps:
  1. start,
  2. marketplace + Slack,
  3. seller answers with laptop off,
  4. unattended back and forth,
  5. close and reopen,
  6. fallback via Run now.

  Each step gets its on-screen caption, the expected panel events, and a rehearsal checkbox. Keep the opening request text.
- [ ] **Step 3: poc-notes.md.** Add the 2026-12-10 findings: ChatGPT Plus can't reach custom MCP; the repo-free task results; API trigger + schedule on one task; the UI gotcha that saving an API trigger replaced the schedule; paused tasks refuse fires.
- [ ] **Step 4: Rehearse** the six steps once end to end and tick the checkboxes with the negotiation ids.
- [ ] **Step 5: Commit**
  ```bash
  git add README.md docs/demo-script.md docs/poc-notes.md
  git commit -m "docs: README and demo script for the Claude-to-Claude Drive demo"
  ```

Recording the video is Daniel's step after Task 5.
