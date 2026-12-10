import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  ensureServer,
  makeCustomer,
  makeSessionStart,
  makeTransfer,
  postDecide,
  sleep,
  uid,
} from './helpers.js';
import { replayNight } from './replay-night.js';

let server;

before(async () => {
  server = await ensureServer();
});

after(async () => {
  await server?.close();
});

async function startSession(overrides = {}) {
  const sessionId = uid('S');
  const res = await postDecide(server.baseUrl, makeSessionStart(sessionId, overrides));
  assert.equal(res.status, 200, `SESSION_START failed: ${res.rawText}`);
  assert.deepStrictEqual(res.body, {
    decision: 'ACK',
    reason_codes: ['NONE'],
    matched_rules: [],
    actions: [],
  });
  return sessionId;
}

describe('Health & HTTP hygiene', () => {
  it('GET /health returns 200 {"status":"ok"} as JSON', async () => {
    const res = await fetch(`${server.baseUrl}/health`, {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(res.status, 200);
    const ct = res.headers.get('content-type') || '';
    assert.ok(ct.toLowerCase().includes('application/json'));
    const body = await res.json();
    assert.deepStrictEqual(body, { status: 'ok' });
  });

  it('Unknown route returns JSON and never 500 or HTML', async () => {
    const res = await fetch(`${server.baseUrl}/nonexistent-route`, {
      signal: AbortSignal.timeout(5000),
    });
    assert.notEqual(res.status, 500);
    const ct = res.headers.get('content-type') || '';
    assert.ok(ct.toLowerCase().includes('application/json'));
    const body = await res.json();
    assert.equal(typeof body, 'object');
  });
});

describe('Validation (400 errors, check order, edge cases)', () => {
  it('MALFORMED_JSON on invalid JSON or non-object bodies', async () => {
    const badBodies = ['{bad json', '', '[]', '"hello"', '123', 'null', 'true'];
    for (const raw of badBodies) {
      const res = await postDecide(server.baseUrl, raw);
      assert.equal(res.status, 400, `Expected 400 for body=${raw}, got ${res.status}`);
      assert.deepStrictEqual(res.body, { error: 'MALFORMED_JSON' });
    }
  });

  it('MISSING_FIELD on missing or null envelope fields', async () => {
    const sid = await startSession();
    const base = {
      session_id: sid,
      seq: 2,
      type: 'SIM_SWAP',
      ts: '2026-12-10T22:01:00+06:00',
      received_at: '2026-12-10T22:01:00+06:00',
      customer: makeCustomer(),
    };

    for (const key of ['session_id', 'seq', 'type', 'ts', 'received_at']) {
      const missing = { ...base };
      delete missing[key];
      const r1 = await postDecide(server.baseUrl, missing);
      assert.equal(r1.status, 400, `missing ${key}`);
      assert.deepStrictEqual(r1.body, { error: 'MISSING_FIELD' }, `missing ${key}`);

      const nulled = { ...base, [key]: null };
      const r2 = await postDecide(server.baseUrl, nulled);
      assert.equal(r2.status, 400, `null ${key}`);
      assert.deepStrictEqual(r2.body, { error: 'MISSING_FIELD' }, `null ${key}`);
    }
  });

  it('UNKNOWN_TYPE returns 400 UNKNOWN_TYPE on valid envelope', async () => {
    const sid = await startSession();
    const res = await postDecide(server.baseUrl, {
      session_id: sid,
      seq: 2,
      type: 'WIRE_OUT',
      ts: '2026-12-10T22:01:00+06:00',
      received_at: '2026-12-10T22:01:00+06:00',
    });
    assert.equal(res.status, 400);
    assert.deepStrictEqual(res.body, { error: 'UNKNOWN_TYPE' });
  });

  it('UNKNOWN_SESSION when no SESSION_START exists for session_id', async () => {
    const res = await postDecide(server.baseUrl, {
      session_id: uid('NOSESS'),
      seq: 2,
      type: 'SIM_SWAP',
      ts: '2026-12-10T22:01:00+06:00',
      received_at: '2026-12-10T22:01:00+06:00',
      customer: makeCustomer(),
    });
    assert.equal(res.status, 400);
    assert.deepStrictEqual(res.body, { error: 'UNKNOWN_SESSION' });
  });

  it('Type-specific MISSING_FIELD, INVALID_FIELD, UNKNOWN_ACCOUNT do not consume seq', async () => {
    const sessionId = await startSession();
    const ts = '2026-12-10T22:01:00+06:00';

    const missingStart = makeSessionStart(uid('BADSTART'));
    delete missingStart.config;
    const rStart = await postDecide(server.baseUrl, missingStart);
    assert.equal(rStart.status, 400);
    assert.deepStrictEqual(rStart.body, { error: 'MISSING_FIELD' });

    const missingCases = [
      ['missing customer', makeTransfer(sessionId, 2, ts, { customer: undefined })],
      ['missing customer.home_geo', makeTransfer(sessionId, 2, ts, { customer: { home_geo: undefined } })],
      ['null amount', makeTransfer(sessionId, 2, ts, { amount: null })],
      ['missing counterparty.first_seen key', makeTransfer(sessionId, 2, ts, { counterparty: { first_seen: undefined } })],
    ];
    for (const [name, ev] of missingCases) {
      if (ev.customer === undefined) delete ev.customer;
      if (ev.customer?.home_geo === undefined) delete ev.customer?.home_geo;
      if (ev.counterparty && ev.counterparty.first_seen === undefined) delete ev.counterparty.first_seen;
      const res = await postDecide(server.baseUrl, ev);
      assert.equal(res.status, 400, name);
      assert.deepStrictEqual(res.body, { error: 'MISSING_FIELD' }, name);
    }

    const invalidCases = [
      ['non-string session_id', makeTransfer(123, 2, ts)],
      ['non-string type', { ...makeTransfer(sessionId, 2, ts), type: 123 }],
      ['seq 0', makeTransfer(sessionId, 0, ts)],
      ['seq -2', makeTransfer(sessionId, -2, ts)],
      ['seq 1.5', makeTransfer(sessionId, 1.5, ts)],
      ['seq string', makeTransfer(sessionId, '2', ts)],
      ['bad ts', makeTransfer(sessionId, 2, ts, { ts: '2026/12/10 22:01:00' })],
      ['impossible ts hour 25', makeTransfer(sessionId, 2, ts, { ts: '2026-12-10T25:00:00+06:00' })],
      ['amount 0', makeTransfer(sessionId, 2, ts, { amount: 0 })],
      ['amount -50', makeTransfer(sessionId, 2, ts, { amount: -50 })],
      ['amount 99.5', makeTransfer(sessionId, 2, ts, { amount: 99.5 })],
      ['amount string', makeTransfer(sessionId, 2, ts, { amount: '100' })],
      ['unknown rail', makeTransfer(sessionId, 2, ts, { rail: 'WIRE' })],
      ['unknown segment', makeTransfer(sessionId, 2, ts, { customer: { segment: 'VIP' } })],
      ['unknown age_band', makeTransfer(sessionId, 2, ts, { customer: { age_band: '20-30' } })],
      ['negative avg_monthly_out', makeTransfer(sessionId, 2, ts, { customer: { avg_monthly_out: -5 } })],
      [
        'unknown entry_mode',
        {
          session_id: sessionId,
          seq: 2,
          type: 'CARD_TXN',
          ts,
          received_at: ts,
          customer: makeCustomer(),
          account_id: 'A-100',
          amount: 500,
          card_id: 'C-1',
          merchant: { id: 'M-1', category: 'GROCERY', country: 'BD' },
          entry_mode: 'CHIP',
        },
      ],
      [
        'unknown verdict',
        {
          session_id: sessionId,
          seq: 2,
          type: 'ANALYST_VERDICT',
          ts,
          received_at: ts,
          ref_seq: 1,
          verdict: 'UNSURE',
        },
      ],
      [
        'string success on LOGIN',
        {
          session_id: sessionId,
          seq: 2,
          type: 'LOGIN',
          ts,
          received_at: ts,
          customer: makeCustomer(),
          device_id: 'D-1',
          geo: 'Dhaka',
          success: 'false',
        },
      ],
    ];
    for (const [name, ev] of invalidCases) {
      const res = await postDecide(server.baseUrl, ev);
      assert.equal(res.status, 400, name);
      assert.deepStrictEqual(res.body, { error: 'INVALID_FIELD' }, name);
    }

    const unknownAccountCases = [
      ['unknown money-out account_id', makeTransfer(sessionId, 2, ts, { account_id: 'A-999' })],
      [
        'unknown money-in account_id',
        {
          session_id: sessionId,
          seq: 2,
          type: 'SALARY_CREDIT',
          ts,
          received_at: ts,
          customer: makeCustomer(),
          account_id: 'A-999',
          amount: 1000,
          source: 'Employer',
        },
      ],
      [
        'unknown INTERNAL counterparty.account_id',
        makeTransfer(sessionId, 2, ts, {
          rail: 'INTERNAL',
          counterparty: { account_id: 'A-999', bank: 'Byte City Bank', name: 'Bad', first_seen: null },
        }),
      ],
    ];
    for (const [name, ev] of unknownAccountCases) {
      const res = await postDecide(server.baseUrl, ev);
      assert.equal(res.status, 400, name);
      assert.deepStrictEqual(res.body, { error: 'UNKNOWN_ACCOUNT' }, name);
    }

    // seq 2 must still be free: valid transfer with avg_monthly_out=0, memo=null, extra field
    const valid2 = makeTransfer(sessionId, 2, ts, {
      customer: { avg_monthly_out: 0 },
      memo: null,
      extra_debug: 123,
    });
    const rValid2 = await postDecide(server.baseUrl, valid2);
    assert.equal(rValid2.status, 200);
    assert.equal(rValid2.body.decision, 'APPROVE');
    assert.equal(rValid2.body.balance_after, 99000);

    // seq 3: MFS_CASHOUT with omitted optional memo
    const rValid3 = await postDecide(server.baseUrl, {
      session_id: sessionId,
      seq: 3,
      type: 'MFS_CASHOUT',
      ts: '2026-12-10T22:02:00+06:00',
      received_at: '2026-12-10T22:02:00+06:00',
      customer: makeCustomer({ avg_monthly_out: 0 }),
      account_id: 'A-100',
      amount: 500,
      agent_id: 'AG-1',
      geo: 'Dhaka',
    });
    assert.equal(rValid3.status, 200);
    assert.equal(rValid3.body.decision, 'APPROVE');
    assert.equal(rValid3.body.balance_after, 98500);

    // seq 4: MFS_CASHOUT with Bangla unicode memo
    const rValid4 = await postDecide(server.baseUrl, {
      session_id: sessionId,
      seq: 4,
      type: 'MFS_CASHOUT',
      ts: '2026-12-10T22:03:00+06:00',
      received_at: '2026-12-10T22:03:00+06:00',
      customer: makeCustomer({ avg_monthly_out: 0 }),
      account_id: 'A-100',
      amount: 500,
      agent_id: 'AG-1',
      geo: 'Dhaka',
      memo: 'বাংলা 500',
    });
    assert.equal(rValid4.status, 200);
    assert.equal(rValid4.body.decision, 'APPROVE');
    assert.equal(rValid4.body.balance_after, 98000);
  });
});

describe('Concurrency & Session Isolation', () => {
  it('Concurrent identical duplicates (varying received_at) apply only once', async () => {
    const sessionId = await startSession();
    const baseEvent = {
      session_id: sessionId,
      seq: 2,
      type: 'SALARY_CREDIT',
      ts: '2026-12-10T22:01:00+06:00',
      customer: makeCustomer(),
      account_id: 'A-100',
      amount: 5000,
      source: 'Acme',
    };

    const responses = await Promise.all([
      postDecide(server.baseUrl, { ...baseEvent, received_at: '2026-12-10T22:01:01+06:00' }),
      postDecide(server.baseUrl, { ...baseEvent, received_at: '2026-12-10T22:01:02+06:00' }),
      postDecide(server.baseUrl, { ...baseEvent, received_at: '2026-12-10T22:01:03+06:00' }),
    ]);

    for (const r of responses) {
      assert.equal(r.status, 200);
      assert.equal(r.body.decision, 'APPROVE');
      assert.equal(r.body.balance_after, 105000);
    }

    const r3 = await postDecide(server.baseUrl, {
      session_id: sessionId,
      seq: 3,
      type: 'BILL_PAY',
      ts: '2026-12-10T22:02:00+06:00',
      received_at: '2026-12-10T22:02:00+06:00',
      customer: makeCustomer(),
      account_id: 'A-100',
      amount: 5000,
      biller_category: 'GAS',
    });
    assert.equal(r3.status, 200);
    assert.equal(r3.body.balance_after, 100000);
  });

  it('30-request multi-session rush hour keeps identical A-100/C-100 sessions isolated', async () => {
    const rule = {
      id: 'R-ISO-SIM',
      priority: 10,
      enabled: true,
      text: "If the customer's SIM was swapped 30 minutes ago or less, decline it as an account takeover, and don't check any further rules.",
    };

    const sessions = [];
    for (let i = 1; i <= 5; i += 1) {
      const sid = await startSession({
        accounts: [{ account_id: 'A-100', customer_id: 'C-100', balance: 10000 * i }],
        rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [rule] },
      });
      sessions.push({ sid, index: i, even: i % 2 === 0 });
    }

    const tasks = [];
    for (const s of sessions) {
      const openBal = 10000 * s.index;

      // Send seq 3 (TRANSFER) slightly before seq 2 (SIM_SWAP or LOGIN) to exercise per-session OOO
      tasks.push(
        (async () => {
          const r3 = await postDecide(
            server.baseUrl,
            makeTransfer(s.sid, 3, '2026-12-10T22:10:00+06:00', { amount: 1000 })
          );
          assert.equal(r3.status, 200);
          assert.equal(r3.body.decision, s.even ? 'DECLINE' : 'APPROVE');
          assert.equal(r3.body.balance_after, s.even ? openBal : openBal - 1000);
        })()
      );

      tasks.push(
        (async () => {
          await sleep(20);
          const ev2 = s.even
            ? {
                session_id: s.sid,
                seq: 2,
                type: 'SIM_SWAP',
                ts: '2026-12-10T22:05:00+06:00',
                received_at: '2026-12-10T22:05:00+06:00',
                customer: makeCustomer(),
              }
            : {
                session_id: s.sid,
                seq: 2,
                type: 'LOGIN',
                ts: '2026-12-10T22:05:00+06:00',
                received_at: '2026-12-10T22:05:00+06:00',
                customer: makeCustomer(),
                device_id: 'D-100',
                geo: 'Dhaka',
                success: true,
              };
          const r2 = await postDecide(server.baseUrl, ev2);
          assert.equal(r2.status, 200);
          assert.equal(r2.body.decision, 'ACK');
        })()
      );

      tasks.push(
        (async () => {
          await sleep(40);
          const r4 = await postDecide(server.baseUrl, {
            session_id: s.sid,
            seq: 4,
            type: 'BILL_PAY',
            ts: '2026-12-10T22:15:00+06:00',
            received_at: '2026-12-10T22:15:00+06:00',
            customer: makeCustomer(),
            account_id: 'A-100',
            amount: 1000,
            biller_category: 'ELECTRICITY',
          });
          assert.equal(r4.status, 200);
          assert.equal(r4.body.decision, s.even ? 'DECLINE' : 'APPROVE');
          assert.equal(r4.body.balance_after, s.even ? openBal : openBal - 2000);
        })()
      );

      tasks.push(
        (async () => {
          await sleep(60);
          const r5 = await postDecide(server.baseUrl, {
            session_id: s.sid,
            seq: 5,
            type: 'SALARY_CREDIT',
            ts: '2026-12-10T22:20:00+06:00',
            received_at: '2026-12-10T22:20:00+06:00',
            customer: makeCustomer(),
            account_id: 'A-100',
            amount: 500,
            source: 'Bonus',
          });
          assert.equal(r5.status, 200);
          assert.equal(r5.body.decision, 'APPROVE');
          assert.equal(r5.body.balance_after, s.even ? openBal + 500 : openBal - 1500);
        })()
      );

      tasks.push(
        (async () => {
          await sleep(80);
          const r6 = await postDecide(server.baseUrl, {
            session_id: s.sid,
            seq: 6,
            type: 'SESSION_END',
            ts: '2026-12-10T22:25:00+06:00',
            received_at: '2026-12-10T22:25:00+06:00',
          });
          assert.equal(r6.status, 200);
          assert.equal(r6.body.decision, 'ACK');
        })()
      );
    }

    await Promise.all(tasks);
  });
});

describe('Night Fixtures', () => {
  it('Night 0 (fixtures/night0.json)', async () => {
    await replayNight('fixtures/night0.json', { baseUrl: server.baseUrl });
  });

  it('Ledger, Verdicts, and Freeze (tests/nights/ledger-verdicts-freeze.json)', async () => {
    await replayNight('tests/nights/ledger-verdicts-freeze.json', { baseUrl: server.baseUrl });
  });

  it('Hold Capacity & Dhaka Clock Hours (tests/nights/hold-capacity.json)', async () => {
    await replayNight('tests/nights/hold-capacity.json', { baseUrl: server.baseUrl });
  });

  it('Rule Engine & Facts/Features (tests/nights/rule-engine-and-facts.json)', async () => {
    await replayNight('tests/nights/rule-engine-and-facts.json', { baseUrl: server.baseUrl });
  });

  it('Out-of-Order, Gap Timeout, Stale Seq, Duplicates & Mismatch (tests/nights/ooo-gap-stale-dup.json)', async () => {
    await replayNight('tests/nights/ooo-gap-stale-dup.json', { baseUrl: server.baseUrl });
  });
});
