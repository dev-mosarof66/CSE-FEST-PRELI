// OWNER: Mosarof. CONTRACT.md §8: built-in facts + every feature.
//
// ctx (built by pipeline.js for the event being decided):
//   history:          [{ seq, event }] valid, non-duplicate events already processed this night, seq order
//                     (never includes the current event)
//   balanceBefore:    available balance of event.account_id just before this event (money-out events)
//   confirmedFraud:   Set of payee account ids confirmed as fraud by a FRAUD verdict on an earlier TRANSFER

import { FEATURES, KEYWORDS, MONEY_OUT } from './keywords.js';

const MIN = 60_000;
const DHAKA_OFFSET = 6 * 60 * MIN;

export function getPath(obj, path) {
  let cur = obj;
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

const tsCache = new WeakMap();
export function tsMs(event) {
  let v = tsCache.get(event);
  if (v === undefined) { v = Date.parse(event.ts); tsCache.set(event, v); }
  return v;
}

const present = (v) => v !== undefined && v !== null;
const distinctKey = (v) => `${typeof v}:${typeof v === 'object' ? JSON.stringify(v) : String(v)}`;

function feature(spec, event, history) {
  const curKey = getPath(event, spec.key);
  if (!present(curKey)) return undefined;
  const t = tsMs(event);
  const from = spec.win == null ? -Infinity : t - spec.win * MIN;
  const qualifies = (e) =>
    spec.types.includes(e.type) && getPath(e, spec.key) === curKey && (!spec.filter || spec.filter(e));

  // latest / mins: the latest earlier qualifying event, no window
  if (spec.agg === 'mins' || spec.agg.startsWith('latest:')) {
    for (let i = history.length - 1; i >= 0; i--) {
      const e = history[i].event;
      if (!qualifies(e)) continue;
      if (spec.agg === 'mins') return Math.floor((t - tsMs(e)) / MIN);
      const v = getPath(e, spec.agg.slice(7));
      return present(v) ? v : undefined;
    }
    return undefined;
  }

  const hits = [];
  for (const { event: e } of history) {
    const ts = tsMs(e);
    if (ts >= from && ts <= t && qualifies(e)) hits.push(e);
  }
  if (spec.cur && qualifies(event)) hits.push(event);

  switch (spec.agg) {
    case 'count': return hits.length;
    case 'sum': return hits.reduce((s, e) => s + e.amount, 0);
    case 'max': {
      const amts = hits.map((e) => e.amount).filter(Number.isInteger);
      return amts.length ? Math.max(...amts) : undefined;
    }
    default: { // distinct:<path>
      const path = spec.agg.slice(9);
      const seen = new Set();
      for (const e of hits) { const v = getPath(e, path); if (present(v)) seen.add(distinctKey(v)); }
      return seen.size;
    }
  }
}

function dhakaDayNumber(ms) { return Math.floor((ms + DHAKA_OFFSET) / (24 * 60 * MIN)); }

function builtin(name, event, ctx) {
  const out = MONEY_OUT.has(event.type);
  const isTransfer = event.type === 'TRANSFER';
  switch (name) {
    case 'account.balance': return out && Number.isInteger(ctx.balanceBefore) ? ctx.balanceBefore : undefined;
    case 'txn.hour': return out ? new Date(tsMs(event) + DHAKA_OFFSET).getUTCHours() : undefined;
    case 'txn.geo_is_home':
      return out && present(event.geo) ? event.geo === event.customer?.home_geo : undefined;
    case 'txn.amount_pct_of_monthly_avg': {
      const avg = event.customer?.avg_monthly_out;
      if (!out || !Number.isInteger(event.amount) || typeof avg !== 'number') return undefined;
      return Math.floor((event.amount * 100) / Math.max(1, avg));
    }
    case 'counterparty.is_new': return isTransfer ? event.counterparty?.first_seen == null : undefined;
    case 'counterparty.first_seen_days': {
      const fs = isTransfer ? event.counterparty?.first_seen : null;
      if (typeof fs !== 'string') return undefined;
      const d = Date.parse(`${fs}T00:00:00Z`);
      if (Number.isNaN(d)) return undefined;
      return dhakaDayNumber(tsMs(event)) - Math.floor(d / (24 * 60 * MIN));
    }
    case 'counterparty.confirmed_fraud':
      return isTransfer ? Boolean(ctx.confirmedFraud?.has(event.counterparty?.account_id)) : undefined;
    case 'counterparty.mins_since_beneficiary_add': {
      if (!isTransfer) return undefined;
      const cp = event.counterparty?.account_id;
      const cust = event.customer?.id;
      if (!present(cp)) return undefined;
      const h = ctx.history || [];
      for (let i = h.length - 1; i >= 0; i--) {
        const e = h[i].event;
        if (e.type === 'BENEFICIARY_ADD' && e.customer?.id === cust && e.beneficiary?.account_id === cp)
          return Math.floor((tsMs(event) - tsMs(e)) / MIN);
      }
      return undefined;
    }
    default: return undefined;
  }
}

/** @returns value, or undefined when the fact is missing */
export function computeFact(name, event, ctx) {
  if (name.startsWith('event.')) {
    const v = getPath(event, name.slice(6));
    return present(v) ? v : undefined;
  }
  const spec = FEATURES[name];
  if (spec) return feature(spec, event, ctx.history || []);
  return builtin(name, event, ctx);
}

export function evaluationOrder(rules) {
  return rules
    .filter((r) => r.enabled)
    .sort((a, b) => (a.priority - b.priority) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function collectFacts(cond, out) {
  if (!cond || typeof cond !== 'object') return;
  if (Array.isArray(cond.all)) cond.all.forEach((c) => collectFacts(c, out));
  else if (Array.isArray(cond.any)) cond.any.forEach((c) => collectFacts(c, out));
  else if ('not' in cond) collectFacts(cond.not, out);
  else if (typeof cond.fact === 'string') out.push(cond.fact);
}

/** Graded keywords (built-ins + features) read by enabled rules, in first-read evaluation order. */
export function readKeywords(rules) {
  const all = [];
  for (const r of evaluationOrder(rules)) collectFacts(r.when, all);
  return [...new Set(all.filter((f) => KEYWORDS.has(f)))];
}
