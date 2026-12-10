// Gemini rule compiler (CONTRACT.md §9). Used first by compile.js; the deterministic parser there is the fallback.
//  - outcome (decision / reason / freeze / stop): deterministic phrase matching (fixed vocabulary, RL §1.7)
//  - condition: Gemini (temperature 0, JSON), then validated; one retry with feedback
//  - cache by text (in-flight promises shared), so a text is compiled once per process
// CompiledRule = { id, priority, enabled, when, then: { decision, reason, freeze }, stop }

import { createHash } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { NON_EVENT_KEYWORDS as KEYWORDS } from './keywords.js';
import { PROMPT } from './prompt.js';

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const PER_MODEL_MS = Number(process.env.GEMINI_TIMEOUT_MS) || 4000;
const THINKING = process.env.GEMINI_THINKING || 'LOW'; // MINIMAL | LOW | MEDIUM | HIGH | off
const BUDGET_MS = Number(process.env.COMPILE_BUDGET_MS) || 5500; // whole ruleset; the deterministic compiler is the fallback

// Two ways to reach Gemini:
//  - AI Studio key:  GEMINI_API_KEY
//  - Vertex AI (billed to the GCP project): GOOGLE_GENAI_USE_VERTEXAI=true, GOOGLE_CLOUD_PROJECT,
//    optional GOOGLE_CLOUD_LOCATION (default "global"), and credentials from either
//    GOOGLE_SERVICE_ACCOUNT_JSON (the key file's JSON as one env value) or GOOGLE_APPLICATION_CREDENTIALS (file path).
let ai = null;
function client() {
  if (ai) return ai;
  const env = process.env;
  if (/^(1|true)$/i.test(env.GOOGLE_GENAI_USE_VERTEXAI || '') && env.GOOGLE_CLOUD_PROJECT) {
    const opts = { vertexai: true, project: env.GOOGLE_CLOUD_PROJECT, location: env.GOOGLE_CLOUD_LOCATION || 'global' };
    if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
      try { opts.googleAuthOptions = { credentials: JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON) }; }
      catch { console.warn('GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON'); }
    }
    ai = new GoogleGenAI(opts);
  } else if (env.GEMINI_API_KEY) {
    ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  }
  return ai;
}

const cache = new Map(); // sha(text) -> Promise<{when, then, stop} | null>
const sha = (s) => createHash('sha256').update(s).digest('hex');

/** Pre-load a known translation (tests, fixtures). */
export function seedCache(text, compiled) { cache.set(sha(text), Promise.resolve(compiled)); }

// ---------- outcome (deterministic) ----------
const stripQuotes = (t) => t.replace(/"[^"]*"|“[^”]*”/g, '""');
const REASONS = [
  ['ACCOUNT_TAKEOVER', /\baccount takeover\b/],
  ['MULE_ACTIVITY', /\bmule activity\b/],
  ['SOCIAL_ENGINEERING_SCAM', /\bsocial engineering scam\b/],
  ['CARD_TESTING', /\bcard testing\b/],
  ['DORMANT_REACTIVATION', /\bdormant reactivation\b/],
  ['NONE', /\bno fraud reason\b/],
];

export function parseOutcome(text) {
  const t = stripQuotes(text).toLowerCase().replace(/[’‘]/g, "'");
  const decisions = new Set();
  if (/\bdecline(s|d)?\b/.test(t)) decisions.add('DECLINE');
  if (/\bhold(s|ing)?\b/.test(t)) decisions.add('HOLD');
  if (/\bapprove(s|d)?\b/.test(t)) decisions.add('APPROVE');
  const reasons = REASONS.filter(([, re]) => re.test(t)).map(([r]) => r);
  const stopYes = /don'?t check any further rules|do not check any further rules/.test(t);
  const stopNo = /keep checking the rest/.test(t);
  return {
    decision: decisions.size === 1 ? [...decisions][0] : null,
    reason: reasons.length === 1 ? reasons[0] : null,
    freeze: /\bfreeze the account\b/.test(t),
    stop: stopYes !== stopNo ? stopYes : null,
  };
}

// ---------- validation ----------
const OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing']);
const DECISIONS = new Set(['APPROVE', 'HOLD', 'DECLINE']);
const REASON_SET = new Set(REASONS.map(([r]) => r));
const ENUM_WORDS = new Set([
  'NPSB', 'BEFTN', 'RTGS', 'INTERNAL', 'STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL',
  '18-25', '26-35', '36-45', '46-59', '60+', 'ONLINE', 'POS', 'FRAUD', 'LEGIT',
  'LOGIN', 'DEVICE_CHANGE', 'SIM_SWAP', 'PASSWORD_RESET', 'BENEFICIARY_ADD', 'TRANSFER', 'MFS_CASHOUT', 'CARD_TXN',
  'BILL_PAY', 'SALARY_CREDIT', 'REMITTANCE_IN', 'ANALYST_VERDICT', 'RULES_UPDATE', 'SESSION_START', 'SESSION_END',
]);
const isPrim = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

/** Returns a list of problems (empty = ok). Collects unknown facts separately. */
export function checkCondition(cond, text, unknown = [], depth = 0) {
  const problems = [];
  const visit = (c, d) => {
    if (d > 8) { problems.push('nesting too deep'); return; }
    if (!c || typeof c !== 'object' || Array.isArray(c)) { problems.push('condition must be an object'); return; }
    if ('all' in c || 'any' in c) {
      const arr = c.all ?? c.any;
      if (!Array.isArray(arr)) { problems.push('all/any must be arrays'); return; }
      arr.forEach((x) => visit(x, d + 1));
      return;
    }
    if ('not' in c) { visit(c.not, d + 1); return; }
    const { fact, op, value } = c;
    if (typeof fact !== 'string' || !fact) { problems.push('leaf without fact'); return; }
    if (!OPS.has(op)) { problems.push(`unknown op ${op}`); return; }
    if (!KEYWORDS.has(fact) && !fact.startsWith('event.')) unknown.push(fact);
    const checkNum = (n) => { if (!new RegExp(`(^|[^\\d])${String(n).replace('-', '\\-')}([^\\d]|$)`).test(text)) problems.push(`number ${n} is not in the text`); };
    const checkStr = (s) => { if (s !== '' && !ENUM_WORDS.has(s) && !text.includes(s)) problems.push(`string "${s}" is not in the text`); };
    if (['gt', 'gte', 'lt', 'lte'].includes(op)) {
      if (!Number.isInteger(value)) problems.push(`${op} needs an integer value`); else checkNum(value);
    } else if (['in', 'not_in', 'contains_any'].includes(op)) {
      if (!Array.isArray(value) || !value.every(isPrim)) problems.push(`${op} needs an array`);
      else {
        if (op === 'contains_any' && !value.every((x) => typeof x === 'string')) problems.push('contains_any needs strings');
        value.forEach((x) => (typeof x === 'number' ? checkNum(x) : typeof x === 'string' ? checkStr(x) : null));
      }
    } else if (op === 'eq' || op === 'neq') {
      if (!isPrim(value)) problems.push(`${op} needs a primitive value`);
      else if (typeof value === 'number') checkNum(value);
      else if (typeof value === 'string') checkStr(value);
    }
  };
  visit(cond, depth);
  return problems;
}

// ---------- Gemini ----------
function withTimeout(p, ms) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); })]).finally(() => clearTimeout(t));
}

const MODELS = [MODEL, ...(process.env.GEMINI_FALLBACK_MODELS ?? 'gemini-3.1-flash-lite').split(',').map((s) => s.trim()).filter(Boolean)]
  .filter((m, i, a) => a.indexOf(m) === i);

/** One call, all texts. Tries each model in turn on quota / server errors / timeouts. */
async function askGemini(texts, feedback, deadline) {
  const c = client();
  if (!c) throw new Error('no Gemini credentials (GEMINI_API_KEY or Vertex env)');
  let contents = texts.map((t, i) => `RULE TEXT ${i + 1}:\n${t}`).join('\n\n');
  if (feedback) contents += `\n\nYour previous answer had problems:\n${feedback}\nFix them and answer again with the JSON only.`;
  let lastErr;
  for (const model of MODELS) {
    const left = deadline - Date.now() - 100;
    if (left < 700) break;
    const config = { temperature: 0, responseMimeType: 'application/json', systemInstruction: PROMPT };
    if (THINKING !== 'off') config.thinkingConfig = { thinkingLevel: THINKING };
    try {
      const isLast = model === MODELS[MODELS.length - 1];
      const res = await withTimeout(c.models.generateContent({ model, contents, config }), isLast ? left : Math.min(left, PER_MODEL_MS));
      const raw = (res.text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
      const out = JSON.parse(raw);
      return Array.isArray(out) ? out : out.rules;
    } catch (err) {
      lastErr = err;
      console.warn(`gemini ${model}: ${String(err.message).slice(0, 160)}`);
    }
  }
  throw lastErr ?? new Error('no time left');
}

function judge(text, outcome, out, attempt) {
  const when = out?.when;
  const unknown = [];
  const problems = checkCondition(when, text, unknown);
  const then = {
    decision: outcome.decision ?? out?.then?.decision,
    reason: outcome.reason ?? out?.then?.reason,
    freeze: outcome.freeze || out?.then?.freeze === true,
  };
  const stop = outcome.stop ?? (out?.stop === true);
  if (!DECISIONS.has(then.decision)) problems.push('then.decision missing');
  if (!REASON_SET.has(then.reason)) problems.push('then.reason missing');
  if (then.decision !== 'DECLINE') then.freeze = false;
  if (attempt === 0 && unknown.length) problems.push(`these facts are not keywords of the table: ${unknown.join(', ')}. Use the table keyword whose meaning matches the text; keep a non-table name only if the text really describes something the table does not define`);
  return { problems, rule: { when, then, stop } };
}

/** Compile several texts with as few calls as possible. @returns Map text -> compiled | null */
async function compileBatch(texts, deadline) {
  const outcomes = new Map(texts.map((t) => [t, parseOutcome(t)]));
  const done = new Map();
  let todo = [...texts];
  let feedback = new Map();
  for (let attempt = 0; attempt < 2 && todo.length; attempt++) {
    let answers;
    try {
      const fb = todo.map((t, i) => (feedback.has(t) ? `Text ${i + 1}: ${feedback.get(t)}` : null)).filter(Boolean).join('\n');
      answers = await askGemini(todo, fb || null, deadline);
    } catch {
      break; // every model failed or out of time
    }
    const next = [];
    feedback = new Map();
    todo.forEach((text, i) => {
      const out = Array.isArray(answers) ? (answers.find((a) => a?.n === i + 1) ?? answers[i]) : null;
      const { problems, rule } = judge(text, outcomes.get(text), out, attempt);
      if (!problems.length || (attempt === 1 && problems.every((p) => p.startsWith('these facts')))) done.set(text, rule);
      else { console.warn(`compile attempt ${attempt + 1} rejected: ${problems.join('; ')}`); feedback.set(text, problems.join('; ')); next.push(text); }
    });
    todo = next;
  }
  for (const t of texts) if (!done.has(t)) done.set(t, null);
  return done;
}

/** @returns {Promise<{ok:true, rules:object[]} | {ok:false}>} */
export async function geminiCompile(ruleset) {
  const deadline = Date.now() + BUDGET_MS;
  const rules = Array.isArray(ruleset?.rules) ? ruleset.rules : [];
  const enabled = rules.filter((r) => r && r.enabled === true);
  try {
    const texts = [...new Set(enabled.map((r) => String(r.text ?? '')))];
    const fresh = texts.filter((t) => !cache.has(sha(t)));
    if (fresh.length) {
      const batch = compileBatch(fresh, deadline);
      for (const t of fresh) {
        const key = sha(t);
        cache.set(key, batch.then((m) => { const r = m.get(t); if (!r) cache.delete(key); return r; }));
      }
    }
    const byText = new Map(await Promise.all(texts.map(async (t) => [t, await cache.get(sha(t))])));
    const compiled = enabled.map((r) => byText.get(String(r.text ?? '')));
    if (compiled.some((c) => !c)) return { ok: false };
    return {
      ok: true,
      rules: enabled.map((r, i) => ({ id: r.id, priority: r.priority, enabled: true, ...compiled[i] })),
    };
  } catch (err) {
    console.warn('compileRuleset failed', err.message);
    return { ok: false };
  }
}

/** True when Gemini credentials are configured. */
export function geminiEnabled() { return Boolean(client()); }
