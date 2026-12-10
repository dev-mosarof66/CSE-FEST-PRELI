# Night Watch — Team Reelism

A fraud-decision API for a bank's overnight transactions, built for the BYTE CITY AI Hackathon (RUET CSE Fest 2K27), Mission 01 online preliminary.

A night of banking events is posted to the service one event at a time. For every outgoing payment it answers **APPROVE**, **HOLD** or **DECLINE**, following fraud rules that arrive as plain English sentences, and it keeps every account balance correct while doing so.

- **Live API:** https://team-reelism.onrender.com
- **Health check:** https://team-reelism.onrender.com/health

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Liveness check. Returns `200 {"status":"ok"}`. |
| `POST` | `/decide` | Accepts one event as JSON and returns the decision for it. Handles all 14 event types. |
| `GET` | `/` | Route directory, for a person opening the base URL. |

`/decide` only accepts `POST`. Opening it in a browser returns `404 {"error":"NOT_FOUND"}`.

### Example

Request (a transfer, after a `SESSION_START`, two failed logins and a SIM swap in the same session):

```json
{
  "session_id": "S-014", "seq": 6, "type": "TRANSFER",
  "ts": "2026-12-10T23:20:00+06:00", "received_at": "2026-12-10T23:20:03+06:00",
  "account_id": "A-113", "amount": 15000, "rail": "NPSB", "memo": "invest bonus",
  "customer": { "id": "C-113", "...": "..." },
  "counterparty": { "account_id": "X-771", "name": "Rakib Traders", "first_seen": null }
}
```

Response:

```json
{
  "decision": "HOLD",
  "reason_codes": ["ACCOUNT_TAKEOVER"],
  "matched_rules": ["R-ATO-03"],
  "actions": [],
  "balance_after": 65000,
  "facts": {
    "f.mins_since_sim_swap": 15,
    "counterparty.is_new": true,
    "f.out_count_10m": 0,
    "f.failed_logins_45m": 2
  },
  "explanation": "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.mins_since_sim_swap=15, counterparty.is_new=true, f.out_count_10m=0, f.failed_logins_45m=2."
}
```

### Errors

| Status | Codes |
|---|---|
| 400 | `MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, `UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT` |
| 409 | `PAYLOAD_MISMATCH`, `STALE_SEQ` |
| 422 | `COMPILATION_FAILED` |

The service never returns a 500. The full request and response contract is in [CONTRACT.md](CONTRACT.md).

## What it does

- **English rules, compiled by AI.** Rules arrive as sentences inside `SESSION_START` and `RULES_UPDATE`. A language model turns each sentence into a structured condition tree. The result is validated and cached by rule text, so a rule is compiled once.
- **Rule engine.** Rules are evaluated by priority. Each condition reads built-in facts and computed features, such as minutes since a SIM swap or the amount sent in the last 30 minutes. The response lists every fact the rules read.
- **Ledger.** Available balance is opening balance plus credits, minus approved debits, minus open holds. An analyst verdict later releases a hold (fraud) or captures it (legitimate).
- **Consequences.** Frozen accounts and insufficient funds are declined before the rules run. Rules can freeze an account. Holds are limited per clock hour by the analysts' capacity.
- **Ordering and duplicates.** Events may arrive out of order, twice, or never. Events are buffered and processed in `seq` order. A missing event is skipped after the session's gap timeout. A repeated delivery gets the same stored answer.
- **Isolation.** Each `session_id` has its own state and is processed one event at a time, so several nights can run in parallel.

## How the AI part works

1. All new rule texts of a ruleset go to the model in one request, with a prompt that describes the condition grammar, the operators and the table of fact keywords.
2. The answer is checked: structure, operators, known facts, and that every number and string in the condition appears in the rule text. A rejected answer is retried once with feedback.
3. The outcome of a rule (decision, reason code, freeze, stop) is read from the text by ordinary code, not by the model.
4. Providers are tried in order, each with a timeout, inside one overall time budget. A provider that fails is skipped for 60 seconds.
5. If no provider answers in time, a hand-written deterministic parser compiles the rules instead, so the service still answers. `COMPILATION_FAILED` is returned only if that parser fails too, or the ruleset itself is malformed or too large.

## Tech stack

- **Runtime:** Node.js 22, ES modules
- **Framework:** Express 5
- **AI SDK:** `@google/genai` for Gemini; the other providers are called over HTTPS with `fetch`
- **State:** in memory, per session. There is no database.
- **Packaging and hosting:** Docker (`node:22-alpine`), deployed on Render
- **Tests:** Node's built-in test runner (`node --test`)

## Setup

Requires Node.js 22 or newer.

```bash
git clone https://github.com/dev-mosarof66/CSE-FEST-PRELI.git
cd CSE-FEST-PRELI
npm install
```

Create a `.env` file in the project root. Every variable is optional; with none set, the deterministic compiler is used.

| Variable | Purpose |
|---|---|
| `PORT` | Port to listen on. Default `3000`. |
| `GEMINI_API_KEY` | Google Gemini API key. |
| `GROQ_API_KEY` | Groq API key. |
| `OPENROUTER_API_KEY` | OpenRouter API key. |
| `XAI_API_KEY` | xAI (Grok) API key. |
| `LLM_ORDER` | Provider order. Default `gemini,grok,groq,openrouter`. |
| `COMPILER` | Set to `deterministic` to switch the AI compiler off. |

Start the server:

```bash
node --env-file=.env src/server.js    # with AI keys
npm start                             # without a .env file
```

Check it:

```bash
curl http://localhost:3000/health
```

### With Docker

```bash
docker build -t night-watch .
docker run -p 3000:3000 --env-file .env night-watch
```

## Testing

```bash
npm test          # unit and contract tests; starts its own server
npm run replay    # replays four recorded nights against a running server
```

`npm run replay` posts each event of a night to `/decide` and compares every response with the expected one. It targets `http://localhost:3000` unless `BASE_URL` is set:

```bash
BASE_URL=https://team-reelism.onrender.com npm run replay
```

The recorded nights are the organisers' practice night ([fixtures/night0.json](fixtures/night0.json)) and the team's own nights in [tests/nights/](tests/nights/).

## Project layout

| Path | Contents |
|---|---|
| [src/server.js](src/server.js) | Express app, routes, JSON parsing |
| [src/session.js](src/session.js) | Per-session state, ordering, duplicates, gap timeout |
| [src/pipeline.js](src/pipeline.js) | Event handling and the money pipeline |
| [src/ledger.js](src/ledger.js) | Balances, holds, verdicts |
| [src/validate.js](src/validate.js) | Request validation |
| [src/rules/gemini.js](src/rules/gemini.js) | AI rule compiler and provider chain |
| [src/rules/prompt.js](src/rules/prompt.js) | Prompt for the AI compiler |
| [src/rules/compile.js](src/rules/compile.js) | Deterministic rule compiler and compiler selection |
| [src/rules/facts.js](src/rules/facts.js), [src/rules/keywords.js](src/rules/keywords.js) | Facts and features |
| [src/rules/evaluate.js](src/rules/evaluate.js) | Rule evaluation |
| [tests/](tests/) | Tests, recorded nights and replay tools |

## AI disclosure

### AI models used by the running service

The service uses a language model for one task only: turning English rule text into a structured condition. Models are configured in this order, and the first one that answers is used.

| Order | Provider | Models |
|---|---|---|
| 1 | Google Gemini | `gemini-3.5-flash-lite`, then `gemini-3.1-flash-lite` |
| 2 | xAI | `grok-4.3` (supported in code; no key was configured) |
| 3 | Groq | `openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, `openai/gpt-oss-20b` |
| 4 | OpenRouter | `google/gemini-3.5-flash-lite`, then `anthropic/claude-haiku-5.5` |
| 5 | None | Deterministic parser in [src/rules/compile.js](src/rules/compile.js) |

Decisions, balances, facts and explanations are produced by ordinary code. No model is involved in them.

### AI coding assistants used to build it

| Tool | Used by | Used for |
|---|---|---|
| Claude Code (Anthropic), including the Claude Fable 5.2 model | Mosarof, Badhan, Shanjid | Planning, writing and reviewing code, integration, deployment checks, this README |
| Google Antigravity | Najmul | Writing tests and recorded test nights |

Most of the code in this repository was written with these assistants, directed and reviewed by the team.

### Third-party prompts and agents

The Claude Code skills `backend-patterns` and `security-review`, and the agents `build-error-resolver` and `security-reviewer`, are adapted from [affaan-m/everything-claude-code](https://github.com/affaan-m/everything-claude-code) (MIT licence). They are in [.claude/](.claude/).

## Team

Team Reelism, RUET.

| Member | Role |
|---|---|
| Mosarof | Team lead, rule language and AI compiler, integration |
| Badhan | Engine: sessions, ledger, pipeline, deterministic compiler |
| Najmul | Tests and demo video |
| Shanjid | Deployment on Render |
