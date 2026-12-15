# Claude-only setup and human approval — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Users on both sides set themselves up through chat (register wake, test it, Add to Slack), agreed deals wait for both humans' approval (Slack buttons or chat), and a user-perspective setup guide is written from a real two-party run.

**Architecture:** The marketplace gains a `party_settings` table (wake + Slack per party, written through new MCP tools; config stays the fallback) read through a small `Parties` resolver that `fire` and `notify` use. An agent `accept` now moves a deal to `awaiting_approval`; `Market.decide` records each side's decision (Slack interaction or `decide_deal` tool) and closes it. One operator-owned Slack app provides OAuth install (`/slack/oauth`) and signed button clicks (`/slack/actions`).

**Tech Stack:** Node 24 native TS, `node:sqlite`, `node:crypto`, `@modelcontextprotocol/sdk` 1.32.2, zod 4, `node --test`, pnpm.

**Spec:** [docs/superpowers/specs/2026-12-15-claude-setup-and-approval-design.md](../specs/2026-12-15-claude-setup-and-approval-design.md)

## Global Constraints

- No new dependencies. Slack signing uses `node:crypto`; the OAuth exchange and `response_url` calls use `fetch` (injectable for tests).
- TDD: every code task writes its failing test first. `pnpm test` and `pnpm typecheck` stay green after every task.
- PATH in this environment: prefix commands with `export PATH=/Users/admin/.nvm/versions/node/v24.9.0/bin:/opt/homebrew/bin:$PATH`. Typecheck with `npx -y -q tsc --noEmit` if `pnpm` is not on PATH.
- The marketplace never stores briefs, notes or reasoning. Move-arrival Slack messages stay metadata-only; only the approval message shows terms.
- Secrets (party tokens, wake tokens, Slack webhook URLs, Slack secrets, admin token) never appear in `/api/<admin>/state`, tool results other than the caller's own, logs' `detail`, or docs/screenshots.
- Wake URLs accepted by `register_wake` must match `^https://api\.anthropic\.com/v1/claude_code/routines/[A-Za-z0-9_]+/fire$`.
- Existing behaviour stays: config-file `wake`/`notify` still work (fallback), `marketplace.local.json` + `pnpm play` still run, the simulated seller still completes a deal.
- Commit after each task on the working branch; never commit `.env` or `*.db`. Don't push unless the user asks.

## Review Focus

1. **One Slack user approving for both parties** (the test setup: same workspace, same person). A click on the buyer's message must decide only the buyer's side. → Task 5 test `click decides only the party named in the button`.
2. **Forged, stale or replayed Slack requests.** Bad signature or a timestamp more than 300 s old → 401 and no decision. → Task 5 tests `bad signature is refused`, `stale timestamp is refused`.
3. **Decisions in the wrong state or twice.** Deciding a deal still negotiating or already closed → clear error, nothing changes; the same decision twice is idempotent; a conflicting second decision is refused. → Task 3 tests.
4. **Settings survive a restart; install links don't need to.** Registered wake and Slack settings are read from the database after a restart. → Task 1 test `settings persist across Store instances`.
5. **Approval with Slack missing on one side.** A party with no Slack connected still gets to decide in chat, and the deal still closes. → Task 4 test `deal closes when one side approves in chat and the other via decide`.

---

### Task 1: Party roles and stored party settings

**Files:**
- Modify: `src/types.ts`, `src/config.ts`, `src/store.ts`, `src/fire.ts`, `src/notify.ts`, `src/server.ts`, `marketplace.config.json`, `marketplace.local.json`, `test/helpers.ts`
- Create: `src/parties.ts`
- Test: `test/parties.test.ts`, existing `test/fire.test.ts`, `test/notify.test.ts`, `test/config.test.ts`

**Interfaces:**
- Produces:
  - `type Role = 'buyer' | 'seller'`; `PartyConfig.role: Role` (required in config files; `a` = buyer, `b` = seller in both JSON files and `testConfig`).
  - `interface SlackSettings { webhookUrl: string; channel: string; teamId: string; approver: string }`
  - `interface PartySettings { wake?: { url: string; token: string }; slack?: SlackSettings; updated_at: string }`
  - `Store.partySettings(p: PartyId): PartySettings | undefined`, `Store.saveWake(p, url: string, token: string): void`, `Store.saveSlack(p, s: SlackSettings): void` — table `party_settings(party PK, wake_url, wake_token, slack_webhook, slack_channel, slack_team, slack_approver, updated_at)`.
  - `class Parties { constructor(config: Config, store: Store); wake(p): WakeConfig; slack(p): { webhookUrl: string; mention?: string } | undefined; slackSettings(p): SlackSettings | undefined; role(p): Role; folder(p): string; wakeSource(p): 'registered' | 'config' | 'none' }` in `src/parties.ts`. Registered settings win over config. `folder(p)` returns `Negotiations (Buyer)` / `Negotiations (Seller)`. `slack(p).mention` is the registered approver, else config `notify.mention`.
  - `makeFire(parties: Parties, fetchFn?)` and `makeNotify(config: Config, parties: Parties, store: Store, fetchFn?)` — read wake/Slack through `parties`, not `config.parties[p].wake/notify`.

- [ ] **Step 1: Write failing tests** in `test/parties.test.ts`:

```ts
test('registered wake wins over config', () => {
  const store = new Store(':memory:'); const c = testConfig()
  const parties = new Parties(c, store)
  assert.deepEqual(parties.wake('a'), { kind: 'none' })
  assert.equal(parties.wakeSource('a'), 'none')
  store.saveWake('a', 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire', 'tok')
  assert.deepEqual(parties.wake('a'), { kind: 'claude-task', url: 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire', token: 'tok' })
  assert.equal(parties.wakeSource('a'), 'registered')
})
test('registered Slack wins and mentions the approver', () => {
  const store = new Store(':memory:'); const parties = new Parties(testConfig(), store)
  store.saveSlack('b', { webhookUrl: 'https://hooks.slack.test/B', channel: '#deals', teamId: 'T1', approver: 'U9' })
  assert.deepEqual(parties.slack('b'), { webhookUrl: 'https://hooks.slack.test/B', mention: 'U9' })
})
test('role and folder come from config', () => {
  const parties = new Parties(testConfig(), new Store(':memory:'))
  assert.equal(parties.role('a'), 'buyer'); assert.equal(parties.folder('b'), 'Negotiations (Seller)')
})
test('settings persist across Store instances', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'mkt-')), 'm.db')
  const s1 = new Store(file); s1.saveWake('a', 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire', 'tok'); s1.close()
  assert.equal(new Store(file).partySettings('a')?.wake?.token, 'tok')
})
```

Also add to `test/config.test.ts`: `a party without a role is an error` (loading a config whose party lacks `role` throws `/role/`).

- [ ] **Step 2: Run** `pnpm test` — Expected: the new tests FAIL (`Parties` / `saveWake` / `role` missing).
- [ ] **Step 3: Implement** the interfaces above. `Store.clear()` also clears `party_settings`. Update `makeFire`/`makeNotify` call sites in `server.ts` (construct one `Parties` in `startServer` and pass it) and adjust `test/fire.test.ts` / `test/notify.test.ts` to build a `Parties` instead of mutating `config.parties[p].wake/notify` (same assertions).
- [ ] **Step 4: Run** `pnpm test && pnpm typecheck` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: party roles and stored per-party wake and Slack settings`

---

### Task 2: Setup tools — register_wake, test_wake, setup_status, role in inbox

**Files:**
- Modify: `src/market.ts`, `src/waker.ts`, `src/mcp.ts`, `src/server.ts`, `src/types.ts`
- Test: `test/mcp.test.ts`, `test/waker.test.ts`

**Interfaces:**
- Consumes: `Parties`, `Store.saveWake` (Task 1).
- Produces:
  - `Market.inbox(p)` result gains `role: Role` and `folder: string`; `Market.lastInboxAt(p): number | null` (in memory, set on every `inbox` call, including empty ones).
  - `Waker.nudge(p: PartyId, reason: 'test' | 'outcome'): Promise<FireResult>` — fires once regardless of pending moves, never sets `inFlight`, respects the hourly cap (over cap → `{ ok: false, error: 'hourly cap' }`), logs `wake_sent`/`wake_failed` with detail `<wakeId> <reason> …`. Wake ids for nudges are `wk_test_<hex>` / `wk_out_<hex>`.
  - New `EventType`s: `wake_registered`, `wake_test`.
  - `buildServer(ctx: { market: Market; waker: Waker; parties: Parties; store: Store; slack?: SlackApp }, party: PartyId)` — `handleMcp` takes the same `ctx` (Task 6 adds `slack`).
  - MCP tools (party-scoped):
    - `register_wake { url: string, token: string }` → `{ ok: true }`; refuses URLs not matching the Global Constraints pattern with `MarketError('that is not a Claude cloud task trigger URL')`; empty token refused.
    - `test_wake {}` → `{ ok: boolean, error?: string, link?: string, wake_id: string }`; refuses with `MarketError('register your cloud task first (register_wake)')` when `parties.wakeSource(p) !== 'registered'`; logs `wake_test`.
    - `setup_status {}` → `{ party, role, label, folder, wake: { source, last_test?: { at: string, ok: boolean, checked_in: boolean } }, slack: { connected: boolean, channel?: string, team?: string, approver?: string } }`. `checked_in` = `lastInboxAt(p) > last test's time`. Never includes tokens or webhook URLs.

- [ ] **Step 1: Write failing tests.** In `test/mcp.test.ts` (start the app with a capturing `fire` that records `(party, wakeId)` calls):

```ts
test('inbox reports role and folder', async () => {
  const r = await call(a, 'inbox'); assert.equal(r.role, 'buyer'); assert.equal(r.folder, 'Negotiations (Buyer)')
})
test('register_wake refuses a non-Claude URL', async () => {
  await assert.rejects(call(a, 'register_wake', { url: 'https://evil.test/fire', token: 'x' }), /not a Claude cloud task trigger URL/)
})
test('test_wake needs a registered wake', async () => {
  await assert.rejects(call(a, 'test_wake'), /register_wake/)
})
test('register, test and check in', async () => {
  await call(a, 'register_wake', { url: 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire', token: 'tok' })
  const t = await call(a, 'test_wake'); assert.equal(t.ok, true); assert.match(t.wake_id, /^wk_test_/)
  assert.equal((await call(a, 'setup_status')).wake.last_test.checked_in, false)
  await call(a, 'inbox')
  const s = await call(a, 'setup_status')
  assert.equal(s.wake.source, 'registered'); assert.equal(s.wake.last_test.checked_in, true)
  assert.ok(!JSON.stringify(s).includes('tok'))
})
```

In `test/waker.test.ts`: `nudge fires with nothing pending and does not set inFlight` and `nudge respects the hourly cap` (with `maxWakesPerHour: 1`, second nudge → `{ ok: false, error: 'hourly cap' }`).

- [ ] **Step 2: Run** `pnpm test` — Expected: new tests FAIL.
- [ ] **Step 3: Implement.** `fire.ts`'s Claude wake text for `wk_test_` ids: `Wake <id>. This is a setup test from the negotiation marketplace. Follow the negotiate skill in unattended mode.`; for `wk_out_` ids: `Wake <id>. A deal you were negotiating was decided. Follow the negotiate skill in unattended mode.` Tool descriptions say what each tool is for in one sentence.
- [ ] **Step 4: Run** `pnpm test && pnpm typecheck` — Expected: pass.
- [ ] **Step 5: Commit** `feat: register_wake, test_wake and setup_status tools; inbox reports role and folder`

---

### Task 3: Approval state machine in the market

**Files:**
- Modify: `src/types.ts`, `src/store.ts`, `src/market.ts`
- Test: `test/market.test.ts`

**Interfaces:**
- Produces:
  - `NegotiationStatus` gains `'awaiting_approval'`.
  - `type Decision = 'approve' | 'reject'`; `interface Approval { party: PartyId; decision: Decision; source: 'slack' | 'chat'; by: string | null; reason: string | null; at: string }`.
  - `Store.saveApproval(negotiation: string, a: Approval): void`, `Store.approvals(negotiation: string): Approval[]` — table `approvals(negotiation, party, decision, source, by, reason, at, PRIMARY KEY (negotiation, party))`; `clear()` clears it.
  - `Market.send` with `type: 'accept'` sets status `awaiting_approval` (final terms stored) instead of `accepted`; logs `move_sent` then `agreed` (new `EventType`); emits `{ kind: 'move', … }` to the other party and then `{ kind: 'approval', negotiation, terms }` (new `Notice` variant). No `closed` notice yet.
  - Any `send` on an `awaiting_approval` deal → `MarketError('negotiation <id> is awaiting approval; no more moves')` (not the "is closed" message).
  - `Market.decide(party: PartyId, input: { negotiation: string; decision: Decision; source: 'slack' | 'chat'; by?: string; reason?: string }): { status: NegotiationStatus; approvals: Partial<Record<PartyId, Decision>> }`
    - Not a party to it, or unknown id → `MarketError('unknown negotiation …')`.
    - Status not `awaiting_approval` → `MarketError('… is not awaiting approval (<status>)')`.
    - Same party, same decision again → returns current state, no new event.
    - Same party, different decision → `MarketError('you already decided: <decision>')`.
    - A `reject` → status `rejected`; both approvals → `accepted`; otherwise stays `awaiting_approval`.
    - Logs `decided` (new `EventType`) with detail `<decision> via <source>[ by <by>][: <reason>]`; on close also `closed` with the status; emits `{ kind: 'closed', negotiation, status }`.
    - `reason` longer than `noteMaxChars` → `MarketError`.
  - `Market.onDecided: (negotiation: string, status: NegotiationStatus) => void` — called after a decision closes the deal (Task 4 wires it to `waker.nudge(p, 'outcome')` for both parties).
  - `Market.inbox` negotiations gain `approvals: Partial<Record<PartyId, Decision>>` (empty object when none).

- [ ] **Step 1: Write failing tests** (reuse the file's `T1`/`T2` and a helper that plays to an accept on move 3):

```ts
test('accept waits for approval', () => {
  const id = agreeOnMove3()          // a opens, b counters T2, a accepts T2
  const n = market.snapshot().negotiations[0]
  assert.equal(n.status, 'awaiting_approval'); assert.deepEqual(n.final_terms, T2)
  assert.ok(notices.some((x) => x.kind === 'approval' && x.negotiation === id))
  assert.ok(!notices.some((x) => x.kind === 'closed'))
  assert.throws(() => market.send('b', { negotiation: id, move: 4, type: 'counter', terms: T1 }), /awaiting approval; no more moves/)
})
test('both approve → accepted', () => {
  const id = agreeOnMove3()
  assert.deepEqual(market.decide('a', { negotiation: id, decision: 'approve', source: 'chat' }), { status: 'awaiting_approval', approvals: { a: 'approve' } })
  assert.equal(market.decide('b', { negotiation: id, decision: 'approve', source: 'slack', by: 'U9' }).status, 'accepted')
  assert.ok(notices.some((x) => x.kind === 'closed' && x.status === 'accepted'))
})
test('one reject → rejected', () => {
  const id = agreeOnMove3()
  assert.equal(market.decide('b', { negotiation: id, decision: 'reject', source: 'slack', by: 'U9', reason: 'delivery too late' }).status, 'rejected')
  assert.match(store.events().find((e) => e.type === 'decided')!.detail!, /reject via slack by U9: delivery too late/)
})
test('deciding a deal that is still negotiating is refused', () => {
  const { negotiation } = market.open('a', T1)
  assert.throws(() => market.decide('a', { negotiation, decision: 'approve', source: 'chat' }), /not awaiting approval/)
})
test('deciding a closed deal is refused', () => { /* reject, then approve → /not awaiting approval \(rejected\)/ */ })
test('same decision twice is idempotent; a different one is refused', () => {
  const id = agreeOnMove3()
  market.decide('a', { negotiation: id, decision: 'approve', source: 'chat' })
  assert.equal(market.decide('a', { negotiation: id, decision: 'approve', source: 'slack' }).status, 'awaiting_approval')
  assert.equal(store.events().filter((e) => e.type === 'decided').length, 1)
  assert.throws(() => market.decide('a', { negotiation: id, decision: 'reject', source: 'chat' }), /already decided: approve/)
})
```

Update the existing test(s) that expect an accept to close with `accepted` so they expect `awaiting_approval`.

- [ ] **Step 2: Run** `pnpm test` — Expected: new tests FAIL.
- [ ] **Step 3: Implement** the interfaces above. `decide` runs in `store.transaction`.
- [ ] **Step 4: Run** `pnpm test && pnpm typecheck` — Expected: pass.
- [ ] **Step 5: Commit** `feat: agreed deals wait for both sides' approval`

---

### Task 4: decide_deal tool, outcome wakes and panel approval state

**Files:**
- Modify: `src/mcp.ts`, `src/server.ts`, `public/panel.html`
- Test: `test/mcp.test.ts`, `test/panel.test.ts`

**Interfaces:**
- Consumes: `Market.decide`, `Market.onDecided` (Task 3), `Waker.nudge` (Task 2).
- Produces:
  - MCP tool `decide_deal { negotiation: string, decision: 'approve' | 'reject', reason?: string }` → `Market.decide(party, { …, source: 'chat' })` result. Description: "Record your human's decision on an agreed deal. Only call this when the human has told you to approve or reject in this conversation."
  - `startServer` wires `market.onDecided = () => { for (const p of ['a','b']) void waker.nudge(p, 'outcome') }`.
  - Panel `/api/<admin>/state`: each negotiation carries `approvals`; each party carries `wakeSource` and `slack: { connected: boolean; channel?: string }` (no webhook URL, no tokens).
  - Panel shows, for `awaiting_approval`: `awaiting approval · Buyer ✓ · Seller …` (✗ for reject), using each party's label.

- [ ] **Step 1: Write failing tests.**

```ts
// test/mcp.test.ts
test('deal closes when one side approves in chat and the other via decide', async () => {
  const id = await agreeOverMcp()   // a opens, b counters, a accepts
  await call(a, 'decide_deal', { negotiation: id, decision: 'approve' })
  const r = await call(b, 'decide_deal', { negotiation: id, decision: 'approve' })
  assert.equal(r.status, 'accepted')
  await waitFor(() => fired.filter((f) => f.wakeId.startsWith('wk_out_')).length === 2)
})
// test/panel.test.ts
test('state shows approvals and Slack status without secrets', async () => {
  // register a wake and Slack settings with recognisable secrets, agree a deal, approve for a
  const s = await getState()
  assert.deepEqual(s.negotiations[0].approvals, { a: 'approve' })
  assert.equal(s.parties.a.slack.connected, true)
  const text = JSON.stringify(s)
  for (const secret of ['tok-secret', 'https://hooks.slack.test/secret']) assert.ok(!text.includes(secret))
})
```

- [ ] **Step 2: Run** `pnpm test` — Expected: FAIL.
- [ ] **Step 3: Implement.** Add the sentence "An accept makes the deal wait for both humans' approval; only call decide_deal when your human tells you to." to `GUIDANCE`.
- [ ] **Step 4: Run** `pnpm test && pnpm typecheck` — Expected: pass.
- [ ] **Step 5: Commit** `feat: decide_deal tool, outcome wakes and approval state on the panel`

---

### Task 5: Slack approval message and signed button clicks

**Files:**
- Create: `src/slack.ts`
- Modify: `src/notify.ts`, `src/server.ts`, `src/types.ts`, `src/config.ts`
- Test: `test/slack.test.ts`, `test/notify.test.ts`

**Interfaces:**
- Consumes: `Notice` `approval` variant, `Market.decide` (Task 3), `Parties.slackSettings` (Task 1).
- Produces:
  - `Config.slack?: { clientId: string; clientSecret: string; signingSecret: string }` from env `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET` (all three or none; partial → error). `Config.publicUrl?: string` from `PUBLIC_URL` (e.g. `https://<NGROK_DOMAIN>`).
  - `verifySlackSignature(signingSecret: string, timestamp: string, rawBody: string, signature: string, nowSeconds: number): boolean` — `v0=` + hex HMAC-SHA256 of `v0:<timestamp>:<rawBody>`, constant-time compare, false if `|now - timestamp| > 300`.
  - Approval message (per party with Slack, mentioning its approver): text `Deal agreed on <id> with <other label>: £<price> × <units> (£<total>), <warranty>-month warranty, delivery <date>. Approve?`; Block Kit: one `section` with that text and one `actions` block with buttons `action_id: 'approve'` (style primary) and `'reject'` (style danger), each `value: '<negotiation>:<party>'`.
  - `handleSlackAction(rawBody: string, headers: IncomingHttpHeaders, ctx): Promise<{ status: number }>` — mounted at `POST /slack/actions` (not under a token). Flow: verify signature (401 on failure) → parse `payload` from the form body → take `action_id` and `value` → check `payload.user.id === approver` and `payload.team.id === teamId` of that party's `slackSettings` → `market.decide(party, { negotiation, decision, source: 'slack', by: user.id })` → POST to `payload.response_url`:
    - success: `{ replace_original: true, text: '<original text> — <Approved|Rejected> by <@U> (<UTC time>). Status: <status>.' }`
    - not the approver: `{ response_type: 'ephemeral', replace_original: false, text: 'Only <@approver> can decide this deal.' }`
    - MarketError (already closed, etc.): `{ response_type: 'ephemeral', replace_original: false, text: <error message> }`
    - Always answers Slack 200 after a valid signature.

- [ ] **Step 1: Write failing tests** in `test/slack.test.ts` (start the app with `SLACK_SIGNING_SECRET='sec'`, an injected fetch that records `response_url` posts, Slack settings saved for both parties with `teamId: 'T1'`, `approver: 'U1'` — the same person for both, as in the real test):

```ts
test('verifySlackSignature', () => {
  const body = 'payload=%7B%7D'; const ts = '1700000000'
  const sig = 'v0=' + createHmac('sha256', 'sec').update(`v0:${ts}:${body}`).digest('hex')
  assert.equal(verifySlackSignature('sec', ts, body, sig, 1700000100), true)
  assert.equal(verifySlackSignature('sec', ts, body, sig, 1700000400), false)
  assert.equal(verifySlackSignature('other', ts, body, sig, 1700000100), false)
})
test('bad signature is refused', async () => { /* POST with wrong sig → 401, no 'decided' event */ })
test('stale timestamp is refused', async () => { /* timestamp 10 minutes old → 401 */ })
test('click decides only the party named in the button', async () => {
  const id = await agree()
  assert.equal((await click({ action: 'approve', value: `${id}:a`, user: 'U1', team: 'T1' })).status, 200)
  assert.deepEqual(app.market.inbox('a').negotiations[0].approvals, { a: 'approve' })
  assert.match(responses.at(-1).text, /Approved by <@U1>/)
})
test('someone other than the approver is told so', async () => {
  const id = await agree()
  await click({ action: 'reject', value: `${id}:b`, user: 'U2', team: 'T1' })
  assert.deepEqual(app.market.inbox('b').negotiations[0].approvals, {})
  assert.equal(responses.at(-1).response_type, 'ephemeral'); assert.match(responses.at(-1).text, /Only <@U1>/)
})
```

In `test/notify.test.ts`: `approval notice posts terms and buttons to each party with Slack` — asserts the text `Deal agreed on neg_8f3a with Seller (Brightside Refurb): £460 × 30 (£13,800), 18-month warranty, delivery 2026-12-28. Approve?` (prefixed with the approver mention) and that the actions block has two buttons with values `neg_8f3a:a` (buyer's message). And `move notices stay metadata-only` still passes unchanged.

- [ ] **Step 2: Run** `pnpm test` — Expected: FAIL.
- [ ] **Step 3: Implement.** `server.ts` reads the raw body for `/slack/actions` before parsing (the signature is over the raw bytes). `startServer(config, fire?, notify?, fetchFn = fetch)` — the new fourth argument is used for Slack API and `response_url` calls.
- [ ] **Step 4: Run** `pnpm test && pnpm typecheck` — Expected: pass.
- [ ] **Step 5: Commit** `feat: Slack approval message with signed Approve/Reject buttons`

---

### Task 6: Add to Slack (OAuth install)

**Files:**
- Modify: `src/slack.ts`, `src/mcp.ts`, `src/server.ts`, `.env.example`
- Create: `docs/slack-app-manifest.json`
- Test: `test/slack.test.ts`

**Interfaces:**
- Consumes: `Config.slack`, `Config.publicUrl` (Task 5), `Store.saveSlack` (Task 1).
- Produces:
  - `class SlackApp { constructor(config: Config, store: Store, fetchFn: typeof fetch, now?: () => number); installLink(p: PartyId): { url: string; expires_in_minutes: 15 }; handleOAuth(query: URLSearchParams): Promise<{ status: number; html: string }> }`. State: 32 hex chars, in memory, single use, 15-minute expiry.
  - `installLink` URL: `https://slack.com/oauth/v2/authorize?client_id=<id>&scope=incoming-webhook&redirect_uri=<publicUrl>/slack/oauth&state=<state>`.
  - `GET /slack/oauth?code&state` → unknown/expired/used state → 400 page "This Add to Slack link has expired. Ask your agent for a new one."; else POST `https://slack.com/api/oauth.v2.access` (form: `client_id`, `client_secret`, `code`, `redirect_uri`) → on `ok: true` save `{ webhookUrl: incoming_webhook.url, channel: incoming_webhook.channel, teamId: team.id, approver: authed_user.id }`, log `slack_connected` (new `EventType`, detail = channel), 200 page "Slack connected to <channel>. You can close this tab."; on `ok: false` 400 page with Slack's `error`.
  - MCP tool `slack_install_link {}` → `installLink(party)`; when `config.slack` or `config.publicUrl` is missing → `MarketError('Slack is not set up on this marketplace')`.
  - `docs/slack-app-manifest.json`: app name "Negotiation marketplace", bot user, `incoming-webhook` scope, redirect URL `https://<NGROK_DOMAIN>/slack/oauth`, interactivity request URL `https://<NGROK_DOMAIN>/slack/actions` (placeholders to replace).
  - `.env.example`: `PUBLIC_URL`, `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET` with one-line comments; the `A_SLACK_*` lines become "optional fallback (config-file Slack)".

- [ ] **Step 1: Write failing tests** (injected fetch answers `oauth.v2.access` with `{ ok: true, team: { id: 'T1' }, authed_user: { id: 'U1' }, incoming_webhook: { url: 'https://hooks.slack.test/A', channel: '#deals' } }`):

```ts
test('install link carries client id, scope, redirect and state', async () => {
  const { url } = await call(a, 'slack_install_link')
  const u = new URL(url)
  assert.equal(u.origin + u.pathname, 'https://slack.com/oauth/v2/authorize')
  assert.equal(u.searchParams.get('scope'), 'incoming-webhook')
  assert.equal(u.searchParams.get('redirect_uri'), 'https://market.test/slack/oauth')
  assert.match(u.searchParams.get('state')!, /^[0-9a-f]{32}$/)
})
test('OAuth callback saves the webhook and approver for that party', async () => {
  const state = new URL((await call(a, 'slack_install_link')).url).searchParams.get('state')
  const res = await fetch(`${app.url}/slack/oauth?code=c1&state=${state}`)
  assert.equal(res.status, 200); assert.match(await res.text(), /Slack connected to #deals/)
  assert.deepEqual(app.store.partySettings('a')?.slack, { webhookUrl: 'https://hooks.slack.test/A', channel: '#deals', teamId: 'T1', approver: 'U1' })
})
test('a state can be used once', async () => { /* second callback with the same state → 400 /expired/ */ })
test('expired state is refused', async () => { /* advance injected clock 16 minutes → 400 */ })
test('slack_install_link without Slack config is a clear error', async () => { /* app without slack env → rejects /not set up/ */ })
```

- [ ] **Step 2: Run** `pnpm test` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm test && pnpm typecheck` — Expected: pass.
- [ ] **Step 5: Commit** `feat: Add to Slack install flow; Slack app manifest`

---

### Task 7: Simulated seller approves agreed deals

**Files:**
- Modify: `scripts/sellerStrategy.ts`, `scripts/seller.ts`
- Test: `test/sellerStrategy.test.ts`

**Interfaces:**
- Consumes: inbox negotiations with `status` and `approvals` (Task 3), `decide_deal` (Task 4).
- Produces: `toApprove(negotiations: Array<{ id: string; status: string; approvals: Partial<Record<'a' | 'b', string>> }>, you: 'a' | 'b'): string[]` — ids awaiting approval that `you` hasn't decided. `seller.ts` calls `decide_deal approve` for each, after `SELLER_DELAY_SECONDS`, logging `<id> approved → <status>`.

- [ ] **Step 1: Write failing test** `toApprove picks deals awaiting approval the seller hasn't decided` (inputs: one `awaiting_approval` with `{}`, one with `{ b: 'approve' }`, one `awaiting_b` → result is the first id only).
- [ ] **Step 2: Run** `pnpm test` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm test && pnpm typecheck`; then a smoke run: `MARKET_CONFIG=marketplace.local.json MARKET_DB=/private/tmp/claude-501/s/634980381924/scratchpad/smoke.db MARKET_PORT=4399 pnpm start` in the background, `MARKET_PORT=4399 SELLER_DELAY_SECONDS=1 pnpm seller` in the background, and `MARKET_PORT=4399 pnpm play` — Expected: the deal reaches `awaiting_approval`, the seller logs `approved → awaiting_approval`. Stop both by their PIDs only.
- [ ] **Step 5: Commit** `feat: simulated seller approves agreed deals`

---

### Task 8: Skill — role-based folder, "set me up", approvals

**Files:**
- Modify: `plugins/negotiate/skills/negotiate/SKILL.md`, `plugins/negotiate/.claude-plugin/plugin.json` (version `1.1.0`)

**Interfaces:**
- Consumes: `inbox.role`/`inbox.folder`, `register_wake`, `test_wake`, `setup_status`, `slack_install_link` (Tasks 2, 6), `decide_deal` (Task 4), status `awaiting_approval` and `approvals` (Task 3).

- [ ] **Step 1: Rewrite the "Context folder" rule.** The context folder is the one named exactly `inbox.folder` (call `inbox` first if needed). Missing folder: human present → create it; unattended → stop with "context folder missing". Remove the "ask whether buyer or seller" question.
- [ ] **Step 2: Add "## Set me up (human present)"** following spec §3 steps 1–6, with the exact cloud-task values to tell the user: Repository none; connectors: only this marketplace connector and Google Drive; prompt `You were woken by the negotiation marketplace. Follow the negotiate skill in unattended mode.`; triggers: API (generate token), then **+** daily at 09:00, then check both are still listed. Seller brief questions: product and units available, list price, lowest acceptable price, warranty range, earliest delivery date. After `test_wake`, poll `setup_status` (up to about 2 minutes) until `checked_in` is true; if it never is, tell the user to check the task is on and its connectors. Ends with `setup_status` and "You're ready."
- [ ] **Step 3: Approval rules.** In Procedure step 6 and Status: `awaiting_approval` → record moves, ack, write `notes-NNN.md` "agreed at <terms>, awaiting both approvals"; never write `outcome.md` and never call `decide_deal` in unattended mode. Human present: show the terms and each side's decision, and call `decide_deal` only when the human says approve or reject (pass their reason if given). `accepted`/`rejected` after approval → `outcome.md` includes final terms and how each side decided.
- [ ] **Step 4: Verify consistency:** `grep -n "register_wake\|test_wake\|setup_status\|slack_install_link\|decide_deal\|awaiting_approval\|inbox.folder" plugins/negotiate/skills/negotiate/SKILL.md` — Expected: every tool name appears and matches `src/mcp.ts` (`grep -n "registerTool" -A1 src/mcp.ts`). `pnpm test && pnpm typecheck` still pass.
- [ ] **Step 5: Commit** `feat(skill): role-based folder, set me up, human approval`

---

### Task 9: Operator docs and the set-aside step

**Files:**
- Modify: `README.md`, `docs/demo-script.md`
- Create: `docs/test-run-checklist.md`

- [ ] **Step 1: README.** Replace Setup with: **Operator** (marketplace, parties with `role`, tokens, `PUBLIC_URL`, the Slack app from `docs/slack-app-manifest.json` with public distribution on, `pnpm tunnel`, panel) and a pointer to `docs/setup-guide.md` for users. Remove "upload the skill". Rules section: accept → awaiting approval → both approve / one rejects.
- [ ] **Step 2: demo-script.md.** Note that the simulated seller now approves on its own and the buyer approves in Slack or chat before the deal shows `accepted`.
- [ ] **Step 3: `docs/test-run-checklist.md`** for the user's real run (Task 10): set-aside steps (rename Drive folder to `Negotiations (Buyer) – old`, pause the old buyer task, `MARKET_DB=marketplace-v2.db`), claude.ai language to English, then the buyer setup, the seller setup, runs 2 and 3 from the spec, with a numbered screenshot list (file names `01-plugins-add-marketplace.png` … ) and what each must show; secrets to keep out of frame.
- [ ] **Step 4: Verify** links: `grep -o "docs/[a-z0-9./-]*" README.md | sort -u | xargs ls` — Expected: all exist except `docs/setup-guide.md` (Task 11).
- [ ] **Step 5: Commit** `docs: operator setup, approval rules, test-run checklist`

---

### Task 10: Real two-party run with the user (manual)

Not code. The user does the clicks; the builder watches the panel and logs and fixes what breaks (each fix TDD'd and committed separately).

- [ ] **Step 1:** Operator prep: create the Slack app from the manifest, fill `.env` (`PUBLIC_URL`, Slack trio), restart with `MARKET_DB=marketplace-v2.db`, `pnpm tunnel`, publish the plugin (`main`), ask the user to update the plugin on claude.ai.
- [ ] **Step 2:** User follows `docs/test-run-checklist.md`: set-aside, buyer setup (screenshots 01–n), then seller setup.
- [ ] **Step 3:** Run 2 (buyer starts in chat, closes it; tasks negotiate; one side approves in Slack, the other in chat). Expected on the panel: `awaiting approval` → `accepted`; two `wk_out_` wakes; `outcome.md` in both Drive folders.
- [ ] **Step 4:** Run 3 (one side rejects in Slack). Expected: `rejected`, Slack message updated with "Rejected by".
- [ ] **Step 5:** Record what happened (timings, failures, workarounds) in `docs/poc-notes.md` under `## 2026-12 setup and approval run`; commit `docs: notes from the two-party setup and approval run`.

---

### Task 11: Setup guide, findings and the team page

**Files:**
- Create: `docs/setup-guide.md`, `docs/setup-guide/` (cropped, blurred PNGs), `docs/findings-setup.md`

- [ ] **Step 1:** Crop and blur the screenshots (ffmpeg `crop` + `boxblur` on the token regions); check each by eye for secrets.
- [ ] **Step 2:** Write `docs/setup-guide.md` for a client user, buyer and seller in parallel: what you need (Claude plan with cloud tasks, Google account, Slack workspace, the invite URL); install the plugin; add the connector; connect Drive; "set me up"; create the task; paste back; Add to Slack; using it (start, status, approve/reject). Screenshots only on settings screens; chat steps quote exact words.
- [ ] **Step 3:** Write `docs/findings-setup.md`: rough edges left (token pasted in chat; chat approval indistinguishable from the agent; manual connector add; schedule gotcha; install links lost on restart; anything from Task 10) each with a proposed fix.
- [ ] **Step 4:** Publish the guide as a Claude artifact (HTML built from the guide, screenshots as its own files) and give the user the link.
- [ ] **Step 5:** Commit `docs: user setup guide and findings`

---

### Task 12: Storage alternatives (research)

**Files:**
- Create: `docs/storage-options.md`

- [ ] **Step 1:** Research which claude.ai connectors a cloud task can use to create and update content unattended: Notion, Microsoft 365 (OneDrive/SharePoint), Box, GitHub repo (proven 12-08), and others found. Primary sources only (Anthropic/vendor docs); note dates.
- [ ] **Step 2:** Write a comparison table against Google Drive: create, update in place, folders, approval prompts in unattended runs, user setup, plan requirements; recommendation in two sentences; sources listed.
- [ ] **Step 3:** Commit `docs: storage alternatives to Google Drive`
