// Evaluator semantics (RL §1.3-1.4) and facts/features (RL §1.5-1.6, §2).
// Expected values come from the spec text, not from the implementation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, _test as ev } from '../src/rules/evaluate.js';
import { computeFact, readKeywords } from '../src/rules/facts.js';
import { createLedger } from '../src/ledger.js';

const cust = { id: 'C-1', segment: 'SALARIED', age_band: '26-35', account_age_days: 100, last_active_days: 1, avg_monthly_out: 30000, home_geo: 'Rajshahi' };
const T = (hhmm, day = '10') => `2026-12-${day}T${hhmm}:00+06:00`;

function session(history = [], accounts = [{ account_id: 'A-1', customer_id: 'C-1', balance: 50000 }]) {
  return {
    history: history.map((event, i) => ({ seq: i + 2, event })),
    confirmedFraud: new Set(),
    ledger: createLedger(accounts, 5),
  };
}
const transfer = (ts, extra = {}) => ({
  type: 'TRANSFER', ts, customer: cust, account_id: 'A-1', amount: 1000, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka',
  counterparty: { account_id: 'X-9', bank: 'B', name: 'N', first_seen: null }, ...extra,
});
const leaf = (fact, op, value) => ({ fact, op, value });
const check = (cond, event, s = session()) => ev.evalCond(cond, event, s);

// ---------------------------------------------------------------------------
// Operators and missing semantics (RL §1.4)
// ---------------------------------------------------------------------------
test('eq is exact and case-sensitive; type mismatch is false', () => {
  const e = transfer(T('23:00'), { memo: 'Cash' });
  assert.equal(check(leaf('event.memo', 'eq', 'Cash'), e), true);
  assert.equal(check(leaf('event.memo', 'eq', 'cash'), e), false);
  assert.equal(check(leaf('event.amount', 'eq', '1000'), e), false);
  assert.equal(check(leaf('counterparty.is_new', 'eq', 1), e), false, 'booleans are not numbers');
  assert.equal(check(leaf('counterparty.is_new', 'eq', true), e), true);
});

test('neq and not_in are false on missing or mismatched type; not flips it', () => {
  const e = transfer(T('23:00')); // no memo
  assert.equal(check(leaf('event.memo', 'neq', 'x'), e), false);
  assert.equal(check({ not: leaf('event.memo', 'neq', 'x') }, e), true);
  assert.equal(check(leaf('event.amount', 'neq', '5'), e), false, 'type mismatch');
  assert.equal(check(leaf('event.memo', 'not_in', ['x']), e), false);
  assert.equal(check(leaf('event.rail', 'not_in', []), e), true, 'empty not_in is true');
  assert.equal(check(leaf('event.rail', 'in', []), e), false, 'empty in is false');
  assert.equal(check(leaf('event.amount', 'in', ['1000', 1000]), e), true);
  assert.equal(check(leaf('event.amount', 'in', ['1000']), e), false, 'different-type element never equal');
});

test('numeric ops need a number fact (booleans and strings fail)', () => {
  const e = transfer(T('23:00'));
  assert.equal(check(leaf('event.amount', 'gte', 1000), e), true);
  assert.equal(check(leaf('event.amount', 'gt', 1000), e), false);
  assert.equal(check(leaf('event.amount', 'lt', 1001), e), true);
  assert.equal(check(leaf('counterparty.is_new', 'gte', 0), e), false);
  assert.equal(check(leaf('event.rail', 'gte', 0), e), false);
  assert.equal(check(leaf('event.memo', 'lte', 5), e), false, 'missing');
});

test('contains_any: NFC + lower-case, non-string false, empty false, "" matches present', () => {
  const decomposed = 'Café GIFT'; // e + combining acute
  const e = transfer(T('23:00'), { memo: decomposed });
  assert.equal(check(leaf('event.memo', 'contains_any', ['café']), e), true, 'NFC on both sides');
  assert.equal(check(leaf('event.memo', 'contains_any', ['gift']), e), true);
  assert.equal(check(leaf('event.memo', 'contains_any', []), e), false);
  assert.equal(check(leaf('event.memo', 'contains_any', ['']), e), true);
  assert.equal(check(leaf('event.amount', 'contains_any', ['1']), e), false);
  assert.equal(check(leaf('event.memo', 'contains_any', ['']), transfer(T('23:00'))), false, 'missing memo');
});

test('is_missing: absent and null are missing, "" is present; unknown keyword is missing', () => {
  assert.equal(check(leaf('event.memo', 'is_missing'), transfer(T('23:00'))), true);
  assert.equal(check(leaf('event.memo', 'is_missing'), transfer(T('23:00'), { memo: null })), true);
  assert.equal(check(leaf('event.memo', 'is_missing'), transfer(T('23:00'), { memo: '' })), false);
  assert.equal(check(leaf('event.memo', 'eq', ''), transfer(T('23:00'), { memo: '' })), true);
  assert.equal(check(leaf('risk.score', 'is_missing'), transfer(T('23:00'))), true);
  assert.equal(check(leaf('risk.score', 'gte', 0), transfer(T('23:00'))), false);
  assert.equal(check(leaf('f.out_count_40m', 'is_missing'), transfer(T('23:00'))), true, 'undefined window');
});

test('empty all is true, empty any is false', () => {
  const e = transfer(T('23:00'));
  assert.equal(check({ all: [] }, e), true);
  assert.equal(check({ any: [] }, e), false);
  assert.equal(check({ not: { any: [] } }, e), true);
});

// ---------------------------------------------------------------------------
// Rule ordering, stop, combining (RL §1.2)
// ---------------------------------------------------------------------------
const rule = (id, priority, decision, reason, extra = {}) => ({
  id, priority, enabled: true, when: { all: [] }, then: { decision, reason, freeze: false }, stop: false, ...extra,
});
const DEF = { decision: 'APPROVE', reason: 'NONE' };

test('priority ascending, ties by id codepoint; disabled rules skipped', () => {
  const rules = [rule('R-b', 5, 'HOLD', 'MULE_ACTIVITY'), rule('R-a', 5, 'HOLD', 'CARD_TESTING'), rule('R-0', 1, 'APPROVE', 'NONE'), rule('R-x', 0, 'DECLINE', 'ACCOUNT_TAKEOVER', { enabled: false })];
  const r = evaluate(rules, DEF, transfer(T('23:00')), session());
  assert.deepEqual(r.matched_rules, ['R-0', 'R-a', 'R-b']);
  assert.equal(r.decision, 'HOLD');
  assert.deepEqual(r.reason_codes, ['CARD_TESTING', 'MULE_ACTIVITY']);
});

test('reason_codes come only from matched rules with the winning decision', () => {
  const rules = [rule('R-1', 1, 'HOLD', 'SOCIAL_ENGINEERING_SCAM'), rule('R-2', 2, 'DECLINE', 'ACCOUNT_TAKEOVER'), rule('R-3', 3, 'HOLD', 'MULE_ACTIVITY'), rule('R-4', 4, 'DECLINE', 'CARD_TESTING'), rule('R-5', 5, 'DECLINE', 'ACCOUNT_TAKEOVER')];
  const r = evaluate(rules, DEF, transfer(T('23:00')), session());
  assert.equal(r.decision, 'DECLINE');
  assert.deepEqual(r.matched_rules, ['R-1', 'R-2', 'R-3', 'R-4', 'R-5']);
  assert.deepEqual(r.reason_codes, ['ACCOUNT_TAKEOVER', 'CARD_TESTING']);
});

test('a matching stop rule ends evaluation; a non-matching one does not', () => {
  const never = { fact: 'event.amount', op: 'gt', value: 10 ** 9 };
  const rules = [
    rule('R-1', 1, 'HOLD', 'NONE', { stop: true, when: never }),
    rule('R-2', 2, 'DECLINE', 'ACCOUNT_TAKEOVER', { stop: true, then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true } }),
    rule('R-3', 3, 'HOLD', 'MULE_ACTIVITY'),
  ];
  const r = evaluate(rules, DEF, transfer(T('23:00')), session());
  assert.deepEqual(r.matched_rules, ['R-2']);
  assert.equal(r.decision, 'DECLINE');
  assert.equal(r.freeze, true);
});

test('no match -> default; NONE reasons are dropped when something else matched', () => {
  const r0 = evaluate([], { decision: 'HOLD', reason: 'NONE' }, transfer(T('23:00')), session());
  assert.equal(r0.decision, 'HOLD');
  assert.deepEqual(r0.reason_codes, ['NONE']);
  assert.deepEqual(r0.matched_rules, []);
  const r = evaluate([rule('A', 1, 'APPROVE', 'NONE'), rule('B', 2, 'HOLD', 'CARD_TESTING')], DEF, transfer(T('23:00')), session());
  assert.deepEqual(r.reason_codes, ['CARD_TESTING']);
  const r2 = evaluate([rule('A', 1, 'APPROVE', 'NONE')], DEF, transfer(T('23:00')), session());
  assert.deepEqual(r2.reason_codes, ['NONE']);
});

test('facts: every non-event keyword read by an enabled rule, first-read order, null when missing', () => {
  const rules = [
    { ...rule('R-2', 2, 'HOLD', 'NONE'), when: { all: [leaf('f.failed_logins_45m', 'gte', 2), leaf('f.mins_since_sim_swap', 'lte', 60)] } },
    { ...rule('R-1', 1, 'HOLD', 'NONE'), when: { all: [leaf('f.mins_since_sim_swap', 'lte', 60), leaf('event.amount', 'gt', 1), leaf('risk.score', 'gt', 1)] } },
    { ...rule('R-0', 0, 'HOLD', 'NONE'), enabled: false, when: leaf('f.card_30m', 'gte', 1) },
  ];
  assert.deepEqual(readKeywords(rules.slice().sort((a, b) => a.priority - b.priority)), ['f.mins_since_sim_swap', 'f.failed_logins_45m']);
  const r = evaluate(rules, DEF, transfer(T('23:00')), session());
  assert.deepEqual(r.facts, { 'f.mins_since_sim_swap': null, 'f.failed_logins_45m': 0 });
});

// ---------------------------------------------------------------------------
// Built-in facts
// ---------------------------------------------------------------------------
test('built-ins: hour, geo_is_home, pct (floor, max(1,avg)), is_new, first_seen_days, balance', () => {
  const s = session();
  const e = transfer(T('01:59', '11'), { amount: 45001, geo: 'Rajshahi', counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: '2026-12-09' } });
  assert.equal(computeFact('txn.hour', e, s), 1);
  assert.equal(computeFact('txn.geo_is_home', e, s), true);
  assert.equal(computeFact('txn.amount_pct_of_monthly_avg', e, s), 150); // floor(45001*100/30000)
  assert.equal(computeFact('counterparty.is_new', e, s), false);
  assert.equal(computeFact('counterparty.first_seen_days', e, s), 2);
  assert.equal(computeFact('account.balance', e, s), 50000);
  const zeroAvg = transfer(T('23:00'), { customer: { ...cust, avg_monthly_out: 0 }, amount: 7 });
  assert.equal(computeFact('txn.amount_pct_of_monthly_avg', zeroAvg, s), 700);
  const card = { type: 'CARD_TXN', ts: T('23:00'), customer: cust, account_id: 'A-1', amount: 5, card_id: 'K-1', merchant: { id: 'M', category: 'G', country: 'BD' }, entry_mode: 'POS' };
  assert.equal(computeFact('txn.geo_is_home', card, s), undefined, 'no geo on a card payment');
  assert.equal(computeFact('counterparty.is_new', card, s), undefined, 'TRANSFER only');
  assert.equal(computeFact('counterparty.first_seen_days', transfer(T('23:00')), s), undefined, 'first_seen null');
});

test('confirmed_fraud and mins_since_beneficiary_add', () => {
  const s = session([
    { type: 'BENEFICIARY_ADD', ts: T('22:00'), customer: cust, beneficiary: { account_id: 'X-9', bank: 'B', name: 'N' } },
    { type: 'BENEFICIARY_ADD', ts: T('22:41'), customer: cust, beneficiary: { account_id: 'X-9', bank: 'B', name: 'N' } },
    { type: 'BENEFICIARY_ADD', ts: T('22:50'), customer: { ...cust, id: 'C-2' }, beneficiary: { account_id: 'X-9', bank: 'B', name: 'N' } },
  ]);
  const e = transfer('2026-12-10T23:00:59+06:00');
  assert.equal(computeFact('counterparty.mins_since_beneficiary_add', e, s), 19, 'latest add by THIS customer, floored');
  assert.equal(computeFact('counterparty.confirmed_fraud', e, s), false);
  s.confirmedFraud.add('X-9');
  assert.equal(computeFact('counterparty.confirmed_fraud', e, s), true);
  assert.equal(computeFact('counterparty.mins_since_beneficiary_add', transfer(T('23:00'), { counterparty: { account_id: 'X-2', bank: 'B', name: 'N', first_seen: null } }), s), undefined);
});

// ---------------------------------------------------------------------------
// Features
// ---------------------------------------------------------------------------
test('windows include both ends; the current event does not count unless the feature says so', () => {
  const s = session([
    transfer(T('22:49')), // 11 min before: outside 10m
    transfer(T('22:50')), // exactly 10 min before: inside
    transfer(T('22:55')),
  ]);
  const e = transfer(T('23:00'));
  assert.equal(computeFact('f.out_count_10m', e, s), 2);
  assert.equal(computeFact('f.out_sum_15m', e, s), 3000);
  assert.equal(computeFact('f.out_sum_30m_inc', e, s), 4000, 'current counts');
  assert.equal(computeFact('f.out_sum_30m', e, s), 3000);
  assert.equal(computeFact('f.tr_max_60m', e, s), 1000);
  assert.equal(computeFact('f.mins_since_out', e, s), 5);
});

test('distinct counts include the current event where stated; key from the current event', () => {
  const to = (acct, ts) => transfer(ts, { account_id: acct, customer: { ...cust, id: `C-${acct}` }, counterparty: { account_id: 'X-M', bank: 'B', name: 'N', first_seen: null } });
  const s = session([to('A-2', T('22:50')), to('A-3', T('22:55')), to('A-2', T('22:58'))]);
  const e = to('A-4', T('23:00'));
  assert.equal(computeFact('f.senders_15m', e, s), 3, 'A-2, A-3 + current A-4');
  assert.equal(computeFact('f.payers_60m', e, s), 2, 'current not counted');
  assert.equal(computeFact('f.senders_to_cp_60m', e, s), 3);
  assert.equal(computeFact('f.cp_senders_30m', to('A-2', T('23:00')), s), 2, 'current A-2 already counted');
});

test('a feature whose key the current event lacks is missing (not 0)', () => {
  const s = session();
  assert.equal(computeFact('f.card_30m', transfer(T('23:00')), s), undefined);
  assert.equal(computeFact('f.agents_90m', transfer(T('23:00')), s), 0, 'keyed by account_id: present');
});

test('failed logins count only failures of the same customer; mins_since floors', () => {
  const login = (ts, success, id = 'C-1', device = 'D-1') => ({ type: 'LOGIN', ts, customer: { ...cust, id }, device_id: device, geo: 'Dhaka', success });
  const s = session([
    login(T('22:14'), false), // 46 min before: outside 45
    login(T('22:15'), false), // exactly 45: inside
    login(T('22:40'), true),
    login(T('22:50'), false, 'C-2'),
    login(T('22:52'), false, 'C-1', 'D-7'),
    { type: 'SIM_SWAP', ts: '2026-12-10T22:45:30+06:00', customer: cust },
  ]);
  const e = transfer(T('23:00'));
  assert.equal(computeFact('f.failed_logins_45m', e, s), 2);
  assert.equal(computeFact('f.failed_logins_60m', e, s), 3);
  assert.equal(computeFact('f.mins_since_fail', e, s), 8);
  assert.equal(computeFact('f.mins_since_login', e, s), 20);
  assert.equal(computeFact('f.mins_since_sim_swap', e, s), 14, '14.5 min floors to 14');
  assert.equal(computeFact('f.devices_60m', e, s), 2, 'D-1 and D-7 for C-1');
  assert.equal(computeFact('f.dev_fail_30m', e, s), 1, 'keyed by device: C-2 failed on D-1 at 22:50');
  assert.equal(computeFact('f.dev_people_60m', e, s), 2, 'C-1 and C-2 both used D-1');
});

test('latest-earlier features use the latest event even when its field is absent', () => {
  const s = session([transfer(T('22:00'), { memo: 'rent' }), transfer(T('22:30'))]);
  assert.equal(computeFact('f.last_memo', transfer(T('23:00')), s), undefined);
  const s2 = session([transfer(T('22:00'), { memo: 'rent' }), { type: 'MFS_CASHOUT', ts: T('22:30'), customer: cust, account_id: 'A-1', amount: 5, agent_id: 'G', geo: 'Dhaka', memo: 'cash' }]);
  assert.equal(computeFact('f.last_memo', transfer(T('23:00')), s2), 'rent');
  assert.equal(computeFact('f.last_out_memo', transfer(T('23:00')), s2), 'cash');
});

test('small card / big device / new-payee sum filters', () => {
  const card = (ts, amount, id = 'K-1') => ({ type: 'CARD_TXN', ts, customer: cust, account_id: 'A-1', amount, card_id: id, merchant: { id: 'M', category: 'G', country: 'BD' }, entry_mode: 'ONLINE' });
  const s = session([
    card(T('22:52'), 100), card(T('22:53'), 101), card(T('22:54'), 50, 'K-2'),
    transfer(T('22:30'), { amount: 10000 }), transfer(T('22:31'), { amount: 9999 }),
    transfer(T('22:40'), { amount: 700, counterparty: { account_id: 'X-1', bank: 'B', name: 'N', first_seen: '2026-01-01' } }),
  ]);
  assert.equal(computeFact('f.small_card_10m', card(T('23:00'), 1), s), 1);
  assert.equal(computeFact('f.card_max_120m', card(T('23:00'), 500), s), 500, 'current counts');
  assert.equal(computeFact('f.card_max_30m', card(T('23:00'), 500), s), 101);
  assert.equal(computeFact('f.dev_big_60m', transfer(T('23:00')), s), 1);
  assert.equal(computeFact('f.out_new_sum_90m', transfer(T('23:00')), s), 19999);
});
