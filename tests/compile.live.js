// Live check of the Gemini compiler on Night 0 rulesets. Run: node --env-file=.env tests/compile.live.js
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { geminiCompile as compileRuleset } from '../src/rules/gemini.js';

const night = JSON.parse(readFileSync(new URL('../fixtures/night0.json', import.meta.url), 'utf8'));
const R1 = night.deliveries[0].event.config.rules;
const R2 = night.deliveries.find((d) => d.event.type === 'RULES_UPDATE').event.rules;
const ATO02 = { all: [{ fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 }, { fact: 'counterparty.is_new', op: 'eq', value: true },
  { any: [{ fact: 'event.amount', op: 'gte', value: 50000 }, { fact: 'f.out_count_10m', op: 'gte', value: 1 }] }] };
const ATO03 = { all: [{ fact: 'f.failed_logins_45m', op: 'gte', value: 2 }, { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 }] };

console.log('GEMINI_API_KEY set:', Boolean(process.env.GEMINI_API_KEY), '| model:', process.env.GEMINI_MODEL || '(default)');
for (const [name, rs, golden] of [['R-1', R1, [ATO02]], ['R-2', R2, [ATO02, ATO03]]]) {
  const t0 = Date.now();
  const r = await compileRuleset(rs);
  const ms = Date.now() - t0;
  if (!r.ok) { console.log(name, 'COMPILATION_FAILED', ms + 'ms'); continue; }
  r.rules.forEach((rule, i) => {
    let same = true; try { assert.deepEqual(rule.when, golden[i]); } catch { same = false; }
    console.log(name, rule.id, same ? 'MATCH' : 'DIFF', ms + 'ms', JSON.stringify(rule.then), 'stop=' + rule.stop);
    if (!same) console.log('   got:', JSON.stringify(rule.when));
  });
}
