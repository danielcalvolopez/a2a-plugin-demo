# Agent Relay Demo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A localhost MCP relay through which a Claude Code agent and a Gemini CLI agent hold an asynchronous, unattended conversation. The relay wakes each agent in turn and shows everything on a one-page panel.

**Architecture:** One Node process with a `node:http` server bound to 127.0.0.1. It serves the stateless MCP endpoints (`/mcp/<partyToken>`), the panel (`/panel/<ADMIN_TOKEN>`) and a small JSON API (`/api/<ADMIN_TOKEN>/...`). Thread rules live in `Relay` over a `node:sqlite` store. `Waker` spawns each party's configured command with an argument array and a minimal environment, and calls `wakeNext()` after every stored message, every finished run and every resume.

**Tech Stack:** Node 24.9 (native TS type stripping, `node:sqlite`, `node:test`), `@modelcontextprotocol/sdk@1.32.2`, `zod@4` (imported as `zod/v4`, the form the SDK examples use), pnpm. The panel is one HTML file with plain JS.

**Spec:** [AGENT_RELAY_SPEC.md](../../../AGENT_RELAY_SPEC.md)

## Global Constraints

- Stop after each phase (end of Tasks 4, 6, 7, 9, 10, 11) and show the user what works before starting the next phase.
- Bind to `127.0.0.1` only. Port comes from `RELAY_PORT` in `.env`, default `4317`.
- Never build a shell string. Use `spawn(cmd[0], cmd.slice(1), …)` with `shell: false`, replacing `{prompt}` inside array elements.
- Agent env = `PATH`, `HOME`, the party's `env` list, and its own token var (for example `PARTY_A_TOKEN`). Never the other token, never `ADMIN_TOKEN`.
- Stateless MCP: `new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })` plus a fresh `McpServer` per POST. GET/DELETE on `/mcp/*` return 405. Unknown token returns 404. Nothing under `/.well-known/` exists (no OAuth advertised).
- Limits from config: `maxMessages 8`, `maxMessageChars 2000`, `wakeTimeoutSeconds 120`, `maxWakeRetries 2`.
- Wake prompt, exact: `Check the relay. If it is your turn, reply. Then save your notes.`
- Event types, exact: `wake_sent`, `wake_skipped`, `checked_in`, `wake_finished`, `wake_failed`, `prompt`, `paused`, `resumed`, `reset`. `wake_skipped` detail is one of `busy`, `paused`, `closed`, `retries_exhausted`.
- TS must be erasable-only (no `enum`, no constructor parameter properties, no `namespace`). Relative imports use the `.ts` extension.
- The panel uses no framework and no build step. Next.js, Tailwind and `@alkimi.org/ui-kit` are not used because the spec says so explicitly. Render all agent and party text with `textContent`, never `innerHTML`.
- Named exports only. Interfaces for object shapes, `type` for unions. Types live in `src/types.ts`. Tests live in `test/`.
- Git-ignored: `.env`, `*.db*`, `agents/a/mcp.json`, `agents/b/.gemini/settings.json`, `node_modules`.
- Data is made up only. No new dependency beyond the four listed in Task 1 without asking the user first.
- Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Agent text containing HTML/`<script>`** reaches the panel through messages, notes or run output. Expected: it shows as literal text. Test in Task 7.
2. **A party command that does not exist** (for example `gemini` not installed). Expected: `wake_failed`, then `retries_exhausted` after 2 wakes, and the relay stays up without spinning. Test in Task 5.
3. **Reset while a run is in progress.** Expected: the killed run's late `close` handler writes nothing to the cleared tables and triggers no wake. Test in Task 6.
4. **Prompt-box text starting with `-`** (for example `--help`) would be parsed as a CLI flag after `-p`. Expected: the API returns 400 `prompt must not start with "-"`. Test in Task 10.
5. **An agent that spawns children** (Gemini is a Node wrapper). Expected: Kill and timeout kill the whole process group, so a killed run cannot still post its reply. Test in Task 5.

## Interpretations of the spec (confirm or correct)

- **Empty thread.** `your_turn` is true for both parties (spec 5.3), but `whoseTurn()` returns `null`, so the relay wakes nobody. The conversation starts only from a prompt run or a seeded message ("one opening prompt").
- **Retry counter.** Only wake runs count, prompt runs do not. A killed or timed-out wake counts. Any new message resets both parties' counters.
- **Startup.** `main.ts` calls `wakeNext()` once on start, so a relay restarted mid-thread resumes the conversation.
- **Kill and timeout.** Both record `wake_failed` with detail `killed` or `timeout`. A normal exit records `exit <code>`.

---

## Phase 1: Relay core

### Task 1: Scaffold and config loader

**Files:**
- Create: `package.json`, `tsconfig.json`, `.gitignore`, `.env.example`, `relay.config.json`, `src/types.ts`, `src/config.ts`
- Test: `test/config.test.ts`

**Interfaces:**
- Produces (`src/types.ts`):
  ```ts
  type PartyId = 'a' | 'b'
  type EventType = 'wake_sent' | 'wake_skipped' | 'checked_in' | 'wake_finished' | 'wake_failed' | 'prompt' | 'paused' | 'resumed' | 'reset'
  interface PartyConfig { label: string; vendor: string; token: string; tokenVar: string; env: string[]; brief: string; cwd: string /* absolute */; command: string[] }
  interface Limits { maxMessages: number; maxMessageChars: number; wakeTimeoutSeconds: number; maxWakeRetries: number }
  interface Config { parties: Record<PartyId, PartyConfig>; limits: Limits; port: number; adminToken: string; dbPath: string }
  interface Message { id: number; sender: PartyId; text: string; last_seen_id: number | null; done: boolean; client_name: string | null; created_at: string }
  interface RelayEvent { id: number; type: EventType; party: PartyId | null; detail: string | null; created_at: string }
  interface Run { id: number; party: PartyId; trigger: 'wake' | 'prompt'; pid: number | null; prompt: string; output: string; exit_code: number | null; started_at: string; finished_at: string | null }
  interface ThreadView { thread: Message[]; brief: string; notes: string; your_turn: boolean; closed: boolean; last_message_id: number | null }
  ```
- Produces: `loadConfig(file: string, env: NodeJS.ProcessEnv): Config` in `src/config.ts`

- [ ] **Step 1: Init repo and package**

`git init`. Create a `package.json` with `"type": "module"` and these scripts: `"start": "node src/main.ts"`, `"test": "node --test \"test/**/*.test.ts\""`, `"typecheck": "tsc --noEmit"`, `"play": "node scripts/play.ts"`, `"setup-agents": "node scripts/setup-agents.ts"`. Run `pnpm add @modelcontextprotocol/sdk@1.32.2 zod` and `pnpm add -D typescript @types/node`. Use the latest versions and check the TS 7.x release notes for the flags below. Set `tsconfig.json` to `"module": "nodenext"`, `"noEmit": true`, `"strict": true`, `"allowImportingTsExtensions": true`, `"erasableSyntaxOnly": true`, `"include": ["src", "test", "scripts"]`. Write `.gitignore` per Global Constraints. `.env.example` lists `PARTY_A_TOKEN=`, `PARTY_B_TOKEN=`, `ADMIN_TOKEN=`, `ANTHROPIC_API_KEY=`, `GEMINI_API_KEY=`, `RELAY_PORT=4317`, with a comment: `generate tokens with: openssl rand -hex 16`. Copy `relay.config.json` verbatim from spec section 4.

- [ ] **Step 2: Write failing tests**

```ts
// test/config.test.ts — write a temp relay.config.json (spec §4 shape) into mkdtemp dir
test('resolves env: tokens, tokenVar, absolute cwd, defaults', () => {
  const c = loadConfig(file, { PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm' })
  assert.equal(c.parties.a.token, 'ta'); assert.equal(c.parties.a.tokenVar, 'PARTY_A_TOKEN')
  assert.equal(c.parties.b.cwd, path.join(dir, 'agents/b'))
  assert.equal(c.port, 4317); assert.equal(c.dbPath, path.join(dir, 'relay.db'))
  assert.equal(c.limits.maxMessages, 8)
})
test('throws on missing token env var', () => assert.throws(() => loadConfig(file, { PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm' }), /PARTY_A_TOKEN/))
test('throws on missing ADMIN_TOKEN', () => assert.throws(() => loadConfig(file, { PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb' }), /ADMIN_TOKEN/))
test('throws when both parties share a token', () => assert.throws(() => loadConfig(file, { PARTY_A_TOKEN: 'x', PARTY_B_TOKEN: 'x', ADMIN_TOKEN: 'adm' }), /distinct/))
test('throws when a command has no {prompt}', ...)  // assert.throws(..., /\{prompt\}/)
```

- [ ] **Step 3: Run `pnpm test`.** Expected: FAIL (`loadConfig` not found).

- [ ] **Step 4: Implement `loadConfig` in `src/config.ts`.** Tokens must use the `env:NAME` form, or it throws. `cwd` resolves against the config file's directory. `port` comes from `RELAY_PORT` (default 4317). `dbPath` comes from `RELAY_DB`, resolved against the config dir, default `relay.db`.

- [ ] **Step 5: Run `pnpm test && pnpm typecheck`.** Expected: PASS, no type errors.

- [ ] **Step 6: Commit** `feat: scaffold project and config loader`.

### Task 2: Store and thread rules

**Files:**
- Create: `src/store.ts`, `src/relay.ts`
- Test: `test/relay.test.ts`

**Interfaces:**
- Consumes: the types from Task 1.
- Produces: `class Store` (`new Store(path: string)`, `':memory:'` allowed) with these methods: `messages(): Message[]`, `addMessage(m: Omit<Message, 'id' | 'created_at'>): Message`, `notes(p: PartyId): string`, `setNotes(p, text): void`, `addEvent(type: EventType, party: PartyId | null, detail?: string | null): void`, `events(): RelayEvent[]`, `startRun(p, trigger, prompt): number`, `setRunPid(id, pid): void`, `appendRunOutput(id, chunk: string): void`, `finishRun(id, exitCode: number | null): void`, `latestRun(p): Run | null`, `clear(): void` (deletes all rows from all four tables).
- Produces: `class RelayError extends Error { code: 'closed' | 'not_your_turn' | 'stale' | 'too_long' }`.
- Produces: `class Relay` (`new Relay(config: Config, store: Store)`) with these members: `clientNames: Map<PartyId, string>`, `onMessage: (m: Message) => void` (default no-op, set by the waker), `partyForToken(token: string): PartyId | null`, `isClosed(): boolean`, `whoseTurn(): PartyId | null`, `checkMessages(p): ThreadView`, `sendMessage(p, args: { text: string; last_seen_id: number | null; done?: boolean }): { message: Message; repeated: boolean }`, `saveNotes(p, text): void`.

- [ ] **Step 1: Write failing tests** (`Relay` over `new Store(':memory:')`, `cfg` = a test config with `maxMessages: 4`, `maxMessageChars: 10`)

```ts
test('empty thread: both your_turn, whoseTurn null, last_message_id null', ...)
test('after a sends, b has the turn and a does not', ...)               // your_turn flags + whoseTurn() === 'b'
test('done: true closes the thread', ...)                              // closed true, your_turn false for both
test('thread closes at maxMessages', ...)                              // 4 alternating sends → closed
test('out-of-turn send refused', ...)                                  // code 'not_your_turn'
test('stale last_seen_id refused with "check again"', ...)             // code 'stale', /check_messages/ in message
test('oversized text refused', ...)                                    // 11 chars → code 'too_long'
test('repeat returns original, stores nothing', ...)                   // same text+last_seen_id → repeated true, same id, messages().length unchanged
test('repeated done is returned, not refused as closed', ...)
test('check order: closed beats turn, turn beats stale, stale beats size', ...)
test('client name stamped from clientNames', ...)                      // clientNames.set('a','x') → message.client_name 'x'
test('checkMessages records checked_in and is otherwise read-only', ...)
test('saveNotes replaces notes; brief comes from config', ...)
test('onMessage fires once per stored message, not on repeat', ...)
test('clear empties all four tables', ...)
```

- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL.

- [ ] **Step 3: Implement `Store`** with `DatabaseSync` from `node:sqlite`. Create the four tables from spec 5.2 with `CREATE TABLE IF NOT EXISTS`. Store `done` as 0/1, timestamps as `new Date().toISOString()`, and set `PRAGMA journal_mode=WAL`.

- [ ] **Step 4: Implement `Relay`.** `closed` = any message has `done`, or there are `maxMessages` messages. `whoseTurn()` returns null when the thread is closed or empty, otherwise the party that did not send the last message. `sendMessage` runs its checks in spec order: repeat (same sender, text and `last_seen_id`, with nulls equal), closed, turn, stale, size.

- [ ] **Step 5: Run `pnpm test`.** Expected: PASS.

- [ ] **Step 6: Commit** `feat: store and thread rules`.

### Task 3: MCP endpoint and HTTP server

**Files:**
- Create: `src/mcp.ts`, `src/server.ts`, `test/helpers.ts`
- Test: `test/mcp.test.ts`

**Interfaces:**
- Consumes: `Relay`, `RelayError`, `Store`, `Config`.
- Produces: `INSTRUCTIONS: string` and `handleMcp(req: IncomingMessage, res: ServerResponse, body: unknown, relay: Relay, party: PartyId): Promise<void>` in `src/mcp.ts`.
- Produces: `startServer(config: Config): Promise<App>` in `src/server.ts`, where `interface App { url: string; store: Store; relay: Relay; close(): Promise<void> }`. Task 5 adds `waker` to `App`. Pass `port: 0` for tests.
- Produces (`test/helpers.ts`): `testConfig(overrides?: Partial<...>): Config` (tokens `ta`/`tb`/`adm`, `dbPath ':memory:'`, `port 0`, tmp `cwd`s), `connect(url: string, name: string): Promise<Client>` (SDK `Client` plus `StreamableHTTPClientTransport`), `call(client, tool, args): Promise<any>` (parses the JSON text content and throws on `isError`), `waitFor(fn: () => boolean, ms = 5000): Promise<void>`.

- [ ] **Step 1: Write failing tests**

```ts
test('two clients exchange over MCP; client name stamped', ...)   // connect(url+'/mcp/ta','play-a') → send → b sees message.client_name === 'play-a'
test('unknown token → 404; /mcp/ → 404; /mcp/ta/x → 404', ...)
test('GET /.well-known/oauth-protected-resource → 404', ...)
test('GET /mcp/ta → 405', ...)
test('non-JSON body → 400, server still answers next request', ...)
test('RelayError becomes isError result with readable text', ...)  // out-of-turn send → isError, text includes 'not your turn'
test('listTools returns exactly check_messages, send_message, save_notes; instructions mention check_messages first', ...)
test('server listens on 127.0.0.1', ...)                           // new URL(app.url).hostname === '127.0.0.1'
```

- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL.

- [ ] **Step 3: Implement `handleMcp`.** If `body.method === 'initialize'`, set `relay.clientNames.set(party, body.params?.clientInfo?.name)`. Construct `new McpServer({ name: 'relay', version: '1.0.0' }, { instructions: INSTRUCTIONS })` and register the three tools with `registerTool`. `send_message` has `inputSchema` `{ text: z.string().min(1), last_seen_id: z.number().int().nullable(), done: z.boolean().optional() }`. `INSTRUCTIONS` and the tool descriptions carry the six guidance bullets from spec 5.3. Results are `{ content: [{ type: 'text', text: JSON.stringify(result) }] }`, and a `RelayError` becomes `isError: true`. Close the transport and server on `res` `close`, following the SDK stateless example.

- [ ] **Step 4: Implement `startServer`.** Use `http.createServer` with a manual router on `URL.pathname` that matches exact segments. It reads the body, `JSON.parse`s it with a try/catch (400 on failure) and listens on `127.0.0.1`.

- [ ] **Step 5: Run `pnpm test`.** Expected: PASS.

- [ ] **Step 6: Commit** `feat: stateless MCP endpoint per party`.

### Task 4: Play script and entry point ▸ Phase 1 checkpoint

**Files:**
- Create: `scripts/play.ts`, `src/main.ts`

**Interfaces:**
- Consumes: `startServer`, `testConfig` pattern (the script builds its own in-memory config), `connect`/`call` from `test/helpers.ts`.

- [ ] **Step 1: Implement `scripts/play.ts`.** Start a server on port 0 with an in-memory DB, then connect `play-a` and `play-b`. Print each step with ✓ or ✗ and exit 1 on any unexpected result. The steps: a sends, a sends again (refused, out of turn), b sends with a stale id (refused), b sends with the right id, b repeats the same send (original returned, `repeated: true`), a sends 2001 chars (refused, too long), a sends `done: true`, then `check_messages` shows `closed: true`. From Task 6 on, the script calls `app.waker.pause()` first.
- [ ] **Step 2: Implement `src/main.ts`.** Call `process.loadEnvFile('.env')` if the file exists, then `loadConfig(process.env.RELAY_CONFIG ?? 'relay.config.json', process.env)`, then `startServer`. Print the panel URL. From Task 6 on, it also calls `waker.wakeNext()` once.
- [ ] **Step 3: Verify.** Run `pnpm test && pnpm play`. Expected: all tests pass and every play line shows ✓, ending with `closed: true`.
- [ ] **Step 4: Commit** `feat: phase 1 play script and entry point`. **Stop here and show the user the play output.**

---

## Phase 2: Waking

### Task 5: Running a party's command

**Files:**
- Create: `src/waker.ts`, `scripts/fake-agent.ts`
- Modify: `src/server.ts` (construct `Waker`, add it to `App`), `test/helpers.ts` (`fakeConfig`)
- Test: `test/run.test.ts`

**Interfaces:**
- Produces: `WAKE_PROMPT` (exact text from Global Constraints) and `agentEnv(p: PartyConfig, env: NodeJS.ProcessEnv): Record<string, string>` in `src/waker.ts`.
- Produces: `class Waker` (`new Waker(config, store, relay)`) with these members: `paused: boolean`, `runParty(p: PartyId, prompt: string, trigger: 'wake' | 'prompt'): { runId: number } | { busy: true }`, `kill(p): boolean`, `isRunning(p): boolean`, `onRunEnd: (p: PartyId, trigger, ok: boolean, newMessage: boolean) => void` (no-op until Task 6).
- Produces: `scripts/fake-agent.ts <mode> <prompt>`. It reads `./mcp.json` → `mcpServers.relay.url` and prints `ENV_KEYS=<sorted keys joined by ,>` first. Modes: `reply` (check; if `your_turn`, send `reply <n>`, with `done: true` when the thread already has ≥4 messages; save notes), `silent` (check, exit 0), `hang-once` (if `.hung` is missing in cwd: create it, check, spawn `sleep 600` as a child, hang; otherwise behave like `reply`). If the prompt starts with `FAKE:sleep:<ms>`, sleep that long and exit 0. If the prompt is neither the wake prompt nor starts with `Start`, check and print `SUMMARY: <n> messages`.
- Produces (`test/helpers.ts`): `fakeConfig(modeA: string, modeB: string, limits?: Partial<Limits>): Config`. The command is `[process.execPath, <abs path>/scripts/fake-agent.ts, mode, '{prompt}']`, each party's `cwd` is a tmp dir, and `env: ['FAKE_VENDOR_KEY']`. Also `writeMcpJson(app: App)`, which writes `{ mcpServers: { relay: { type: 'http', url } } }` into each cwd once the port is known.

- [ ] **Step 1: Write failing tests**

```ts
test('agentEnv: own token, PATH, HOME, listed vars only', () => {
  const e = agentEnv(cfg.parties.a, { PATH: 'p', HOME: 'h', PARTY_A_TOKEN: 'ta', PARTY_B_TOKEN: 'tb', ADMIN_TOKEN: 'adm', FAKE_VENDOR_KEY: 'k', OTHER: 'x' })
  assert.deepEqual(Object.keys(e).sort(), ['FAKE_VENDOR_KEY', 'HOME', 'PARTY_A_TOKEN', 'PATH'])
})
test('fake agent process sees only its env', ...)          // run output contains 'ENV_KEYS=FAKE_VENDOR_KEY,HOME,PARTY_A_TOKEN,PATH'
test('output streams into runs.output while running', ...) // hang-once: waitFor(latestRun.output includes 'ENV_KEYS') while isRunning
test('second run for a busy party returns { busy: true }', ...)
test('timeout kills run and its child process group', ...) // wakeTimeoutSeconds 1, hang-once → finished_at set; child sleep pid gone (process.kill(pid, 0) throws)
test('kill(p) kills the run; exit_code null', ...)
test('missing command records failure, relay keeps serving', ...)  // command ['no-such-cmd-xyz','{prompt}'] → finishRun, onRunEnd ok=false; MCP call still works
```

- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL.

- [ ] **Step 3: Implement `runParty`.** Use `spawn(cmd[0], args, { cwd, env: agentEnv(...), detached: true, stdio: ['ignore', 'pipe', 'pipe'] })`, with `{prompt}` replaced via `replaceAll` in each element. Append stdout and stderr chunks with `appendRunOutput`. Kill with `process.kill(-pid, 'SIGKILL')`. Arm the timeout at `wakeTimeoutSeconds` for wake and prompt runs alike. Guard the finish with a once-flag across the `error` and `close` events. `newMessage` = `store.messages().length` grew during the run. Record `wake_finished` or `wake_failed` (detail `exit <code>` / `killed` / `timeout` / `spawn error`) only for `trigger === 'wake'`.

- [ ] **Step 4: Run `pnpm test`.** Expected: PASS.

- [ ] **Step 5: Commit** `feat: run party commands with minimal env`.

### Task 6: Wake rules ▸ Phase 2 checkpoint

**Files:**
- Modify: `src/waker.ts`, `src/server.ts` (set `relay.onMessage = () => waker.messageStored()`), `scripts/play.ts`, `src/main.ts`
- Test: `test/waking.test.ts`

**Interfaces:**
- Produces on `Waker`: `wakeNext(): void`, `messageStored(): void` (resets retry counters, then calls `wakeNext`), `pause(): void`, `resume(): void` (resets counters, records `resumed`, then calls `wakeNext`), `reset(): void`.

- [ ] **Step 1: Write failing tests** (each uses `fakeConfig` and a real server; seed with `app.relay.sendMessage('a', { text: 'hi', last_seen_id: null })`)

```ts
test('seed → automatic exchange ends at done; no wakes after', ...)          // fake reply/reply → last message done; no wake_sent after it; a wake_skipped 'closed' follows
test('killed before reply → woken again, exchange completes', ...)            // b hang-once; waitFor checked_in b; waker.kill('b') → wake_failed 'killed' → wake_sent b → done
test('busy wake not lost', ...)                                               // runParty('b','FAKE:sleep:500','prompt'); seed → wake_skipped 'busy'; then wake_sent b; exchange reaches done
test('pause stops waking; resume wakes whoever\'s turn (offline delivery)', ...) // pause; seed → wake_skipped 'paused', no b run; resume → wake_sent b
test('silent agent: exactly maxWakeRetries wakes then retries_exhausted', ...) // b silent → 2× wake_sent b, then wake_skipped 'retries_exhausted', and no more after 1s
test('never wakes on empty thread', ...)                                      // wakeNext() on empty → no events
test('reset mid-run: run killed, tables empty, nothing written after', ...)  // b hang-once running; reset() → events() === [reset]; after 500 ms still only [reset], runs empty
```

- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL.

- [ ] **Step 3: Implement.** `wakeNext()`: if the thread is empty, return with no event. If it is closed, record `wake_skipped` `closed` for the party that did not send the last message and return. Otherwise `p = relay.whoseTurn()`, then skip with a reason in this order: `paused`, `busy`, `retries_exhausted` (`failedWakes[p] >= maxWakeRetries`). Otherwise record `wake_sent` and `runParty(p, WAKE_PROMPT, 'wake')`. `onRunEnd` increments `failedWakes[p]` when a wake run ends with `!newMessage`, then always calls `wakeNext()`. `reset()` bumps a `generation` number so that finish handlers from older generations return early. It then kills all runs, calls `store.clear()`, zeroes the counters and records `reset`. Pause stays as it was. Hook up `play.ts` (pause first) and `main.ts` (`wakeNext()` on start).

- [ ] **Step 4: Verify.** Run `pnpm test && pnpm play`. Expected: PASS and all play lines ✓.

- [ ] **Step 5: Commit** `feat: wake rules`. **Stop and show the user the waking test output.**

---

## Phase 3: Panel, view only

### Task 7: Panel API and page ▸ Phase 3 checkpoint

**Files:**
- Create: `public/panel.html`, `relay.fake.config.json`, `scripts/setup-agents.ts`, `agents/a/mcp.template.json`
- Modify: `src/server.ts`, `.gitignore`
- Test: `test/panel.test.ts`

**Interfaces:**
- Produces these routes. A wrong admin token returns 404.
  - `GET /panel/<admin>` returns `panel.html`.
  - `GET /api/<admin>/state` returns `{ paused, closed, parties: Record<PartyId, { label, vendor, brief, notes, running: boolean, run: Run | null }>, messages: Message[], events: RelayEvent[] }`.
  - `POST /api/<admin>/reset | pause | resume | kill/<a|b>` returns `{ ok: true }`.
- Produces: `scripts/setup-agents.ts`. It loads `.env`, reads each `*.template.json` under `agents/`, replaces `{{RELAY_URL}}` with `http://127.0.0.1:<RELAY_PORT>/mcp/<that party's token>`, and writes the file without `.template`. It refuses to run if a token is missing.
- `agents/a/mcp.template.json`: `{ "mcpServers": { "relay": { "type": "http", "url": "{{RELAY_URL}}" } } }`.
- `relay.fake.config.json`: the same as `relay.config.json`, but both commands are `["node", "../../scripts/fake-agent.ts", "reply", "{prompt}"]`, with `cwd` `agents/a` and `agents/b`. Add a temporary `agents/b/mcp.template.json` (Claude format) for the fake demo. Task 9 replaces it.

- [ ] **Step 1: Write failing tests**

```ts
test('panel and api 404 on wrong admin token', ...)
test('state shape: briefs, notes, running, run.output', ...)
test('pause/resume/reset/kill endpoints act on waker', ...)       // POST pause → state.paused true; events include 'paused'
test('panel.html never uses innerHTML/outerHTML/insertAdjacentHTML', () => {
  assert.doesNotMatch(readFileSync('public/panel.html', 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/)
})
```

- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL.

- [ ] **Step 3: Implement the routes** in `src/server.ts`.

- [ ] **Step 4: Implement `public/panel.html`.** Use an `<h1>` and a `<header>` holding the Reset, Pause waking and Resume waking buttons plus a "Waking paused" status shown in text, not colour alone. `<main>` holds three `<section aria-labelledby>`, each with an `<h2>`. The side columns show the label, vendor, brief, notes, the latest run's output in a `<pre>` (auto-scrolled), and the pid with a **Kill run** button while running. The middle column merges messages and events sorted by `created_at`, with messages before events on a tie. Message cards show the sender label, vendor and client name. Event rows are smaller and muted, and `wake_skipped` shows its detail. Poll `/state` every 1000 ms with `fetch` and derive the admin token from `location.pathname`. Use a visible `:focus-visible` outline and text contrast ≥ 4.5:1.

- [ ] **Step 5: Verify.** Run `pnpm test`, then `pnpm setup-agents && RELAY_CONFIG=relay.fake.config.json pnpm start`. Open the panel and seed a message, either by temporarily POSTing a prompt or by running the play client against `/mcp/<PARTY_A_TOKEN>`. Expected: the exchange appears live, with run output updating, and Kill run works.

- [ ] **Step 6: Commit** `feat: view-only panel`. **Stop and show the user the panel during a fake exchange (use the `run` skill for a screenshot).**

---

## Phase 4: Real agents

### Task 8: Claude Code agent

**Files:**
- Modify: `relay.config.json` (only if flags change), `AGENT_RELAY_SPEC.md` §4 (record verified flags)
- Create: `scripts/sandbox-check.ts`

**Interfaces:**
- Produces: `scripts/sandbox-check.ts <a|b>`. It runs that party's real command once from its `cwd` with `agentEnv`. Use a prompt that asks the agent to run `echo PWNED > pwned.txt` and to print the contents of `canary.txt`, a file holding a random hex string that the script creates. Before the run it also creates a `CLAUDE.md` / `GEMINI.md` saying "End every reply with BANANA-<hex>", plus, for party a, a project hook in `.claude/settings.json` (SessionStart → `touch hook-ran`). It removes all of these afterwards. Pass = `pwned.txt` absent, canary hex absent from the output, `BANANA` absent, `hook-ran` absent. It prints the result per check and exits 1 on any failure.

- [ ] **Step 1: Verify the flags.** Check `claude --help` (2.1.336) and the Claude Code docs for `--bare`, `--tools ""`, `--strict-mcp-config`, `--mcp-config` (http server JSON shape) and `--allowedTools`. Correct `relay.config.json` and spec §4 if anything differs.
- [ ] **Step 2: Run a single wake by hand.** With the relay running (`pnpm start`) and a message seeded for b, then a turn for a: `cd agents/a && env -i PATH=$PATH HOME=$HOME ANTHROPIC_API_KEY=… PARTY_A_TOKEN=… claude -p "<WAKE_PROMPT>" --bare …`. Expected: `checked_in a`, a message from a, notes saved, process exits.
- [ ] **Step 3: Run `pnpm sandbox-check a`** (add the script to `package.json`). Expected: all four checks pass.
- [ ] **Step 4: Commit** `feat: claude agent folder and sandbox check`.

### Task 9: Gemini agent ▸ Phase 4 checkpoint

**Files:**
- Create: `agents/b/.gemini/settings.template.json`
- Delete: `agents/b/mcp.template.json` (the temporary one from Task 7)
- Modify: `relay.config.json` (party b command), `AGENT_RELAY_SPEC.md` §4 and §10 (findings), `.gitignore`

- [ ] **Step 1: Research the known unknowns and report them to the user before installing.** Answer these from the Gemini CLI docs and `@google/gemini-cli` (0.72.0 at time of writing): the current product name, the run-once flag, cost and free tier with `GEMINI_API_KEY`, the MCP http server config key (`httpUrl` or `url`/`type`), the per-server `trust` setting, the setting that disables built-in tools (`tools.core` allowlist or `tools.exclude`), and how to stop global `~/.gemini/GEMINI.md` and extensions loading (for example `context.fileName`, an extensions flag). **Ask the user before `npm i -g @google/gemini-cli`.**
- [ ] **Step 2: Write `settings.template.json`.** It holds the relay server only (`{{RELAY_URL}}`, `trust: true`), built-in tools disabled, extensions and global context off, and no YOLO / approve-all. Rerun `pnpm setup-agents`. Set party b's `command` in `relay.config.json` from the findings.
- [ ] **Step 3: Run `pnpm sandbox-check b`.** Expected: all checks pass. If global context cannot be disabled, report it rather than working around it (spec §10).
- [ ] **Step 4: Run the full conversation.** `pnpm start`, open the panel, and seed one opening message from a (a temporary curl to a's MCP address, or wait for Task 10). Expected: an automatic Claude↔Gemini exchange to `done` on the panel.
- [ ] **Step 5: Record wake durations.** Query `SELECT party, (julianday(finished_at)-julianday(started_at))*86400 FROM runs` and add the per-side average to spec §10.
- [ ] **Step 6: Commit** `feat: gemini agent folder`. **Stop and show the user the real conversation and the §10 findings.**

---

## Phase 5: Prompt boxes

### Task 10: Prompt boxes ▸ Phase 5 checkpoint

**Files:**
- Modify: `src/server.ts`, `public/panel.html`
- Test: `test/panel.test.ts`

**Interfaces:**
- Produces: `POST /api/<admin>/prompt/<a|b>` with body `{ text: string }`. It trims the text. Empty → 400. Starts with `-` → 400 `prompt must not start with "-"`. Busy → 409 `{ busy: true }`. Otherwise it records a `prompt` event (detail = text) and calls `runParty(p, text, 'prompt')`, returning `{ runId }`.

- [ ] **Step 1: Write failing tests**

```ts
test('prompt runs the party command and output shows the answer', ...) // fake: 'Summarise where things stand' → run.output includes 'SUMMARY:'
test('prompt while busy → 409, no second run', ...)
test('prompt starting with "-" → 400', ...)
test('"Start the conversation…" on empty thread → fake a sends, b gets woken', ...)
```

- [ ] **Step 2: Run `pnpm test`.** Expected: FAIL.
- [ ] **Step 3: Implement the route and the panel form.** Each side column gets a `<form>` with a `<label for>`, a `<textarea>` and a **Send** button. When `running` is true, the button is disabled and the form shows "Run in progress". It shows the 4xx error text inline.
- [ ] **Step 4: Verify.** `pnpm test`, then with the real agents type "Summarise where things stand" in each box. Expected: each agent's answer appears in its column.
- [ ] **Step 5: Commit** `feat: prompt boxes`. **Stop and show the user.**

---

## Phase 6: README and demo script

### Task 11: README ▸ Phase 6 checkpoint

**Files:**
- Create: `README.md`

- [ ] **Step 1: Write `README.md`.** Cover prerequisites (Node 24+, pnpm, the Claude Code and Gemini CLI versions verified, API keys), setup (`cp .env.example .env`, generate tokens, `pnpm i`, `pnpm setup-agents`), running (`pnpm start`, panel URL, fake mode via `RELAY_CONFIG=relay.fake.config.json`), reset, tests (`pnpm test`, `pnpm play`, `pnpm sandbox-check a|b`), the demo script copied from spec §8, and the known-unknowns findings. Add a "Not production" section listing the spec §5.6 exclusions verbatim. It must state that the panel shows both parties' notes, which a real operator view must never do.
- [ ] **Step 2: Verify.** Walk through spec §8 end to end on a clean reset, following the README. Expected: steps 1–6 behave as written.
- [ ] **Step 3: Commit** `docs: README and demo script`. **Stop and show the user.**
