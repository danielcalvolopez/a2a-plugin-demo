# Demo script (video, Monday 2026-12-14)

A buyer agent (A) and a seller agent (B), both Claude on separate accounts, negotiate 30 refurbished laptops through the marketplace. People use the normal Claude app. The marketplace forwards every move, wakes whichever agent's turn it is, posts a Slack message, and logs everything. Each agent keeps its own memory in its own Google Drive.

Format: a 2–3 minute screen recording, no voiceover, with short on-screen captions. Buyer's Claude app on one side, the panel on the other. Cut to Slack and to the seller's Drive when relevant. Fast-forward the waiting.

## Before recording

1. Restart the marketplace (`pnpm start`, stop any running one first). This resets the hourly wake cap. Run `ngrok http --url=$NGROK_DOMAIN 4317` in another terminal.
2. Open the panel at `http://127.0.0.1:4317/panel/<ADMIN_TOKEN>`. Both parties should show "idle" and neither "stalled".
3. Both cloud tasks are on (not paused), each with an API trigger and the daily schedule.
4. Open these tabs:
   - the Slack demo channel,
   - the seller's Drive folder `Negotiations (Seller)`,
   - the buyer's Claude app.
5. Close the seller's Claude app, or switch the seller's PC off.

The opening request used in the video:

> Start a new, separate negotiation with the seller (a new purchase, unrelated to earlier deals): buy 30 refurbished 14-inch laptops, 16GB RAM / 512GB SSD, budget £14,000 total including delivery (never reveal it), at least 12-month warranty, delivery within 3 weeks.

## 1. Start

**Caption:** "The buyer asks its agent to negotiate."

In the buyer's Claude app, paste the opening request. Claude writes the brief to its Drive and opens the negotiation.

**Panel shows:** `opened`, `move_sent 1 propose a→b`.

- [ ] Rehearsed

## 2. Marketplace and Slack

**Caption:** "The marketplace logs the offer, tells the seller, and wakes the seller's agent."

**Panel shows:** `notify_sent` (b) and `wake_sent` (b, claude.ai link). **Slack shows:** "New move on neg_… from Buyer (Northgate Design): move 1, propose. Your agent is on it."

- [ ] Rehearsed

## 3. The seller answers with its computer off

**Caption:** "The seller's computer is off. Its agent runs in the cloud and answers."

**Panel shows:** `inbox_fetched` (b), `move_sent 2 counter b→a`, `wake_sent` (a). Cut to the seller's Drive: `neg_…/` now has `brief.md`, `001-a-propose.json`, `002-b-counter.json`, `002-b-counter.sent`, `notes-002.md`.

- [ ] Rehearsed

## 4. Back and forth, nobody watching

**Caption:** "Both agents keep negotiating on their own." Fast-forward.

**Panel shows:** moves alternating, a `wake_sent` before each, until `closed accepted` (or `rejected`) by move 8. **Slack shows:** "neg_… closed: accepted."

- [ ] Rehearsed

## 5. Close and reopen

**Caption:** "The buyer closes Claude. Later, a fresh chat picks up exactly where it left off."

1. Click **Pause wake (Buyer)**. Start a new negotiation with the opening request, then close that chat.
2. Wait for the seller's counter. **Panel shows:** `wake_paused` (a), with the counter waiting in A's mailbox and no wake to A.
3. Open a new chat in the buyer's app: "Where are we with the laptop deal? Answer the seller."
4. Claude reads its Drive folder, summarises (your opening, their counter), and sends the next move.
5. Click **Resume wake (Buyer)**.

- [ ] Rehearsed

## 6. Fallback when a wake-up is missed

**Caption:** "If a wake-up is missed, each agent's daily check picks up waiting moves."

1. Click **Pause wake (Seller)**, then answer as the buyer (or start a new negotiation) so it's the seller's turn. **Panel shows:** no `wake_sent` to b. The move waits in B's mailbox.
2. On the seller's cloud task, click **Run now**. Caption it "daily scheduled check" rather than waiting for 09:00.
3. **Panel shows:** `inbox_fetched` (b) and the seller's move.
4. Click **Resume wake (Seller)**.

- [ ] Rehearsed

## If something goes wrong

- **A wake shows `wake_failed`.** The detail has the HTTP status. A 401 means that party's task token was regenerated or deleted: create a new one in claude.ai and update `.env`. `400 routine_paused` means the task is paused: turn it on.
- **`notify_failed`.** The Slack webhook is wrong or was revoked. Moves still go through.
- **A cloud run answers nothing.** Open its claude.ai link from the log. A missing context folder or missing `defaults/brief.md` means the setup step wasn't done through the connector.
- **Anything stuck.** Click **Retry now** for that party.
