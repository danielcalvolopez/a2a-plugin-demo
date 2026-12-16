# Storage alternatives to Google Drive

We compared claude.ai connectors that a repo-free Claude Code cloud scheduled task could use to keep a negotiation's context (a folder of small markdown and JSON files) instead of Google Drive. This is desk research from primary sources (Anthropic, Notion, Microsoft via Anthropic's help centre, Box, Dropbox, Atlassian, GitHub), read on 2026-12-16; only the Drive and GitHub rows are backed by our own tests. Baseline: the Drive connector creates files and folders and reads them back unattended in a cloud task, but `update_file` only changes metadata, so Drive is append-only (tested 2026-12-08 and 2026-12-10, see [poc-notes.md](poc-notes.md)).

| Storage | Create | Update in place | Folders | Unattended | User setup | Plan |
|---|---|---|---|---|---|---|
| Google Drive (tested) | Yes | No, append-only (`update_file` is metadata only) | Yes | Worked: a cloud task created a file with nobody approving (12-10). An earlier interactive cloud session asked for permission (12-08) | OAuth in claude.ai connectors | Directory connectors: all Claude plans |
| Notion | Yes, `notion-create-pages` | Yes, `notion-update-page` edits content (search-and-replace) and properties | Yes, pages under pages, `notion-create-folder`, `notion-move-pages` | No vendor approval step for writes (only `notion-delete-databases` confirms). Admin may limit tools in a workspace-owned connection. Not tested by us | OAuth from the connector directory, or URL `https://mcp.notion.com/mcp`. Guests can't connect | Notion MCP "works on every plan"; some search/query features Business or Enterprise. Claude: all plans |
| Microsoft 365 (OneDrive / SharePoint) | Yes, if write tools are on | "Create and update files"; whether update overwrites content is unverified | Yes (`Files.ReadWrite.All` covers folders, work accounts) | Only if a tool is set to Always allow; tools on Always ask in a cloud task "may wait for approval or finish without tools". On Team/Enterprise only an admin can set Always allow | Work/school: Entra Global Administrator consent, then admin enables write tools. Personal: no admin setup | Claude: all plans; personal Microsoft accounts only on Free/Pro/Max/Ultra and OneDrive only. Microsoft plan: unverified |
| Box | Yes, `upload_file` (on by default) | Yes, `upload_file_version` replaces the whole file as a new version, but it is off by default and needs a Box admin | Yes, `create_folder` (on); `move_*` off by default | Box write guardrails can block calls; per-call approval: unverified | Box admin enables the Box MCP server in the Admin Console (Integrations); OAuth | Box plan: unverified (guardrails and docgen need Enterprise Advanced). Claude: all plans |
| Dropbox | Yes, `CreateFile` (UTF-8 text, up to 5 MB) | No overwrite tool documented, so append-only (only `RestoreFileRevision` replaces) | Yes, `CreateFolder`, `Move` | No per-call approval described by Dropbox; claude.ai side: unverified | Add as a custom connector with `https://mcp.dropbox.com/mcp`; a team admin may control app connections | Dropbox plan: unverified. Claude custom connectors: all plans, Free limited to one |
| Atlassian Confluence (Rovo MCP) | Yes, `createConfluenceContent` (page, live doc, folder...) | Yes, `updateConfluenceContent`, "full-body replacement or granular edits" (vendor lists docs, whiteboards, databases) | Yes, folders and parent pages, `moveConfluenceContent` | Admins grant write per permission group; no per-call approval described. claude.ai web connector support: unverified (Atlassian documents Claude Code and Desktop) | OAuth 2.1, pick sites; API token optional | Atlassian plan: unverified. Some tools spend Rovo credits |
| GitHub (repo-attached task, git) | Yes | Yes, any edit is a commit | Yes | Proven 12-08: the task committed and pushed to its own repo. Runs start in auto mode (a classifier approves actions) | Connect GitHub to claude.ai, pick the repo in the task | Scheduled tasks: Pro, Max, Ultra, Team, Enterprise. GitHub plan: unverified |
| Claude Docs (Anthropic) | Yes | Yes, Claude edits an existing doc and reports what changed | No folders documented; docs sit in the Artifacts tab, a doc can have tabs | No approval step described; use from a cloud scheduled task: unverified | On by default; Team/Enterprise Owners toggle it in Organization settings > Artifacts | All Claude plans; not in Claude Code for zero-data-retention orgs |

## Recommendation
For an unattended agent that must update files in place, GitHub (a repo-attached task) is the only option proven end to end, and Notion is the best-documented repo-free option (create, in-place edits, page hierarchy, every Notion plan, no vendor-side approval step), so Notion should be the next thing we test. Keep Drive as the append-only fallback, and treat Microsoft 365 and Box as admin-dependent: they work unattended only once an admin sets write tools to Always allow (Microsoft) or switches on `upload_file_version` (Box).

## Notes
- Cloud scheduled tasks include all connected claude.ai connectors by default and Claude "can use an included connector during a run, including writes". A run stops and waits only for an ask rule or repeated auto-mode blocks. The fired prompt can't count as approval.
- On Team and Enterprise, Owners set each connector tool to Always allow, Always ask or Blocked, org-wide, and users can't override it. Anthropic states the "Always ask means a cloud task waits or runs without the tool" effect on the Microsoft 365 page; that it applies to every connector is our inference, not stated.
- Anthropic's connectors article does not describe the account-wide on/off switch we hit on 12-15; that remains our own observation.
- Scheduled tasks are a research preview. On Team and Enterprise, the Scheduled tasks toggle under Organization settings > Capabilities > Remote sessions must be on.
- GitHub: tasks push to `claude/`-prefixed branches by default. GitHub's own MCP server has `create_or_update_file` and could serve a repo-free task as a custom connector, but we have not tested it.
- Claude Docs: this local Claude Code session exposes `claude.ai Claude Docs` tools (create, read, update, query, delete), which suggests a cloud task would too. Not tested.
- The claude.com directory also lists other document connectors (Superhuman Docs, grtwo-docs, Craft). Not researched.

## Sources
- Automate work with scheduled tasks (Claude Code Docs), https://code.claude.com/docs/en/routines, read 2026-12-16
- Use connectors to extend Claude's capabilities, https://support.claude.com/en/articles/11176164-use-connectors-to-extend-claude-s-capabilities, read 2026-12-16
- Set up the Microsoft 365 connector, https://support.claude.com/en/articles/12542951-set-up-the-microsoft-365-connector, read 2026-12-16
- Connect to Microsoft 365, https://support.claude.com/en/articles/15183774-connect-to-microsoft-365, read 2026-12-16
- Get started with Claude Docs, https://support.claude.com/en/articles/16923645-get-started-with-claude-docs, read 2026-12-16
- Notion MCP FAQs and complete tool list, https://developers.notion.com/guides/mcp/tools-faqs, read 2026-12-16
- Connect Notion to your AI assistant with MCP, https://developers.notion.com/guides/mcp/get-started-with-mcp, read 2026-12-16
- Box MCP available tools, https://developer.box.com/guides/box-mcp/tools, read 2026-12-16
- Remote Box MCP server, https://developer.box.com/guides/box-mcp/remote, read 2026-12-16
- How to connect the Dropbox remote MCP server, https://help.dropbox.com/integrations/connect-dropbox-mcp-server, read 2026-12-16 (page updated 2026-09-30)
- Atlassian Rovo MCP server supported tools, https://support.atlassian.com/atlassian-rovo-mcp-server/docs/supported-tools/, read 2026-12-16
- Get started with the Atlassian MCP server, https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/, read 2026-12-16
- GitHub's official MCP server (README), https://github.com/github/github-mcp-server, read 2026-12-16 (search snippet only)
- Our own tests, [poc-notes.md](poc-notes.md), 2026-12-08 and 2026-12-10
