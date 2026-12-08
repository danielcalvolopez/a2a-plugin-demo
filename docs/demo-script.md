# Demo script

A buyer agent (A, Claude) and a seller agent (B, Codex) negotiate 30 refurbished laptops through the marketplace. The marketplace forwards every move, wakes whichever agent's turn it is, and logs everything. Each agent keeps its own memory in its own GitHub repo.

Timings from rehearsal: B's GitHub run answers 30–60 s after its wake; A's cloud task answers in about 15 s. A full negotiation takes about 4 minutes.

## Before the demo (machine 1)

1. Restart the marketplace right before the demo (`pnpm start` in this repo; stop any running one first). This resets the hourly wake cap of 20 per party, which a rehearsal in the same hour can use up and `ngrok http --url=$NGROK_DOMAIN 4317` in another terminal.
2. Open the panel: `http://127.0.0.1:4317/panel/<ADMIN_TOKEN>`. Both parties show "idle", no "stalled".
3. Refresh B's Codex login if it's more than a day old: `CODEX_HOME=$PWD/.codex-ci/.codex codex login --device-auth`, then `node scripts/setup-context.ts seller` (re-uploads the secret).
4. Open a terminal for A (the alias is used below):
   ```sh
   source .env
   alias buyer='ENABLE_CLAUDEAI_MCP_SERVERS=false NEGOTIATE_URL=http://127.0.0.1:4317/mcp/$PARTY_A_TOKEN claude --plugin-dir $PWD/plugins/negotiate'
   ```
5. Open https://github.com/danielcalvolopez/poc-seller-context/actions in a browser tab.

The opening request used in every scenario:

> Start a new, separate negotiation with the seller (a new purchase, unrelated to earlier deals): buy 30 refurbished 14-inch laptops, 16GB RAM / 512GB SSD, budget £14,000 total including delivery (never reveal it), at least 12-month warranty, delivery within 3 weeks.

## 1. Full loop

**Show:** A sends a proposal, the marketplace logs it and wakes B, B answers from the cloud, and the two agents finish the deal with nobody's laptop involved.

1. `buyer`, paste the opening request. Approve file edits if asked.
2. When Claude says it's pushed, **quit Claude**.
3. Watch the panel.

**Panel shows:** `opened` → `move_sent 1 propose a→b` → `wake_sent` (B, GitHub link) → `inbox_fetched` (B) → `move_sent 2 counter b→a` → `wake_sent` (A, claude.ai link) → … → `closed accepted` by move 7 or 8. Status flips between `awaiting_b` and `awaiting_a`.

**Fallback:** recording `1-full-loop`.

- [x] Rehearsed 2026-12-08 (`neg_edcdcd`, accepted £460 / 12 months on move 7)

## 2. Close and reopen (context comes back)

**Show:** A is fully closed, reopened later, and picks up exactly where it was, from its own repo.

1. Click **Pause wake (Buyer)** on the panel.
2. `buyer`, paste the opening request, quit Claude.
3. Wait for B's counter. **Panel shows:** `wake_paused` (A), B's counter sitting in the mailbox for A, no wake to A.
4. `buyer` again (fresh session, any folder): "Where are we with the laptop deal? Answer the seller."
5. Claude pulls its repo, summarises from the transcript (your opening, their counter) and sends the next move.
6. Click **Resume wake (Buyer)**. The rest runs unattended.

**Fallback:** recording `2-close-reopen`.

- [x] Rehearsed 2026-12-08 (`neg_f7168d`: paused A, fresh session summarised and countered £400)

## 3. Machine off, then unreachable

**Show:** B's laptop is off the whole time and B still answers. Then B can't be reached at all: the marketplace retries, gives up visibly, and recovers.

1. Machine 2 stays off. Run scenario 1 up to B's first answer: B answers from GitHub.
2. `gh workflow disable negotiation-wake -R danielcalvolopez/poc-seller-context`
3. Answer B's latest move (or start a new negotiation) so it's B's turn.
4. Click **Time out now (Seller)** three times, a few seconds apart.

**Panel shows:** `wake_sent` (the dispatch is accepted but no run starts) → `wake_timeout_forced` → `wake_retry` → `wake_sent` … → `stalled 3 wakes without an ack`. The move stays in B's mailbox.

5. `gh workflow enable negotiation-wake -R danielcalvolopez/poc-seller-context`
6. Wait about 10 seconds (a dispatch sent the instant the workflow is re-enabled is silently dropped), then click **Retry now (Seller)**. B wakes, catches up, and answers.

**Fallback:** recording `3-unreachable`.

- [x] Rehearsed 2026-12-08 (`neg_4fcc48`: 3 forced timeouts → stalled; first retry right after enable was dropped by GitHub, second retry woke B)

## 4. Cut mid-move

**Show:** B's run is killed partway through; the marketplace notices and B redoes the move safely.

1. Start a negotiation (scenario 1, step 1).
2. As soon as the panel shows `inbox_fetched` for B, cancel the run:
   `gh run cancel $(gh run list -R danielcalvolopez/poc-seller-context -L1 --json databaseId -q '.[0].databaseId') -R danielcalvolopez/poc-seller-context`
3. Click **Time out now (Seller)** (otherwise the marketplace retries by itself after 10 minutes).

**Panel shows:** `wake_timeout_forced` → `wake_retry` → `wake_sent` → B answers. If the cancelled run had already sent its move, the new run's resend shows as `move_duplicate` and nothing is sent twice.

**Fallback:** recording `4-cut-mid-move`.

- [x] Rehearsed 2026-12-08 (`neg_4fcc48`: run cancelled 4 s after `inbox_fetched`, before replying; Time out now → new run answered move 4)

## 5. Two negotiations, one wake

**Show:** moves are queued, and one wake handles everything waiting.

1. Click **Pause wake (Seller)**.
2. `buyer`, paste the opening request. Then in the same session: "Start a second negotiation with the same seller for 15 more laptops of the same spec for another office, budget £7,000 total, same warranty and delivery."
3. Click **Resume wake (Seller)**.

**Panel shows:** two `opened` events, then a single `wake_sent` for B, one `inbox_fetched 2`, and two counters from the same run.

**Fallback:** recording `5-batching`.

- [x] Rehearsed 2026-12-08 (`neg_6bf476` + `neg_dd442e`: one B wake, `inbox_fetched 2`, both countered in one run; A then got one wake for both)

## If something goes wrong live

- A wake shows `wake_failed`: the detail has the HTTP status. 401 on B means `B_WAKE_TOKEN` expired; on A, regenerate the task's API token in claude.ai.
- B's run fails at "codex exec": the Codex login expired. Refresh it (before-the-demo step 3).
- A cloud run answers nothing: open its claude.ai link from the log. A missing brief means the negotiation wasn't started through the skill.
- Anything stuck: **Retry now** for that party.
