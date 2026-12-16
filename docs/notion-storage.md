# Notion as the context store

Desk research, 2026-12-16, primary sources only (Notion developer docs and help centre, Anthropic docs, the claude.com connector directory). Follows [storage-options.md](storage-options.md). The smoke test prompt passed in a claude.ai chat on 2026-12-16 (see Results); it has not yet run as an unattended cloud task.

## Verdict

**Feasible on paper, unproven in practice.** Notion's official MCP server covers everything the agent needs: it creates child pages, edits content in place, and lists a page's children through fetch, and Anthropic documents that a cloud scheduled task can use an included connector, writes included, with no approval step. No source confirms that the Notion connector keeps working unattended in a repo-free task over days, including token refresh with two tasks on one account. The test plan below settles that.

## 1. Tools and format

Notion's hosted server is `https://mcp.notion.com/mcp`. Tool names below are as Claude sees them (OpenAI clients drop the `notion-` prefix on search and fetch).

| Need | Tool and parameters (as documented) |
|---|---|
| Create a page | `notion-create-pages`: `pages: [{properties: {title}, content}]`, optional `parent`, `icon`, `allow_async`. With no parent, it creates a private page. |
| Child pages under a parent | Same tool with `parent: {"page_id": "…"}`. All pages in one call share that parent. |
| Replace a page's whole content | `notion-update-page` with `page_id`, `command: "replace_content"`, `new_str`. |
| Search-and-replace in a page | `notion-update-page` with `command: "update_content"`: a list of `{old_str, new_str}` operations, optional `replace_all_matches`. Each `old_str` must match exactly one place. Unmatched operations come back as `no_match` warnings; if none match, the page is left unchanged. The REST endpoint names the list `content_updates`; the MCP field name isn't spelled out in the docs, so read it from the tool schema. |
| Rename a page | `notion-update-page` with `command: "update_properties"` (title is a property). |
| Fetch a page | `notion-fetch` with a page URL or ID. Returns Notion-flavoured markdown plus `path` and `page_last_edited_at`. Child pages appear in the content as `<page url="…">Title</page>` tags, which is how we list children. |
| Search | `notion-search`: query, optional location filter (page, data source or teamspace), up to 50 results. Title-only and editor/date filters need Business or Enterprise; on other plans they are dropped with a `notices` entry. |
| Async | Create and update accept `allow_async`. `notion-update-page` can return an `async_task` even without it; poll `notion-get-async-task` until `succeeded` before relying on the write. |
| Other | `notion-move-pages`, `notion-duplicate-page`, `notion-delete-pages` (needs `user_confirmed: true`, marked destructive), `notion-get-version-changes` (shows whether an edit came from a person, AI or an MCP client). |

**Format.** Content is Notion-flavoured Markdown: CommonMark plus GFM tables and Notion XML tags. The spec says code blocks must be fenced, and text inside code is "already literal" (no tag escaping). So a ```` ```json ```` block should keep a move's JSON as written. A byte-exact round trip through `notion-fetch` is **unverified**. Fallback: `notion-create-attachment` stores inline UTF-8 text (JSON allowed, up to 200 KiB), and `notion-download-attachment` returns "the complete UTF-8 text content".

**Danger.** If a `replace_content` or `update_content` call leaves out an existing `<page>` tag, Notion deletes that subpage when `allow_deleting_content` is true, and otherwise the call fails. Never replace the content of a page that has child pages (the parent page, a negotiation page, `defaults`).

**Limits.**
- Every MCP tool call counts against the REST request limits: 180 requests a minute per connection (600 on Business and Enterprise), plus a workspace-wide limit. Notion MCP retries once if the wait is 2 s or less; otherwise it returns `rate_limited` with `retry_after_seconds`.
- REST size limits: 2,000 characters per rich-text segment, 1,000 blocks and 500 KB per payload. Whether MCP splits a long code block for us is **unverified**. Our move files are about 250 characters, so this shouldn't matter.
- Content too large to parse in one call returns `validation_error`. Pages over about 20,000 records are truncated.

## 2. Claude side

- **Directory connector.** Yes. claude.com/connectors/notion lists it as made by Notion and "Anthropic verified". Sign-in is required, and the connector URL is `https://mcp.notion.com/mcp`.
- **In a cloud scheduled task.** All connected connectors are included by default; you remove the ones you don't need in Advanced settings > Connectors. "Claude can use an included connector during a run, including writes." Runs start in auto mode and stop only for an ask rule or repeated blocks. The fired prompt can't count as approval. Connector traffic goes through Anthropic's servers, so no network allowlist is needed. Scheduled tasks are a research preview. Use with Notion specifically: **unverified**.
- **Auth.** OAuth from the directory ("follow the authentication prompts"). In a cloud session, Claude Code runs no sign-in flow: "the session's proxy authenticates to the connector with the authorization you granted in claude.ai". If the connector needs authorizing again, someone has to reconnect it at claude.ai/customize/connectors, so an unattended run can't fix it.
- **Token lifetime.** Notion MCP access tokens "currently last about eight hours"; refresh tokens last at most 180 days from authorization. Every refresh rotates the refresh token, and "reusing a refresh token that has already been rotated away can revoke the entire connection". Notion tells clients to serialize refreshes per grant. Whether claude.ai refreshes Notion tokens with nobody present and serializes those refreshes: **unverified**.
- **Approval on writes.** Notion adds no approval step for page writes; only the delete tools need `user_confirmed`. On Claude Team and Enterprise, an Owner can set each connector tool to Always allow, Always ask or Blocked. Whether Always ask makes a cloud task wait for Notion: **unverified**. Anthropic says so only for Microsoft 365.

## 3. What the connection can reach

An OAuth (personal) connection acts as the user. The help centre says MCP tools "act with your full Notion permissions. They can access everything you can access." The OAuth page picker described in Notion's docs belongs to REST API integrations, not Notion MCP. Nothing Notion documents for MCP limits a personal connection to one page.

So the only way to confine a party to its parent page is the skill's own rule: find the parent page once, then work only by page ID under it. Options for stronger isolation:
- A separate Notion workspace per party, so the connection's whole reach is that party's pages. This is our suggestion, not a Notion recommendation.
- A workspace-owned connection: an admin picks the tools, and on Business and Enterprise an MCP token works with no browser sign-in. Whether it reaches only pages shared with it, and whether a claude.ai custom connector can send a static bearer token: both **unverified**.

With one Claude account playing both parties, one Notion grant serves both tasks, and each can read the other's parent page. That is fine for a demo but not for real counterparties (same as Drive today).

## 4. Notion plans

| Topic | What the sources say |
|---|---|
| MCP availability | "Notion MCP works on every plan." Guests can't connect: "Only workspace members can connect Notion MCP." |
| Free block limit | Lifetime limit. 1,000 blocks with two or more members. 5,000 for a single-member workspace created on or after 23 Nov 2026; older single-member workspaces have no limit. Adding a second member drops 5,000 to 1,000. Guests don't count. Deleting blocks doesn't restore capacity. After a three-day grace period, writes that create blocks fail with 403 `restricted_resource`. MCP content counts toward the limit, though the developer docs say "Notion MCP has a separate enforcement policy", which they don't describe. |
| Our usage | Our estimate: a pages-and-blocks layout uses about 60 to 100 blocks per negotiation (each page and each paragraph is a block). That is roughly 10 deals on a 1,000-block workspace and 50 on a 5,000-block one. **Unverified**: measure it in the test. |
| Free members | People added to a Free workspace can only join as workspace owners. |
| Business | Workspace-owned MCP tokens (created by owners), higher rate limits (600 a minute), full search filters. |
| Enterprise | Admins can allow only approved MCP clients ("Approved MCP clients only"), block unapproved tools, and disconnect members. Organization owners can list and revoke connections through the Admin API. Enterprise-managed authorization needs SAML SSO. |

## 5. Mapping our Drive layout

| Drive today | Notion |
|---|---|
| Folder `Negotiations (Buyer)` | Top-level private page `Negotiations (Buyer)` |
| `defaults/brief.md`, `brief-2.md`… | Child page `defaults` with child pages `brief`, `brief-2`… |
| Folder `<id>/` | Child page titled `<id>` |
| `<id>/brief.md` | Child page `brief` |
| `NNN-<from>-<type>.json` | Child page with that title (no extension); content is one fenced `json` code block |
| `.sent` and `.void` markers | Child pages with those titles. A `.void` page holds the error text |
| `notes-NNN.md` | Keep `notes-NNN` pages (smallest change), or one `notes` page updated with `replace_content` (it has no children, so that is safe) |
| `outcome.md` | Child page `outcome` |
| List a folder by ID | `notion-fetch` the page by ID, read its `<page>` tags |
| `download_file_content` for JSON | `notion-fetch` the move page and read the code block |
| Rename `_new-…` to the id (`update_file`) | `notion-update-page`, `command: "update_properties"`, new title |

**Smallest SKILL.md changes** (listed only; the file is unchanged):
1. Intro and "Context folder": Google Drive becomes the Notion connector, and the folder becomes a page named exactly `inbox.folder`. "context folder missing" becomes "context page missing".
2. Replace "Drive files are never edited" with: every save creates a new child page; never edit or delete existing pages. Optional exception: one `notes` page edited in place.
3. File list: drop the extensions, and say a move page's content is a single `json` code block.
4. "Reading and writing": find the parent once with `notion-search`, then list children only with `notion-fetch` by ID (`<page>` tags), never by search. Read move JSON from the code block. Create with `notion-create-pages` and `parent: {page_id}`, `allow_async: false`. If a write returns an `async_task`, poll `notion-get-async-task`. Never use `replace_content` or `update_content` on a page that has child pages.
5. "Starting a negotiation" step 3: rename the `_new-…` page with `notion-update-page` `update_properties` instead of `update_file`.
6. "Set me up" step 1: create the parent page if missing. Step 3: task connectors become "only this marketplace connector and Notion".
7. Plugin version bump.

## 6. Risks and unknowns

| # | Risk or unknown | Status |
|---|---|---|
| 1 | The Notion connector works in a repo-free cloud scheduled task fired by API, with no prompt waiting | **Unverified**. The smoke test passed in a chat only, not as a fired cloud task |
| 2 | claude.ai refreshes Notion's 8-hour access token unattended, and two tasks on one account don't trip Notion's rotated-token revocation | **Unverified**. A revoked grant needs a human to reconnect |
| 3 | The grant ends within 180 days at most, so a human must reconnect at least that often | Documented (Notion); claude.ai's handling **unverified** |
| 4 | The agent can reach the whole workspace, and a hostile `note` could steer it to other pages | Documented (full user permissions). Mitigate with a dedicated workspace |
| 5 | JSON in a code block comes back byte-exact | **Passed** on 2026-12-16: `\n`, escaped quotes, `<b>`, `&amp;`, `£`, `—`, `ü` all unchanged |
| 6 | The Free block limit ends writes after about 10 to 50 deals, and deleting doesn't help | Limit documented; our per-deal count **unverified**; the "separate enforcement policy" for MCP is undescribed |
| 7 | A replace that drops a `<page>` tag deletes a subpage | Documented; avoided by the skill rule |
| 8 | Pages appear in search late (as Drive files did) | **Unverified**; avoided by listing through fetch |
| 9 | Notion allows two sibling pages with the same title, so the check-before-create rule still matters | **Unverified** |
| 10 | Team/Enterprise "Always ask" on Notion tools stalls a cloud task | **Unverified** |
| 11 | Enterprise Notion admin restricts MCP to approved clients, so Claude must be approved | Documented |
| 12 | Scheduled tasks and the `/fire` API are a research preview and may change | Documented |

## 7. Test plan

Same format as [test-run-checklist.md](test-run-checklist.md). One Claude account plays both parties. You need a Notion build of the skill with the changes in section 5, pushed as a new plugin version. Write down anything surprising, with the time, for `poc-notes.md`.

### 0. Prep
- [ ] Note the Notion plan and member count. On Free, note the block usage shown in Notion settings before you start.
- [ ] claude.ai → Customize → Connectors: add **Notion** from the directory and complete the sign-in. Note the time (for the token test in step 4).
- [ ] In Notion, create two top-level private pages, `Negotiations (Buyer)` and `Negotiations (Seller)`, or let "Set me up" create them.
- [ ] Marketplace on a fresh database; the Notion plugin version is installed and synced in claude.ai.

### 1. Smoke test (Notion only, unattended)
- [ ] Create a cloud task: repository none, connectors **only Notion**, an API trigger. Prompt: fetch `Negotiations (Buyer)`; under it create page `smoke-<UTC time>` whose content is a `json` code block with a sample move; create a child page `notes` with `v1`, then replace it with `v2`; fetch both back and report whether the JSON matches exactly.
- [ ] Fire it with the API (curl), not Run now. Don't open the run until it finishes.
- [ ] Pass if: the run has no waiting permission prompt, both pages exist, the JSON matches exactly, and `notes` shows `v2` in place (one page, two versions in page history).

### 2. Setup, both parties
- [ ] Set up the buyer and seller as in the checklist, but each task's connectors are only its marketplace connector and **Notion** (Google Drive off).
- [ ] Both test wakes check in. The seller's `defaults/brief` page exists.

### 3. Full run
- [ ] Start a negotiation from a buyer chat, close the chat, and let the tasks run to `awaiting approval`. Approve in Slack on both sides.
- [ ] Pass if: each parent page has a page `<id>` with `brief`, the numbered move pages, matching `.sent` pages, notes and `outcome`. There are no duplicate titles, and no page outside the two parent pages was touched (check Notion's page history or Updates).

### 4. Unattended over time
- [ ] Fire both tasks in the same minute, three times (wakes with nothing to do are fine). Pass if: no auth or connector errors.
- [ ] More than 8 hours after connecting Notion, without opening claude.ai or Notion, fire a task again (or let the 09:00 schedule run). Pass if: it reads and writes Notion. This tests the token refresh.
- [ ] After the run, note the block usage again and work out blocks per negotiation.

Failure on step 1 or step 4 means "not feasible as-is". Any other failure is a skill fix.

## Results

**2026-12-16, smoke test prompt in a claude.ai chat (not a cloud task): PASS.** This shows how the tools behave. It does not show unattended use.
- `notion-search` found the parent page by exact title. Our first run found nothing because the page didn't exist yet; the rerun found it once it had been created.
- `notion-create-pages` with `parent` and `allow_async: false` ran synchronously.
- `notion-fetch` returned the JSON code block character for character.
- `notion-update-page` edited the same `notes` page in place, first with `replace_content` (v1 to v2), then with `update_content` (v2 to v3). The parent still lists one child.
- Nothing asked for approval in the chat.
- Note: `<ancestor-path>` in the fetch output was empty, but the `path` field was correct.

Still open: the same prompt as a cloud task fired by API (step 1 proper), token refresh after 8 hours, two tasks refreshing at once, block usage per deal (steps 2 to 4).

## Sources

All read 2026-12-16.
- Notion MCP tool FAQs and tool list, https://developers.notion.com/guides/mcp/tools-faqs
- Create and organize pages, technical reference, https://developers.notion.com/guides/mcp/tools-pages-reference
- Search and read information, technical reference, https://developers.notion.com/guides/mcp/tools-search-reference
- Work with files, technical reference, https://developers.notion.com/guides/mcp/tools-files-reference
- Notion MCP rate limits, https://developers.notion.com/guides/mcp/rate-limits
- Request limits, https://developers.notion.com/reference/request-limits
- Connect to Notion MCP (plans, guests, MCP tokens), https://developers.notion.com/guides/mcp/get-started-with-mcp
- Build an MCP client for Notion (token lifecycle, rotation), https://developers.notion.com/guides/mcp/build-mcp-client
- Notion MCP security best practices, https://developers.notion.com/guides/mcp/mcp-security-best-practices
- Notion-flavored Markdown format, https://developers.notion.com/guides/data-apis/notion-flavored-markdown
- Working with markdown content (update commands), https://developers.notion.com/guides/data-apis/working-with-markdown-content
- Workspace block limits, https://developers.notion.com/reference/workspace-block-limits
- Connections and tokens overview (OAuth page picker is for REST integrations), https://developers.notion.com/guides/connections-and-tokens/overview (search result excerpt)
- Notion MCP (help centre: permissions, admin controls), https://www.notion.com/help/notion-mcp
- Understanding block usage (help centre), https://www.notion.com/help/understanding-block-usage
- Notion connector (claude.com directory), https://claude.com/connectors/notion
- Automate work with scheduled tasks, https://code.claude.com/docs/en/routines
- Connect Claude Code to tools via MCP (connector auth in cloud sessions), https://code.claude.com/docs/en/mcp
- Cloud environments (connector traffic and network access), https://code.claude.com/docs/en/cloud-environments
- Use connectors to extend Claude's capabilities, https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities
