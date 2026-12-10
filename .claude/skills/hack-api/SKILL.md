---
name: hack-api
description: "Build a hackathon API that an automated HTTP grader scores: contract-exact endpoints, status codes, JSON shapes, error handling, latency, plus a local grader-simulator test suite. Use for: build the endpoints, implement the API spec, match the response format, write contract tests, will the grader pass this."
---

# Graded API build

Mission 01 is scored by a machine hitting your URL (see `.claude/EVENT.md`). The grader doesn't care how clever the code is, only whether every request gets **exactly** the expected response. Contract precision beats features.

## 1. Extract the contract (before any code)

From the problem PDF and rulebook, write `CONTRACT.md` with one table row per endpoint:
method · path (exact, incl. trailing slash) · request body/query schema · success status + response JSON (exact keys, casing, types, nesting) · each error case with its status + body · any latency/size limits · examples given in the PDF.
List every ambiguity, then pick the most literal reading of the PDF and note it. Copy the PDF's example requests and responses verbatim. They become your test fixtures.

## 2. Default stack

Fixed: **Node + Express + zod, Neon Postgres, Neon Object Storage**. Follow `hack-stack` for layout and wiring.

Always include:
- `GET /health` → `200 {"status":"ok"}` (required for submission), with no dependency on the LLM or DB.
- Build every response from one function per endpoint that returns the exact key names and casing the spec uses. Never `res.json()` a raw DB row (snake_case columns, extra fields, Date objects). Map it explicitly, and send numbers as numbers (pg returns `bigint`/`numeric` as strings, so convert them).
- **Spec-shaped errors everywhere:** zod failure → the spec's status (usually 400 or 422, whichever the PDF says) and body; malformed JSON (`entity.parse.failed`) → 400; unknown route → 404 JSON; wrong method on a known path → 405 JSON; anything else → 500 JSON in the spec's shape. Never Express's default HTML error page.
- CORS open (`Access-Control-Allow-Origin: *`) unless the spec forbids it.
- `Content-Type: application/json` on every JSON response.
- A global exception handler, so the API never sends an HTML error page or a stack trace.

## 3. AI calls inside the API

Use `hack-ai-feature` for the LLM code, plus these grader-specific rules:
- **Hard timeout** on every LLM call, comfortably below the grader's timeout (assume 10–30 s if the spec doesn't say). On timeout or failure, return a valid, spec-shaped fallback, never a 500.
- **Deterministic where possible:** temperature 0, schema-constrained output, then validate and coerce the result into the exact response model before returning it.
- If the output is a fixed set of labels, map the model's answer onto the allowed values and never return a label outside the set.
- Cache by normalized input (in-memory LRU plus an optional disk cache), because graders often repeat requests.
- Use rules or heuristics first and the LLM second when a deterministic answer exists. That is faster, cheaper and more correct.
- Mind the uptime window: the grader may hit the API until 12 Dec. Keep per-request cost low and the API key funded.

## 4. Grader simulator (do this early)

Create `tests/contract.test.js` (`node:test` + global `fetch`) that reads `BASE_URL` from the environment (default `http://localhost:8080`) and covers:
- every PDF example (exact status + exact JSON equality, or the key set and types where values vary)
- malformed JSON, missing fields, wrong types, empty strings, unicode, very long input, extra fields
- unknown route → 404 JSON, wrong method → 405
- latency assertion per request
Run it after every change locally, then against the deployed URL: `BASE_URL=https://... npm test`.

## 5. Order of work

`/health` + skeleton deployed in the **first 30–45 minutes** (`hack-deploy`), then build endpoints one at a time, with the contract test green → commit → redeploy after each. Never leave the deployed URL broken.
