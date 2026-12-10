// Event processing (CONTRACT.md §6): money pipeline steps 1-7, analyst verdicts,
// control events, response shapes and explanations.
// Called by the orderer only, strictly in seq order, one event at a time per session.

import { compileRuleset } from './rules/compile.js';
import { evaluate } from './rules/evaluate.js';
import { MONEY_IN, MONEY_OUT } from './rules/keywords.js';

const ack = () => ({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });

function fmtVal(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return JSON.stringify(v);
  return String(v);
}

function fmtFacts(facts) {
  const keys = Object.keys(facts);
  if (!keys.length) return '';
  return `; facts: ${keys.map((k) => `${k}=${fmtVal(facts[k])}`).join(', ')}`;
}

function defaultFrom(ruleset) {
  const d = ruleset && typeof ruleset.default === 'object' && ruleset.default ? ruleset.default : {};
  return { decision: d.decision ?? 'APPROVE', reason: d.reason ?? 'NONE' };
}

// ---------------------------------------------------------------------------
// Control events
// ---------------------------------------------------------------------------
async function onSessionStart(session, event) {
  const ruleset = event.config.rules;
  session.defaultOutcome = defaultFrom(ruleset);
  const c = await compileRuleset(ruleset);
  if (!c.ok) {
    session.rules = []; // night exists with config + accounts but no rules -> default everywhere
    return { status: 422, body: { error: 'COMPILATION_FAILED' } };
  }
  session.rules = c.rules;
  session.defaultOutcome = c.default;
  return { status: 200, body: ack() };
}

async function onRulesUpdate(session, event) {
  const c = await compileRuleset(event.rules);
  if (!c.ok) return { status: 422, body: { error: 'COMPILATION_FAILED' } }; // previous ruleset stays
  session.rules = c.rules;
  session.defaultOutcome = c.default;
  return { status: 200, body: ack() };
}

// ---------------------------------------------------------------------------
// Analyst verdict (non-money: always ACK)
// ---------------------------------------------------------------------------
function onVerdict(session, event) {
  const ref = session.eventsBySeq.get(event.ref_seq); // processed events only (never future / given up)
  if (ref && ref.seq < event.seq) {
    const { ledger } = session;
    const h = ledger.getHold(event.ref_seq);
    if (h && h.open) {
      if (event.verdict === 'FRAUD') {
        ledger.releaseHold(event.ref_seq);
      } else if (event.verdict === 'LEGIT') {
        ledger.captureHold(event.ref_seq);
        const re = ref.event;
        if (re.type === 'TRANSFER' && re.rail === 'INTERNAL') ledger.credit(re.counterparty.account_id, re.amount);
      }
    }
    if (event.verdict === 'FRAUD' && ref.event.type === 'TRANSFER') {
      session.confirmedFraud.add(ref.event.counterparty.account_id);
    }
  }
  return { status: 200, body: ack() };
}

// ---------------------------------------------------------------------------
// Money events
// ---------------------------------------------------------------------------
const KIND = {
  SALARY_CREDIT: 'salary credit', REMITTANCE_IN: 'incoming remittance',
  TRANSFER: 'transfer', MFS_CASHOUT: 'MFS cash-out', CARD_TXN: 'card payment', BILL_PAY: 'bill payment',
};

function onMoneyIn(session, event) {
  const { ledger } = session;
  ledger.credit(event.account_id, event.amount); // always credited, even into a frozen account
  return {
    status: 200,
    body: {
      decision: 'APPROVE',
      reason_codes: ['NONE'],
      matched_rules: [],
      actions: [],
      balance_after: ledger.available(event.account_id),
      explanation: `APPROVE: ${KIND[event.type]} of ${event.amount} credited to ${event.account_id}; money coming in is always credited, no rules apply.`,
    },
  };
}

function onMoneyOut(session, event) {
  const { ledger } = session;
  const acct = event.account_id;
  const amount = event.amount;

  // Step 2: frozen account.
  if (ledger.isFrozen(acct)) {
    return {
      status: 200,
      body: {
        decision: 'DECLINE', reason_codes: ['ACCOUNT_FROZEN'], matched_rules: [], actions: [],
        balance_after: ledger.available(acct),
        explanation: `DECLINE (ACCOUNT_FROZEN): account ${acct} was frozen earlier tonight; rules not evaluated.`,
      },
    };
  }

  // Step 3: funds.
  const avail = ledger.available(acct);
  if (avail < amount) {
    return {
      status: 200,
      body: {
        decision: 'DECLINE', reason_codes: ['INSUFFICIENT_FUNDS'], matched_rules: [], actions: [],
        balance_after: avail,
        explanation: `DECLINE (INSUFFICIENT_FUNDS): available balance ${avail} is lower than the amount ${amount}; rules not evaluated.`,
      },
    };
  }

  // Step 4: rule engine.
  const r = evaluate(session.rules, session.defaultOutcome, event, session);
  let decision = r.decision;
  let reason_codes = r.reason_codes;
  const matched_rules = r.matched_rules;
  let note = '';

  // Step 5: hold capacity (Dhaka clock hour of ts).
  if (decision === 'HOLD') {
    const hourKey = event.ts.slice(0, 13);
    if (!ledger.tryUseCapacity(hourKey)) {
      decision = 'APPROVE';
      reason_codes = ['HOLD_CAPACITY_EXCEEDED'];
      note = ` but this hour's analyst capacity is used up, so it is approved`;
    }
  }

  // Step 6: freeze.
  let actions = [];
  if (decision === 'DECLINE' && r.freeze) {
    actions = [{ type: 'FREEZE', account_id: acct }];
    ledger.freeze(acct);
  }

  // Step 7: apply money effect.
  if (decision === 'APPROVE') {
    ledger.debit(acct, amount);
    if (event.type === 'TRANSFER' && event.rail === 'INTERNAL') ledger.credit(event.counterparty.account_id, amount);
  } else if (decision === 'HOLD') {
    ledger.hold(acct, amount, event.seq);
  }

  const by = matched_rules.length ? `by ${matched_rules.join(', ')}` : 'by the default';
  const origDecision = r.decision;
  const head = note
    ? `${decision} (${reason_codes.join(', ')}): ${origDecision} ${by} (${r.reason_codes.join(', ')})${note}`
    : `${decision} ${by} (${reason_codes.join(', ')})`;
  const frozeTxt = actions.length ? `; account ${acct} frozen` : '';

  return {
    status: 200,
    body: {
      decision,
      reason_codes,
      matched_rules,
      actions,
      balance_after: ledger.available(acct),
      facts: r.facts,
      explanation: `${head}${fmtFacts(r.facts)}${frozeTxt}.`,
    },
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
/** @returns {Promise<{status:number, body:object}>} */
export async function handleEvent(session, event) {
  let result;
  switch (event.type) {
    case 'SESSION_START': result = await onSessionStart(session, event); break;
    case 'RULES_UPDATE': result = await onRulesUpdate(session, event); break;
    case 'SESSION_END': result = { status: 200, body: ack() }; break;
    case 'ANALYST_VERDICT': result = onVerdict(session, event); break;
    default:
      if (MONEY_IN.has(event.type)) result = onMoneyIn(session, event);
      else if (MONEY_OUT.has(event.type)) result = onMoneyOut(session, event);
      else result = { status: 200, body: ack() }; // LOGIN, SIM_SWAP, DEVICE_CHANGE, PASSWORD_RESET, BENEFICIARY_ADD
  }
  // History: every valid, non-duplicate processed event, whatever its decision.
  session.history.push({ seq: event.seq, event });
  session.eventsBySeq.set(event.seq, { seq: event.seq, event });
  return result;
}
