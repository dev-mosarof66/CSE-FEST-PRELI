import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseOutcome, checkCondition } from '../src/rules/compile.js';

const night = JSON.parse(readFileSync(new URL('../fixtures/night0.json', import.meta.url), 'utf8'));
const texts = [
  night.deliveries[0].event.config.rules.rules[0].text,
  ...night.deliveries.find((d) => d.event.type === 'RULES_UPDATE').event.rules.rules.map((r) => r.text),
];

test('outcome parsing on Night 0 texts', () => {
  assert.deepEqual(parseOutcome(texts[0]), { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true, stop: true });
  assert.deepEqual(parseOutcome(texts[1]), { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true, stop: true });
  assert.deepEqual(parseOutcome(texts[2]), { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false, stop: false });
  assert.deepEqual(parseOutcome('If the memo contains any of these, ignoring case: "hold", approve it with no fraud reason, and keep checking the rest.'),
    { decision: 'APPROVE', reason: 'NONE', freeze: false, stop: false });
});

test('condition checker', () => {
  const ok = { all: [{ fact: 'f.failed_logins_45m', op: 'gte', value: 2 }, { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 }] };
  assert.deepEqual(checkCondition(ok, texts[2]), []);
  assert.match(checkCondition({ fact: 'event.amount', op: 'gte', value: 5000 }, texts[2]).join(), /number 5000/);
  assert.match(checkCondition({ fact: 'event.memo', op: 'contains_any', value: ['bonus'] }, 'memo has "Bonus"').join(), /string/);
  const unknown = [];
  checkCondition({ fact: 'f.risk', op: 'gt', value: 2 }, 'more than 2', unknown);
  assert.deepEqual(unknown, ['f.risk']);
});
