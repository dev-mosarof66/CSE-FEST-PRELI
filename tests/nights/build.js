#!/usr/bin/env node
// Builds the hand-made nights in this folder (same format as fixtures/night0.json).
// Every expected value below is derived by hand from the Problem Statement §8-§10.
//   node tests/nights/build.js   then   node tests/replay.js tests/nights/*.json

import fs from 'node:fs';

const out = new URL('./', import.meta.url);
const T = (hhmm) => `2026-12-10T${hhmm}:00+06:00`;
const C = (id) => ({ id, segment: 'SALARIED', age_band: '26-35', avg_monthly_out: 30000, home_geo: 'Rajshahi', account_age_days: 900, last_active_days: 1 });
const ACK = { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] };

function night(id, sid, deliveries) {
  return { night: id, path: 'main', deliveries: deliveries.map((d) => ({ status: 200, wave: 'seq', ...d, event: d.event && d.raw === undefined ? { session_id: sid, ...d.event } : d.event })) };
}
const start = (seq, ts, accounts, rules, cap = 5) => ({
  seq, type: 'SESSION_START', ts, received_at: ts,
  config: { night_start: T('22:00'), night_end: '2026-12-11T04:00:00+06:00', hold_capacity_per_hour: cap, gap_timeout_ms: 1500, accounts, rules },
});
const ruleset = (version, rules) => ({ version, default: { decision: 'APPROVE', reason: 'NONE' }, rules });
const ev = (seq, type, hhmm, cust, fields) => ({ seq, type, ts: T(hhmm), received_at: T(hhmm), customer: C(cust), ...fields });
const transfer = (seq, hhmm, cust, acct, amount, cp, extra = {}) => ev(seq, 'TRANSFER', hhmm, cust, {
  account_id: acct, amount, rail: cp.startsWith('A-') ? 'INTERNAL' : 'NPSB', device_id: `D-${cust}`, geo: 'Dhaka',
  counterparty: { account_id: cp, bank: 'Bank', name: 'Payee', first_seen: null }, ...extra,
});
const money = (decision, reason_codes, matched_rules, balance_after, facts, actions = []) => {
  const b = { decision, reason_codes, matched_rules, actions, balance_after };
  if (facts) b.facts = facts;
  return b;
};

// ---------------------------------------------------------------------------
// N-LEDGER: credits, holds, capacity, verdicts, freeze, INTERNAL, frozen + funds steps
// ---------------------------------------------------------------------------
{
  const R = ruleset('L-1', [
    { id: 'R-FRZ', priority: 5, enabled: true, text: "If the bank's analysts have confirmed this payee as a fraudster, decline it as mule activity, freeze the account, and don't check any further rules." },
    { id: 'R-BIG', priority: 10, enabled: true, text: 'If the amount is at least 9000 Taka, hold it for the analysts as an account takeover, and keep checking the rest.' },
  ]);
  const accounts = [{ account_id: 'A-1', customer_id: 'C-1', balance: 20000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 5000 }];
  const f = (v) => ({ 'counterparty.confirmed_fraud': v });
  const d = [
    { event: start(1, T('22:00'), accounts, R, 1), body: ACK },
    { event: ev(2, 'SALARY_CREDIT', '22:05', 'C-1', { account_id: 'A-1', amount: 2000, source: 'ACME' }), body: money('APPROVE', ['NONE'], [], 22000) },
    // HOLD reserves 9000; uses hour-22 capacity (1/1).
    { event: transfer(3, '22:10', 'C-1', 'A-1', 9000, 'X-1'), body: money('HOLD', ['ACCOUNT_TAKEOVER'], ['R-BIG'], 13000, f(false)) },
    // Rules say HOLD but hour 22 is full -> APPROVE, matched_rules unchanged, debit.
    { event: transfer(4, '22:20', 'C-1', 'A-1', 9500, 'X-2'), body: money('APPROVE', ['HOLD_CAPACITY_EXCEEDED'], ['R-BIG'], 3500, f(false)) },
    // FRAUD on the open hold: release 9000; payee X-1 becomes confirmed fraud.
    { event: { seq: 5, type: 'ANALYST_VERDICT', ts: T('22:25'), received_at: T('22:25'), ref_seq: 3, verdict: 'FRAUD' }, body: ACK },
    { event: transfer(6, '22:30', 'C-1', 'A-1', 100, 'X-1'), body: money('DECLINE', ['MULE_ACTIVITY'], ['R-FRZ'], 12500, f(true), [{ type: 'FREEZE', account_id: 'A-1' }]) },
    { event: ev(7, 'BILL_PAY', '22:35', 'C-1', { account_id: 'A-1', amount: 50, biller_category: 'ELECTRICITY' }), body: money('DECLINE', ['ACCOUNT_FROZEN'], [], 12500) },
    // Money in is credited even into a frozen account.
    { event: ev(8, 'REMITTANCE_IN', '22:40', 'C-1', { account_id: 'A-1', amount: 1000, source_country: 'AE' }), body: money('APPROVE', ['NONE'], [], 13500) },
    // Approved INTERNAL: debit A-2, credit A-1 immediately (A-1 -> 14500).
    { event: transfer(9, '22:45', 'C-2', 'A-2', 1000, 'A-1'), body: money('APPROVE', ['NONE'], [], 4000, f(false)) },
    { event: ev(10, 'MFS_CASHOUT', '22:50', 'C-2', { account_id: 'A-2', amount: 4500, agent_id: 'AG-1', geo: 'Dhaka' }), body: money('DECLINE', ['INSUFFICIENT_FUNDS'], [], 4000) },
    { event: ev(11, 'SALARY_CREDIT', '23:00', 'C-2', { account_id: 'A-2', amount: 10000, source: 'ACME' }), body: money('APPROVE', ['NONE'], [], 14000) },
    // Held INTERNAL in a fresh hour (23): reserve on A-2, nothing credited to A-1 yet.
    { event: transfer(12, '23:05', 'C-2', 'A-2', 9000, 'A-1'), body: money('HOLD', ['ACCOUNT_TAKEOVER'], ['R-BIG'], 5000, f(false)) },
    // LEGIT: capture (A-2 stays 5000) and credit the receiver (A-1 -> 23500).
    { event: { seq: 13, type: 'ANALYST_VERDICT', ts: T('23:10'), received_at: T('23:10'), ref_seq: 12, verdict: 'LEGIT' }, body: ACK },
    // Already resolved: no money effect, but FRAUD on a TRANSFER still marks its payee (A-1).
    { event: { seq: 14, type: 'ANALYST_VERDICT', ts: T('23:12'), received_at: T('23:12'), ref_seq: 12, verdict: 'FRAUD' }, body: ACK },
    { event: transfer(15, '23:15', 'C-2', 'A-2', 10, 'A-1'), body: money('DECLINE', ['MULE_ACTIVITY'], ['R-FRZ'], 5000, f(true), [{ type: 'FREEZE', account_id: 'A-2' }]) },
    // Proves the LEGIT credit: A-1 frozen, balance 23500.
    { event: ev(16, 'BILL_PAY', '23:20', 'C-1', { account_id: 'A-1', amount: 1, biller_category: 'GAS' }), body: money('DECLINE', ['ACCOUNT_FROZEN'], [], 23500) },
    { event: { seq: 17, type: 'ANALYST_VERDICT', ts: T('23:25'), received_at: T('23:25'), ref_seq: 99, verdict: 'FRAUD' }, body: ACK },
    { event: { seq: 18, type: 'ANALYST_VERDICT', ts: T('23:26'), received_at: T('23:26'), ref_seq: 2, verdict: 'LEGIT' }, body: ACK },
    { event: { seq: 19, type: 'SESSION_END', ts: T('23:30'), received_at: T('23:30') }, body: ACK },
  ];
  fs.writeFileSync(new URL('ledger.json', out), JSON.stringify(night('N-LEDGER', 'S-LEDGER', d), null, 1));
}

// ---------------------------------------------------------------------------
// N-ORDER: validation 400s (no state, seq not consumed), duplicates, mismatch,
// out-of-order wave, gap give-up + STALE_SEQ, duplicate while buffered, isolation
// ---------------------------------------------------------------------------
{
  const R = ruleset('O-1', [
    { id: 'R-H', priority: 1, enabled: true, text: 'If the amount is at least 5000 Taka, hold it for the analysts with no fraud reason, and keep checking the rest.' },
  ]);
  const t2 = transfer(2, '22:05', 'C-1', 'A-1', 1000, 'X-1');
  const bad = (patch) => ({ ...t2, ...patch });
  const E = (code, status = 400) => ({ status, body: { error: code } });
  const d = [
    { event: start(1, T('22:00'), [{ account_id: 'A-1', customer_id: 'C-1', balance: 10000 }], R), body: ACK },
    { raw: '{"session_id": "S-ORDER", "seq": 2,', ...E('MALFORMED_JSON') },
    { raw: '[1,2,3]', ...E('MALFORMED_JSON') },
    { event: ev(2, 'LOGIN', '22:05', 'C-1', { device_id: 'D-1', geo: 'Dhaka' }), ...E('MISSING_FIELD') },
    { event: bad({ amount: -5 }), ...E('INVALID_FIELD') },
    { event: bad({ amount: 1.5 }), ...E('INVALID_FIELD') },
    { event: bad({ amount: null }), ...E('MISSING_FIELD') },
    { event: bad({ rail: 'SWIFT' }), ...E('INVALID_FIELD') },
    { event: bad({ ts: '2026-12-10 22:05:00' }), ...E('INVALID_FIELD') },
    { event: bad({ memo: 5 }), ...E('INVALID_FIELD') },
    { event: bad({ counterparty: { account_id: 'X-1', bank: 'Bank', name: 'Payee' } }), ...E('MISSING_FIELD') },
    { event: bad({ type: 'WIRE' }), ...E('UNKNOWN_TYPE') },
    { event: bad({ account_id: 'A-404' }), ...E('UNKNOWN_ACCOUNT') },
    { event: bad({ rail: 'INTERNAL', counterparty: { account_id: 'A-404', bank: 'Bank', name: 'P', first_seen: null } }), ...E('UNKNOWN_ACCOUNT') },
    { event: { ...ev(2, 'LOGIN', '22:05', 'C-1', { device_id: 'D-1', geo: 'Dhaka', success: true }), session_id: 'S-NOPE' }, ...E('UNKNOWN_SESSION') },
    // The valid seq 2 is still awaited: none of the 400s took its turn or touched the balance.
    { event: t2, body: money('APPROVE', ['NONE'], [], 9000, {}) },
    { event: t2, body: money('APPROVE', ['NONE'], [], 9000, {}) },
    { event: { ...t2, received_at: '2026-12-10T22:09:59+06:00' }, body: money('APPROVE', ['NONE'], [], 9000, {}) },
    { event: bad({ amount: 1001 }), ...E('PAYLOAD_MISMATCH', 409) },
    // Isolation: another night with the same account id and its own balance.
    { event: { ...start(1, T('22:00'), [{ account_id: 'A-1', customer_id: 'C-1', balance: 100 }], ruleset('O-2', [])), session_id: 'S-ORDER-2' }, body: ACK },
    { event: { ...transfer(2, '22:06', 'C-1', 'A-1', 1000, 'X-1'), session_id: 'S-ORDER-2' }, body: money('DECLINE', ['INSUFFICIENT_FUNDS'], [], 100) },
    // Out-of-order wave: 4 arrives before 3.
    { wave: 'ooo', block: 0, event: transfer(4, '22:15', 'C-1', 'A-1', 6000, 'X-1'), body: money('HOLD', ['NONE'], ['R-H'], 3000, {}) },
    { wave: 'ooo', block: 0, event: ev(3, 'LOGIN', '22:10', 'C-1', { device_id: 'D-1', geo: 'Dhaka', success: true }), body: ACK },
    // seq 5 is lost: 6 waits out the gap, slot 5 is given up, 6 is processed.
    { event: transfer(6, '22:25', 'C-1', 'A-1', 100, 'X-1'), body: money('APPROVE', ['NONE'], [], 2900, {}) },
    { event: ev(5, 'SIM_SWAP', '22:20', 'C-1', {}), ...E('STALE_SEQ', 409) },
    { event: ev(5, 'SIM_SWAP', '22:20', 'C-1', {}), ...E('STALE_SEQ', 409) },
    { event: transfer(6, '22:25', 'C-1', 'A-1', 100, 'X-1'), body: money('APPROVE', ['NONE'], [], 2900, {}) },
    // Duplicate of a seq that is still buffered gets the same answer.
    { wave: 'ooo', block: 1, event: ev(8, 'BILL_PAY', '22:35', 'C-1', { account_id: 'A-1', amount: 100, biller_category: 'WATER' }), body: money('APPROVE', ['NONE'], [], 2800, {}) },
    { wave: 'ooo', block: 1, event: ev(7, 'SIM_SWAP', '22:30', 'C-1', {}), body: ACK },
    { wave: 'ooo', block: 1, event: ev(8, 'BILL_PAY', '22:35', 'C-1', { account_id: 'A-1', amount: 100, biller_category: 'WATER' }), body: money('APPROVE', ['NONE'], [], 2800, {}) },
    { event: { seq: 9, type: 'SESSION_END', ts: T('22:40'), received_at: T('22:40') }, body: ACK },
  ];
  fs.writeFileSync(new URL('order.json', out), JSON.stringify(night('N-ORDER', 'S-ORDER', d), null, 1));
}

// ---------------------------------------------------------------------------
// N-RUSH: 30 concurrent withdrawals on one account, delivered shuffled.
// Processed in seq order: the first 10 fit the balance, the rest are declined.
// ---------------------------------------------------------------------------
{
  const d = [{ event: start(1, T('22:00'), [{ account_id: 'A-1', customer_id: 'C-1', balance: 10000 }], ruleset('U-1', [])), body: ACK }];
  const seqs = Array.from({ length: 30 }, (_, i) => i + 2);
  const shuffled = seqs.map((s) => [((s * 7919) % 31), s]).sort((a, b) => a[0] - b[0]).map(([, s]) => s);
  for (const s of shuffled) {
    const approved = s <= 11;
    const bal = approved ? 10000 - (s - 1) * 1000 : 0;
    const mm = String(s).padStart(2, '0');
    d.push({
      wave: 'ooo', block: 0,
      event: ev(s, 'MFS_CASHOUT', `22:${mm}`, 'C-1', { account_id: 'A-1', amount: 1000, agent_id: `AG-${s}`, geo: 'Dhaka' }),
      body: approved ? money('APPROVE', ['NONE'], [], bal, {}) : money('DECLINE', ['INSUFFICIENT_FUNDS'], [], 0),
    });
  }
  d.push({ event: { seq: 32, type: 'SESSION_END', ts: T('22:59'), received_at: T('22:59') }, body: ACK });
  fs.writeFileSync(new URL('rush.json', out), JSON.stringify(night('N-RUSH', 'S-RUSH', d), null, 1));
}

console.log('wrote tests/nights/{ledger,order,rush}.json');
