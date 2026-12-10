import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_LATENCY_MS, postDecide, sleep } from './helpers.js';

const DEFAULT_BASE_URL = 'http://localhost:3000';

function rewriteSessionId(value, sessionId) {
  if (Array.isArray(value)) return value.map((item) => rewriteSessionId(item, sessionId));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = k === 'session_id' && typeof v === 'string' ? sessionId : rewriteSessionId(v, sessionId);
    }
    return out;
  }
  return value;
}

function checkValueEqual(actual, expected, path) {
  assert.deepStrictEqual(
    actual,
    expected,
    `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
  );
}

function assertEmptyOrOmittedFacts(facts, label, reason) {
  const isValid =
    facts === undefined ||
    (typeof facts === 'object' &&
      facts !== null &&
      !Array.isArray(facts) &&
      Object.keys(facts).length === 0);
  assert.ok(isValid, `${label}: ${reason}, got ${JSON.stringify(facts)}`);
}

export function assertDeliveryResponse(actualStatus, actualBody, rawText, delivery, label, elapsedMs) {
  assert.ok(
    elapsedMs <= MAX_LATENCY_MS,
    `${label}: response took ${elapsedMs}ms (> ${MAX_LATENCY_MS}ms limit)`
  );

  if (Number.isFinite(delivery.min_elapsed_ms)) {
    assert.ok(
      elapsedMs >= delivery.min_elapsed_ms,
      `${label}: expected elapsed >= ${delivery.min_elapsed_ms}ms (gap timeout), got ${elapsedMs}ms`
    );
  }

  assert.notEqual(actualBody, undefined, `${label}: response is not valid JSON (${rawText})`);
  assert.equal(
    actualStatus,
    delivery.status,
    `${label}: expected HTTP ${delivery.status}, got ${actualStatus} (${rawText})`
  );

  const expected = delivery.body;

  if (delivery.status !== 200) {
    assert.equal(
      actualBody?.error,
      expected.error,
      `${label}: expected error ${expected.error}, got ${JSON.stringify(actualBody)}`
    );
    return;
  }

  checkValueEqual(actualBody.decision, expected.decision, `${label}.decision`);
  checkValueEqual(actualBody.reason_codes, expected.reason_codes, `${label}.reason_codes`);
  checkValueEqual(actualBody.matched_rules, expected.matched_rules, `${label}.matched_rules`);
  checkValueEqual(actualBody.actions, expected.actions, `${label}.actions`);

  if (Object.hasOwn(expected, 'balance_after')) {
    assert.strictEqual(
      actualBody.balance_after,
      expected.balance_after,
      `${label}.balance_after: expected ${expected.balance_after}, got ${actualBody.balance_after}`
    );
  } else if (actualBody.decision === 'ACK') {
    assert.ok(
      actualBody.balance_after === undefined || actualBody.balance_after === null,
      `${label}: ACK must omit balance_after or set null, got ${actualBody.balance_after}`
    );
    assertEmptyOrOmittedFacts(actualBody.facts, label, 'ACK must omit facts or send {}');
  }

  if (actualBody.decision !== 'ACK') {
    assert.equal(
      typeof actualBody.explanation,
      'string',
      `${label}: money event must include string explanation`
    );
    assert.ok(actualBody.explanation.length > 0, `${label}: explanation must be non-empty`);
  }

  if (delivery.no_engine === true) {
    assertEmptyOrOmittedFacts(
      actualBody.facts,
      label,
      'event that did not reach rule engine must omit facts or send {}'
    );
  }

  if (Object.hasOwn(expected, 'facts')) {
    const expectEmptyFacts = Object.keys(expected.facts).length === 0;
    const actualFacts = expectEmptyFacts && actualBody.facts === undefined ? {} : actualBody.facts;
    assert.ok(
      actualFacts && typeof actualFacts === 'object' && !Array.isArray(actualFacts),
      `${label}: expected facts object, got ${JSON.stringify(actualBody.facts)}`
    );

    for (const k of Object.keys(actualFacts)) {
      assert.ok(!k.startsWith('event.'), `${label}.facts: must not echo event.* field "${k}"`);
    }

    for (const [k, v] of Object.entries(expected.facts)) {
      assert.ok(
        Object.hasOwn(actualFacts, k),
        `${label}.facts: missing expected key "${k}" (got keys: ${Object.keys(actualFacts).join(', ')})`
      );
      checkValueEqual(actualFacts[k], v, `${label}.facts["${k}"]`);
    }

    if (delivery.exact_facts_keys !== false) {
      const actualKeys = Object.keys(actualFacts).sort();
      const expectedKeys = Object.keys(expected.facts).sort();
      assert.deepStrictEqual(
        actualKeys,
        expectedKeys,
        `${label}.facts keys mismatch: expected [${expectedKeys.join(', ')}], got [${actualKeys.join(', ')}]`
      );
    }
  }
}

async function sendDelivery(baseUrl, delivery, sessionIdOverride) {
  if (delivery.delay_ms && delivery.delay_ms > 0) {
    await sleep(delivery.delay_ms);
  }

  const payload = typeof delivery.raw_body === 'string'
    ? delivery.raw_body
    : (sessionIdOverride ? rewriteSessionId(delivery.event, sessionIdOverride) : delivery.event);

  return postDecide(baseUrl, payload);
}

function orderOooBlock(group, waveDef) {
  if (!waveDef || !Array.isArray(waveDef.order)) return group;

  const bySeq = new Map();
  for (const item of group) {
    const seq = item.delivery.event?.seq;
    if (!bySeq.has(seq)) bySeq.set(seq, []);
    bySeq.get(seq).push(item);
  }

  const ordered = [];
  const used = new Set();
  for (const seq of waveDef.order) {
    const bucket = bySeq.get(seq);
    if (bucket && bucket.length > 0) {
      const item = bucket.shift();
      ordered.push(item);
      used.add(item);
    }
  }

  for (const item of group) {
    if (!used.has(item)) ordered.push(item);
  }
  return ordered;
}

/**
 * Replays a night fixture against baseUrl.
 * Groups consecutive "ooo" wave blocks and dispatches them concurrently in waves[block].order.
 */
export async function replayNight(filePath, options = {}) {
  const baseUrl = (options.baseUrl || process.env.BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
  const freshSession = options.freshSession ?? true;
  const staggerMs = options.staggerMs ?? 25;
  const raw = await readFile(resolve(filePath), 'utf8');
  const night = JSON.parse(raw);

  const uniqueSuffix = freshSession ? `-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` : '';
  const sessionIdMap = new Map();
  const getSessionOverride = (orig) => {
    if (!freshSession || typeof orig !== 'string') return undefined;
    if (!sessionIdMap.has(orig)) sessionIdMap.set(orig, `${orig}${uniqueSuffix}`);
    return sessionIdMap.get(orig);
  };

  const deliveries = night.deliveries || [];
  const results = [];
  let idx = 0;

  while (idx < deliveries.length) {
    const d = deliveries[idx];
    if (d.wave === 'ooo' && Number.isInteger(d.block)) {
      const blockId = d.block;
      const group = [];
      while (idx < deliveries.length && deliveries[idx].wave === 'ooo' && deliveries[idx].block === blockId) {
        group.push({ delivery: deliveries[idx], index: idx });
        idx += 1;
      }

      const waveDef = (night.waves || [])[blockId];
      const orderedGroup = orderOooBlock(group, waveDef);

      const promises = orderedGroup.map(async (item, pos) => {
        if (pos > 0 && staggerMs > 0) await sleep(pos * staggerMs);
        const override = getSessionOverride(item.delivery.event?.session_id);
        const res = await sendDelivery(baseUrl, item.delivery, override);
        const label = `[${night.night || filePath}] delivery#${item.index} seq=${item.delivery.event?.seq ?? '?'} (${item.delivery.event?.type ?? 'RAW'})`;
        assertDeliveryResponse(res.status, res.body, res.rawText, item.delivery, label, res.elapsedMs);
        return { index: item.index, label, elapsedMs: res.elapsedMs, status: res.status };
      });

      const batchResults = await Promise.all(promises);
      results.push(...batchResults);
    } else {
      const override = getSessionOverride(d.event?.session_id);
      const res = await sendDelivery(baseUrl, d, override);
      const label = `[${night.night || filePath}] delivery#${idx} seq=${d.event?.seq ?? '?'} (${d.event?.type ?? 'RAW'})`;
      assertDeliveryResponse(res.status, res.body, res.rawText, d, label, res.elapsedMs);
      results.push({ index: idx, label, elapsedMs: res.elapsedMs, status: res.status });
      idx += 1;
    }
  }

  return { night: night.night || filePath, count: results.length, results };
}

const isCli =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isCli) {
  const args = process.argv.slice(2);
  const exactSession = args.includes('--exact-session');
  const fileArg = args.find((a) => !a.startsWith('--')) || 'fixtures/night0.json';

  try {
    const out = await replayNight(fileArg, { freshSession: !exactSession });
    for (const r of out.results) {
      console.log(`PASS ${r.label} -> ${r.status} (${r.elapsedMs}ms)`);
    }
    console.log(`\nReplay passed: ${out.count} deliveries in ${out.night}`);
  } catch (err) {
    console.error(`\nReplay FAILED: ${err.message}`);
    process.exitCode = 1;
  }
}
