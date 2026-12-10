import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluate, leaf, explain } from '../src/rules/evaluate.js';
import { computeFact } from '../src/rules/facts.js';

const night = JSON.parse(readFileSync(new URL('../fixtures/night0.json', import.meta.url), 'utf8'));
const bySeq = new Map(night.deliveries.map((d) => [d.event.seq, d]));

// Golden compiled R-2 from Rule Language §1.7
const R2 = [
  { id: 'R-ATO-02', priority: 10, enabled: true,
    when: { all: [
      { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
      { fact: 'counterparty.is_new', op: 'eq', value: true },
      { any: [{ fact: 'event.amount', op: 'gte', value: 50000 }, { fact: 'f.out_count_10m', op: 'gte', value: 1 }] },
    ] },
    then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true }, stop: true },
  { id: 'R-ATO-03', priority: 20, enabled: true,
    when: { all: [
      { fact: 'f.failed_logins_45m', op: 'gte', value: 2 },
      { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
    ] },
    then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false }, stop: false },
];

test('Night 0 seq 6 matches the expected rule outcome and facts', () => {
  const history = [2, 3, 4, 5].map((s) => ({ seq: s, event: bySeq.get(s).event }));
  const ev = bySeq.get(6).event;
  const exp = bySeq.get(6).body;
  const r = evaluate(R2, { decision: 'APPROVE', reason: 'NONE' }, ev, { history, balanceBefore: 80000, confirmedFraud: new Set() });
  assert.equal(r.decision, exp.decision);
  assert.deepEqual(r.reason_codes, exp.reason_codes);
  assert.deepEqual(r.matched_rules, exp.matched_rules);
  assert.equal(r.freeze, false);
  assert.deepEqual(r.facts, exp.facts);
  assert.deepEqual(Object.keys(r.facts), Object.keys(exp.facts));
  assert.equal(explain(r.decision, r.reason_codes, r.matched_rules, r.facts), exp.explanation);
});

test('leaf: strict types and missing semantics', () => {
  assert.equal(leaf('eq', true, 1), false);
  assert.equal(leaf('neq', true, 1), false);
  assert.equal(leaf('neq', undefined, 5), false);
  assert.equal(leaf('is_missing', null), true);
  assert.equal(leaf('gte', true, 0), false);
  assert.equal(leaf('in', 5, ['5', 5]), true);
  assert.equal(leaf('in', 5, []), false);
  assert.equal(leaf('not_in', 5, []), true);
  assert.equal(leaf('not_in', '5', [5]), true);
  assert.equal(leaf('contains_any', 'Invest BONUS', ['bonus']), true);
  assert.equal(leaf('contains_any', 'x', ['']), true);
  assert.equal(leaf('contains_any', 'x', []), false);
  assert.equal(leaf('contains_any', 5, ['5']), false);
});

test('features: key missing on current event => missing; windows inclusive', () => {
  const mk = (seq, type, ts, extra) => ({ seq, event: { session_id: 'S', seq, type, ts, customer: { id: 'C-1' }, ...extra } });
  const h = [
    mk(2, 'CARD_TXN', '2026-12-10T22:00:00+06:00', { account_id: 'A-1', card_id: 'K1', amount: 50 }),
    mk(3, 'CARD_TXN', '2026-12-10T22:05:00+06:00', { account_id: 'A-1', card_id: 'K1', amount: 500 }),
  ];
  const cur = { type: 'CARD_TXN', ts: '2026-12-10T22:10:00+06:00', customer: { id: 'C-1' }, account_id: 'A-1', card_id: 'K1', amount: 70 };
  const ctx = { history: h };
  assert.equal(computeFact('f.card_count_10m', cur, ctx), 2); // 22:00 is exactly t-10m: included
  assert.equal(computeFact('f.card_cnt_5m', cur, ctx), 1);
  assert.equal(computeFact('f.small_card_10m', cur, ctx), 1);
  assert.equal(computeFact('f.card_max_120m', cur, ctx), 500);
  assert.equal(computeFact('f.out_sum_30m_inc', cur, ctx), 620);
  assert.equal(computeFact('f.out_sum_30m', cur, ctx), 550);
  assert.equal(computeFact('f.mins_since_out', cur, ctx), 5);
  const tr = { type: 'TRANSFER', ts: '2026-12-10T22:10:00+06:00', customer: { id: 'C-1', home_geo: 'Dhaka', avg_monthly_out: 0 }, account_id: 'A-1', amount: 10, geo: 'Dhaka', counterparty: { account_id: 'X', first_seen: '2026-12-08' } };
  assert.equal(computeFact('f.card_30m', tr, ctx), undefined);
  assert.equal(computeFact('txn.hour', tr, ctx), 22);
  assert.equal(computeFact('txn.geo_is_home', tr, ctx), true);
  assert.equal(computeFact('txn.amount_pct_of_monthly_avg', tr, ctx), 1000);
  assert.equal(computeFact('counterparty.first_seen_days', tr, ctx), 2);
  assert.equal(computeFact('counterparty.is_new', tr, ctx), false);
  assert.equal(computeFact('counterparty.confirmed_fraud', tr, { history: [], confirmedFraud: new Set(['X']) }), true);
  assert.equal(computeFact('f.undefined_thing', tr, ctx), undefined);
});
