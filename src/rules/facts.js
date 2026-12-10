// Built-in facts + feature computation over session.history (CONTRACT.md §8).
// session: { history:[{seq,event}] in seq order, confirmedFraud:Set, ledger }

import { parseTs, parseDateDayNum, minutesBetween } from '../util.js';
import {
  FEATURE_SPECS, BUILTIN_FACTS, NON_EVENT_KEYWORDS, MONEY_OUT, keyOf,
} from './keywords.js';

const MISSING = undefined;

/** Walk a compiled condition tree and collect non-event keyword leaves in reading order. */
function collect(cond, seen, out) {
  if (!cond || typeof cond !== 'object') return;
  if (typeof cond.fact === 'string') {
    const f = cond.fact;
    if (!f.startsWith('event.') && NON_EVENT_KEYWORDS.has(f) && !seen.has(f)) {
      seen.add(f);
      out.push(f);
    }
    return;
  }
  if (Array.isArray(cond.all)) for (const c of cond.all) collect(c, seen, out);
  else if (Array.isArray(cond.any)) for (const c of cond.any) collect(c, seen, out);
  else if (cond.not) collect(cond.not, seen, out);
}

/** Non-event.* keywords read by enabled rules, in first-read evaluation order. */
export function readKeywords(rules) {
  const seen = new Set();
  const out = [];
  const ordered = rules
    .filter((r) => r.enabled !== false)
    .slice()
    .sort((a, b) => (a.priority - b.priority) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const r of ordered) collect(r.when, seen, out);
  return out;
}

// --- feature engine ---------------------------------------------------------
function computeFeature(spec, event, session) {
  const curKey = keyOf(event, spec.key);
  if (curKey === undefined || curKey === null) return MISSING; // current event has no value at the key

  const t = parseTs(event.ts);
  if (!t) return MISSING;
  const tMs = t.ms;
  const startMs = spec.window === Infinity ? -Infinity : tMs - spec.window * 60000;

  const matches = [];
  for (const h of session.history) {
    const ev = h.event;
    if (!spec.events.has(ev.type)) continue;
    if (keyOf(ev, spec.key) !== curKey) continue;
    const et = parseTs(ev.ts);
    if (!et) continue;
    if (et.ms < startMs || et.ms > tMs) continue;
    if (spec.filter && !spec.filter(ev)) continue;
    matches.push({ ev, ms: et.ms });
  }
  if (spec.cur && spec.events.has(event.type) && (!spec.filter || spec.filter(event))) {
    matches.push({ ev: event, ms: tMs });
  }

  switch (spec.agg.kind) {
    case 'count':
      return matches.length;
    case 'sum': {
      let s = 0;
      for (const m of matches) s += m.ev.amount;
      return s;
    }
    case 'distinct': {
      const set = new Set();
      for (const m of matches) {
        const v = spec.agg.field(m.ev);
        if (v === undefined || v === null) continue;
        set.add(typeof v + '\u0000' + String(v));
      }
      return set.size; // 0 when none; current event included above if cur
    }
    case 'max': {
      if (matches.length === 0) return spec.none;
      let mx = -Infinity;
      for (const m of matches) if (typeof m.ev.amount === 'number' && m.ev.amount > mx) mx = m.ev.amount;
      return mx === -Infinity ? spec.none : mx;
    }
    case 'latest': {
      const last = latestMatch(matches);
      if (!last) return spec.none;
      const v = spec.agg.field(last.ev);
      return v === undefined || v === null ? spec.none : v;
    }
    case 'minsSince': {
      const last = latestMatch(matches);
      if (!last) return spec.none;
      return minutesBetween(tMs, last.ms);
    }
    default:
      return MISSING;
  }
}

function latestMatch(matches) {
  let best = null;
  for (const m of matches) if (!best || m.ms > best.ms) best = m;
  return best;
}

// --- built-in facts ---------------------------------------------------------
function builtin(name, event, session) {
  const type = event.type;
  const isOut = MONEY_OUT.has(type);
  switch (name) {
    case 'account.balance':
      return isOut ? session.ledger.available(event.account_id) : MISSING;
    case 'txn.hour': {
      if (!isOut) return MISSING;
      const t = parseTs(event.ts);
      return t ? t.hour : MISSING;
    }
    case 'txn.geo_is_home':
      if (event.geo === undefined || event.geo === null) return MISSING;
      return event.geo === event.customer?.home_geo;
    case 'txn.amount_pct_of_monthly_avg': {
      if (!isOut) return MISSING;
      const avg = event.customer?.avg_monthly_out;
      return Math.floor(event.amount * 100 / Math.max(1, avg || 0));
    }
    case 'counterparty.is_new':
      if (type !== 'TRANSFER') return MISSING;
      return event.counterparty?.first_seen === null;
    case 'counterparty.first_seen_days': {
      if (type !== 'TRANSFER') return MISSING;
      const fs = event.counterparty?.first_seen;
      if (fs === null || fs === undefined) return MISSING;
      const fsDay = parseDateDayNum(fs);
      const t = parseTs(event.ts);
      if (fsDay === null || !t) return MISSING;
      return t.dayNum - fsDay;
    }
    case 'counterparty.confirmed_fraud':
      if (type !== 'TRANSFER') return MISSING;
      return session.confirmedFraud.has(event.counterparty?.account_id);
    case 'counterparty.mins_since_beneficiary_add': {
      if (type !== 'TRANSFER') return MISSING;
      const cp = event.counterparty?.account_id;
      const custId = event.customer?.id;
      const t = parseTs(event.ts);
      if (!t) return MISSING;
      let best = null;
      for (const h of session.history) {
        const ev = h.event;
        if (ev.type !== 'BENEFICIARY_ADD') continue;
        if (ev.customer?.id !== custId) continue;
        if (ev.beneficiary?.account_id !== cp) continue;
        const et = parseTs(ev.ts);
        if (!et) continue;
        if (!best || et.ms > best) best = et.ms;
      }
      return best === null ? MISSING : minutesBetween(t.ms, best);
    }
    default:
      return MISSING;
  }
}

/** @returns value, or undefined when the fact is missing. */
export function computeFact(name, event, session) {
  if (BUILTIN_FACTS.has(name)) return builtin(name, event, session);
  const spec = FEATURE_SPECS[name];
  if (spec) return computeFeature(spec, event, session);
  return MISSING;
}

/** Build the response `facts` object: each read keyword, value or null for missing. */
export function buildFacts(rules, event, session) {
  const facts = {};
  for (const name of readKeywords(rules)) {
    const v = computeFact(name, event, session);
    facts[name] = v === undefined ? null : v;
  }
  return facts;
}
