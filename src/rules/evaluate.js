// Condition evaluation (CONTRACT.md §7): strict-type leaf ops, missing semantics, NFC,
// priority/id ordering, stop, and combining matches into a decision.

import { computeFact, buildFacts } from './facts.js';

const MISSING = undefined;

function getFact(fact, event, session) {
  if (fact.startsWith('event.')) {
    let cur = event;
    for (const key of fact.slice(6).split('.')) {
      if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return MISSING;
      cur = cur[key];
      if (cur === undefined) return MISSING;
    }
    return cur === null ? MISSING : cur;
  }
  return computeFact(fact, event, session);
}

function sameType(a, b) {
  return typeof a === typeof b;
}

function nfcLower(s) {
  return s.normalize('NFC').toLowerCase();
}

function applyOp(op, fv, value) {
  if (op === 'is_missing') return fv === MISSING;
  if (fv === MISSING) return false;
  switch (op) {
    case 'eq': return sameType(fv, value) && fv === value;
    case 'neq': return sameType(fv, value) ? fv !== value : false;
    case 'gt': return typeof fv === 'number' && typeof value === 'number' && fv > value;
    case 'gte': return typeof fv === 'number' && typeof value === 'number' && fv >= value;
    case 'lt': return typeof fv === 'number' && typeof value === 'number' && fv < value;
    case 'lte': return typeof fv === 'number' && typeof value === 'number' && fv <= value;
    case 'in':
      return Array.isArray(value) && value.some((el) => sameType(el, fv) && el === fv);
    case 'not_in':
      return Array.isArray(value) && !value.some((el) => sameType(el, fv) && el === fv);
    case 'contains_any':
      if (typeof fv !== 'string' || !Array.isArray(value)) return false;
      return value.some((el) => typeof el === 'string' && nfcLower(fv).includes(nfcLower(el)));
    default:
      return false;
  }
}

function evalCond(cond, event, session) {
  if (!cond || typeof cond !== 'object') return false;
  if (typeof cond.fact === 'string') {
    return applyOp(cond.op, getFact(cond.fact, event, session), cond.value);
  }
  if (Array.isArray(cond.all)) return cond.all.every((c) => evalCond(c, event, session));
  if (Array.isArray(cond.any)) return cond.any.some((c) => evalCond(c, event, session));
  if (cond.not) return !evalCond(cond.not, event, session);
  return false;
}

const SEVERITY = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

function orderRules(rules) {
  return rules
    .filter((r) => r.enabled !== false)
    .slice()
    .sort((a, b) => (a.priority - b.priority) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

import { computeFact, evaluationOrder, readKeywords } from './facts.js';

const present = (v) => v !== undefined && v !== null;
const jsonType = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const sameType = (a, b) => jsonType(a) === jsonType(b);
const norm = (s) => s.normalize('NFC').toLowerCase();

export function leaf(op, fact, value) {
  if (op === 'is_missing') return !present(fact);
  if (!present(fact)) return false;
  switch (op) {
    case 'eq': return sameType(fact, value) && fact === value;
    case 'neq': return sameType(fact, value) && fact !== value;
    case 'gt': return typeof fact === 'number' && typeof value === 'number' && fact > value;
    case 'gte': return typeof fact === 'number' && typeof value === 'number' && fact >= value;
    case 'lt': return typeof fact === 'number' && typeof value === 'number' && fact < value;
    case 'lte': return typeof fact === 'number' && typeof value === 'number' && fact <= value;
    case 'in': return Array.isArray(value) && value.some((x) => sameType(x, fact) && x === fact);
    case 'not_in': return Array.isArray(value) && !value.some((x) => sameType(x, fact) && x === fact);
    case 'contains_any': {
      if (typeof fact !== 'string' || !Array.isArray(value)) return false;
      const f = norm(fact);
      return value.some((x) => typeof x === 'string' && f.includes(norm(x)));
    }
    default: return false;
  }
}

export function evalCond(cond, getFact) {
  if (!cond || typeof cond !== 'object') return false;
  if (Array.isArray(cond.all)) return cond.all.every((c) => evalCond(c, getFact));
  if (Array.isArray(cond.any)) return cond.any.some((c) => evalCond(c, getFact));
  if ('not' in cond) return !evalCond(cond.not, getFact);
  if (typeof cond.fact !== 'string') return false;
  return leaf(cond.op, getFact(cond.fact), cond.value);
}

const SEVERITY = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

/**
 * Combine matched rules (CONTRACT A1): most severe decision; reasons of matched rules in evaluation
 * order, de-duplicated, NONE dropped; ["NONE"] if empty. No match: the ruleset default.
 */
export function combine(matched, defaultOutcome) {
  if (matched.length === 0) {
    return { decision: defaultOutcome.decision, reason_codes: [defaultOutcome.reason || 'NONE'], freeze: false };
  }
  let decision = 'APPROVE';
  for (const r of matched) if (SEVERITY[r.then.decision] > SEVERITY[decision]) decision = r.then.decision;
  const reasons = [...new Set(matched.map((r) => r.then.reason).filter((x) => x && x !== 'NONE'))];
  const freeze = decision === 'DECLINE' && matched.some((r) => r.then.decision === 'DECLINE' && r.then.freeze === true);
  return { decision, reason_codes: reasons.length ? reasons : ['NONE'], freeze };
}

/**
 * @param rules compiled rules (with id, priority, enabled, when, then, stop), or [] when none compiled
 * @param defaultOutcome { decision, reason }
 * @param ctx see facts.js
 * @returns {{decision, reason_codes, matched_rules, freeze, facts}}
 */
export function evaluate(rules, defaultOutcome, event, ctx) {
  const cache = new Map();
  const getFact = (name) => {
    if (!cache.has(name)) cache.set(name, computeFact(name, event, ctx));
    return cache.get(name);
  };

  const matched = [];
  for (const rule of evaluationOrder(rules)) {
    if (evalCond(rule.when, getFact)) {
      matched.push(rule);
      if (rule.stop === true) break;
    }
  }

  const facts = {};
  for (const name of readKeywords(rules)) {
    const v = getFact(name);
    facts[name] = present(v) ? v : null;
  }

  return { ...combine(matched, defaultOutcome), matched_rules: matched.map((r) => r.id), facts };
}

/** "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: a=1, b=true." */
export function explain(decision, reason_codes, matched_rules, facts) {
  const by = matched_rules.length ? `by ${matched_rules.join(', ')}` : 'by default';
  const f = Object.entries(facts || {}).map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v) : v}`);
  return `${decision} ${by} (${reason_codes.join(', ')})${f.length ? `; facts: ${f.join(', ')}` : ''}.`;
}

export const _test = { evalCond, applyOp, getFact };
