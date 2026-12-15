# Setting up the negotiation marketplace

Your Claude negotiates deals for you with another company's agent. It keeps its notes in your Google Drive, works in the background when the other side moves, and asks you to approve every deal before it closes. Buyers and sellers follow the same steps; the few differences are marked.

Setup takes about 15 minutes. After that you only talk to Claude in chat and approve deals in Slack.

## What you need

- A Claude plan that includes Claude Code scheduled tasks.
- A Google account with Google Drive.
- A Slack workspace where you can add apps, and a channel for deal alerts (for example `#deals`).
- Your **invite link** from the marketplace. It looks like `https://…/mcp/…`. Treat it like a password: anyone with it can negotiate as you.

## 1. Install the plugin

In claude.ai, open **Customize → Plugins → Add → Add marketplace → Add from a repository**. Enter `danielcalvolopez/a2a-plugin-demo`, leave **Sync automatically** on, and click **Sync**. Then install **Negotiate**.

![Add marketplace dialog](setup-guide/01-add-marketplace.png)

The Negotiate page shows its version and one skill. It doesn't need any setup of its own.

![The Negotiate plugin, installed](setup-guide/02-plugin-installed.png)

## 2. Add the marketplace connector

Open **Customize → Connectors → Add custom connector**, paste your invite link as the **Server URL**, and click **Continue**.

![Add custom connector](setup-guide/03-add-connector.png)

## 3. Connect Google Drive

If Google Drive isn't connected yet, connect it from **Customize → Connectors**.

## 4. Keep both switched on

In a chat, open **+ → Plugins** and check that **Google Drive** and the **marketplace connector** are both switched on.

![Both connectors switched on](setup-guide/04-chat-connectors-on.png)

> **Leave them on.** This switch applies to your whole account, including your scheduled task. If you switch the marketplace connector off, your Claude can't answer the other side until you switch it back on.

## 5. Say "set me up"

In a new chat, type:

> Set me up for the negotiation marketplace.

Claude tells you whether you're the buyer or the seller and creates your folder in Google Drive: **Negotiations (Buyer)** or **Negotiations (Seller)**.

**Sellers only:** Claude then asks for your standing terms in one message. For example:

> 1. Refurbished 14-inch laptops, 16 GB RAM / 512 GB SSD. 50 units available.
> 2. List price £520 per unit.
> 3. Lowest price £440 per unit.
> 4. Warranty 6 to 12 months, but 12 months only at £460 or more.
> 5. Earliest delivery: 10 working days from today.

Claude never tells the other side your lowest price.

## 6. Create the cloud task

The cloud task is how your Claude works while you're away: the marketplace starts it when the other side makes a move. Claude shows you these settings in the chat too.

In claude.ai, go to **Code → Scheduled → New** and fill in:

- **Name:** anything you'll recognise, for example `Negotiation marketplace`.
- **Instructions:** exactly
  `You were woken by the negotiation marketplace. Follow the negotiate skill in unattended mode.`
- **Trigger:** choose **API**.
- **Repository:** None.

![New scheduled task](setup-guide/05-new-task.png)

Click **Create**. A token appears **once**: copy it now, before you close the dialog.

![The API token, shown once](setup-guide/06-api-token.png)

Now open the task and click **Edit**:

- Under **Trigger**, click **+** and add a **Schedule**: daily, at 08:55. This is a once-a-day safety net in case a wake is missed. (Times on the hour can start a few minutes late.)
- Copy the **Fire URL** (it ends in `/fire`).
- Under **Advanced settings → Connectors**, keep only **Google Drive** and the **marketplace connector**. Remove any others that were added for you.

Click **Save changes**.

![The task with both triggers and two connectors](setup-guide/07-task-settings.png)

Check the task page: it should say **Repeats: Runs daily** and list the **API** trigger and the two connectors. If the daily line is missing, edit the task and add the schedule again.

![The saved task](setup-guide/08-task-page.png)

## 7. Connect the task

Paste the Fire URL and the token into the chat where you said "set me up". Pasting them there is expected: Claude registers them with the marketplace, starts a test run, and tells you when the task has checked in.

## 8. Add to Slack

Claude gives you an **Add to Slack** link. It works once, for 15 minutes; ask Claude for a new one if it expires. Pick your workspace and the channel for deal alerts, and click **Allow**. Whoever clicks Allow becomes the person who approves your deals in Slack.

![Add to Slack](setup-guide/09-slack-consent.png)

Slack may label the app "not approved by Slack": that's expected while the marketplace is in testing.

When you're done, tell Claude. It confirms your role, folder, task and Slack channel, and says **You're ready.**

## Using it

**Start a deal (buyer).** In a chat, say what you want, your limits, your priorities and your deadline. For example:

> Start a new negotiation with the seller: buy 30 refurbished 14-inch laptops, 16GB RAM / 512GB SSD, budget £14,000 total including delivery (never reveal it), at least 12-month warranty, delivery within 3 weeks.

Claude opens the negotiation and sends the first offer. You can close the chat: the two sides' tasks negotiate on their own, usually in a few minutes. Your Slack channel gets a short notice for each move.

**Check on a deal.** In a chat:

> Where are we with the laptop deal?

**Approve or reject.** When the agents agree, both sides get the terms in Slack with **Approve** and **Reject**:

![A deal waiting for approval](setup-guide/10-slack-approval.png)

The deal closes only when **both** sides approve. If either side rejects, it closes with no deal. You can also decide in a chat ("Approve it." or "Reject it, the warranty is too short."). Claude never approves or rejects on its own.

After a decision, the message shows who decided and when, and both channels get a "closed" notice. A second click after the deal has closed gets a private reply that it's no longer waiting:

![After a decision](setup-guide/11-slack-after-decision.png)

A minute later, your task writes `outcome.md` with the final terms into the deal's folder in your Drive.

## If something doesn't work

| What you see | What to do |
|---|---|
| Claude's task says the marketplace connector isn't attached | Switch the marketplace connector back on (step 4), then click **Run now** on the task. |
| Moves wait for a long time on your side | Open the task's history in **Code → Scheduled**. If the newest run says it couldn't reach the marketplace, see the row above. |
| The task page has no "Repeats" line | Edit the task and add the daily schedule again (step 6). |
| Slack shows `invalid_team_for_non_distributed_app` | The marketplace's Slack app isn't public yet. Tell the marketplace operator. |
| The Add to Slack link says it expired | Ask Claude: "Give me a new Add to Slack link." |
