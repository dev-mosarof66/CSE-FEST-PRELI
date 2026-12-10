# CONTRACT: Night Watch (Mission 01)

Source of truth: `Night_Watch_Problem_Statement.pdf` (PS) and `Night_Watch_Rule_Language.pdf` (RL). This is a digest for building. If it disagrees with the PDFs, the PDFs win. Fix this file in a PR.
Fixture: `fixtures/night0.json` (night P-03, session S-014, with the exact expected responses).

## 1. Endpoints

| Method | Path | Reply |
|---|---|---|
| GET | `/health` | `200 {"status":"ok"}`. It must answer within 90 s of the grader's first call. |
| POST | `/decide` | One event in, one JSON response out, within **8 s** (that includes any time spent buffering and compiling). |

Statuses we may return: **200** (valid body), **400/409** `{"error":CODE}`, and **422** `{"error":"COMPILATION_FAILED"}` (only on SESSION_START or RULES_UPDATE). Any other status, or a body that isn't JSON, fails every check on that event. **Never return 500.** Wrap every handler so it can't throw.

## 2. Request

The envelope is on every event: `session_id` string, `seq` int (1..N), `type` string, `ts`, `received_at`.
- Timestamps are `YYYY-MM-DDTHH:MM:SS+06:00`.
- `ts` strictly increases with `seq`.
- `received_at` is never used by any rule or pipeline step.
- Ignore any fields that aren't listed.

| type | fields (all required except `memo`, which may be absent or null) | class |
|---|---|---|
| SESSION_START | `config{night_start, night_end, hold_capacity_per_hour, gap_timeout_ms, accounts[{account_id,customer_id,balance}], rules}` | control |
| RULES_UPDATE | `rules` (a complete new ruleset) | control |
| SESSION_END | — | control |
| ANALYST_VERDICT | `ref_seq` int, `verdict` FRAUD\|LEGIT | non-money |
| LOGIN | customer, device_id, geo, success bool | non-money |
| SIM_SWAP | customer | non-money |
| DEVICE_CHANGE | customer, old_device_id, new_device_id | non-money |
| PASSWORD_RESET | customer, device_id, method | non-money |
| BENEFICIARY_ADD | customer, beneficiary{account_id,bank,name} | non-money |
| SALARY_CREDIT | customer, account_id, amount, source | **money in** |
| REMITTANCE_IN | customer, account_id, amount, source_country | **money in** |
| TRANSFER | customer, account_id, amount, rail, device_id, geo, counterparty{account_id,bank,name,first_seen}, memo? | **money out** |
| MFS_CASHOUT | customer, account_id, amount, agent_id, geo, memo? | **money out** |
| CARD_TXN | customer, account_id, amount, card_id, merchant{id,category,country}, entry_mode | **money out** |
| BILL_PAY | customer, account_id, amount, biller_category | **money out** |

Field rules:
- `customer` is `{id, segment, age_band, account_age_days, last_active_days, avg_monthly_out, home_geo}`.
- `segment` is one of STUDENT, SALARIED, BUSINESS, ELDERLY, EXPAT_FAMILY, GENERAL.
- `age_band` is one of 18-25, 26-35, 36-45, 46-59, 60+.
- `amount` is a positive integer.
- `rail` is one of NPSB, BEFTN, RTGS, INTERNAL. On INTERNAL, `counterparty.account_id` is an A- account of the night.
- `entry_mode` is ONLINE or POS.
- `counterparty.first_seen` is `YYYY-MM-DD` or null; the key itself is required.

## 3. Response (HTTP 200)

```json
{ "decision": "APPROVE|HOLD|DECLINE|ACK", "reason_codes": ["..."], "matched_rules": ["..."],
  "actions": [] | [{"type":"FREEZE","account_id":"A-.."}],
  "balance_after": 0, "facts": {}, "explanation": "..." }
```

- **Non-money events (control included):** exactly `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`.
- **Money events:** add `balance_after`, the available balance of `account_id` after this event, and `explanation` (required, not scored).
- **`facts`:** only on events that reached the rule engine (step 4). Include every **built-in fact and feature** that an **enabled** rule of the live ruleset reads, with `null` when missing.
  - Leave out `event.*` facts, facts read only by disabled rules, and features no rule reads.
  - A name that isn't in the keyword table: send `null` or leave it out.
  - Events that didn't reach the engine: `{}` or omit the field.
- **Explanation format** (from Night 0): `"HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.mins_since_sim_swap=15, counterparty.is_new=true, f.out_count_10m=0, f.failed_logins_45m=2."`
- Enums are upper case with underscores, exactly as written.

## 4. Errors

| Status | error | When |
|---|---|---|
| 400 | MALFORMED_JSON | The body isn't valid JSON, or isn't a JSON object. |
| 400 | MISSING_FIELD | A required field is absent or null. |
| 400 | INVALID_FIELD | A field has the wrong type or an impossible value: non-integer or ≤0 amount, unknown rail/enum, malformed timestamp, non-integer seq, … |
| 400 | UNKNOWN_TYPE | `type` isn't one of the 14 event types. |
| 400 | UNKNOWN_SESSION | No SESSION_START has been seen for this `session_id`. |
| 400 | UNKNOWN_ACCOUNT | A money event's `account_id`, or the `counterparty.account_id` of an INTERNAL transfer, isn't in config.accounts. |
| 409 | PAYLOAD_MISMATCH | A seq we already have arrives with a different payload. |
| 409 | STALE_SEQ | The night has already moved past this seq without it, because its slot was given up. |
| 422 | COMPILATION_FAILED | The rule English couldn't be compiled. Never the expected answer, but better than garbage. |

- Each invalid test event has **exactly one** problem.
- A **400 changes no state, isn't stored, and doesn't use up the seq's turn.** The grader may resend a valid event with that seq later.
- A **422 does use up the turn**, and a duplicate of it gets the same 422.
  - After a failed SESSION_START, the night exists (config and accounts) with **no rules**, so every engine event gets the `default` outcome.
  - After a failed RULES_UPDATE, the previous ruleset stays in force.

**Our check order:**
1. JSON object → MALFORMED_JSON.
2. Envelope present → MISSING_FIELD.
3. Envelope types → INVALID_FIELD.
4. type → UNKNOWN_TYPE.
5. Type-specific MISSING_FIELD, then INVALID_FIELD.
6. UNKNOWN_SESSION. A SESSION_START creates the session.
7. UNKNOWN_ACCOUNT.
8. Ordering checks (§5) → PAYLOAD_MISMATCH / STALE_SEQ.

## 5. Sessions, ordering, idempotency

- State is kept per `session_id`. Nights are fully isolated, and several run at the same time.
- seq 1 is always SESSION_START, sent alone, and the grader waits for its ACK. seq N is SESSION_END.
- **Ordering:** process events strictly in seq order.
  - If seq `s > next` arrives, buffer it and keep its HTTP request open.
  - If `next` doesn't arrive within `config.gap_timeout_ms` (1500 ms) of the moment we started waiting on that gap, **give up slot `next`** and carry on with the next one.
  - A late copy of a given-up seq (it arrives ≥4 s later) gets **409 STALE_SEQ**.
  - Waves are out of order by at most 100 ms of stagger.
- **Duplicates:** same seq and same payload → return **exactly the stored response**, even if the rules have changed since. If that seq is still buffered or in flight, wait and return the same result. A different payload → **409 PAYLOAD_MISMATCH**.
  - Payload equality is a canonical deep-equal of the whole body **excluding `received_at`**. This is our reading; see A3.
- A 422 response is stored like a 200.
- Bursts can reach about 30 concurrent requests. Each session's processing is serialised through one queue, so the async Gemini compile blocks later seqs of that session only.

## 6. Bank mechanics (PS §10)

**Ledger:**
- Every A- account starts with its `balance` from config.
- available = opening + credits − approved debits − open holds.
- APPROVE on money-out debits the amount. HOLD **reserves** it, which lowers available. DECLINE changes nothing.
- Money in is always credited, even into a frozen account.
- An approved INTERNAL transfer credits the receiving A- account immediately. A held one credits it only on a later LEGIT verdict.

**Pipeline** (valid, new money events only; the first step that produces a response ends it, except that steps 5–7 always follow step 4):

1. **Money in:** credit; reply `APPROVE`, `["NONE"]`, no rules.
2. **Frozen** `account_id` → `DECLINE ["ACCOUNT_FROZEN"]`.
3. **Funds:** available < amount → `DECLINE ["INSUFFICIENT_FUNDS"]`.
4. **Rule engine** (§7).
5. **Hold capacity:** if the decision is HOLD and this hour's capacity is used up → `APPROVE`, reason_codes `["HOLD_CAPACITY_EXCEEDED"]`. `matched_rules` stays as it was.
   - The hour is the Dhaka clock hour of the event's `ts` (date + hour bucket).
   - Only final HOLDs use capacity, and capacity never comes back within that hour.
6. **Freeze:** if the final decision is DECLINE and any matched DECLINE rule has `freeze:true`, set `actions=[{"type":"FREEZE","account_id":account_id}]` and freeze the account for the rest of the night. Otherwise `actions=[]`.
7. **Apply and store:** apply the money effect, set `balance_after`, and store the response under its seq.

Steps 2 and 3 give `matched_rules:[]` and `actions:[]`, with no facts.

**ANALYST_VERDICT** (this is a non-money event, so the reply is ACK):
- If our stored decision for `ref_seq` was HOLD and that hold is still open:
  - FRAUD → release the reserve (available += amount).
  - LEGIT → capture it (available unchanged, the debit is final), and on INTERNAL credit the receiver.
- Any other case has no money effect: the event wasn't a HOLD, was already resolved, was never processed, was given up, is still in the future, or isn't a money event.
- FRAUD on a **TRANSFER**, whatever we decided about it, marks `counterparty.account_id` as confirmed fraud for every later transfer to that payee. A repeated verdict changes nothing.

## 7. Rule engine (RL §1)

- Ruleset: `{version, default:{decision,reason}, rules:[{id, priority, enabled, text}]}`.
  - The ruleset comes from SESSION_START `config.rules`, and each RULES_UPDATE completely replaces it.
- Compiled rule: `{id, when: condition, then:{decision, reason, freeze}, stop}`.
- Condition: `{fact, op, value}` | `{all:[...]}` | `{any:[...]}` | `{not: c}`.
  - Empty `all` is true and empty `any` is false.
  - Nesting goes at most 5 levels deep.
- **Order:** enabled rules only, by ascending `priority`, ties broken by `id` in code-point order.
  - A matched rule with `stop:true` ends evaluation.
  - A stop rule that doesn't match has no effect.

Operators:

| op | value | true when |
|---|---|---|
| eq, neq | same JSON type as the fact | Exact match, case-sensitive. A type mismatch makes the leaf false, **neq included**. |
| gt, gte, lt, lte | integer | The fact is a number (booleans are not numbers). |
| in, not_in | array | The fact equals one element / none of them. An element of a different type never equals the fact. An empty array makes `in` false and `not_in` true. |
| contains_any | string[] | NFC + lowercase on both sides, then a substring match. The fact must be a string. `""` matches any present string. An empty array is false. |
| is_missing | ignored | The fact is missing or null. |

**Missing rule:** for every operator except `is_missing`, a leaf is **false** if the fact is missing or null, or its type doesn't fit. A surrounding `not` then turns that false into true, and that is intended. An unknown keyword counts as missing.

**Decision from matches** (our reading, A1):
- No match → `default.decision`, `[default.reason]`.
- Otherwise the decision is the most severe matched one: DECLINE > HOLD > APPROVE.
- `reason_codes` are the reasons of the matched rules whose decision is that winning decision, in evaluation order, de-duplicated, with NONE dropped; `["NONE"]` if that leaves nothing.
- `matched_rules` are the matched ids in evaluation order.

## 8. Facts (RL §1.5, §2)

- **`event.<path>`:** any dotted path of the current event. Absent or null counts as missing, and `""` counts as present.
- **Built-in facts** (all except the last are money-out events only):

| fact | value |
|---|---|
| account.balance | Available balance of account_id just before this event. |
| txn.hour | Dhaka hour of `ts`, 0–23. |
| txn.geo_is_home | `geo === customer.home_geo`. Only events carrying geo (TRANSFER, MFS_CASHOUT); missing otherwise. |
| txn.amount_pct_of_monthly_avg | `floor(amount*100/max(1,avg_monthly_out))`. |
| counterparty.is_new | `first_seen === null`. TRANSFER only. |
| counterparty.first_seen_days | Dhaka calendar days from first_seen to the date of ts. Missing if null. TRANSFER only. |
| counterparty.confirmed_fraud | Whether an earlier FRAUD verdict was given on a transfer to this payee; false otherwise. TRANSFER only. |
| counterparty.mins_since_beneficiary_add | Floor of the minutes since this customer's latest BENEFICIARY_ADD with `beneficiary.account_id == counterparty.account_id`. Missing if there was none. TRANSFER only. |

- **Features `f.*`:** computed from **history**, which means every valid, non-duplicate event already processed in this night, in seq order, whatever its decision.
  - History includes non-money events and events from before a RULES_UPDATE.
  - Lost, invalid and given-up events aren't in it.
  - A past event counts only if it has the **same value at the key** as the current event. If the current event has no value at the key, the feature is **missing**; for example `f.card_30m` on a TRANSFER.
  - The window `[t−W, t]` is by `ts`, both ends included.
  - "mins since" is whole minutes, rounded down.
  - "Distinct" treats values of different types as different.
  - Features are computed only for events that reach step 4.

OUT4 = TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY. "cur" = the current event also counts if it qualifies.

| feature | events | key | filter | W (min) | cur | value | none |
|---|---|---|---|---|---|---|---|
| f.agents_90m | MFS_CASHOUT | account_id | | 90 | yes | distinct agent_id | 0 |
| f.bills_20m | BILL_PAY | account_id | | 20 | no | count | 0 |
| f.card_30m | CARD_TXN | card_id | | 30 | no | count | 0 |
| f.card_cnt_5m | CARD_TXN | card_id | | 5 | no | count | 0 |
| f.card_count_10m | CARD_TXN | card_id | | 10 | no | count | 0 |
| f.card_txn_15m | CARD_TXN | card_id | | 15 | no | count | 0 |
| f.card_max_120m | CARD_TXN | card_id | | 120 | yes | max amount | missing |
| f.card_max_30m | CARD_TXN | card_id | | 30 | no | max amount | missing |
| f.small_card_10m | CARD_TXN | card_id | amount ≤ 100 | 10 | no | count | 0 |
| f.cash_count_60m | MFS_CASHOUT | customer.id | | 60 | no | count | 0 |
| f.cash_max_45m | MFS_CASHOUT | account_id | | 45 | no | max amount | missing |
| f.cashouts_10m | MFS_CASHOUT | account_id | | 10 | no | count | 0 |
| f.cp_senders_30m | TRANSFER | counterparty.account_id | | 30 | yes | distinct account_id | 0 |
| f.senders_15m | TRANSFER | counterparty.account_id | | 15 | yes | distinct account_id | 0 |
| f.senders_to_cp_60m | TRANSFER | counterparty.account_id | | 60 | yes | distinct account_id | 0 |
| f.payers_60m | TRANSFER | counterparty.account_id | | 60 | no | distinct account_id | 0 |
| f.cust_amt_60m | TRANSFER, LOGIN | customer.id | has amount | 60 | no | sum amount | 0 |
| f.dev_big_60m | TRANSFER, MFS_CASHOUT | device_id | amount ≥ 10000 | 60 | no | count | 0 |
| f.dev_fail_30m | LOGIN | device_id | success == false | 30 | no | count | 0 |
| f.dev_people_60m | LOGIN, TRANSFER | device_id | | 60 | no | distinct customer.id | 0 |
| f.devices_60m | LOGIN | customer.id | | 60 | no | distinct device_id | 0 |
| f.failed_25m | LOGIN | customer.id | success == false | 25 | no | count | 0 |
| f.failed_logins_{20,30,45,60}m | LOGIN | customer.id | success == false | N | no | count | 0 |
| f.out_cnt_60m | OUT4 | account_id | | 60 | no | count | 0 |
| f.out_count_{10,15,20,25,30}m | OUT4 | account_id | | N | no | count | 0 |
| f.out_sum_{15,30,60,90}m | OUT4 | account_id | has amount | N | no | sum amount | 0 |
| f.out_sum_30m_inc | OUT4 | account_id | has amount | 30 | yes | sum amount | 0 |
| f.out_new_sum_90m | TRANSFER | account_id | counterparty.first_seen missing/null | 90 | no | sum amount | 0 |
| f.tr_max_60m | TRANSFER | account_id | | 60 | no | max amount | missing |
| f.last_memo | TRANSFER | account_id | latest earlier | ∞ | no | its memo | missing (also if that event has no memo) |
| f.last_out_memo | TRANSFER, MFS_CASHOUT | account_id | latest earlier | ∞ | no | its memo | missing |
| f.last_reset_method | PASSWORD_RESET | customer.id | latest earlier | ∞ | no | its method | missing |
| f.new_device | DEVICE_CHANGE | customer.id | latest earlier | ∞ | no | its new_device_id | missing |
| f.mins_since_device_change | DEVICE_CHANGE | customer.id | latest | ∞ | no | floor minutes | missing |
| f.mins_since_fail | LOGIN | customer.id | success == false, latest | ∞ | no | floor minutes | missing |
| f.mins_since_login | LOGIN | customer.id | success == true, latest | ∞ | no | floor minutes | missing |
| f.mins_since_out | OUT4 | account_id | latest | ∞ | no | floor minutes | missing |
| f.mins_since_reset | PASSWORD_RESET | customer.id | latest | ∞ | no | floor minutes | missing |
| f.mins_since_sim_swap | SIM_SWAP | customer.id | latest | ∞ | no | floor minutes | missing |

Any other window (for example `f.out_count_40m`) is **not defined**, so it counts as missing.

## 9. Compiling the English (RL §1.7, §1.8): the AI part

- The desk's conventions:
  - It never says code names.
  - Numbers are in digits, exactly as in the rule.
  - Open-text values are in double quotes and exact.
  - Boundaries: "X or more" / "at least X" = gte; "X or less" / "no more than X" = lte; "more than X" = gt; "less than X" = lt.
  - "is not equal to" = neq. "it is not the case that …" = not. "is missing or null" = is_missing.
  - "is one of" / "is none of" = in / not_in. "contains any of these, ignoring case" = contains_any.
  - Grouping is "both … and", "either … or", "all of these", "any one of these", or "three things: …".
  - The type is named when it differs from the fact's type: "the number 1", "the string "7000"".
- Outcome words:
  - Decisions: approve / hold (for the analysts) / decline.
  - Reasons: "as an account takeover | mule activity | social engineering scam | card testing | dormant reactivation"; "with no fraud reason" = NONE.
  - "and freeze the account" = freeze true.
  - "don't check any further rules" = stop true; "keep checking the rest" = stop false (always said).
- A rule may deliberately mention something the table doesn't define. Compile it to a non-table keyword so it reads missing; never compute it.
- Enforce the text exactly, even when the reason or memo suggests otherwise. Never add checks of our own.
- Compiling counts toward the 8 s limit. **Plan:** Gemini, one call per rule, run in parallel, temperature 0, JSON output.
  - Validate the result against the AST schema and the keyword list; unknown keywords are allowed.
  - Retry once. Cache by text hash.
  - On failure → 422.
- Night 0 golden output (R-2):
  - `R-ATO-02`: `all[ f.mins_since_sim_swap lte 60, counterparty.is_new eq true, any[ event.amount gte 50000, f.out_count_10m gte 1 ] ]` → DECLINE ACCOUNT_TAKEOVER freeze, stop.
  - `R-ATO-03`: `all[ f.failed_logins_45m gte 2, f.mins_since_sim_swap lte 60 ]` → HOLD ACCOUNT_TAKEOVER, continue.

## 10. Ambiguities and our readings (change in a PR if the team disagrees)

- **A1:** Several rules match. Decision = the most severe matched (DECLINE > HOLD > APPROVE). reason_codes = the reasons of the matched rules whose decision is the winning decision, in order, de-duplicated, without NONE (confirmed by the organisers on 10 Dec; matched_rules still lists every matched rule).
- **A2:** Gap timer. It starts when we first find ourselves waiting on a missing seq while a later one is buffered. It restarts for the next missing seq after a give-up.
- **A3:** Duplicate detection ignores `received_at`.
- **A4:** `facts` key order follows the first read of each fact in evaluation order (that matches Night 0). Order isn't graded anyway, since every value is checked separately.
- **A5:** HOLD under `default` (no rule matched, default decision HOLD) also goes through step 5 capacity.
- **A6:** Money-in responses carry `balance_after` and `explanation`, with no `facts`.

## 11. Scoring (100)

- Facts & features 18, Rule engine 14, Concurrency 12, Out-of-order 12, Consequences (Taka) 12, Ledger 10, Idempotency 9, Validation 7, Isolation 6.
- Tie-breaks: total Taka saved, then the video.
- Grading is against our own night: after a mistake, later answers are compared with what a correct service would say given our earlier answers.

## 12. Deadlines

- Submit by **22:00 BST, 10 Dec**: base URL, GitHub repo (public or shared with the organizers) and the explanation video.
- The evaluation window runs 10 Dec 22:00 → **12 Dec 22:00**. Keep the service live, with no redeploys and no commits.
