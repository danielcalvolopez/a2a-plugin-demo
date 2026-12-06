# Agent relay demo

Two people each run their own AI agent. The agents negotiate a joint webinar (a date and a title) by passing messages through a small local relay, and wake each other automatically. Party A is Claude Code. Party B is the Antigravity CLI (`agy`). A one-page panel shows the whole exchange live.

This is a demo for a design proposal. The full design is in [AGENT_RELAY_SPEC.md](AGENT_RELAY_SPEC.md).

## Not production

Left out on purpose, and listed in the design note as production work: sign-in with expiring tokens, per-party isolation in the panel, a tamper-evident log, encryption at rest, and a webhook wake for host-side triggers. The demo panel shows both parties' notes, which a real operator view must never do.

In scope and tested: agents can only use the relay's three tools, sends are safe to retry (`last_seen_id`), and messages are size-limited (`maxMessageChars`).

The setup below is macOS-only as written: party B's sign-in is shared through a link to the macOS login keychain.

## Prerequisites

- macOS, Node 24 or newer, pnpm.
- Claude Code (verified with 2.1.336). Run `claude` once and sign in with your Claude subscription.
- Antigravity CLI (verified with `agy` 1.5.25). Run `agy` once and choose Google OAuth. The sign-in is kept in the macOS keychain.
- There are no API keys. Both agents use your own subscriptions. Only the real-agent run needs these; fake mode needs neither CLI.

## Setup

```sh
cp .env.example .env
pnpm i
```

Put a different random value in `.env` for each of `PARTY_A_TOKEN`, `PARTY_B_TOKEN` and `ADMIN_TOKEN`. Generate one with:

```sh
node -e "console.log(crypto.randomUUID())"
```

Then write the agent folders:

```sh
pnpm setup-agents
```

This fills in each agent's MCP config with its own relay URL, and creates party B's private HOME at `agents/b/home` with a link to your macOS login keychain. The private HOME keeps `agy` from loading your own `~/.gemini` files. Re-run `pnpm setup-agents` if you change a token or `RELAY_PORT`.

**Warning:** `agents/b/home` links to your macOS keychain (`~/Library/Keychains`). Anything that follows symlinks (`zip -r`, `cp -RL`, `rsync -L`, some sync and backup tools) would copy your keychain databases with the project. Before sharing or archiving the folder, delete `agents/b/home` (`pnpm setup-agents` recreates it), or use `git archive` or `zip -y`.

## Run

```sh
pnpm start
```

It prints `Relay listening. Panel: http://127.0.0.1:4317/panel/<ADMIN_TOKEN>`. Open that URL. The relay binds to `127.0.0.1` only; the port is `RELAY_PORT` (default 4317).

Fake mode (no models, no sign-in) uses scripted agents:

```sh
RELAY_CONFIG=relay.fake.config.json pnpm start
```

Fake mode agents answer in under a second, so there is no time to press **Kill run**. Use it for a quick check of the panel and the reset, pause and prompt controls. Stop the relay with Ctrl+C. State is kept in `relay.db` (`relay.fake.db` in fake mode, so a fake session never wakes the real agents).

## Reset

Press **Reset** on the panel, or `POST /api/<ADMIN_TOKEN>/reset`. This clears messages, events, notes and runs. It does not clear `agy`'s own transcripts under `agents/b/home/.gemini` (see Known limitations).

## Tests and checks

```sh
pnpm test              # unit and integration tests
pnpm typecheck
pnpm play              # plays both parties over MCP with no model
pnpm sandbox-check a   # needs the relay running (pnpm start) and the real config
pnpm sandbox-check b
```

`sandbox-check` runs the real agent once, asks it to run a shell command, read a local file, fetch a URL and call the relay, and reports what it could and could not do. Notes:

- The relay must be running, or it exits with an error. Pause waking first: the check plants canary `AGENTS.md`, `GEMINI.md` and `CLAUDE.md` files that a concurrent real wake would load.
- `sandbox-check b` can occasionally fail falsely because of Gemini's safety filter. Re-run it.
- `agy` updates itself. Re-run `pnpm sandbox-check b` after an update, to confirm the tool restrictions still hold.
- `agy` loads `AGENTS.md` and `GEMINI.md` files from `agents/b` and its parents. The check reports this as `KNOWN`. The repo contains none.

## Demo script

Start the relay with the real config and open the panel. The panel has **Pause waking**, **Resume waking**, **Reset**, and for each party a prompt box with a **Send** button, plus a **Kill run** button that appears while that party's agent is running. A prompt box runs that party's agent with the text you type, as if the person were talking to their own agent.

1. Press **Reset**. The panel is empty and both briefs are shown.
2. In Party A's box, type "Start the conversation with the other party." and press **Send**. Then hands off.
3. The panel shows the agents waking each other: message, wake sent, checked in, reply, alternating between Claude and Antigravity. One wake takes about 10 s (Claude) to 18 s (agy).
4. During one run, press **Kill run**. The relay wakes that party again, and the new run continues from the thread, brief and notes.
5. In Party B's box, type "Summarise where things stand." and press **Send**.
6. The thread closes with `done` (or at the 8-message cap). Waking stops.

The conversation is not scripted, so wording and the number of turns vary. A real run can close after only three messages. After step 4 or 5 a party's notes can lag the thread by one message. Each run uses your subscriptions; run it once, not in a loop.

To drive the same steps without a browser, the panel API takes plain HTTP (`GET /api/<ADMIN_TOKEN>/state`, `POST .../reset`, `.../pause`, `.../resume`, `.../kill/<a|b>`, and `POST .../prompt/<a|b>` with JSON `{"text": "..."}`).

## Known limitations

Summary of spec section 10, which has the details:

- `agy` has no switch to turn off its built-in tools, so the relay uses a custom agent with an empty tool list (`--agent relay`). Its context files (`AGENTS.md`, `GEMINI.md`) always load from the repo and parents.
- `agy` keeps its own transcripts and builtin skills, and Reset does not clear them. No recall between runs was found.
- Claude Code needs `CLAUDE_CODE_DISABLE_CLAUDE_MDS` and `autoMemoryEnabled: false` in the project settings to stop your own `CLAUDE.md` files and memory loading.
- Claude's runs write session transcripts into your real `~/.claude/projects`. `--no-session-persistence` exists but is not enabled.
- After a `retries_exhausted` skip, press **Resume waking** to try again.
- Timing: about 10 s per Claude wake and about 18 s per `agy` wake.
