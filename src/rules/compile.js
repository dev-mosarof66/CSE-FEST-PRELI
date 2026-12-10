// Deterministic rule compiler (CONTRACT.md §9, RL §1.7): turn each rule's English `text`
// into the AST { id, priority, enabled, when, then:{decision,reason,freeze}, stop }.
// No network, no model: a hand-written parser over the desk's published wording conventions.
//
// Pipeline per rule:  text -> parseOutcome (decision/reason/freeze/stop)
//                          -> stripOutcome (condition text only)
//                          -> parseCondition (all/any/not tree, convention grouping words)
//                          -> parseLeaf (resolveFact + parseOp) for each leaf.

import { FEATURE_SPECS } from './keywords.js';
import { geminiCompile, geminiEnabled } from './gemini.js';

// =============================================================================
// Outcome
// =============================================================================
const REASONS = [
  [/\baccount takeover\b/i, 'ACCOUNT_TAKEOVER'],
  [/\bmule activity\b/i, 'MULE_ACTIVITY'],
  [/\bsocial engineering scam\b/i, 'SOCIAL_ENGINEERING_SCAM'],
  [/\bcard testing\b/i, 'CARD_TESTING'],
  [/\bdormant reactivation\b/i, 'DORMANT_REACTIVATION'],
  [/\bno fraud reason\b/i, 'NONE'],
];

const OBJ = '(?:it|this|them|this one|the (?:transfer|payment|transaction|event|money|cash-?out|card payment|bill payment))';
// Outcome verbs with their object (or passive): "decline it", "hold it for the analysts", "it is declined".
const VERBS_STRONG = [
  ['DECLINE', new RegExp(`\\bdeclin(?:e|es|ing)\\s+${OBJ}\\b|\\b(?:is|be|gets?|got|was)\\s+declined\\b`, 'i')],
  ['HOLD', new RegExp(`\\bhold(?:s|ing)?\\s+${OBJ}\\b|\\b(?:is|be|gets?|got|was)\\s+held\\b|\\bhold(?:s|ing)?\\b[^.,;]*\\bfor the analysts\\b`, 'i')],
  ['APPROVE', new RegExp(`\\bapprov(?:e|es|ing)\\s+${OBJ}\\b|\\b(?:is|be|gets?|got|was)\\s+approved\\b`, 'i')],
];
const VERBS = [
  ['DECLINE', /\bdeclin(?:e|es|ed|ing)\b/i],
  ['HOLD', /\b(?:hold(?:s|ing)?|held)\b/i],
  ['APPROVE', /\bapprov(?:e|es|ed|ing)\b/i],
];

function firstVerb(text, table) {
  let best = null;
  for (const [d, re] of table) {
    const m = re.exec(text);
    if (m && (best === null || m.index < best.idx)) best = { d, idx: m.index };
  }
  return best;
}

const STOP_RE = /(?:don'?t|do not|doesn'?t|does not|never|not|without)\s+check(?:ing|s)?\s+any\s+(?:further|more|other)\s+rules/i;
const CONTINUE_RE = /\b(?:keep|keeps|keeping|continue|continues|continuing)\s+(?:on\s+)?checking\s+the\s+rest\b/i;

function parseOutcome(text) {
  const best = firstVerb(text, VERBS_STRONG) || firstVerb(text, VERBS);
  if (!best) return null;

  let reason = 'NONE';
  for (const [re, code] of REASONS) if (re.test(text)) { reason = code; break; }

  const freeze = /\bfreez(?:e|es|ing)\s+the account\b|\bthe account (?:is|gets|will be) frozen\b/i.test(text);

  let stop = false;
  if (STOP_RE.test(text)) stop = true;
  else if (CONTINUE_RE.test(text)) stop = false;

  return { decision: best.d, reason, freeze: best.d === 'DECLINE' ? freeze : false, stop };
}

// =============================================================================
// Text helpers (quote-aware)
// =============================================================================

/** Apply fn only to the parts of `s` that are outside double quotes. */
function outsideQuotes(s, fn) {
  const parts = s.split(/("[^"]*")/);
  return parts.map((p, i) => (i % 2 === 1 ? p : fn(p))).join('');
}

/** Remove outcome wording and filler, leaving only the condition. */
function stripOutcome(text) {
  return outsideQuotes(` ${text} `, (t) => {
    let s = t;
    // bridges that introduce a spoken list ("hold" here means "are true", not the outcome)
    s = s.replace(/\b(?:when|if|where)?\s*(?:these\s+|the following\s+)?(two|three|four|five|six) things\s*(?:all\s+)?(?:(?:come together|are (?:all )?true|hold|happen(?: together)?|are (?:all )?met|apply)\s*:?|:)/gi, ' $1 things: ');
    s = s.replace(/\b(all of (?:these|the following)|any one of (?:these|the following)|any of (?:these|the following)|each of (?:these|the following)|every one of (?:these|the following))\s+(?:things\s+)?(?:all\s+)?(?:hold|holds|are true|is true|apply|applies|are met|is met)\s*:/gi, '$1:');
    // passive decision forms
    s = s.replace(/\b(?:it|this|the (?:transfer|payment|transaction|event|money))\s+(?:is|gets|should be|must be|will be)\s+(?:declined|held|approved)(?:\s+for the analysts)?/gi, ' ');
    // active decision forms
    s = s.replace(/\b(?:then\s+|so\s+)?(?:declin(?:e|es|ed|ing)|hold(?:s|ing)?|held|approv(?:e|es|ed|ing))\b(?:\s+(?:it|this|them|the (?:transfer|payment|transaction|event|money)))?(?:\s+for the analysts)?/gi, ' ');
    // reason
    s = s.replace(/\bas (?:an? |a case of |the )?(?:account takeover|mule activity|social engineering scam|card testing|dormant reactivation)\b/gi, ' ');
    s = s.replace(/\b(?:account takeover|mule activity|social engineering scam|card testing|dormant reactivation)\b/gi, ' ');
    s = s.replace(/\b(?:with|for|giving|and)?\s*no fraud reason\b/gi, ' ');
    // freeze
    s = s.replace(/,?\s*(?:and\s+)?(?:also\s+)?freez(?:e|es|ing)\s+the account\b/gi, ' ');
    s = s.replace(/,?\s*(?:and\s+)?the account (?:is|gets|will be) frozen\b/gi, ' ');
    // stop / continue
    s = s.replace(/,?\s*(?:and\s+)?(?:don'?t|do not|doesn'?t|does not|never|not|without)\s+check(?:ing|s)?\s+any\s+(?:further|more|other)\s+rules\b/gi, ' ');
    s = s.replace(/,?\s*(?:and\s+)?(?:keep|keeps|keeping|continue|continues|continuing)\s+(?:on\s+)?checking\s+the\s+rest(?:\s+of the rules)?\b/gi, ' ');
    s = s.replace(/\b(?:once|if|when)\s+(?:that|this|it|the rule)\s+matches,?/gi, ' ');
    // filler that joins a group to what came before
    s = s.replace(/\bon top of (?:both|all|each) of (?:those|these|that|them),?/gi, ' ');
    s = s.replace(/\bon top of (?:that|this|those|these),?/gi, ' ');
    s = s.replace(/\bin addition(?: to (?:those|that|both))?,?/gi, ' ');
    // sentence periods (not decimal — numbers are whole)
    s = s.replace(/\.(?=\s|$)/g, ' ');
    return s;
  })
    .replace(/\s+/g, ' ')
    .replace(/(?:\s*,\s*){2,}/g, ', ')
    .replace(/^[\s,;:]+/, '')
    .replace(/[\s,;:]+$/, '')
    .replace(/\s*,?\s*\b(?:then|so)$/i, '')
    .trim();
}

// Event-kind enumerations inside ONE leaf ("transfers or MFS cash-outs") are not connectives.
const EVENT_NOUN_END = /(?:transfers?|cash-?outs?|log-?ins?|logins?|logged[ -]in|payments?|swaps?|changes?|resets?|credits?|remittances?)\s*$/i;
const EVENT_NOUN_START = /^\s*(?:made |sent |did |paid |used |tried )?(?:an? |the )?(?:mfs |card |bill |incoming |salary |sim |device |password )?(?:transfers?|cash-?outs?|log-?ins?|logins?|logged[ -]in|payments?|swaps?|changes?|resets?|credits?|remittances?)\b/i;
// Where a new condition (not another list value) begins.
const COND_START = /^\s*(?:the (?!number\b|string\b)|it\b|it'?s\b|its\b|their\b|they\b|this\b|these\b|either\b|both\b|all of\b|any (?:one )?of\b|each of\b|every\b|whether\b|there\b|neither\b)/i;
const LIST_OP_AT = /^(?:is|are) (?:one|none) of\b|^contains? any of\b/;

/**
 * Split on connective strings at top level. Never splits:
 *  - inside (...) or "..."
 *  - "X or more" / "X or less" (boundaries)
 *  - the connective owned by an open "both ... and" / "either ... or" bracket
 *  - between event kinds of one description ("transfers or MFS cash-outs")
 *  - inside a membership list ("is one of NPSB, BEFTN, or RTGS") unless a new condition starts
 *  - before ", ignoring case"
 */
// Every connective, longest first: brackets must see all of them, whichever split is running.
const CONNECTIVES = ['; and ', ', and ', '; or ', ', or ', ' and ', ' or '];

function sepGuardsOk(text, low, last, i, sep, inList) {
  const rest = low.slice(i + sep.length);
  const before = low.slice(last, i);
  const isOr = /\bor\b/.test(sep);
  if (isOr && /^\s*(?:more|less)\b/.test(rest)) return false; // "X or more"
  if (isOr && /\bmissing\s*$/.test(before) && /^\s*null\b/.test(rest)) return false; // "missing or null"
  if (/^[a-z]/.test(sep) && i > 0 && /[a-z0-9]/.test(low[i - 1])) return false;
  if (/[a-z]$/.test(sep) && /^[a-z0-9]/.test(rest)) return false;
  if (/^\s*ignoring case\b/.test(rest)) return false;
  if (/^\s*"/.test(rest) && /"\s*$/.test(text.slice(last, i))) return false; // "A", "B", and "C"
  if (EVENT_NOUN_END.test(before) && EVENT_NOUN_START.test(rest)) return false; // "transfers or logins"
  if (inList && !COND_START.test(rest)) return false; // "is one of NPSB, BEFTN, or RTGS"
  return true;
}

function splitTop(text, seps) {
  const low = text.toLowerCase();
  const parts = [];
  const pend = []; // open both/either brackets: the connective each one owns
  let depth = 0;
  let inQ = false;
  let inList = false;
  let last = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') { inQ = !inQ; continue; }
    if (inQ) continue;
    if (ch === '(') { depth++; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); continue; }
    if (depth > 0) continue;

    const atWord = i === 0 || !/[a-z0-9']/.test(low[i - 1]);
    if (atWord) {
      const tail = low.slice(i);
      if (/^both\b(?!\s+(?:ends?|sides?|of|times)\b)/.test(tail)) pend.push('and');
      else if (/^either\b(?!\s+(?:ends?|sides?|of|way)\b)/.test(tail)) pend.push('or');
      if (LIST_OP_AT.test(tail)) inList = true;
    }

    // 1) a connective owned by an open bracket is consumed, never split on
    const conn = CONNECTIVES.find((c) => low.startsWith(c, i) && sepGuardsOk(text, low, last, i, c, inList));
    if (conn && pend.length) {
      const kind = /\band\b/.test(conn) ? 'and' : 'or';
      if (pend[pend.length - 1] === kind) { pend.pop(); i += conn.length - 1; continue; }
    }
    // 2) otherwise split on the requested separators
    const sep = seps.find((s) => low.startsWith(s, i) && sepGuardsOk(text, low, last, i, s, inList));
    if (!sep) continue;
    parts.push(text.slice(last, i));
    last = i + sep.length;
    i = last - 1;
    inList = false;
  }
  parts.push(text.slice(last));
  return parts.map((p) => p.trim()).filter(Boolean);
}

// =============================================================================
// Values
// =============================================================================
function parseScalar(raw) {
  const s = raw.trim().replace(/^[\s:,]+/, '').replace(/[\s.;,]+$/, '');
  let m;
  if ((m = /^the string\s+"([^"]*)"/i.exec(s))) return m[1];
  if ((m = /^"([^"]*)"/.exec(s))) return m[1];
  if ((m = /^(?:the number\s+)?(-?\d+)\b(?![-+])/i.exec(s))) return Number(m[1]);
  if ((m = /^(true|false)\b/i.exec(s))) return m[1].toLowerCase() === 'true';
  if ((m = /^null\b/i.exec(s))) return null;
  if ((m = /"([^"]*)"/.exec(s))) return m[1];
  return s;
}

function parseList(raw) {
  let s = raw.trim().replace(/^these\s*:?\s*/i, '').replace(/[.;]+$/, '').trim();
  if (/^an empty list\b|^one of an empty list|^none of an empty list|^an empty set/i.test(s)) return [];
  if (/^(?:empty|nothing)\b/i.test(s)) return [];
  const quoted = [...s.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  if (quoted.length) return quoted;
  return s.split(/\s*,\s*(?:and\s+|or\s+)?|\s+and\s+|\s+or\s+/i).map((x) => x.trim()).filter(Boolean).map(parseScalar);
}

// =============================================================================
// Operators
// =============================================================================
function lastIntBefore(text, idx) {
  const nums = [...text.slice(0, idx).matchAll(/-?\d+/g)];
  return nums.length ? Number(nums[nums.length - 1][0]) : null;
}

/** @returns {{op, value}|null} */
function parseOp(phrase) {
  const t = phrase;
  const low = t.toLowerCase();
  let m;

  if (/\b(?:is|are|was) missing or null\b|\bmissing or null\b/.test(low)) return { op: 'is_missing', value: null };

  if ((m = /contains? any of (?:these|the following)?,?\s*(?:ignoring case)?\s*:?\s*(.*)$/i.exec(t))) {
    return { op: 'contains_any', value: parseList(m[1]) };
  }
  if ((m = /\b(?:is|are) none of\b\s*(.*)$/i.exec(t))) return { op: 'not_in', value: parseList(m[1]) };
  if ((m = /\b(?:is|are) one of\b\s*(.*)$/i.exec(t))) return { op: 'in', value: parseList(m[1]) };

  // Boundaries. A feature description may itself carry a threshold ("payments of at least
  // 10000 Taka ... is 2 or more"); the rule's comparison is always the LAST boundary said.
  const cands = [];
  const scan = (re, op, valueFrom) => {
    for (const mm of low.matchAll(re)) {
      const v = valueFrom(mm);
      if (v !== null && v !== undefined && !Number.isNaN(v)) cands.push({ idx: mm.index, op, value: v });
    }
  };
  const N = '(?:the number\\s+)?(-?\\d+)';
  scan(new RegExp(`\\bat least\\s+${N}`, 'g'), 'gte', (mm) => Number(mm[1]));
  scan(new RegExp(`\\bno more than\\s+${N}`, 'g'), 'lte', (mm) => Number(mm[1]));
  scan(new RegExp(`\\bno less than\\s+${N}`, 'g'), 'gte', (mm) => Number(mm[1]));
  scan(new RegExp(`(?<!\\bno )\\bmore than\\s+${N}`, 'g'), 'gt', (mm) => Number(mm[1]));
  scan(new RegExp(`(?<!\\bno )\\bless than\\s+${N}`, 'g'), 'lt', (mm) => Number(mm[1]));
  scan(/\bor more\b/g, 'gte', (mm) => lastIntBefore(low, mm.index));
  scan(/\bor less\b/g, 'lte', (mm) => lastIntBefore(low, mm.index));
  if (cands.length) {
    cands.sort((a, b) => a.idx - b.idx);
    const c = cands[cands.length - 1];
    return { op: c.op, value: c.value };
  }

  if ((m = /\b(?:is|are|was) (?:not equal to|something other than|different from)\s+(.+)$/i.exec(t))) return { op: 'neq', value: parseScalar(m[1]) };
  if ((m = /\bdoes not equal\s+(.+)$/i.exec(t))) return { op: 'neq', value: parseScalar(m[1]) };
  if ((m = /\b(?:is equal to|equals|is exactly)\s+(.+)$/i.exec(t))) return { op: 'eq', value: parseScalar(m[1]) };
  if ((m = /\b(?:is|are|was)\s+(true|false|null)\b/i.exec(t))) {
    const v = m[1].toLowerCase();
    return v === 'null' ? { op: 'is_missing', value: null } : { op: 'eq', value: v === 'true' };
  }
  if ((m = /\b(?:is|was|are|reads|says)\s+(the string\s+"[^"]*"|"[^"]*")/i.exec(t))) return { op: 'eq', value: parseScalar(m[1]) };
  if ((m = /\b(?:is|was)\s+(?:the number\s+)?(-?\d+)\b(?!\s*(?:minutes?|days?|taka|or\b))/i.exec(t))) return { op: 'eq', value: Number(m[1]) };
  // An open-text value is always quoted; a lone quoted value with no other operator is equality.
  const quoted = [...t.matchAll(/"([^"]*)"/g)];
  if (quoted.length === 1) return { op: 'eq', value: quoted[0][1] };
  return null;
}

// =============================================================================
// Fact resolution
// =============================================================================
const SEGMENT_WORDS = [
  [/\bexpat famil(?:y|ies)\b|\bexpat_family\b/i, 'EXPAT_FAMILY'],
  [/\belderly\b/i, 'ELDERLY'],
  [/\bstudents?\b/i, 'STUDENT'],
  [/\bsalaried\b/i, 'SALARIED'],
  [/\bbusiness(?:es)?\b(?! days)/i, 'BUSINESS'],
  [/\bgeneral\b(?! rule)/i, 'GENERAL'],
];
const RAILS = ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'];
const AGE_BANDS = ['18-25', '26-35', '36-45', '46-59', '60+'];
const TYPE_WORDS = [
  [/\bmfs cash-?outs?\b|\bcash-?outs?\b/i, 'MFS_CASHOUT'],
  [/\bcard payments?\b|\bcard transactions?\b/i, 'CARD_TXN'],
  [/\bbill payments?\b/i, 'BILL_PAY'],
  [/\btransfers?\b/i, 'TRANSFER'],
  [/\bsalary credits?\b/i, 'SALARY_CREDIT'],
  [/\b(?:incoming )?remittances?\b/i, 'REMITTANCE_IN'],
];

function filterTagOf(name) {
  if (/fail/.test(name)) return 'fail';
  if (name === 'f.mins_since_login') return 'ok';
  if (/small_card/.test(name)) return 'small';
  if (/dev_big/.test(name)) return 'big';
  if (/out_new_sum/.test(name)) return 'new';
  return null;
}

const FEATURE_INDEX = Object.entries(FEATURE_SPECS).map(([name, spec]) => ({
  name,
  window: spec.window,
  key: spec.key,
  events: spec.events,
  agg: spec.agg.kind,
  cur: !!spec.cur,
  filterTag: filterTagOf(name),
}));

function detectWindow(low) {
  const m = /(\d+)[\s-]*minutes?\b/.exec(low);
  return m ? Number(m[1]) : null;
}

const OUT4 = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];
function detectEvents(low) {
  if (/outgoing payments?/.test(low)) return new Set(OUT4);
  const s = new Set();
  if (/\bcard payments?\b|\bcard transactions?\b|\bcard (?:was|is) used\b/.test(low)) s.add('CARD_TXN');
  if (/\bcash-?outs?\b|\bmfs\b/.test(low)) s.add('MFS_CASHOUT');
  if (/\bbill payments?\b|\bbills?\b(?! category)/.test(low)) s.add('BILL_PAY');
  if (/\btransfers?\b|\bsent money\b/.test(low)) s.add('TRANSFER');
  if (/\blog(?:ged|s)?[ -]?in\b|\blogins?\b/.test(low)) s.add('LOGIN');
  if (s.size === 4) return new Set(OUT4);
  return s;
}

function detectKey(low) {
  if (/\bsame payee\b|\bsame counterparty\b|\bsame (?:receiving|destination) account\b|\bpayee account\b|\bto (?:this|that|the) (?:same )?payee\b/.test(low)) return 'cp_account_id';
  if (/\bsame card\b|\bthis card\b/.test(low)) return 'card_id';
  if (/\bsame device\b|\bthis device\b|\bthat device\b/.test(low)) return 'device_id';
  if (/\bsame customer\b|\bthis customer\b/.test(low)) return 'customer_id';
  if (/\bsame account\b|\bthis account\b|\bthe account\b/.test(low)) return 'account_id';
  return null;
}

function inferKey(low, events) {
  if (/\bpayee\b/.test(low)) return 'cp_account_id';
  if (/\bdevice\b/.test(low) && !/different devices/.test(low)) return 'device_id';
  if (events.size === 1 && events.has('CARD_TXN')) return 'card_id';
  if ([...events].every((e) => e === 'LOGIN')) return 'customer_id';
  if (/\bcustomer\b|\bthey\b|\btheir\b/.test(low) && !/\baccount\b/.test(low)) return 'customer_id';
  return 'account_id';
}

function detectAgg(low) {
  if (/\b(?:number|count) of different\b|\bhow many different\b|\bdifferent (?:values|agents|accounts|senders|devices|customers|people|payers)\b|\bdistinct\b/.test(low)) return 'distinct';
  if (/\bsum\b|\btotal\b|\badded up\b|\bcombined\b/.test(low)) return 'sum';
  if (/\blargest\b|\bhighest\b|\bbiggest\b|\bmaximum\b|\bgreatest\b|\blargest single\b/.test(low)) return 'max';
  if (/\b(?:number|count) of\b|\bhow many\b|\btimes\b/.test(low)) return 'count';
  return null;
}

function detectFilter(low) {
  if (/\bfail(?:ed|ing|s)?\b|\bunsuccessful\b|\bdid not (?:succeed|work)\b|\bdidn'?t (?:succeed|work)\b/.test(low)) return 'fail';
  if (/\bsuccessful(?:ly)?\b|\bthat (?:worked|succeeded)\b/.test(low)) return 'ok';
  if (/\b(?:at most|no more than) 100\b|\b100 (?:taka )?or less\b|\bsmall\b/.test(low)) return 'small';
  if (/\bat least 10000\b|\b10000 (?:taka )?or more\b|\bbig\b|\blarge\b/.test(low)) return 'big';
  if (/\bnever paid\b|\bnew payees?\b|\bhas not paid before\b|\bnot paid before\b/.test(low)) return 'new';
  return null;
}

function detectCur(low) {
  return /\bincluding this(?: one| event| transfer| payment)?\b|\bthis (?:one|event|transfer|payment|cash-?out) (?:included|also counts|counted|too)\b|\bcounting this(?: one)?\b|\balong with this(?: one)?\b|\bthis one included\b/.test(low);
}

function sameSet(a, b) {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/** Generic windowed aggregate feature (count/distinct/sum/max). */
function matchFeature(low) {
  let agg = detectAgg(low);
  const win = detectWindow(low);
  const events = detectEvents(low);
  if (!agg) {
    if (win !== null && events.size) agg = 'count'; // "sent 1 or more outgoing payments in the 10 minutes"
    else return null;
  }
  if (win === null) return null; // every aggregate feature has a finite window
  const explicitKey = detectKey(low);
  const inferred = explicitKey || inferKey(low, events);
  const filt = detectFilter(low);
  const cur = detectCur(low);

  let cands = FEATURE_INDEX.filter((f) => {
    if (f.agg !== agg) return false;
    if (f.window !== win) return false;
    if (events.size && !sameSet(events, f.events)) return false;
    return true;
  });
  if (!cands.length) return null;
  // filter must agree (a "failed" count is never a plain count, and vice versa)
  const byFilter = cands.filter((f) => f.filterTag === filt);
  if (byFilter.length) cands = byFilter;
  else if (filt === 'big' || filt === 'small') {
    const plain = cands.filter((f) => f.filterTag === null); // "big"/"small" words without a threshold feature
    if (plain.length) cands = plain;
  }
  if (cands.length > 1 && explicitKey) {
    const k = cands.filter((f) => f.key === explicitKey);
    if (k.length) cands = k;
  }
  if (cands.length > 1) {
    const k = cands.filter((f) => f.key === inferred);
    if (k.length) cands = k;
  }
  if (cands.length > 1) {
    const c = cands.filter((f) => f.cur === cur);
    if (c.length) cands = c;
  }
  return cands[0].name;
}

/** "minutes since the latest X" features. */
function matchMinsSince(low) {
  if (/\bsim\b.*\bswap|\bswap(?:ped)?\b.*\bsim\b|\bsim[- ]swap|\bsim(?: card)?\b.*\breplac/.test(low)) return 'f.mins_since_sim_swap';
  // Only genuine elapsed-time wording. "in the N minutes before this one" is a WINDOW, not "since".
  const sinceWords = /\bago\b|\bsince\b|\bminutes? (?:have |had )?(?:passed|gone by|elapsed)\b/.test(low);
  if (!sinceWords) return null;
  if (/\bpassword\b.*\breset\b|\breset\b.*\bpassword\b/.test(low)) return 'f.mins_since_reset';
  if (/\bdevice change\b|\bchanged (?:their |the )?device\b|\bdevice (?:was )?changed\b|\bmoved (?:the account )?to a new device\b/.test(low)) return 'f.mins_since_device_change';
  if (/\bfail(?:ed|ing)?\b.*\blog|\blog.*\bfail|\bunsuccessful log/.test(low)) return 'f.mins_since_fail';
  if (/\b(?:successful(?:ly)?|last) log(?:ged)?[ -]?in\b|\blogged in successfully\b|\blast login\b/.test(low)) return 'f.mins_since_login';
  if (/\boutgoing payments?\b|\blast (?:transfer|payment|cash-?out)\b/.test(low)) return 'f.mins_since_out';
  return null;
}

/** "the X of the latest earlier Y" features. */
function matchLatest(low) {
  const recent = /\b(?:latest|last|previous|most recent|prior)\b/.test(low);
  if (!recent) return null;
  if (/\bmemo\b/.test(low)) {
    if (/\bcash-?outs?\b|\bmfs\b|\boutgoing\b/.test(low)) return 'f.last_out_memo';
    return 'f.last_memo';
  }
  if (/\bpassword reset\b|\breset\b/.test(low) && /\bmethod\b|\bhow\b|\bby\b|\bvia\b|\bthrough\b|\bdone\b/.test(low)) return 'f.last_reset_method';
  if (/\bdevice change\b|\bchanged\b/.test(low) && /\bnew device\b|\bchanged? (?:was |is )?to\b|\bmoved to\b|\bdevice (?:id|it)\b/.test(low)) return 'f.new_device';
  return null;
}

/** @returns {string|{fact, forceValue}|null} */
function resolveFact(phrase) {
  const low = phrase.toLowerCase();

  // 1) explicit windowed aggregates (wording like "number of", "sum", "largest", "different", "times")
  if (detectAgg(low)) {
    const f = matchFeature(low);
    if (f) return f;
  }

  // 2) payee built-ins
  if (/\bbenefici/.test(low)) return 'counterparty.mins_since_beneficiary_add';
  if (/\bconfirmed\b.*\bfraud|\bfraud(?:ster)?\b.*\bconfirmed\b|\bknown fraudster\b|\bconfirmed fraudster\b/.test(low)) return 'counterparty.confirmed_fraud';
  if (/\bfirst paid\b|\bfirst (?:sent|transferred) (?:money )?to\b/.test(low)) return 'counterparty.first_seen_days';
  if (/\bnever paid\b|\bnot paid (?:this payee |them )?before\b|\bnew payee\b|\bpaid (?:this payee |them )?before\b|\balready paid\b|\bknown payee\b|\bpayee is new\b/.test(low)) return 'counterparty.is_new';

  // 3) "minutes since" / "latest earlier" features
  const ms = matchMinsSince(low);
  if (ms) return ms;
  const lt = matchLatest(low);
  if (lt) return lt;

  // 4) other built-ins
  if (/\bcould still spend\b|\bavailable balance\b|\baccount balance\b|\bthe balance\b|\bbalance (?:of|on|in) the account\b/.test(low)) return 'account.balance';
  if (/\bper ?cent(?:age)?\b|%/.test(low) && /\bmonthly\b|\bmonth\b/.test(low)) return 'txn.amount_pct_of_monthly_avg';
  if (/\bhour\b/.test(low)) return 'txn.hour';
  if (/\b(?:home|usual) (?:city|district|place|area|geo|location)\b|\bat home\b|\baway from home\b|\bwhere (?:they|the customer) usually\b/.test(low) && !/"/.test(phrase)) return 'txn.geo_is_home';

  // 5) aggregates with inferred count ("sent 1 or more outgoing payments in the 10 minutes ...")
  const f2 = matchFeature(low);
  if (f2) return f2;

  // 6) event fields
  if (/\bpayee'?s? bank\b|\bbank of the payee\b|\bpayee banks? (?:with|at)\b/.test(low)) return 'event.counterparty.bank';
  if (/\bpayee'?s? name\b|\bname of the payee\b/.test(low)) return 'event.counterparty.name';
  if (/\bpayee'?s? account\b|\bpayee account (?:id|number)\b|\baccount of the payee\b/.test(low)) return 'event.counterparty.account_id';
  if (/\bbeneficiary'?s? (?:account|bank|name)\b/.test(low)) {
    if (/bank/.test(low)) return 'event.beneficiary.bank';
    if (/name/.test(low)) return 'event.beneficiary.name';
    return 'event.beneficiary.account_id';
  }
  if (/\bmemo\b/.test(low)) return 'event.memo';
  if (/\bamount\b/.test(low) && !/\bmonthly\b/.test(low)) return 'event.amount';
  if (/\brail\b|\bsent (?:by|over|via|through|on)\b/.test(low) || RAILS.some((r) => new RegExp(`\\b${r}\\b`, 'i').test(phrase))) return 'event.rail';
  if (/\bage band\b|\baged\b|\bage\b|\byears old\b/.test(low) || AGE_BANDS.some((b) => low.includes(b))) return 'event.customer.age_band';
  if (/\bsegment\b/.test(low) || SEGMENT_WORDS.some(([re]) => re.test(phrase))) return 'event.customer.segment';
  if (/\bentry mode\b|\bonline\b|\bpoint of sale\b|\bpos\b|\bin person\b/.test(low)) return 'event.entry_mode';
  if (/\bmerchant'?s? country\b|\bcountry of the merchant\b|\bmerchant (?:is )?(?:based|located) in\b/.test(low)) return 'event.merchant.country';
  if (/\bmerchant'?s? category\b|\bwhat the merchant sells\b|\bmerchant sells\b|\bkind of merchant\b/.test(low)) return 'event.merchant.category';
  if (/\bmerchant\b/.test(low)) return 'event.merchant.id';
  if (/\bbiller\b|\bkind of bill\b|\bbill category\b|\bwhat kind of bill\b|\bbill (?:is |was )?for\b|\bbill type\b|\btype of bill\b/.test(low)) return 'event.biller_category';
  if (/\bsource country\b|\bcountry (?:it|the remittance|the money) came from\b|\bremittance came from\b|\bsent from abroad\b/.test(low)) return 'event.source_country';
  if (/\bwho paid the salary\b|\bsalary (?:source|payer)\b|\bpaid by\b|\bemployer\b/.test(low)) return 'event.source';
  if (/\breset method\b|\bmethod\b|\breset (?:by|via|through)\b/.test(low)) return 'event.method';
  if (/\bagent\b/.test(low)) return 'event.agent_id';
  if (/\bcard (?:id|number)\b|\bthe card used\b|\bthe card is\b/.test(low)) return 'event.card_id';
  if (/\baccount (?:was )?opened\b|\baccount age\b|\baccount is \S+ days old\b|\bold the account is\b/.test(low)) return 'event.customer.account_age_days';
  if (/\blast active\b|\blast activity\b|\binactive\b|\bdormant\b|\bdays since .*active\b/.test(low)) return 'event.customer.last_active_days';
  if (/\baverage monthly\b|\bmonthly average\b/.test(low)) return 'event.customer.avg_monthly_out';
  if (/\b(?:home|usual) (?:city|district|geo)\b/.test(low)) return 'event.customer.home_geo';
  if (/\bcustomer(?:'s)? (?:id|is)\b/.test(low) && /"C-/.test(phrase)) return 'event.customer.id';
  if (/\bown account\b|\baccount id\b|\bfrom account\b/.test(low) || /\baccount (?:is|was) "A-/i.test(phrase)) return 'event.account_id';
  if (/\blog(?:in|ged in)? (?:worked|succeeded|was successful)\b|\bsuccess\b/.test(low)) return 'event.success';
  if (/\bdevice\b/.test(low)) return 'event.device_id';
  if (/\bgeo\b|\bcity\b|\bdistrict\b|\bmade (?:in|from)\b|\bwhere (?:the|this) (?:event|transfer|payment|cash-?out) (?:was|is) made\b/.test(low)) return 'event.geo';

  // 7) event type ("it's a card payment", "the event is a transfer")
  if (/\b(?:it'?s|it is|this is|the event is|the event type is|type is) (?:an? )?/.test(low)) {
    for (const [re, v] of TYPE_WORDS) if (re.test(low)) return { fact: 'event.type', forceValue: v };
  }
  return null;
}

// Normalise plain-word enum values to their published codes.
function mapEnum(fact, v) {
  if (typeof v !== 'string') return v;
  const s = v.trim();
  switch (fact) {
    case 'event.rail': { const r = RAILS.find((x) => x.toLowerCase() === s.toLowerCase()); return r || s; }
    case 'event.customer.segment':
      for (const [re, code] of SEGMENT_WORDS) if (re.test(s)) return code;
      return s.toUpperCase() === s ? s : s;
    case 'event.customer.age_band': {
      const b = AGE_BANDS.find((x) => s.includes(x));
      if (b) return b;
      if (/60/.test(s)) return '60+';
      return s;
    }
    case 'event.entry_mode':
      if (/point of sale|^pos$|in person/i.test(s)) return 'POS';
      if (/online/i.test(s)) return 'ONLINE';
      return s;
    case 'event.verdict':
      if (/fraud/i.test(s)) return 'FRAUD';
      if (/legit/i.test(s)) return 'LEGIT';
      return s;
    case 'event.type':
      for (const [re, code] of TYPE_WORDS) if (re.test(s)) return code;
      return s;
    default:
      return s;
  }
}

/** Value implied by a predicate-style leaf for an enum field ("sent by RTGS", "elderly customers"). */
function impliedEnum(fact, low) {
  if (fact === 'event.rail') { for (const r of RAILS) if (new RegExp(`\\b${r.toLowerCase()}\\b`).test(low)) return r; }
  if (fact === 'event.customer.segment') { for (const [re, code] of SEGMENT_WORDS) if (re.test(low)) return code; }
  if (fact === 'event.entry_mode') { if (/point of sale|\bpos\b|in person/.test(low)) return 'POS'; if (/online/.test(low)) return 'ONLINE'; }
  if (fact === 'event.customer.age_band') {
    for (const b of ['18-25', '26-35', '36-45', '46-59']) if (low.includes(b)) return b;
    if (/60\+|60 or (?:more|older|over)|aged 60|60 and (?:over|above)/.test(low)) return '60+';
  }
  return null;
}

/** For boolean predicate leaves: does the wording negate the fact's positive sense? */
function booleanSense(fact, low) {
  switch (fact) {
    case 'counterparty.is_new':
      if (/\bnever paid\b|\bnew payee\b|\bnot paid (?:this payee |them )?before\b|\bpayee is new\b/.test(low)) return true;
      if (/\balready paid\b|\bpaid (?:this payee |them )?before\b|\bknown payee\b|\bnot (?:a )?new\b/.test(low)) return false;
      return true;
    case 'counterparty.confirmed_fraud':
      return !/\bnot\b|\bnever\b|\bisn'?t\b|\bhasn'?t\b|\bno\b/.test(low);
    case 'txn.geo_is_home':
      return !/\boutside\b|\baway from\b|\bnot (?:in|at|from)\b|\bother than\b|\belsewhere\b|\bisn'?t\b|\bwasn'?t\b/.test(low);
    case 'event.success':
      return !/\bfail|\bunsuccessful\b|\bdid not\b|\bdidn'?t\b|\bnot\b/.test(low);
    default:
      return !/\bnot\b|\bnever\b|\bisn'?t\b|\bwasn'?t\b/.test(low);
  }
}

const BOOLEAN_FACTS = new Set(['counterparty.is_new', 'counterparty.confirmed_fraud', 'txn.geo_is_home', 'event.success']);

// =============================================================================
// Leaf
// =============================================================================
function parseLeaf(phrase) {
  const body = phrase.trim().replace(/^(?:and|or|both|either|that|where|also|whether)\s+/i, '').trim();
  const low = body.toLowerCase();

  const resolved = resolveFact(body);
  let fact = typeof resolved === 'string' ? resolved : resolved?.fact;
  const forced = resolved && typeof resolved === 'object' ? resolved.forceValue : undefined;

  let opv = parseOp(body);

  // age band spoken as "aged 60 or more" is an equality on "60+", not a numeric comparison
  if (fact === 'event.customer.age_band' && opv && ['gte', 'gt', 'lte', 'lt'].includes(opv.op)) {
    const ev = impliedEnum(fact, low);
    opv = ev ? { op: 'eq', value: ev } : opv;
  }

  if (!fact) {
    if (!opv) return null;
    fact = 'unknown.unresolved'; // not in the keyword table: reads as missing (RL §1.6 item 5)
  }

  if (!opv) {
    if (forced !== undefined) opv = { op: 'eq', value: forced };
    else {
      const ev = impliedEnum(fact, low);
      if (ev !== null) opv = { op: 'eq', value: ev };
      else if (BOOLEAN_FACTS.has(fact)) opv = { op: 'eq', value: booleanSense(fact, low) };
      else opv = { op: 'eq', value: true };
    }
  }

  // enum value normalisation for eq/neq/in/not_in
  if (['eq', 'neq'].includes(opv.op)) opv = { op: opv.op, value: mapEnum(fact, opv.value) };
  if (['in', 'not_in'].includes(opv.op) && Array.isArray(opv.value)) opv = { op: opv.op, value: opv.value.map((v) => mapEnum(fact, v)) };

  return { fact, op: opv.op, value: opv.value };
}

// =============================================================================
// Condition tree
// =============================================================================
const AND_SEPS = [', and ', '; and ', ';', ' and '];
const OR_SEPS = [', or ', '; or ', ' or '];
const LIST_SEPS = ['; and ', '; or ', ';', ', and ', ', or ', ', ', ' and ', ' or '];
const GROUP_START = /^(?:both|either|it is not the case that|all of|any (?:one )?of|each of|every one of|at least one of|(?:two|three|four|five|six) things)\b/i;
const HEADER = '(?:all of (?:these|the following)|every one of (?:these|the following)|each of (?:these|the following)|any one of (?:these|the following)|any of (?:these|the following)|at least one of (?:these|the following)|(?:two|three|four|five|six) things)';

const isFragment = (p) => !GROUP_START.test(p) && resolveFact(p) === null && parseOp(p) === null;

/** Items of a headed list; a piece that names nothing and compares nothing rejoins its neighbour. */
function splitList(text) {
  const raw = splitTop(text.trim(), LIST_SEPS);
  const out = [];
  for (const p of raw) {
    if (out.length && isFragment(p)) out[out.length - 1] = `${out[out.length - 1]}, ${p}`;
    else out.push(p);
  }
  return out;
}

/** "A, B, and C" without a header: flatten a part into a comma list only if every piece names a fact. */
function flattenWeak(parts) {
  const out = [];
  for (const p of parts) {
    const pieces = GROUP_START.test(p) ? [p] : splitTop(p, [', ']);
    if (pieces.length > 1 && pieces.every((x) => GROUP_START.test(x) || resolveFact(x) !== null)) out.push(...pieces);
    else out.push(p);
  }
  return out;
}

function parseCondition(text, depth = 0) {
  const t = text.trim()
    .replace(/^(?:if|when|whenever|where|whether)\s+/i, '')
    .replace(/^[\s,;:]+|[\s,;:.]+$/g, '')
    .replace(/^(?:and|or)\s+/i, '')
    .trim();
  if (!t) return { all: [] };
  const leaf = () => parseLeaf(t) || { fact: 'unknown.unresolved', op: 'eq', value: true };
  if (depth > 12) return leaf();
  const sub = (p) => parseCondition(p, depth + 1);
  let m;

  // empty groups said explicitly
  if (/^all of an empty list of conditions\b/i.test(t)) return { all: [] };
  if (/^any (?:one )?of an empty list of conditions\b/i.test(t)) return { any: [] };

  // negation over a headed list ("it is not the case that all of these: ...")
  if ((m = new RegExp(`^it is not the case that\\s+(${HEADER}.*)$`, 'i').exec(t))) return { not: sub(m[1]) };

  // headed lists at the start span the rest of the text
  if ((m = /^(?:all of (?:these|the following)|every one of (?:these|the following)|each of (?:these|the following))\s*:?\s*(.+)$/i.exec(t))) {
    return { all: splitList(m[1]).map(sub) };
  }
  if ((m = /^(?:any one of (?:these|the following)|any of (?:these|the following)|at least one of (?:these|the following))\s*:?\s*(.+)$/i.exec(t))) {
    return { any: splitList(m[1]).map(sub) };
  }
  if ((m = /^(?:two|three|four|five|six) things\s*:?\s*(.+)$/i.exec(t))) {
    return { all: splitList(m[1]).map(sub) };
  }

  // a headed list later in the text: everything before it is a separate part
  if ((m = new RegExp(`^(.*?)(?:,\\s*)?\\b(and|or)?\\s*(${HEADER})\\s*:\\s*(.+)$`, 'i').exec(t))
      && m[1].trim() && !/\bthat\s*$/i.test(m[1]) && !/\bcontains?\s*$/i.test(m[1])) {
    const headParts = splitTop(m[1].replace(/[\s,;]+$/, ''), m[2]?.toLowerCase() === 'or' ? OR_SEPS : AND_SEPS);
    const tail = sub(`${m[3]}: ${m[4]}`);
    const items = [...flattenWeak(headParts).map(sub), tail];
    return m[2]?.toLowerCase() === 'or' ? { any: items } : { all: items };
  }

  // top-level connectives first: a both/either bracket keeps its own connective
  const andParts = splitTop(t, AND_SEPS);
  if (andParts.length > 1) return { all: flattenWeak(andParts).map(sub) };
  const orParts = splitTop(t, OR_SEPS);
  if (orParts.length > 1) return { any: flattenWeak(orParts).map(sub) };

  // the whole text is one group
  if ((m = /^it is not the case that\s+(.+)$/i.exec(t))) return { not: sub(m[1]) };
  if (/^both\b/i.test(t)) {
    const parts = splitTop(t.replace(/^both\s+/i, ''), AND_SEPS);
    if (parts.length > 1) return { all: parts.map(sub) };
  }
  if (/^either\b/i.test(t)) {
    const parts = splitTop(t.replace(/^either\s+/i, ''), OR_SEPS);
    if (parts.length > 1) return { any: parts.map(sub) };
  }

  // "A, B, and C" spelled with commas only
  const weak = flattenWeak([t]);
  if (weak.length > 1) return { all: weak.map(sub) };

  return leaf();
}

// =============================================================================
// Ruleset
// =============================================================================
function compileRule(rule) {
  const text = String(rule.text ?? '');
  const outcome = parseOutcome(text);
  if (!outcome) return null;
  const condText = stripOutcome(text);
  let when;
  try {
    when = condText ? parseCondition(condText) : { all: [] };
  } catch {
    return null;
  }
  return {
    id: rule.id,
    priority: rule.priority,
    enabled: rule.enabled,
    when,
    then: { decision: outcome.decision, reason: outcome.reason, freeze: outcome.freeze },
    stop: outcome.stop,
  };
}

const cache = new Map(); // rule text -> compiled {when, then, stop} (pure function of text)

/** @returns {Promise<{ok:true, rules:object[], default:object} | {ok:false}>} */
export async function compileDeterministic(ruleset) {
  if (!ruleset || typeof ruleset !== 'object' || !Array.isArray(ruleset.rules)) return { ok: false };
  const out = [];
  for (const r of ruleset.rules) {
    const key = String(r.text ?? '');
    let c = cache.get(key);
    if (c === undefined) {
      const full = compileRule(r);
      c = full ? { when: full.when, then: full.then, stop: full.stop } : null;
      cache.set(key, c);
    }
    if (!c) return { ok: false };
    out.push({ id: r.id, priority: r.priority, enabled: r.enabled, ...c });
  }
  const d = ruleset.default && typeof ruleset.default === 'object' ? ruleset.default : {};
  return {
    ok: true,
    rules: out,
    default: { decision: d.decision ?? 'APPROVE', reason: d.reason ?? 'NONE' },
  };
}

const MAX_RULES = 200;
const MAX_RULE_TEXT = 5000; // chars; the longest rule we have seen is under 600
const MAX_RULESET_TEXT = 60000;

/**
 * Compile a ruleset: Gemini first (better on unseen wording), the deterministic parser as the
 * fallback (no key, quota exhausted, timeout, invalid answer). {ok:false} (422) only when both fail.
 * Set COMPILER=deterministic to skip Gemini.
 * @returns {Promise<{ok:true, rules:object[], default:object} | {ok:false}>}
 */
export async function compileRuleset(ruleset) {
  if (!ruleset || typeof ruleset !== 'object' || !Array.isArray(ruleset.rules)) return { ok: false };
  // Size guard: the parser is super-linear on long texts and the LLM is billed per character.
  if (ruleset.rules.length > MAX_RULES) return { ok: false };
  let total = 0;
  for (const r of ruleset.rules) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false };
    const len = String(r.text ?? '').length;
    total += len;
    if (len > MAX_RULE_TEXT || total > MAX_RULESET_TEXT) return { ok: false };
  }
  const det = await compileDeterministic(ruleset);
  if (process.env.COMPILER === 'deterministic' || !geminiEnabled()) return det;
  let g;
  try { g = await geminiCompile(ruleset); } catch { g = { ok: false }; }
  if (!g || !g.ok) {
    console.warn(`ruleset ${ruleset.version}: gemini unavailable, deterministic ${det.ok ? 'ok' : 'failed'}`);
    return det;
  }
  const byId = new Map(g.rules.map((r) => [r.id, r]));
  const detById = new Map((det.ok ? det.rules : []).map((r) => [r.id, r]));
  // A disabled rule is never evaluated; if neither compiler has it, a never-matching placeholder is enough.
  const NEVER = { when: { any: [] }, then: { decision: 'APPROVE', reason: 'NONE', freeze: false }, stop: false };
  const rules = ruleset.rules.map((r) => byId.get(r.id) ?? detById.get(r.id) ?? { id: r.id, priority: r.priority, enabled: false, ...NEVER });
  if (det.ok) {
    for (const r of ruleset.rules) {
      if (r.enabled === true && JSON.stringify(byId.get(r.id)?.when) !== JSON.stringify(detById.get(r.id)?.when)) {
        console.warn(`rule ${r.id}: gemini and deterministic compilers disagree (using gemini)`);
      }
    }
  }
  const d = ruleset.default && typeof ruleset.default === 'object' ? ruleset.default : {};
  return { ok: true, rules, default: { decision: d.decision ?? 'APPROVE', reason: d.reason ?? 'NONE' } };
}

export const _test = { parseOutcome, parseCondition, parseLeaf, resolveFact, parseOp, stripOutcome, splitTop, compileRule };
