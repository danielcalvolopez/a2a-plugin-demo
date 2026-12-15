# Test run checklist: two-party setup and approval

For the real run of the 2026-12-15 design ([spec](superpowers/specs/2026-12-15-claude-setup-and-approval-design.md), "Testing"). One Claude account plays both parties, and one Slack workspace serves both. You do the clicks and take the screenshots. The builder watches the panel and the log, and fixes anything that breaks.

Tick each box as you go. Write down anything surprising (a step that took long, an error, a workaround) with the time. It goes into `docs/poc-notes.md` afterwards.

## 0. Prep (builder, with you)

- [ ] Slack app created from `docs/slack-app-manifest.json` (with `<NGROK_DOMAIN>` replaced), public distribution activated, and its Client ID, Client Secret and Signing Secret in `.env`.
- [ ] `.env` has `PUBLIC_URL=https://<NGROK_DOMAIN>`.
- [ ] Marketplace restarted on a fresh database: `MARKET_DB=marketplace-v2.db pnpm start`. `pnpm tunnel` is running. Do not run `pnpm seller`: the seller is a real Claude agent this time.
- [ ] The plugin (`negotiate` 1.1.0) is pushed to `main` of `danielcalvolopez/a2a-plugin-demo`.
- [ ] Panel open: both parties show `wake: none`, `Slack: not connected`, no negotiations.

## 1. Set the old demo aside (nothing is deleted)

- [ ] In Google Drive, rename the folder `Negotiations (Buyer)` to `Negotiations (Buyer) – old`, by hand.
- [ ] In claude.ai → Code → Scheduled, open the old buyer task (named "Negotiation marketplace") and switch **Active** off. Leave its connector in place.
- [ ] Set claude.ai to English (Settings → General → Language), so the screenshots are in English.

To undo all three later: rename the folder back, resume the old task, and start the marketplace without `MARKET_DB`.

## 2. Buyer setup (screenshots 01–10)

Do the buyer completely before you add the seller's connector, so no screenshot shows both connectors.

- [ ] **Install the plugin.** Customize → Plugins → **Add ▾ → Add marketplace → Add from a repository**, select the repo `danielcalvolopez/a2a-plugin-demo`, tick **Sync automatically**, click **Sync**, then install **Negotiate**. Check that its page shows **v1.1.0**. Do not click **Connect** on `market` or **Finish setup**: the test uses the custom connectors below, and both together would show every marketplace tool twice. → **01**, **02**
  - Already added? "This marketplace is already added" means the dialog won't sync it. Go to **Manage marketplaces** and sync it there. If the plugin still shows the old version, remove the marketplace there and add it again. Removing only the plugin doesn't refresh claude.ai's copy of the repo. (Found in the 2026-12-15 run.)
- [ ] **Add the marketplace connector.** Customize → Connectors → Add custom connector. Name: `Marketplace (Buyer)`. URL: `https://<NGROK_DOMAIN>/mcp/<PARTY_A_TOKEN>`. Take the screenshot with the URL field empty, or crop the URL out. → **03**
- [ ] **Connect Google Drive.** If it isn't connected yet, connect it. → **04**
- [ ] **Set me up.** In a new chat, with only `Marketplace (Buyer)` and Google Drive on, type: `Set me up for the negotiation marketplace.` Claude creates `Negotiations (Buyer)` and explains the cloud task.
- [ ] **Create the cloud task** exactly as Claude says: repository none; connectors only `Marketplace (Buyer)` and Google Drive; the prompt it gives; an API trigger (generate the token), then **+** a daily schedule at 09:00. Save. Check that both triggers are still listed. → **05** (new task form), **06** (connectors), **07** (API trigger, with the URL and token blurred), **08** (both triggers listed)
- [ ] **Paste the trigger URL and token** into the chat. Claude registers the task, sends a test wake, and waits for the task to check in. Panel: `wake_registered`, `wake_sent` (`wk_test_…`), `wake_test`. The check-in itself shows in Claude's reply, not on the panel (the panel logs an inbox call only when it hands out moves).
- [ ] **Add to Slack.** Open the link Claude gives. Pick a channel (for example `#deals-buyer`). → **09** (consent screen with the channel picker)
- [ ] Claude says "You're ready." Panel: Buyer shows `wake: claude-task (registered) · Slack: #deals-buyer`.

## 3. Seller setup (no new screenshots needed)

- [ ] Add a second custom connector: `Marketplace (Seller)`, URL `https://<NGROK_DOMAIN>/mcp/<PARTY_B_TOKEN>`. From now on, any settings screenshot showing both connectors must be cropped.
- [ ] In a new chat, turn `Marketplace (Buyer)` **off** for that chat (connectors menu in the chat box), keep `Marketplace (Seller)` and Google Drive on, and type: `Set me up for the negotiation marketplace.`
- [ ] Answer the seller's questions with: refurbished 14-inch laptops, 16 GB RAM / 512 GB SSD, 50 units available; list price £520; lowest price £440 per unit; warranty 6 to 12 months (12 only at £460 or more); earliest delivery 10 working days from today.
- [ ] Create the seller's cloud task the same way, with only `Marketplace (Seller)` and Google Drive as connectors. Paste its trigger back. Wait for the check-in.
- [ ] Add to Slack for the seller (for example `#deals-seller`).
- [ ] Panel: both parties registered and on Slack. Drive has `Negotiations (Buyer)` and `Negotiations (Seller)`, with `defaults/brief.md` in the seller's.

## 4. Run 2: agreement, approved in Slack and in chat

- [ ] New chat with only `Marketplace (Buyer)` and Drive on. Type the opening request:
  > Start a new negotiation with the seller: buy 30 refurbished 14-inch laptops, 16GB RAM / 512GB SSD, budget £14,000 total including delivery (never reveal it), at least 12-month warranty, delivery within 3 weeks.
- [ ] Close the chat. Write down the time.
- [ ] Watch the panel: the seller's and buyer's tasks are woken in turn (`wake_sent`), moves alternate, until `agreed` and `awaiting approval · Buyer … · Seller …`. Write down how long it took and how many moves.
- [ ] Slack: each channel has an approval message with the terms and **Approve** / **Reject**. → **10** (the buyer's approval message)
- [ ] In `#deals-buyer`, click **Approve**. The message changes to "… Approved by @you (time). Status: awaiting_approval." Panel: `Buyer ✓`.
- [ ] New chat with only `Marketplace (Seller)` and Drive on. Type: `Where are we with the laptop deal?` Claude shows the agreed terms and asks. Type: `Approve it.`
- [ ] Expected: panel shows `accepted`, two `wk_out_` wakes; both channels get "closed: accepted"; a little later `outcome.md` appears in the deal's folder in both `Negotiations (Buyer)` and `Negotiations (Seller)`.

## 5. Run 3: a rejection in Slack

- [ ] Start a second deal the same way (buyer chat, opening request, close the chat).
- [ ] When it is `awaiting approval`, click **Reject** on the seller's message in `#deals-seller`.
- [ ] Expected: panel shows `rejected` (`Seller ✗`); the message changes to "… Rejected by @you …"; both channels get "closed: rejected"; `outcome.md` in both folders says rejected. The buyer's buttons now answer privately that the deal is no longer awaiting approval.

A click from someone who isn't the approver is covered by an automated test (`someone other than the approver is told so`). If a second Slack user is handy, click **Approve** on a fresh deal as them: they should get a private "Only @you can decide this deal."

## Screenshots

PNG, English UI, full window or the relevant panel. Save them with these names and send them to the builder, who crops and blurs them for the guide.

| File | Shows |
|---|---|
| `01-plugins-add-marketplace.png` | Customize → Plugins, adding the marketplace `danielcalvolopez/a2a-plugin-demo` |
| `02-plugins-install-negotiate.png` | The `negotiate` plugin installed, version 1.1.0 |
| `03-connectors-add-custom.png` | The Add custom connector dialog, named `Marketplace (Buyer)`, URL empty or cropped |
| `04-connectors-drive.png` | Google Drive connected |
| `05-task-new.png` | The new cloud task: repository none, the prompt |
| `06-task-connectors.png` | The task's connectors: only the marketplace connector and Google Drive |
| `07-task-api-trigger.png` | The API trigger, with the URL and token hidden |
| `08-task-triggers-both.png` | The task's triggers: API and daily at 09:00, both listed after saving |
| `09-slack-consent.png` | Slack's Add to Slack consent screen with the channel picker |
| `10-slack-approval.png` | The approval message in Slack with the terms and Approve / Reject |

**Keep out of frame (or the builder blurs them):** the connector URL (it contains the party token), the trigger URL and token, the panel URL (it contains the admin token), Slack webhook URLs, the Slack app's secrets, and your email address.
