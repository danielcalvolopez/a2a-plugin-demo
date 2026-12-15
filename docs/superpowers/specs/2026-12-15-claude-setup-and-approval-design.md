# Claude-only setup guide and human approval — design

Date: 2026-12-15. Builds on [2026-12-10-claude-drive-chat-poc-design.md](2026-12-10-claude-drive-chat-poc-design.md).

## Intent

The team (Gedi and the FE team) decided to focus on Claude only and asked for:
- a user workflow for both the buyer and the seller, with docs that make the setup clear **from the user's perspective**: installing the plugin and setting everything up;
- good alternatives to Google Drive for keeping context;
- new: **human in the loop**. When the agents agree a deal, a person on each side must approve it.

The audience is the team, judging whether the approach holds up for real clients. So the setup has to be something an ordinary user could do, and the guide has to come from a real run on both sides, not from how we think it works.

## Goals

1. A user on either side gets from nothing to "ready" with: install the plugin, add two connectors, say "set me up", create one cloud task, paste one thing back, click "Add to Slack". No step requires the marketplace operator after the invite.
2. An agreed deal waits for both people's approval. Approve in Slack (button) or in Claude chat. Both approve → closed, accepted. Either rejects → closed, rejected.
3. A setup guide for buyer and seller (user's perspective, with screenshots of the settings screens), a separate short operator section, and a findings doc: rough edges still left, plus storage alternatives (research only).
4. Everything tested end to end with a real buyer **and a real seller** (both Claude, not the simulated script).

## Non-goals

- OpenAI / ChatGPT / Codex parties.
- Renegotiation after a rejection (a future option; not shown).
- Self-signup for companies: the operator still creates each party and hands out an invite.
- OAuth instead of URL tokens for the marketplace connector.
- Approval timeouts. A deal awaiting approval waits indefinitely.
- Building another storage backend into the skill. Storage alternatives are research only this round.
- A video. (Screenshots in the guide instead.)

## Anti-goals (would make this a failure even if it works)

- The marketplace starts holding agents' memory (briefs, notes, reasoning). It still only passes moves, wakes, notifies and logs.
- An agent can complete a Slack approval on its own. The Slack path must prove a specific human clicked.
- Secrets in the docs: party URLs, trigger tokens, Slack secrets and the panel URL are blurred or cropped in every screenshot.
- Setup that is longer or more technical for the user than today's README steps.

## Constraints

- Existing stack: Node 24 native TS, `node:sqlite`, `@modelcontextprotocol/sdk` 1.32.2, zod, `node --test`, pnpm. No new dependencies without asking the user: Slack request signing uses `node:crypto`, the Slack OAuth exchange uses `fetch`.
- TDD for marketplace and skill-facing behaviour; the suite and `pnpm typecheck` stay green.
- The marketplace runs on the operator's machine behind the ngrok static domain (`pnpm tunnel`).
- Only **one Claude account** is available (the user's personal Max account) and one Slack workspace. Both parties are set up on it (see Testing).
- claude.ai facts this relies on (verified 2026-12-10): plugin skills sync into chat and cloud tasks as `negotiate:negotiate`; claude.ai chat ignores plugin MCP servers whose URL uses `${user_config.*}`, so the marketplace connector is added by hand; cloud-task API tokens can only be generated in the claude.ai web UI; saving an API trigger can remove the task's schedule; the Drive connector can only create files, and only in folders it created.

## Approaches considered

**How much to change before writing the guide**
- A. Document today's setup as is, listing each rough edge with a proposed fix. Quick; the team judges a flow with known gaps.
- **B. Remove operator involvement first, then document (chosen).** Registration through chat, a wake test, "set me up" in the skill, Add to Slack. More work, but the guide shows roughly what a client would really do.
- Middle path (register tool + first-use setup only). Not chosen.

**How each company connects Slack**
- 1. Each company creates its own Slack app (webhook + interactivity + signing secret) and pastes three values. About ten minutes of Slack admin per company.
- **2. One marketplace Slack app; each company clicks "Add to Slack" (chosen).** One click for the user; the person who installs it becomes the approver. More to build: an OAuth route and per-party Slack storage.

**Where people approve**
- **Slack buttons as the main path, Claude chat as an alternative (chosen).** A Slack click is signed by Slack and carries the clicker's user ID, so the marketplace can check it is that party's approver. A chat approval goes through the agent's tool call, so the marketplace can't tell the person from the agent; allowed for the POC and called out in the docs.

**What a human rejection does**
- **Ends the deal as rejected (chosen).** Sending it back to the agents with a reason is the future "renegotiate" option.

## Design

### 1. Parties and their settings

- `marketplace.config.json` still defines the parties (id, label, vendor, party token). Creating a party and sending its invite (the connector URL `https://<domain>/mcp/<party token>`) stays an operator task.
- Each party's **wake** and **Slack** settings move into the marketplace's database, written by the party through tools (below). Settings in the config file remain as a fallback, so `marketplace.local.json` and the simulated seller keep working.
- The marketplace tells an agent who it is: `inbox` (or a small `whoami`) returns the party id **and its role** (`buyer` / `seller`, from config). The skill uses the role to pick its Drive folder, `Negotiations (Buyer)` or `Negotiations (Seller)`. This matters because with one test account both folders live in the same Drive, and today's rule ("the one folder whose name starts with `Negotiations (`") would be ambiguous.

### 2. New marketplace tools (party-scoped, over the existing MCP endpoint)

- **register_wake** — takes the cloud task's trigger URL and token, stores them as this party's `claude-task` wake. Validates that the URL looks like a Claude cloud-task fire URL. Replaces the `.env` hand-off.
- **test_wake** — fires the registered task once with a test message. Reports whether the fire was accepted, and (on a later call or via setup status) whether the woken run checked in by calling `inbox`. That check-in is the proof setup worked.
- **slack_install_link** — returns this party's "Add to Slack" link (single-use, expiring, bound to the party).
- **setup_status** — what's done: wake registered, last test wake fired and checked in, Slack connected (workspace, channel, approver).
- **decide_deal** — approve or reject a deal awaiting approval, with an optional reason. Recorded in the log as a chat decision. The skill only calls it when a human present asks to.

Exact names and shapes are the builder's call, as long as the skill and the guide use the same ones.

### 3. "Set me up" in the skill (human present)

When the user asks to be set up, the agent:
1. Learns its role from the marketplace and creates `Negotiations (<Role>)` through the Drive connector, if missing.
2. Seller only: asks a few questions (product, list price, floor, warranty and delivery limits) and writes `defaults/brief.md`. Buyer: nothing extra; each negotiation's brief is written when the buyer starts it.
3. Tells the user exactly how to create the cloud task: no repository; only the marketplace connector and Google Drive; the prompt text; an API trigger, then **+** a daily schedule, then check both triggers are still there.
4. Asks the user to paste the trigger URL and token, calls `register_wake`, then `test_wake`, and confirms the woken run checked in.
5. Gives the "Add to Slack" link and confirms Slack is connected.
6. Ends with `setup_status` and a one-line "you're ready".

Unattended runs must handle a test wake gracefully (empty inbox → one-line summary).

### 4. Slack: one marketplace app

- The operator creates one Slack app with: incoming webhooks (the `incoming-webhook` scope needs a bot user), interactivity pointed at `https://<domain>/slack/actions`, an OAuth redirect `https://<domain>/slack/oauth`, and public distribution turned on so other workspaces can install it. Its client ID, client secret and signing secret go in the operator's `.env`.
- Add to Slack: the party's link goes through Slack's OAuth consent, where the user picks a channel. The callback exchanges the code and stores, for that party: webhook URL, channel, workspace ID, and the installing user's ID as **the approver**.
- Move notifications stay metadata-only (as today), with an @mention of the approver.
- The approval message is the exception: it shows the agreed terms (price, units, warranty, delivery) with **Approve** and **Reject** buttons. It goes to the party's own workspace.
- A click is accepted only if Slack's signature is valid (timestamp within 5 minutes) and the clicker is that party's approver in that workspace. Anyone else gets a private "only @approver can decide this" reply. After a decision the message is updated in place (via the interaction's `response_url`) to show who decided and when.

### 5. Approval flow

- An agent's `accept` no longer closes the deal. The negotiation moves to a new status, `awaiting_approval`, with the final terms. No more moves are allowed.
- Both parties' approvers get the approval message. Each side's decision is recorded with its source (Slack or chat).
- Both approve → `accepted`. Either rejects → `rejected`, with who rejected and the reason in the log. The other side's pending decision no longer matters.
- On the final decision: a "closed" Slack message to both parties, and **each agent is woken once** so it writes `outcome.md` (approved or rejected) to its own Drive. A later chat then knows how it ended.
- In chat, "status" shows deals awaiting approval and offers approve/reject.
- The panel shows `awaiting approval` with each side's state (✓ approved, ✗ rejected, … waiting).
- The simulated seller (`pnpm seller`) approves on its own after its usual delay, so the one-way demo still works.

### 6. Docs

- **Setup guide** (`docs/setup-guide.md`, also published as a page for the team): buyer and seller, written for the user. Steps: install the plugin (Customize → Plugins → add the marketplace repo), add the marketplace connector from the invite, connect Google Drive, say "set me up", create the cloud task, paste the trigger back, Add to Slack, then using it (start a deal, check status, approve in Slack or chat). Screenshots of the settings screens only (about 8 to 10), captured in English with secrets blurred; chat steps quote the exact words to type.
- **Operator section** (in the README): create parties and invites, the Slack app, hosting and tunnel, the panel.
- **Findings doc**: rough edges still left (for example: the trigger token is pasted into a chat; chat approval can't be told apart from the agent; the marketplace connector is a manual add; the task schedule gotcha), and storage alternatives.
- The README's stale "upload the skill" step is replaced by the plugin.

### 7. Storage alternatives (research only)

Desk research on which claude.ai connectors a **cloud task** could use to keep a party's context unattended: Notion, Microsoft 365 (OneDrive/SharePoint), Box, a GitHub repo (already proven in the 12-08 variant), and any others found. For each: can it create and update content without a person approving, what the append-only or folder rules are, and what setup the user needs. Output: a short comparison against Google Drive with a recommendation. No skill changes.

## Testing

- **One Claude account as both parties:** two marketplace connectors (buyer URL, seller URL), two cloud tasks each with only its own connector enabled, two Drive folders. In chat, the other side's connector is turned off for that conversation.
- **One Slack workspace** for both sides; the user is the approver for both.
- Runs to do:
  1. Set up the buyer, then the seller, from scratch using only the guide.
  2. The buyer starts a deal in chat and closes the chat; the two tasks negotiate to agreement; one side approves in Slack, the other in chat → accepted; both Drive folders get `outcome.md`.
  3. A second deal where one side rejects in Slack → rejected.
  4. A click from someone other than the approver is refused (at least as an automated test).
- Screenshots are taken during run 1: buyer fully first, before the seller connector exists; settings pages that later show both connectors are cropped.
- **Before run 1, set the old demo aside (nothing deleted):** the user renames the old Drive folder to `Negotiations (Buyer) – old` by hand in Drive, pauses the old buyer cloud task (its connector stays), and the marketplace starts on a new database file. Reversing these steps restores the one-way demo.
- **Who does what:** the user does the clicks in their own claude.ai, Drive and Slack (cloud tasks, API tokens, Add to Slack, approvals) and takes the screenshots, following a checklist from the builder. The builder crops and blurs the screenshots and places them in the guide.
- The plugin marketplace stays this repo (`danielcalvolopez/a2a-plugin-demo`, already public); clients add it by name. A separate plugin-only repo is a later clean-up, not needed now. *(Builder's call.)*
- No deadline. If scope has to shrink, cut in this order: the storage research, then the Slack-signed reject in run 3 (keep the automated test). *(Builder's call.)*
- The team page is a Claude artifact published from the same `docs/setup-guide.md` content, with screenshots shipped as its own image files. *(Builder's call.)*

## Left to the builder

- Database schema, exact tool names and inputs, error messages, Slack message wording and layout.
- The format of the install-link state and how it expires.
- How the final wake reaches each agent so that `inbox` reports the closed deal (for example a closing item in each mailbox).
- Validation details for trigger URLs.
- Whether `whoami` is a separate tool or part of `inbox`.
