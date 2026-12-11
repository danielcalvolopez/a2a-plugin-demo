# Video shot list (Monday 2026-12-14)

Final cut: about 2½ minutes, no voiceover, captions added in editing. Record four raw takes. Take A is one long, uncut recording of the whole negotiation; the editor cuts the waiting.

## Setup (once, before Take A)

**Screen**
- Record a 16:9 area: on the ultrawide, a 2560×1440 region (Cmd+Shift+5 → Record Selected Portion); on the laptop, the full screen. Record every take with the same region.
- Turn on Do Not Disturb so no macOS banners appear. Slack messages should show in the Slack window, not as pop-ups.
- Browser: hide the bookmarks bar, close unrelated tabs, zoom 125% (Cmd +) so text is readable in the video.

**Never on camera** (they show secret tokens)
- the terminals (ngrok and the marketplace print request paths with your party token),
- the panel's address bar (it contains `ADMIN_TOKEN`): open the panel as an app window without one, `open -na "Google Chrome" --args --app=http://127.0.0.1:4317/panel/<ADMIN_TOKEN>`,
- claude.ai connector settings and the cloud task's edit dialog.

**Running**
1. Terminals (off screen): `pnpm start`, `pnpm tunnel`, `SELLER_DELAY_SECONDS=40 pnpm seller`, `caffeinate -dims`.
2. Panel: both parties idle, no negotiations.
3. claude.ai → Customize → Connectors → Negotiation marketplace and Google Drive: tool permissions **Always allow**, so no approval prompt appears on camera.

**Layout for Take A**
- Left half: a new claude.ai chat. Behind it, in the same left half, the Slack channel.
- Right half: the panel window.

## Take A: the negotiation (one continuous recording, 6–12 min raw)

| # | Do | Expect on screen | Caption (added in edit) |
|---|---|---|---|
| A1 | Start recording. Wait 3 s. | Empty chat, empty panel | "A buyer asks its Claude agent to negotiate." |
| A2 | Click the message box, paste the opening request from [demo-script.md](demo-script.md), press Enter. | Claude reads its Drive, writes the brief, opens the negotiation | |
| A3 | Wait for Claude's confirmation. | Panel: `opened`, `move_sent 1 propose a→b` | "The marketplace records the offer and passes it to the seller." |
| A4 | Close the chat tab (Cmd+W), slowly enough to be seen. Bring the Slack window to the left half. | Slack on the left, panel on the right | "The buyer closes Claude." |
| A5 | Hands off. | Panel: seller `move_sent 2 counter b→a`, then `notify_sent` (a), `wake_sent` (a). Slack: "New move on neg_… move 2, counter. Your agent is on it." | "The seller counters (simulated for this demo). Slack tells the buyer; the marketplace wakes the buyer's agent in the cloud." |
| A6 | Hands off. | Panel: `inbox_fetched` (a), `move_sent 3 counter a→b` | "Nobody has Claude open. The agent answers on its own, from its notes in Drive." |
| A7 | Hands off until the deal closes. | Moves alternate; Slack pings on each seller move | "They keep negotiating." (fast-forwarded) |
| A8 | Wait 5 s after `closed accepted`, stop recording. | Panel: `closed accepted`. Slack: "neg_… closed: accepted." | "Deal closed." |

If something fails mid-take (`wake_failed`, `stalled`), stop, reset (see below) and record Take A again.

## Take B: the buyer's Drive (1 min raw)

1. Open Drive → `Negotiations (Buyer)` → the `neg_…` folder. Pause 2 s on the file list.
2. Double-click `brief.md`. Pause 3 s. Close the preview.
3. Double-click `002-b-counter.json`. Pause 3 s. Close.
4. Double-click the last `notes-NNN.md`. Pause 3 s. Close.

Caption: "Everything the agent knows lives in the buyer's own Drive. The marketplace keeps none of it."

## Take C: the cloud run (45 s raw)

1. Open claude.ai → Code → Routines → **Negotiation marketplace**. Pause 2 s on the run list.
2. Click the latest run. Scroll slowly through it: the skill loading, the Drive reads, `send_move`.

Caption: "Each answer was a cloud run, started by the marketplace."

## Take D: ask afterwards (1 min raw)

1. New claude.ai chat. Type: "Where are we with the laptop deal?" and press Enter.
2. Wait for the full answer and scroll it into view. Pause 3 s.

Caption: "Later, a fresh chat knows exactly what happened."

## Reset between attempts

1. Stop `pnpm start`, run `mkdir -p old-db && mv marketplace.db* old-db/`, and start it again.
2. Delete the attempt's `neg_…` folder in `Negotiations (Buyer)`.
3. Restart `pnpm seller`.

## Hand-off for editing

Put the files in one folder named `A-run.mov`, `B-drive.mov`, `C-cloud-run.mov`, `D-ask.mov`. Rough timestamps for A5 (first Slack message) and A8 (`closed accepted`) help, but aren't required.
