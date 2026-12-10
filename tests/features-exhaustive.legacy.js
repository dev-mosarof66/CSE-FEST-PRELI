import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BUILTINS, FEATURES, KEYWORDS } from '../src/rules/keywords.js';
import { computeFact, evaluationOrder, readKeywords } from '../src/rules/facts.js';
import { combine, evalCond, evaluate, explain, leaf } from '../src/rules/evaluate.js';

const testedKeywords = new Set();

function checkFact(name, event, ctx) {
  if (KEYWORDS.has(name)) testedKeywords.add(name);
  return computeFact(name, event, ctx);
}

function ev(seq, type, ts, extra = {}) {
  return {
    seq,
    event: {
      session_id: 'S-UNIT',
      seq,
      type,
      ts,
      received_at: ts,
      customer: {
        id: 'C-1',
        segment: 'SALARIED',
        age_band: '26-35',
        account_age_days: 500,
        last_active_days: 1,
        avg_monthly_out: 10000,
        home_geo: 'Dhaka',
        ...(extra.customer || {}),
      },
      ...extra,
      ...(extra.customer ? { customer: { id: 'C-1', segment: 'SALARIED', age_band: '26-35', account_age_days: 500, last_active_days: 1, avg_monthly_out: 10000, home_geo: 'Dhaka', ...extra.customer } } : {}),
    },
  };
}

describe('Exhaustive RL §2 Features & Built-ins', () => {
  it('Card features & boundary windows (including none/missing)', () => {
    const history = [
      ev(2, 'CARD_TXN', '2026-12-10T20:00:00+06:00', { account_id: 'A-1', card_id: 'K-1', amount: 900 }), // t-120m
      ev(3, 'CARD_TXN', '2026-12-10T21:29:59+06:00', { account_id: 'A-1', card_id: 'K-1', amount: 800 }), // outside 30m by 1s
      ev(4, 'CARD_TXN', '2026-12-10T21:30:00+06:00', { account_id: 'A-1', card_id: 'K-1', amount: 500 }), // exactly t-30m
      ev(5, 'CARD_TXN', '2026-12-10T21:45:00+06:00', { account_id: 'A-1', card_id: 'K-1', amount: 100 }), // exactly t-15m, <=100
      ev(6, 'CARD_TXN', '2026-12-10T21:50:00+06:00', { account_id: 'A-1', card_id: 'K-1', amount: 101 }), // exactly t-10m, >100
      ev(7, 'CARD_TXN', '2026-12-10T21:55:00+06:00', { account_id: 'A-1', card_id: 'K-1', amount: 50 }),  // exactly t-5m, <=100
      ev(8, 'CARD_TXN', '2026-12-10T21:58:00+06:00', { account_id: 'A-1', card_id: 'K-OTHER', amount: 9999 }),
    ];
    const cur = ev(9, 'CARD_TXN', '2026-12-10T22:00:00+06:00', {
      account_id: 'A-1',
      card_id: 'K-1',
      amount: 1200,
    }).event;
    const ctx = { history, balanceBefore: 50000, confirmedFraud: new Set() };

    assert.equal(checkFact('f.card_30m', cur, ctx), 4);
    assert.equal(checkFact('f.card_cnt_5m', cur, ctx), 1);
    assert.equal(checkFact('f.card_count_10m', cur, ctx), 2);
    assert.equal(checkFact('f.card_txn_15m', cur, ctx), 3);
    assert.equal(checkFact('f.card_max_120m', cur, ctx), 1200);
    assert.equal(checkFact('f.card_max_30m', cur, ctx), 500);
    assert.equal(checkFact('f.small_card_10m', cur, ctx), 1);

    // No prior card txns for K-NEW -> max is missing, counts are 0, cur=true still sees current
    const freshCard = { ...cur, card_id: 'K-NEW', amount: 300 };
    assert.equal(checkFact('f.card_max_30m', freshCard, ctx), undefined);
    assert.equal(checkFact('f.card_max_120m', freshCard, ctx), 300);
    assert.equal(checkFact('f.card_30m', freshCard, ctx), 0);

    // Event without card_id -> missing
    const noCard = ev(10, 'BILL_PAY', '2026-12-10T22:00:00+06:00', { account_id: 'A-1', amount: 100 }).event;
    assert.equal(checkFact('f.card_max_120m', noCard, ctx), undefined);
    assert.equal(checkFact('f.card_30m', noCard, ctx), undefined);
  });

  it('MFS cashout & BillPay features (including distinct types and keys)', () => {
    const history = [
      ev(2, 'MFS_CASHOUT', '2026-12-10T20:29:59+06:00', { account_id: 'A-1', agent_id: 'AG-OUT' }), // outside 90m by 1s
      ev(3, 'MFS_CASHOUT', '2026-12-10T20:30:00+06:00', { account_id: 'A-1', agent_id: '1', amount: 400 }), // exact 90m
      ev(4, 'MFS_CASHOUT', '2026-12-10T21:15:00+06:00', { account_id: 'A-1', agent_id: 1, amount: 700 }),   // type number vs string distinct!
      ev(5, 'MFS_CASHOUT', '2026-12-10T21:50:00+06:00', { account_id: 'A-1', agent_id: 'AG-2', amount: 200 }),
      ev(6, 'MFS_CASHOUT', '2026-12-10T21:55:00+06:00', { account_id: 'A-OTHER', customer: { id: 'C-1' }, agent_id: 'AG-3', amount: 999 }),
      ev(7, 'BILL_PAY', '2026-12-10T21:40:00+06:00', { account_id: 'A-1', amount: 300 }), // exact 20m
      ev(8, 'BILL_PAY', '2026-12-10T21:39:59+06:00', { account_id: 'A-1', amount: 300 }), // outside 20m
    ];
    const mfsCur = ev(9, 'MFS_CASHOUT', '2026-12-10T22:00:00+06:00', {
      account_id: 'A-1',
      agent_id: 'AG-CUR',
      amount: 100,
    }).event;
    const ctx = { history };

    assert.equal(checkFact('f.agents_90m', mfsCur, ctx), 4); // '1', 1, 'AG-2', 'AG-CUR'
    assert.equal(checkFact('f.cash_count_60m', mfsCur, ctx), 3); // seq 4,5,6 (customer.id C-1)
    assert.equal(checkFact('f.cash_max_45m', mfsCur, ctx), 700); // seq 4,5 (account A-1)
    assert.equal(checkFact('f.cashouts_10m', mfsCur, ctx), 1); // seq 5 (account A-1)
    assert.equal(checkFact('f.bills_20m', mfsCur, ctx), 1); // seq 7 only

    // Empty history -> cash_max_45m missing
    assert.equal(checkFact('f.cash_max_45m', mfsCur, { history: [] }), undefined);
    // Missing account_id -> missing
    assert.equal(checkFact('f.agents_90m', ev(9, 'SIM_SWAP', '2026-12-10T22:00:00+06:00').event, ctx), undefined);
  });

  it('Counterparty sender features, out_new_sum_90m & tr_max_60m', () => {
    const history = [
      ev(2, 'TRANSFER', '2026-12-10T20:30:00+06:00', {
        account_id: 'A-1',
        amount: 4000,
        counterparty: { account_id: 'X-1', first_seen: null },
      }), // 90m ago, new payee
      ev(3, 'TRANSFER', '2026-12-10T21:00:00+06:00', {
        account_id: 'A-2',
        amount: 3000,
        counterparty: { account_id: 'X-1', first_seen: '2026-12-01' },
      }), // 60m ago, X-1
      ev(4, 'TRANSFER', '2026-12-10T21:30:00+06:00', {
        account_id: 'A-1',
        amount: 2000,
        counterparty: { account_id: 'X-1', first_seen: '2026-12-01' },
      }), // 30m ago, X-1, not new
      ev(5, 'TRANSFER', '2026-12-10T21:45:00+06:00', {
        account_id: 'A-3',
        amount: 1000,
        counterparty: { account_id: 'X-1', first_seen: null },
      }), // 15m ago, X-1
      ev(6, 'MFS_CASHOUT', '2026-12-10T21:50:00+06:00', { account_id: 'A-1', amount: 99999 }),
    ];
    const trCur = ev(7, 'TRANSFER', '2026-12-10T22:00:00+06:00', {
      account_id: 'A-4',
      amount: 500,
      counterparty: { account_id: 'X-1', first_seen: null },
    }).event;
    const ctx = { history };

    assert.equal(checkFact('f.cp_senders_30m', trCur, ctx), 3); // A-1, A-3, A-4 (cur=true)
    assert.equal(checkFact('f.senders_15m', trCur, ctx), 2); // A-3, A-4 (cur=true)
    assert.equal(checkFact('f.senders_to_cp_60m', trCur, ctx), 4); // A-2, A-1, A-3, A-4 (cur=true)
    assert.equal(checkFact('f.payers_60m', trCur, ctx), 3); // A-2, A-1, A-3 (cur=false)

    // For A-1: seq 2 (4000, first_seen null) + seq 4 (2000, first_seen date)
    const trA1 = { ...trCur, account_id: 'A-1' };
    assert.equal(checkFact('f.out_new_sum_90m', trA1, ctx), 4000);
    assert.equal(checkFact('f.tr_max_60m', trA1, ctx), 2000);

    // Account with only MFS_CASHOUT -> tr_max_60m missing
    const trOnlyCash = { ...trCur, account_id: 'A-NONE' };
    assert.equal(checkFact('f.tr_max_60m', trOnlyCash, { history: [ev(2, 'MFS_CASHOUT', '2026-12-10T21:50:00+06:00', { account_id: 'A-NONE', amount: 500 })] }), undefined);
    // Non-transfer event lacks counterparty.account_id -> missing
    const bill = ev(8, 'BILL_PAY', '2026-12-10T22:00:00+06:00', { account_id: 'A-1', amount: 100 }).event;
    assert.equal(checkFact('f.cp_senders_30m', bill, ctx), undefined);
  });

  it('Device, login, and customer amount features', () => {
    const history = [
      ev(2, 'LOGIN', '2026-12-10T21:00:00+06:00', { device_id: 'D-1', success: false }), // 60m
      ev(3, 'LOGIN', '2026-12-10T21:15:00+06:00', { device_id: 'D-2', success: false }), // 45m
      ev(4, 'LOGIN', '2026-12-10T21:30:00+06:00', { device_id: 'D-1', success: false }), // 30m
      ev(5, 'LOGIN', '2026-12-10T21:35:00+06:00', { device_id: 'D-1', success: false }), // 25m
      ev(6, 'LOGIN', '2026-12-10T21:40:00+06:00', { device_id: 'D-3', success: false }), // 20m
      ev(7, 'LOGIN', '2026-12-10T21:50:00+06:00', { device_id: 'D-1', success: true }),  // 10m
      ev(8, 'TRANSFER', '2026-12-10T21:10:00+06:00', {
        account_id: 'A-2',
        customer: { id: 'C-2' },
        device_id: 'D-1',
        amount: 10000,
      }), // 50m ago, >=10000, different customer
      ev(9, 'MFS_CASHOUT', '2026-12-10T21:20:00+06:00', {
        account_id: 'A-1',
        device_id: 'D-1',
        amount: 9999,
      }), // 40m ago, <10000
      ev(10, 'TRANSFER', '2026-12-10T21:55:00+06:00', {
        account_id: 'A-1',
        device_id: 'D-1',
        amount: 15000,
      }), // 5m ago, >=10000
    ];
    const cur = ev(11, 'TRANSFER', '2026-12-10T22:00:00+06:00', {
      account_id: 'A-1',
      device_id: 'D-1',
      amount: 1000,
    }).event;
    const ctx = { history };

    assert.equal(checkFact('f.cust_amt_60m', cur, ctx), 15000); // skips LOGINs without amount, skips C-2
    assert.equal(checkFact('f.dev_big_60m', cur, ctx), 2); // seq 8 (10000) & seq 10 (15000)
    assert.equal(checkFact('f.dev_fail_30m', cur, ctx), 2); // seq 4, 5 on D-1
    assert.equal(checkFact('f.dev_people_60m', cur, ctx), 2); // C-1 and C-2 on D-1
    assert.equal(checkFact('f.devices_60m', cur, ctx), 3); // D-1, D-2, D-3 for C-1

    assert.equal(checkFact('f.failed_25m', cur, ctx), 2);
    assert.equal(checkFact('f.failed_logins_20m', cur, ctx), 1);
    assert.equal(checkFact('f.failed_logins_30m', cur, ctx), 3);
    assert.equal(checkFact('f.failed_logins_45m', cur, ctx), 4);
    assert.equal(checkFact('f.failed_logins_60m', cur, ctx), 5);
    assert.equal(computeFact('f.failed_logins_15m', cur, ctx), undefined);
  });

  it('All OUT4 count & sum windows, latest values, and mins_since_* floor rounding', () => {
    const history = [
      ev(2, 'TRANSFER', '2026-12-10T20:30:00+06:00', { account_id: 'A-1', amount: 100, memo: 'first' }), // 90m
      ev(3, 'MFS_CASHOUT', '2026-12-10T21:00:00+06:00', { account_id: 'A-1', amount: 200, memo: 'cash-m' }), // 60m
      ev(4, 'CARD_TXN', '2026-12-10T21:30:00+06:00', { account_id: 'A-1', amount: 300 }), // 30m
      ev(5, 'BILL_PAY', '2026-12-10T21:35:00+06:00', { account_id: 'A-1', amount: 400 }), // 25m
      ev(6, 'TRANSFER', '2026-12-10T21:40:00+06:00', { account_id: 'A-1', amount: 500 }), // 20m, NO MEMO!
      ev(7, 'CARD_TXN', '2026-12-10T21:45:00+06:00', { account_id: 'A-1', amount: 600 }), // 15m
      ev(8, 'BILL_PAY', '2026-12-10T21:50:00+06:00', { account_id: 'A-1', amount: 700 }), // 10m
      ev(9, 'DEVICE_CHANGE', '2026-12-10T21:57:01+06:00', { old_device_id: 'D-0', new_device_id: 'D-9' }), // 2m59s -> 2
      ev(10, 'PASSWORD_RESET', '2026-12-10T21:58:01+06:00', { method: 'CALL_CENTER' }), // 1m59s -> 1
      ev(11, 'SIM_SWAP', '2026-12-10T21:59:01+06:00', {}), // 59s -> 0
      ev(12, 'LOGIN', '2026-12-10T21:56:01+06:00', { device_id: 'D-9', success: false }), // 3m59s -> 3
      ev(13, 'LOGIN', '2026-12-10T21:58:30+06:00', { device_id: 'D-9', success: true }), // 1m30s -> 1
    ];
    const cur = ev(14, 'TRANSFER', '2026-12-10T22:00:00+06:00', {
      account_id: 'A-1',
      amount: 50,
    }).event;
    const ctx = { history };

    assert.equal(checkFact('f.out_count_10m', cur, ctx), 1);
    assert.equal(checkFact('f.out_count_15m', cur, ctx), 2);
    assert.equal(checkFact('f.out_count_20m', cur, ctx), 3);
    assert.equal(checkFact('f.out_count_25m', cur, ctx), 4);
    assert.equal(checkFact('f.out_count_30m', cur, ctx), 5);
    assert.equal(checkFact('f.out_cnt_60m', cur, ctx), 6);
    assert.equal(computeFact('f.out_count_40m', cur, ctx), undefined);

    assert.equal(checkFact('f.out_sum_15m', cur, ctx), 1300);
    assert.equal(checkFact('f.out_sum_30m', cur, ctx), 2500);
    assert.equal(checkFact('f.out_sum_30m_inc', cur, ctx), 2550);
    assert.equal(checkFact('f.out_sum_60m', cur, ctx), 2700);
    assert.equal(checkFact('f.out_sum_90m', cur, ctx), 2800);
    assert.equal(computeFact('f.out_sum_45m', cur, ctx), undefined);

    // Latest earlier transfer (seq 6) had no memo -> missing (even though seq 2 had 'first')
    assert.equal(checkFact('f.last_memo', cur, ctx), undefined);
    // Latest earlier transfer/MFS (seq 6) had no memo -> missing
    assert.equal(checkFact('f.last_out_memo', cur, ctx), undefined);

    // Empty string memo IS present
    const emptyMemoHistory = [ev(2, 'TRANSFER', '2026-12-10T21:50:00+06:00', { account_id: 'A-1', memo: '' })];
    assert.equal(checkFact('f.last_memo', cur, { history: emptyMemoHistory }), '');
    assert.equal(checkFact('f.last_out_memo', cur, { history: emptyMemoHistory }), '');

    assert.equal(checkFact('f.last_reset_method', cur, ctx), 'CALL_CENTER');
    assert.equal(checkFact('f.new_device', cur, ctx), 'D-9');
    assert.equal(checkFact('f.mins_since_device_change', cur, ctx), 2);
    assert.equal(checkFact('f.mins_since_fail', cur, ctx), 3);
    assert.equal(checkFact('f.mins_since_login', cur, ctx), 1);
    assert.equal(checkFact('f.mins_since_out', cur, ctx), 10);
    assert.equal(checkFact('f.mins_since_reset', cur, ctx), 1);
    assert.equal(checkFact('f.mins_since_sim_swap', cur, ctx), 0);
  });

  it('All 8 Built-ins, Dhaka midnight, Unicode NFC/NFD, >32-bit ints, and rule AST edge cases', () => {
    const history = [
      ev(2, 'BENEFICIARY_ADD', '2026-12-10T23:40:00+06:00', {
        beneficiary: { account_id: 'X-9', bank: 'B', name: 'P' },
      }),
    ];
    const midnightTransfer = ev(3, 'TRANSFER', '2026-12-11T00:05:59+06:00', {
      account_id: 'A-1',
      amount: 5_000_000_000,
      geo: 'Dhaka',
      customer: { avg_monthly_out: 0, home_geo: 'Dhaka' },
      counterparty: { account_id: 'X-9', first_seen: '2026-12-10' },
      memo: 'Cafe\u0301 \u09AC\u09BE\u0982\u09B2\u09BE',
    }).event;
    const ctx = { history, balanceBefore: 6_000_000_000, confirmedFraud: new Set(['X-9']) };

    assert.equal(checkFact('account.balance', midnightTransfer, ctx), 6_000_000_000);
    assert.equal(checkFact('txn.hour', midnightTransfer, ctx), 0);
    assert.equal(checkFact('txn.geo_is_home', midnightTransfer, ctx), true);
    assert.equal(checkFact('txn.amount_pct_of_monthly_avg', midnightTransfer, ctx), 500_000_000_000);
    assert.equal(checkFact('counterparty.is_new', midnightTransfer, ctx), false);
    assert.equal(checkFact('counterparty.first_seen_days', midnightTransfer, ctx), 1);
    assert.equal(checkFact('counterparty.confirmed_fraud', midnightTransfer, ctx), true);
    assert.equal(checkFact('counterparty.mins_since_beneficiary_add', midnightTransfer, ctx), 25);

    // Built-in missingness on non-geo BILL_PAY
    const bill = ev(4, 'BILL_PAY', '2026-12-10T23:59:59+06:00', { account_id: 'A-1', amount: 100 }).event;
    assert.equal(computeFact('txn.hour', bill, ctx), 23);
    assert.equal(computeFact('txn.geo_is_home', bill, ctx), undefined);
    assert.equal(computeFact('counterparty.is_new', bill, ctx), undefined);

    // AST: empty all=true, empty any=false, 5-level nesting, NFC vs NFD, >32-bit gt
    assert.equal(evalCond({ all: [] }, () => undefined), true);
    assert.equal(evalCond({ any: [] }, () => undefined), false);
    assert.equal(leaf('contains_any', midnightTransfer.memo, ['caf\u00e9']), true);
    assert.equal(leaf('contains_any', midnightTransfer.memo, ['\u09AC\u09BE\u0982\u09B2\u09BE']), true);
    assert.equal(leaf('gt', 5_000_000_000, 4_000_000_000), true);
    assert.equal(leaf('not_in', undefined, ['a']), false);
    assert.equal(evalCond({ not: { fact: 'f.missing_x', op: 'not_in', value: ['a'] } }, () => undefined), true);

    const deepCond = {
      all: [{ any: [{ not: { all: [{ fact: 'event.amount', op: 'gt', value: 4_000_000_000 }] } }] }],
    };
    assert.equal(evalCond(deepCond, (k) => computeFact(k, midnightTransfer, ctx)), false);

    // combine: all matched rules having NONE -> ["NONE"]; freeze only on DECLINE
    const c1 = combine(
      [
        { id: 'R1', then: { decision: 'HOLD', reason: 'NONE', freeze: true } },
        { id: 'R2', then: { decision: 'APPROVE', reason: 'NONE', freeze: false } },
      ],
      { decision: 'APPROVE', reason: 'NONE' }
    );
    assert.deepStrictEqual(c1, { decision: 'HOLD', reason_codes: ['NONE'], freeze: false });

    // evaluate + readKeywords + explain
    const rules = [
      { id: 'R-B', priority: 10, enabled: true, when: { fact: 'txn.hour', op: 'eq', value: 0 }, then: { decision: 'APPROVE', reason: 'NONE', freeze: false }, stop: false },
      { id: 'R-A', priority: 10, enabled: true, when: { fact: 'event.memo', op: 'contains_any', value: ['caf\u00e9'] }, then: { decision: 'HOLD', reason: 'NONE', freeze: false }, stop: false },
    ];
    assert.deepStrictEqual(readKeywords(rules), ['txn.hour']);
    assert.deepStrictEqual(evaluationOrder(rules).map((r) => r.id), ['R-A', 'R-B']);
    const out = evaluate(rules, { decision: 'APPROVE', reason: 'NONE' }, midnightTransfer, ctx);
    assert.equal(out.decision, 'HOLD');
    assert.deepStrictEqual(out.matched_rules, ['R-A', 'R-B']);
    assert.deepStrictEqual(out.reason_codes, ['NONE']);
    assert.match(explain(out.decision, out.reason_codes, out.matched_rules, out.facts), /^HOLD by R-A, R-B \(NONE\); facts: txn\.hour=0\.$/);
  });

  it('Completeness guard: every BUILTIN and every f.* FEATURE in keywords.js was exercised', () => {
    const missing = [...BUILTINS, ...Object.keys(FEATURES)].filter((k) => !testedKeywords.has(k));
    assert.deepStrictEqual(missing, [], `Untested keywords: ${missing.join(', ')}`);
  });
});
