#!/usr/bin/env node
// Replay night files against a running service and diff every graded field.
//
//   node tests/replay.js fixtures/night0.json tests/nights/*.json
//   BASE_URL=https://our-app.example.com node tests/replay.js fixtures/night0.json
//
// Delivery order follows the file. Consecutive "ooo" deliveries of the same block are
// sent concurrently with a small stagger (the grader staggers waves by <= 100 ms).
// Each run suffixes session_id so a night can be replayed against a live server.
// Graded: status / error code, decision, reason_codes, matched_rules, actions,
// balance_after, and each value inside facts. `explanation` is not graded.

import fs from 'node:fs';
import path from 'node:path';

const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const STAGGER_MS = Number(process.env.STAGGER_MS ?? 30);
const keepSession = process.argv.includes('--keep-session');
const verbose = process.argv.includes('-v');
const files = process.argv.slice(2).filter((a) => !a.startsWith('-'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(event) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${BASE}/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof event === 'string' ? event : JSON.stringify(event),
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = { __nonjson: text }; }
    return { status: res.status, body, ms: Date.now() - t0 };
  } catch (e) {
    return { status: 0, body: { __error: String(e?.message || e) }, ms: Date.now() - t0 };
  }
}

const j = (v) => JSON.stringify(v);

function diff(exp, got) {
  const p = [];
  if (exp.status !== got.status) p.push(`status ${got.status} != expected ${exp.status}`);
  const eb = exp.body || {};
  const gb = got.body || {};
  if ('error' in eb) {
    if (gb.error !== eb.error) p.push(`error ${j(gb.error)} != expected ${j(eb.error)}`);
    return p;
  }
  for (const f of ['decision', 'reason_codes', 'matched_rules', 'actions']) {
    if (f in eb && j(gb[f]) !== j(eb[f])) p.push(`${f} ${j(gb[f])} != expected ${j(eb[f])}`);
  }
  if ('balance_after' in eb && eb.balance_after !== null && gb.balance_after !== eb.balance_after) {
    p.push(`balance_after ${j(gb.balance_after)} != expected ${j(eb.balance_after)}`);
  }
  if (eb.facts && typeof eb.facts === 'object') {
    for (const [k, v] of Object.entries(eb.facts)) {
      const g = gb.facts ? gb.facts[k] : undefined;
      if (j(g === undefined ? null : g) !== j(v)) p.push(`facts.${k} ${j(g)} != expected ${j(v)}`);
    }
  }
  return p;
}

function groups(deliveries) {
  const out = [];
  for (const d of deliveries) {
    const last = out[out.length - 1];
    if (d.wave === 'ooo' && last && last.ooo && last.block === (d.block ?? 0)) last.items.push(d);
    else out.push({ ooo: d.wave === 'ooo', block: d.block ?? 0, items: [d] });
  }
  return out;
}

async function runNight(file) {
  const night = JSON.parse(fs.readFileSync(file, 'utf8'));
  const tag = keepSession ? '' : `-r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const withTag = (ev) => (ev && typeof ev === 'object' && typeof ev.session_id === 'string'
    ? { ...ev, session_id: ev.session_id + tag } : ev);

  let checks = 0;
  let fails = 0;
  let maxMs = 0;
  const lines = [];

  for (const g of groups(night.deliveries)) {
    const sent = g.items.map(async (d, i) => {
      if (g.ooo) await sleep(i * STAGGER_MS);
      const payload = d.raw !== undefined ? d.raw : withTag(d.event);
      const got = await post(payload);
      return { d, got };
    });
    for (const { d, got } of await Promise.all(sent)) {
      checks++;
      maxMs = Math.max(maxMs, got.ms);
      const p = diff(d, got);
      const seq = d.event?.seq ?? '?';
      const type = d.event?.type ?? 'raw';
      if (p.length) {
        fails++;
        lines.push(`  FAIL seq ${seq} ${type}${g.ooo ? ' (ooo)' : ''}: ${p.join('; ')}`);
        if (verbose) lines.push(`       got ${j(got.body)}`);
      } else if (verbose) {
        lines.push(`  ok   seq ${seq} ${type} ${got.ms}ms`);
      }
    }
  }
  const name = night.night ? `${path.basename(file)} (${night.night})` : path.basename(file);
  console.log(`${fails ? 'FAIL' : 'PASS'} ${name}: ${checks - fails}/${checks} deliveries correct, slowest ${maxMs} ms`);
  for (const l of lines) console.log(l);
  return fails;
}

if (!files.length) {
  console.error('usage: node tests/replay.js <night.json> [...] [-v] [--keep-session]');
  process.exit(2);
}

let total = 0;
for (const f of files) total += await runNight(f);
process.exit(total ? 1 : 0);
