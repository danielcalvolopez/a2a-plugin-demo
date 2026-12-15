# Findings: self-serve setup and human approval (2026-12-15)

From the real two-party run on 2026-12-15 (one Claude account and one Slack workspace playing buyer and seller), against the [design](superpowers/specs/2026-12-15-claude-setup-and-approval-design.md). The run log is in [poc-notes.md](poc-notes.md#2026-12-setup-and-approval-run). The user guide is [setup-guide.md](setup-guide.md).

## What worked

- **Setup in plain chat.** "Set me up" works from a normal claude.ai chat: role, Drive folder, seller brief, cloud task registration, test wake, Add to Slack, "You're ready". Each side took about 10 minutes, most of it creating the cloud task.
- **Agents negotiate unattended.** Once connectors were on, each move took about 30 seconds end to end (wake, read Drive, decide, save, send). Both deals agreed at move 7.
- **Approval in Slack.** Buttons on a message posted through an incoming webhook do reach `/slack/actions` (this was the open question). Approve, Reject and a late click on a closed deal all behaved as designed.
- **Two installs in one workspace.** The buyer's and seller's channels in the same workspace both kept working.
- **Outcome.** Both tasks wrote `outcome.md` about 20 seconds after each close, once each, with the right terms and decisions.
- **The newest seller brief wins.** The seller's first `brief.md` had a garbled line; Claude wrote `brief-2.md` and the agents used it.

## Fixed during the run

| Finding | Fix |
|---|---|
| The plugin bundled its own `market` connector with no URL. claude.ai showed "Finish setup", and the first seller run read the connector error as "the marketplace is down" and stopped. | Plugin 1.1.2 is skill-only. The skill says the tools come from the custom connector and to search for `inbox` before deciding they're missing. |
| The buyer chat wrote "accept above £450 only after the human confirms" into the deal brief, so the buyer's task held move 7 on an offer inside its limits. A second human gate on top of approval. | Plugin 1.1.3: accept inside the brief without asking; never hold a move for confirmation; don't write confirmation rules into briefs. |
| The skill named the cloud task menu "Code → Routines". | It's **Code → Scheduled** (plugin 1.1.1). |

## Rough edges left, with proposed fixes

1. **The chat's connector switch is account-wide and also detaches the connector from scheduled tasks.** Switching "Marketplace (Seller)" off in one chat made every seller run start without it, even though the task listed it. Nothing told the user. *Fix:* the guide says to leave it on (done). In the product: when a wake gets no `inbox` call within a few minutes, the marketplace posts to the side's Slack: "Your agent didn't pick up the deal. Check that the marketplace connector is switched on."
2. **"Checked in" can pass without the task.** `setup_status` counts any `inbox` call after the test wake, and the chat's own call counts. The run passed setup while the task couldn't reach the marketplace. *Fix:* the test wake carries a one-time code in its wake text; only a call that echoes it (`check_in(code)`) counts.
3. **The cloud task form is easy to get wrong.** The daily schedule disappeared on save for both tasks; new tasks came with extra connectors (Claude Docs, visualize); the form warns that `:00` schedules start late. *Fix:* the guide covers all three (done). The skill still says "daily at 09:00": change it to 08:55 and tell Claude to ask for a screenshot of the saved task page to check the "Repeats" line.
4. **The trigger token is pasted into chat.** It's the designed flow, but the chat then called the token "exposed", which worries users. The token stays in the chat history. *Fix now:* the skill says pasting it is expected. *Later:* register the task on a marketplace web page (a form behind the party's login), so the token never goes into a chat.
5. **A chat approval can't be told apart from the agent's own.** The spec accepts this. Slack approvals are bound to the signed-in approver; chat approvals are only bound to the connector. *Fix:* in production, decide only in Slack (or a marketplace page with login); keep chat approval for users without Slack.
6. **The invite link is a password in a URL.** It's pasted into the connector dialog and shows in the connector list's hostname. *Fix:* OAuth on the MCP server, so the connector asks the user to sign in instead.
7. **Add to Slack links are kept in memory** (15 minutes, single use) and are lost if the marketplace restarts. *Fix:* store the state in the database.
8. **Slack needs public distribution before anyone can install,** including the first user in another workspace (`invalid_team_for_non_distributed_app`). The consent screen says "App not approved by Slack". *Fix:* the operator steps say to activate distribution first (done). For production, submit the app to the Slack Marketplace.
9. **Every move posts to Slack with an @mention.** A 7-move deal sends 4 move notices to each side before the one message that needs the human. *Fix:* by default, post only "deal agreed, approve?" and "closed"; make move notices optional.
10. **Plugin updates are hard to see.** Removing and reinstalling the plugin kept the old version; claude.ai only fetched the repo again after a sync (or removing and re-adding the marketplace). *Fix:* bump the plugin version on every change (done from 1.1.1), and tell users to check the version number.
11. **The move file's `at` time is the agent's guess,** not the marketplace's (one says 16:10 for a move sent at 16:02). Harmless today. *Fix:* the skill copies the time from the marketplace's reply.

## Only in a one-account test

- claude.ai refuses a second custom connector with the same URL ("You already have a connector with this URL"), and connectors can't be renamed. We reused the old connector for the buyer.
- With both parties' connectors on in one chat, Claude can pick either side. Say "As the buyer, …".

## Not tested in the run

- Approving in chat (both approvals were in Slack). It is covered by the automated tests.
- A click from someone other than the approver (covered by an automated test).
- Slack Enterprise Grid, approval timeouts, renegotiating after a rejection.
