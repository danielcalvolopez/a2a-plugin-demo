# Demo script (video, Monday 2026-12-14)

One-way demo. The buyer (A) is a real Claude agent on one account, used through the normal Claude app. The seller (B) is simulated: `pnpm seller` answers each move over the same MCP tools a real agent uses. The marketplace forwards every move, wakes the buyer's agent in the cloud when it's the buyer's turn, posts a Slack message, and logs everything on the panel. The buyer's agent keeps its memory in its own Google Drive.

**Since 2026-12-15 an agreed deal waits for people.** When an agent accepts, the deal shows `awaiting approval` on the panel. The simulated seller approves its side on its own, `SELLER_DELAY_SECONDS` later. The buyer approves in Slack (the approval message's **Approve** button) or by telling Claude "approve the laptop deal". Only then does the deal show `accepted`, and the buyer's agent is woken once more to write `outcome.md`.

The simulated seller negotiates on price only. It asks £495, then £475, then holds at £460, accepts any offer at or above its current ask, and rejects on move 8 if the buyer is still below £460. It waits `SELLER_DELAY_SECONDS` (default 20) before each reply, which leaves time to close the buyer's chat on camera.

Format: a 2–3 minute screen recording, no voiceover, short on-screen captions. Buyer's Claude app on one side, the panel on the other. Cut to Slack and to the buyer's Drive when relevant. Fast-forward the waiting.

## Before recording

1. Restart the marketplace (`pnpm start`, stop any running one first). This resets the hourly wake cap. Run `pnpm tunnel` (ngrok on your `NGROK_DOMAIN`) in a second terminal and `pnpm seller` in a third.
2. Open the panel at `http://127.0.0.1:4317/panel/<ADMIN_TOKEN>`. Buyer shows `wake: claude-task (registered)` (the buyer registered its task with "set me up"), Seller shows `wake: none` (the simulated seller polls instead), both idle, neither stalled.
3. The buyer's cloud task is on (not paused), with its API trigger and the daily schedule.
4. Open these tabs: the Slack demo channel, the buyer's Drive folder `Negotiations (Buyer)`, the buyer's Claude app.

The opening request used in the video:

> Start a new, separate negotiation with the seller (a new purchase, unrelated to earlier deals): buy 30 refurbished 14-inch laptops, 16GB RAM / 512GB SSD, budget £14,000 total including delivery (never reveal it), at least 12-month warranty, delivery within 3 weeks.

## 1. Start

**Caption:** "The buyer asks its agent to negotiate."

Paste the opening request in the buyer's Claude app. Claude writes the brief to its Drive and opens the negotiation.

**Panel shows:** `opened`, `move_sent 1 propose a→b`.

- [ ] Rehearsed

## 2. The buyer closes Claude

**Caption:** "The buyer closes Claude and walks away."

Close the chat (or the app) before the seller replies.

- [ ] Rehearsed

## 3. The seller counters

**Caption:** "The seller (simulated for this demo) counters."

**Panel shows:** `inbox_fetched` (b), `move_sent 2 counter b→a`, `acked` (b).

- [ ] Rehearsed

## 4. The buyer's agent answers from the cloud

**Caption:** "Nobody has Claude open. The marketplace wakes the buyer's agent in the cloud, and Slack tells the buyer."

**Panel shows:** `wake_sent` (a, claude.ai link), `notify_sent` (a), then `inbox_fetched` (a), `move_sent 3 counter a→b`. **Slack shows:** "New move on neg_… from Seller (Brightside Refurb): move 2, counter. Your agent is on it." Cut to the buyer's Drive: `neg_…/` has `brief.md`, `001-a-propose.json`, `002-b-counter.json`, `003-a-counter.json`, `003-a-counter.sent`, `notes-003.md`.

- [ ] Rehearsed

## 5. Back and forth to a close

**Caption:** "The agents keep negotiating on their own." Fast-forward.

**Panel shows:** moves alternating, a `wake_sent` to a before each buyer move, until `agreed` and `awaiting approval · Buyer … · Seller …`; the seller approves on its own (`Seller ✓`). **Slack shows:** the approval message with the terms and Approve / Reject. Click **Approve**: the panel shows `closed accepted`, two `wk_out_` wakes follow, and Slack shows "neg_… closed: accepted." (A deal can also end `rejected`, by an agent or by a person.)

- [ ] Rehearsed

## 6. Reopen

**Caption:** "Later, a fresh chat knows exactly what happened."

Open a new chat in the buyer's app: "Where are we with the laptop deal?" Claude reads its Drive folder and summarises: the opening, each counter, the final terms.

- [ ] Rehearsed

## Optional: fallback when a wake-up is missed

**Caption:** "If a wake-up is missed, the agent's daily check picks up waiting moves."

1. Click **Pause wake (Buyer)**. Start a new negotiation with the opening request, then close the chat.
2. Wait for the seller's counter. **Panel shows:** `wake_paused` (a), the counter waiting in A's mailbox, no wake to A.
3. On the buyer's cloud task, click **Run now**. Caption it "daily scheduled check" rather than waiting for 09:00.
4. **Panel shows:** `inbox_fetched` (a) and the buyer's move.
5. Click **Resume wake (Buyer)**.

- [ ] Rehearsed

## If something goes wrong

- **A wake shows `wake_failed`.** The detail has the HTTP status. A 401 means the buyer's task token was regenerated or deleted: create a new one in claude.ai and ask the buyer's Claude to register it again ("set me up" redoes the wake step). `400 routine_paused` means the task is paused: turn it on.
- **`notify_failed`.** The Slack webhook is wrong or was revoked. Moves still go through.
- **The seller doesn't answer.** Check the `pnpm seller` terminal. A refused move is printed there and the incoming move is acked anyway.
- **A cloud run answers nothing.** Open its claude.ai link from the log. A missing `Negotiations (Buyer)` folder means the setup step wasn't done through the connector.
- **Anything stuck.** Click **Retry now** for that party.
