// Session store + per-session orderer (CONTRACT.md §4-§5). decide() is the only entry point.
//
// Each session processes events strictly in seq order through one serial pump:
//   - seq == next        -> processed now
//   - seq >  next        -> buffered; its HTTP request stays open until processed
//   - missing `next` while later seqs wait -> after gap_timeout_ms, give up the missing
//     slot(s) and carry on; a late copy of a given-up seq gets 409 STALE_SEQ
//   - same seq again     -> exact stored response (or wait for the in-flight one);
//                           different payload -> 409 PAYLOAD_MISMATCH

import { validate } from './validate.js';
import { createLedger } from './ledger.js';
import { handleEvent } from './pipeline.js';
import { MONEY_IN, MONEY_OUT } from './rules/keywords.js';

export const ACK = Object.freeze({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });

const sessions = new Map();
const SESSION_TTL_MS = 30 * 60 * 1000; // keep a finished night around for late duplicates

const err = (status, code) => ({ status, body: { error: code } });

// ---------------------------------------------------------------------------
// Payload identity (A3: canonical deep-equal, excluding received_at)
// ---------------------------------------------------------------------------
function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}
function payloadKey(event) {
  const { received_at, ...rest } = event; // eslint-disable-line no-unused-vars
  return canonical(rest);
}

const clone = (r) => ({ status: r.status, body: structuredClone(r.body) });

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------
function createSession(event) {
  const cfg = event.config;
  const gap = Number.isInteger(cfg.gap_timeout_ms) && cfg.gap_timeout_ms >= 0 ? cfg.gap_timeout_ms : 1500;
  const s = {
    id: event.session_id,
    config: cfg,
    gapMs: gap,
    ledger: createLedger(cfg.accounts, cfg.hold_capacity_per_hour),
    rules: [],
    defaultOutcome: { decision: 'APPROVE', reason: 'NONE' },
    history: [],
    eventsBySeq: new Map(),
    confirmedFraud: new Set(),
    responses: new Map(), // seq -> { pk, result }
    pending: new Map(), // seq -> { event, pk, promise, resolve, started }
    givenUp: new Set(),
    next: 1,
    pumping: false,
    gapTimer: null,
    ttlTimer: null,
  };
  sessions.set(s.id, s);
  return s;
}

function clearGap(s) {
  if (s.gapTimer) { clearTimeout(s.gapTimer); s.gapTimer = null; }
}

function minPendingAbove(s, n) {
  let min = Infinity;
  for (const k of s.pending.keys()) if (k > n && k < min) min = k;
  return min;
}

function onGapTimeout(s) {
  s.gapTimer = null;
  if (s.pending.has(s.next)) { pump(s); return; } // it arrived meanwhile
  const minBuf = minPendingAbove(s, s.next);
  if (minBuf === Infinity) return;
  // Give up every missing slot below the first buffered seq, then carry on.
  // Jump straight there: nothing is buffered in between, and a seq below `next` with no stored
  // response is already STALE_SEQ in submit(). (Never loop over the gap: seq is client-chosen and can be huge.)
  s.next = minBuf;
  pump(s);
}

async function pump(s) {
  if (s.pumping) return;
  s.pumping = true;
  try {
    for (;;) {
      const item = s.pending.get(s.next);
      if (!item || item.started) break;
      clearGap(s);
      item.started = true;
      let result;
      try {
        result = await handleEvent(s, item.event);
      } catch (e) {
        console.error('handleEvent failed', s.id, item.event.seq, e);
        result = { status: 200, body: { ...ACK, reason_codes: ['NONE'], matched_rules: [], actions: [] } };
      }
      s.responses.set(item.event.seq, { pk: item.pk, result });
      s.pending.delete(item.event.seq);
      s.next++;
      item.resolve(result);
      if (item.event.type === 'SESSION_END') scheduleCleanup(s);
    }
    // A later seq is waiting on a missing one: start the gap clock (once per gap).
    if (minPendingAbove(s, s.next - 1) !== Infinity && !s.pending.has(s.next)) {
      if (!s.gapTimer) s.gapTimer = setTimeout(() => onGapTimeout(s), s.gapMs);
    } else {
      clearGap(s);
    }
  } finally {
    s.pumping = false;
  }
}

function scheduleCleanup(s) {
  if (s.ttlTimer) clearTimeout(s.ttlTimer);
  s.ttlTimer = setTimeout(() => {
    clearGap(s);
    if (sessions.get(s.id) === s) sessions.delete(s.id);
  }, SESSION_TTL_MS);
  s.ttlTimer.unref?.();
}

function submit(s, event) {
  const seq = event.seq;
  const pk = payloadKey(event);

  const done = s.responses.get(seq);
  if (done) {
    if (done.pk !== pk) return Promise.resolve(err(409, 'PAYLOAD_MISMATCH'));
    return Promise.resolve(clone(done.result));
  }
  if (s.givenUp.has(seq) || seq < s.next) return Promise.resolve(err(409, 'STALE_SEQ'));

  const waiting = s.pending.get(seq);
  if (waiting) {
    if (waiting.pk !== pk) return Promise.resolve(err(409, 'PAYLOAD_MISMATCH'));
    return waiting.promise.then(clone);
  }

  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  s.pending.set(seq, { event, pk, promise, resolve, started: false });
  pump(s);
  return promise.then(clone);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
/** @returns {Promise<{status:number, body:object}>} */
export async function decide(event) {
  if (event === null || typeof event !== 'object' || Array.isArray(event)) return err(400, 'MALFORMED_JSON');

  // Steps 2-5: structural validation.
  const code = validate(event);
  if (code) return err(400, code);

  // Step 6: session.
  let s = sessions.get(event.session_id);
  if (!s) {
    if (event.type !== 'SESSION_START') return err(400, 'UNKNOWN_SESSION');
    s = createSession(event);
  }

  // Step 7: accounts.
  if (MONEY_IN.has(event.type) || MONEY_OUT.has(event.type)) {
    if (!s.ledger.has(event.account_id)) return err(400, 'UNKNOWN_ACCOUNT');
    if (event.type === 'TRANSFER' && event.rail === 'INTERNAL' && !s.ledger.has(event.counterparty.account_id)) {
      return err(400, 'UNKNOWN_ACCOUNT');
    }
  }

  // Step 8: ordering, duplicates, staleness.
  return submit(s, event);
}

export const _sessions = sessions; // for tests
