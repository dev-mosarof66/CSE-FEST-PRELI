// Compiler paraphrase cases: tests/compile.cases.json (expected ASTs written from the keyword
// table and the desk's conventions, RL §1.7 / §2). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compileRuleset } from '../src/rules/compile.js';
import { isKnownKeyword } from '../src/rules/keywords.js';

const cases = JSON.parse(fs.readFileSync(new URL('./compile.cases.json', import.meta.url), 'utf8'));

// Any name outside the keyword table reads as missing, so they are all equivalent.
function norm(c) {
  if (!c || typeof c !== 'object') return c;
  if (typeof c.fact === 'string') {
    const fact = isKnownKeyword(c.fact) && c.fact !== 'event.__unresolved__' ? c.fact : '<unknown>';
    return c.op === 'is_missing' ? { fact, op: c.op } : { fact, op: c.op, value: c.value };
  }
  if (Array.isArray(c.all)) return { all: c.all.map(norm) };
  if (Array.isArray(c.any)) return { any: c.any.map(norm) };
  if (c.not) return { not: norm(c.not) };
  return c;
}

for (const k of cases) {
  test(`compile: ${k.name}`, async () => {
    const out = await compileRuleset({
      version: 't', default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{ id: 'R', priority: 1, enabled: true, text: k.text }],
    });
    assert.equal(out.ok, true, 'ruleset should compile');
    const r = out.rules[0];
    assert.deepEqual(r.then, k.then, 'outcome');
    assert.equal(r.stop, k.stop, 'stop');
    assert.deepEqual(norm(r.when), norm(k.when), 'condition');
  });
}
