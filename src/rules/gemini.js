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
const BUDGET_MS = Number(process.env.COMPILE_BUDGET_MS) || 4500; // whole ruleset; the deterministic compiler is the fallback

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
// Every event.* keyword of the table (RL §2). Any other event.* path is not a keyword.
const EVENT_FIELDS = new Set([
  'type', 'amount', 'account_id', 'customer.id', 'customer.segment', 'customer.age_band', 'customer.account_age_days',
  'customer.last_active_days', 'customer.avg_monthly_out', 'customer.home_geo', 'geo', 'device_id', 'rail', 'memo',
  'counterparty.account_id', 'counterparty.bank', 'counterparty.name', 'counterparty.first_seen', 'agent_id', 'card_id',
  'merchant.id', 'merchant.category', 'merchant.country', 'entry_mode', 'biller_category', 'source', 'source_country',
  'success', 'old_device_id', 'new_device_id', 'method', 'beneficiary.account_id', 'beneficiary.bank', 'beneficiary.name',
  'ref_seq', 'verdict',
].map((p) => `event.${p}`));
const ALL_KEYWORDS = [...KEYWORDS, ...EVENT_FIELDS];
const lastSeg = (k) => k.slice(k.lastIndexOf('.') + 1);

/** A model sometimes gives a table keyword under the wrong prefix (f.mins_since_beneficiary_add,
 *  event.new_device, event.home_geo). If exactly one table keyword fits, return it; otherwise null. */
export function repairFact(fact) {
  if (EVENT_FIELDS.has(`event.${fact}`)) return `event.${fact}`;
  const seg = lastSeg(fact);
  const hits = ALL_KEYWORDS.filter((k) => lastSeg(k) === seg);
  return hits.length === 1 ? hits[0] : null;
}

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
    if (!KEYWORDS.has(fact) && !EVENT_FIELDS.has(fact)) {
      const fixed = repairFact(fact);
      if (fixed) c.fact = fixed; else unknown.push(fact);
    }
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

// Grok (xAI), second provider: XAI_API_KEY (or GROK_API_KEY). Responses API, reasoning off on grok-4.3.
// Groq keys start with "gsk_"; xAI (Grok) keys with "xai-". A gsk_ key under GROK_API_KEY / XAI_API_KEY is treated as Groq.
const rawGrokish = () => [process.env.XAI_API_KEY, process.env.GROK_API_KEY].filter(Boolean);
const GROK_KEY = () => rawGrokish().find((k) => !k.startsWith('gsk_')) || '';
const GROQ_KEY = () => process.env.GROQ_API_KEY || rawGrokish().find((k) => k.startsWith('gsk_')) || '';
const GROQ_MODELS = (process.env.GROQ_MODELS || 'openai/gpt-oss-120b,qwen/qwen3.8-27b,openai/gpt-oss-20b').split(',').map((s) => s.trim()).filter(Boolean);
const GROQ_URL = process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1';
const GROQ_EFFORT = process.env.GROQ_REASONING ?? 'low'; // low | medium | high | off (= don't send)
const GROK_MODEL = process.env.GROK_MODEL || 'grok-4.3';
const GROK_EFFORT = process.env.GROK_REASONING ?? 'none'; // none | low | medium | high | off (= don't send)
const GROK_URL = process.env.GROK_BASE_URL || 'https://api.x.ai/v1';

function parseAnswer(raw) {
  const s = String(raw || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  const out = JSON.parse(s);
  const rules = Array.isArray(out) ? out : out.rules;
  if (!Array.isArray(rules)) throw new Error('answer has no rules array');
  return rules;
}

async function callGemini(model, contents, ms) {
  const config = { temperature: 0, responseMimeType: 'application/json', systemInstruction: PROMPT };
  if (THINKING !== 'off') config.thinkingConfig = { thinkingLevel: THINKING };
  const res = await withTimeout(client().models.generateContent({ model, contents, config }), ms);
  return parseAnswer(res.text);
}

async function callGrok(model, contents, ms) {
  const body = { model, temperature: 0, input: [{ role: 'system', content: PROMPT }, { role: 'user', content: contents }] };
  if (GROK_EFFORT !== 'off') body.reasoning = { effort: GROK_EFFORT };
  const res = await fetch(`${GROK_URL}/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${GROK_KEY()}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Math.max(500, ms)),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 140)}`);
  const data = JSON.parse(text);
  let answer = typeof data.output_text === 'string' ? data.output_text : '';
  if (!answer && Array.isArray(data.output)) {
    answer = data.output.filter((o) => o.type === 'message').flatMap((o) => o.content || [])
      .filter((c) => typeof c.text === 'string').map((c) => c.text).join('');
  }
  return parseAnswer(answer);
}

async function callGroq(model, contents, ms) {
  const body = {
    model,
    temperature: 0,
    max_completion_tokens: Number(process.env.GROQ_MAX_TOKENS) || 4000,
    response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: contents }],
  };
  if (GROQ_EFFORT !== 'off' && model.startsWith('openai/gpt-oss')) body.reasoning_effort = GROQ_EFFORT;
  const res = await fetch(`${GROQ_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${GROQ_KEY()}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Math.max(500, ms)),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 160)}`);
  return parseAnswer(JSON.parse(text).choices?.[0]?.message?.content);
}

// OpenRouter, third provider: OPENROUTER_API_KEY. OpenAI-style chat completions; "models" is its own fallback list.
const OR_KEY = () => process.env.OPENROUTER_API_KEY || '';
const OR_MODELS = (process.env.OPENROUTER_MODELS || 'google/gemini-3.5-flash-lite,anthropic/claude-haiku-5.5').split(',').map((s) => s.trim()).filter(Boolean);
const OR_URL = process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1';

async function callOpenRouter(contents, ms) {
  const body = {
    model: OR_MODELS[0],
    temperature: 0,
    max_tokens: Number(process.env.OPENROUTER_MAX_TOKENS) || 2000,
    response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: contents }],
  };
  if (OR_MODELS.length > 1) body.models = OR_MODELS;
  const res = await fetch(`${OR_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${OR_KEY()}`, 'x-title': 'night-watch' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Math.max(500, ms)),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 140)}`);
  const data = JSON.parse(text);
  if (data.error) throw new Error(String(data.error.message || JSON.stringify(data.error)).slice(0, 140));
  const content = data.choices?.[0]?.message?.content;
  return parseAnswer(Array.isArray(content) ? content.map((c) => c.text || '').join('') : content);
}

/** Providers in order (LLM_ORDER, default "gemini,grok,openrouter"); only those with credentials. */
function providers() {
  const list = [];
  for (const name of (process.env.LLM_ORDER || 'gemini,grok,groq,openrouter').split(',').map((s) => s.trim().toLowerCase())) {
    if (name === 'gemini' && client()) for (const m of MODELS) list.push({ name: `gemini ${m}`, call: (c, ms) => callGemini(m, c, ms) });
    if (name === 'grok' && GROK_KEY()) list.push({ name: `grok ${GROK_MODEL}`, call: (c, ms) => callGrok(GROK_MODEL, c, ms) });
    if (name === 'groq' && GROQ_KEY()) for (const m of GROQ_MODELS) list.push({ name: `groq ${m}`, call: (c, ms) => callGroq(m, c, ms) });
    if (name === 'openrouter' && OR_KEY()) list.push({ name: `openrouter ${OR_MODELS[0]}`, call: (c, ms) => callOpenRouter(c, ms) });
  }
  return list;
}

// A provider that just failed is skipped for a while, so a dead key doesn't cost time on every ruleset.
const coolUntil = new Map();
const COOL_MS = Number(process.env.LLM_COOLDOWN_MS) || 60_000;

/** One call, all texts. Tries each provider/model in turn on quota / server errors / timeouts. */
async function askGemini(texts, feedback, deadline) {
  let all = providers();
  if (!all.length) throw new Error('no LLM credentials (GEMINI_API_KEY / Vertex env / XAI_API_KEY / OPENROUTER_API_KEY)');
  const warm = all.filter((p) => (coolUntil.get(p.name) || 0) <= Date.now());
  if (warm.length) all = warm; // if everything is cooling down, try them all anyway
  let contents = texts.map((t, i) => `RULE TEXT ${i + 1}:\n${t}`).join('\n\n');
  if (feedback) contents += `\n\nYour previous answer had problems:\n${feedback}\nFix them and answer again with the JSON only.`;
  let lastErr;
  for (const [i, p] of all.entries()) {
    const left = deadline - Date.now() - 100;
    if (left < 700) break;
    try {
      const out = await p.call(contents, i === all.length - 1 ? left : Math.min(left, PER_MODEL_MS));
      coolUntil.delete(p.name);
      return out;
    } catch (err) {
      lastErr = err;
      coolUntil.set(p.name, Date.now() + COOL_MS);
      console.warn(`${p.name}: ${String(err.message).slice(0, 160)}`);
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

/** True when any LLM provider (Gemini or Grok) has credentials. */
export function geminiEnabled() { return providers().length > 0; }

/** Names of the configured providers, in order (for logs / tests). */
export function llmProviders() { return providers().map((p) => p.name); }
