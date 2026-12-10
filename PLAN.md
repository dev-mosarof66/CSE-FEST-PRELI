# PLAN: Night Watch (Mission 01)

Spec: `CONTRACT.md`. Team flow and Git rules: `RUNBOOK.md` and `AGENTS.md`.

## Architecture

```
POST /decide ─► validate (400s) ─► sessionStore.get/create ─► orderer (buffer / gap timeout / dup / stale)
                                                                    │  (one serial queue per session)
                                                                    ▼
                         control: SESSION_START / RULES_UPDATE ─► compiler (Gemini, cached) ─► ACK | 422
                         non-money: record to history (+ verdict effects) ─► ACK
                         money:  pipeline 1-7 ─► facts + evaluate ─► ledger ─► store response
```

- **State is in memory, per session** (a Map). Nights don't share anything and each lasts only minutes. The grader needs answers in under 8 s with bursts of about 30 requests, and a DB round-trip on every event only adds latency and race conditions.
  - **Neon Postgres is optional:** a fire-and-forget write-behind log of `(session_id, seq, event, response)`, used for debugging and the demo video. If `DATABASE_URL` is unset, it's skipped.
  - **Risk:** a Render restart during evaluation wipes live nights. Mitigation: UptimeRobot keeps the service awake, and nothing is redeployed after 22:00.
- **The AI part:** Gemini compiles each rule's English into the JSON AST in `CONTRACT.md` §7. Everything else is deterministic code.

## Files and owners

```
src/
  server.js          Express app, /health, /decide, JSON-parse → MALFORMED_JSON, catch-all (never 500)   Mosarof
  validate.js        per-type schemas → MISSING_FIELD / INVALID_FIELD / UNKNOWN_TYPE                     Badhan
  session.js         SessionStore, per-session serial queue, orderer (gap timer), dup/stale/mismatch     Badhan
  ledger.js          balances, holds (open/released/captured), freeze set, hold-capacity buckets          Badhan
  pipeline.js        money pipeline steps 1-7, verdict effects, response shapes, explanation             Badhan
  rules/keywords.js  keyword list (event.* paths, built-ins, features)                                    Mosarof
  rules/compile.js   Gemini prompt + call + AST validation + cache + retry → {ok, rules} | {ok:false}     Mosarof
  rules/evaluate.js  condition eval (strict types, missing semantics, NFC), ordering, stop, combine        Mosarof
  rules/facts.js     built-in facts + every feature from CONTRACT §8, over session.history                Mosarof
tests/
  replay.js          replays a night file against BASE_URL (default localhost) in delivery order,
                     honouring waves, diffs status + graded fields                                         Najmul
  nights/*.json      hand-made nights: ledger, freeze, capacity, verdicts, dup, ooo, gap/stale, 400s      Najmul
  compile.cases.json rule texts (paraphrases) → expected AST, run against compile.js                      Shanjid
```

### Interfaces (agree on these first, then build in parallel)

```js
// rules/compile.js
compileRuleset(ruleset) -> Promise<{ ok: true, rules: CompiledRule[] } | { ok: false }>
// CompiledRule = { id, priority, enabled, when, then: { decision, reason, freeze }, stop }

// ctx, built by pipeline.js for the money-out event being decided (step 4):
//   { history: [{ seq, event }],   // valid, non-duplicate events already processed this night, seq order, NOT the current one
//     balanceBefore: number,      // available balance of event.account_id just before this event
//     confirmedFraud: Set<string> } // payee account ids with a FRAUD verdict on an earlier TRANSFER

// rules/facts.js
readKeywords(rules) -> string[]                 // graded keywords read by enabled rules, first-read order
computeFact(name, event, ctx) -> value|undefined   // undefined = missing

// rules/evaluate.js
evaluate(rules, defaultOutcome, event, ctx) ->
  { decision, reason_codes, matched_rules, freeze /* final DECLINE and a matched DECLINE rule has freeze */, facts }
explain(decision, reason_codes, matched_rules, facts) -> string   // Night 0 format
// Step 5 (hold capacity) and step 6 (FREEZE action) stay in pipeline.js; reason_codes become
// ["HOLD_CAPACITY_EXCEEDED"] there. Pass rules=[] when the ruleset failed to compile (default applies).

// pipeline.js
handleEvent(session, event) -> { status, body }  // called by the orderer in seq order only
```

## Who does what

- **Mosarof (lead, AI):** server skeleton, then compiler + evaluator + facts/features. Reviews and merges PRs.
- **Badhan:** validation, then session/orderer (the hardest concurrency part), then ledger + pipeline + verdicts. Runs a security pass before the freeze.
- **Najmul (Antigravity):** writes `tests/replay.js` first, so Night 0 is green or red within minutes of integration. Then writes hand-made nights for each scoring dimension, then records the video.
- **Shanjid:** Render deploy of the skeleton (`/health` live by 18:45), UptimeRobot, env vars (`GEMINI_API_KEY`, `GEMINI_MODEL`). Then writes `tests/compile.cases.json` (paraphrases of rules in the desk's style, covering every operator and grouping), then the README.

## Timeline (BST)

| Time | Milestone |
|---|---|
| 18:00–18:20 | Read CONTRACT/PLAN, create the repo and the first commit, protect main |
| 18:20–18:45 | Skeleton with `/health` and a stub `/decide` (ACK) deployed on Render. Interfaces stubbed. |
| 18:45–19:45 | Parallel build: compiler / facts / evaluate (M); validate / session / orderer (B); replay.js and nights (N); compile cases (S) |
| 19:45–20:15 | Integration: Night 0 passes locally and on prod |
| 20:15–20:45 | Hand-made nights, edge cases (missing semantics, capacity, stale, mismatch), compile-case accuracy |
| **20:45** | **Freeze.** Only bug fixes after this. Security review. |
| 21:00–21:15 | Video recorded against the prod URL (Najmul) |
| 21:15–21:40 | README with AI disclosure, final deploy check, submit form |
| 22:00 | Locked. Nothing changes until 12 Dec 22:00. |

## Risks

1. **Compile accuracy** is our largest point lever, because one wrong leaf breaks facts and decisions on every event.
   - Mitigation: the prompt carries the full keyword table plus the conventions plus the Night 0 example, AST validation, and one retry, and we test on paraphrases.
2. **Gemini latency or outage** during the 48 h window: per-rule calls run in parallel with a 6 s timeout and one retry, and results are cached by text.
   - If Gemini is down, we send 422 (the previous rules stay in force) rather than a timeout.
   - The key must be on a funded or adequate-quota tier.
3. **Orderer bugs** (hangs past 8 s, double processing): every buffered request must resolve by its gap timeout plus processing time. Test with ooo, dup-while-buffered, and lost seqs.
4. **Render cold start or restart:** UptimeRobot pings `/health` every 5 min, and nothing is redeployed after submission.
