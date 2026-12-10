// Structural validation (CONTRACT.md §2, §4 steps 1-5). Returns an error code string or null.
// UNKNOWN_SESSION / UNKNOWN_ACCOUNT / ordering (steps 6-8) are handled in session.js.

import { EVENT_TYPES, MONEY_IN, MONEY_OUT } from './rules/keywords.js';
import { isValidTs, parseDateDayNum } from './util.js';

export { MONEY_IN, MONEY_OUT };

const SEGMENTS = new Set(['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL']);
const AGE_BANDS = new Set(['18-25', '26-35', '36-45', '46-59', '60+']);
const RAILS = new Set(['NPSB', 'BEFTN', 'RTGS', 'INTERNAL']);
const ENTRY_MODES = new Set(['ONLINE', 'POS']);
const VERDICTS = new Set(['FRAUD', 'LEGIT']);

const MISSING = 'MISSING_FIELD';
const INVALID = 'INVALID_FIELD';

const isStr = (v) => typeof v === 'string';
const isInt = (v) => Number.isInteger(v);
const isBool = (v) => typeof v === 'boolean';
const absent = (v) => v === undefined || v === null;

// Check a required scalar field. Returns error code or null.
function field(obj, key, kind) {
  const v = obj == null ? undefined : obj[key];
  if (absent(v)) return MISSING;
  switch (kind) {
    case 'string': return isStr(v) ? null : INVALID;
    case 'posint': return isInt(v) && v > 0 ? null : INVALID;
    case 'int': return isInt(v) ? null : INVALID;
    case 'nonneg': return isInt(v) && v >= 0 ? null : INVALID;
    case 'bool': return isBool(v) ? null : INVALID;
    case 'ts': return isStr(v) && isValidTs(v) ? null : INVALID;
    default: return null;
  }
}

function enumField(obj, key, set) {
  const v = obj == null ? undefined : obj[key];
  if (absent(v)) return MISSING;
  if (!isStr(v)) return INVALID;
  return set.has(v) ? null : INVALID;
}

function first(...codes) {
  for (const c of codes) if (c) return c;
  return null;
}

function customer(c) {
  if (absent(c)) return MISSING;
  if (typeof c !== 'object' || Array.isArray(c)) return INVALID;
  return first(
    field(c, 'id', 'string'),
    enumField(c, 'segment', SEGMENTS),
    enumField(c, 'age_band', AGE_BANDS),
    field(c, 'account_age_days', 'nonneg'),
    field(c, 'last_active_days', 'nonneg'),
    field(c, 'avg_monthly_out', 'nonneg'),
    field(c, 'home_geo', 'string'),
  );
}

function optionalMemo(e) {
  if ('memo' in e && e.memo !== null && e.memo !== undefined && !isStr(e.memo)) return INVALID;
  return null;
}

function counterparty(e, requireInternalAccount) {
  const cp = e.counterparty;
  if (absent(cp)) return MISSING;
  if (typeof cp !== 'object' || Array.isArray(cp)) return INVALID;
  const base = first(
    field(cp, 'account_id', 'string'),
    field(cp, 'bank', 'string'),
    field(cp, 'name', 'string'),
  );
  if (base) return base;
  // first_seen: key required; value null or a valid YYYY-MM-DD.
  if (!('first_seen' in cp)) return MISSING;
  const fs = cp.first_seen;
  if (fs !== null && parseDateDayNum(fs) === null) return INVALID;
  return null;
}

function beneficiary(e) {
  const b = e.beneficiary;
  if (absent(b)) return MISSING;
  if (typeof b !== 'object' || Array.isArray(b)) return INVALID;
  return first(
    field(b, 'account_id', 'string'),
    field(b, 'bank', 'string'),
    field(b, 'name', 'string'),
  );
}

function merchant(e) {
  const m = e.merchant;
  if (absent(m)) return MISSING;
  if (typeof m !== 'object' || Array.isArray(m)) return INVALID;
  return first(
    field(m, 'id', 'string'),
    field(m, 'category', 'string'),
    field(m, 'country', 'string'),
  );
}

function accountsArray(cfg) {
  const arr = cfg.accounts;
  if (absent(arr)) return MISSING;
  if (!Array.isArray(arr)) return INVALID;
  for (const a of arr) {
    if (absent(a) || typeof a !== 'object') return INVALID;
    const e = first(
      field(a, 'account_id', 'string'),
      field(a, 'customer_id', 'string'),
      field(a, 'balance', 'nonneg'),
    );
    if (e) return e;
  }
  return null;
}

function config(e) {
  const cfg = e.config;
  if (absent(cfg)) return MISSING;
  if (typeof cfg !== 'object' || Array.isArray(cfg)) return INVALID;
  return first(
    field(cfg, 'night_start', 'ts'),
    field(cfg, 'night_end', 'ts'),
    field(cfg, 'hold_capacity_per_hour', 'nonneg'),
    field(cfg, 'gap_timeout_ms', 'nonneg'),
    accountsArray(cfg),
    absent(cfg.rules) ? MISSING : (typeof cfg.rules !== 'object' || Array.isArray(cfg.rules) ? INVALID : null),
  );
}

const TYPE_RULES = {
  SESSION_START: (e) => config(e),
  RULES_UPDATE: (e) => (absent(e.rules) ? MISSING : (typeof e.rules !== 'object' || Array.isArray(e.rules) ? INVALID : null)),
  SESSION_END: () => null,
  ANALYST_VERDICT: (e) => first(field(e, 'ref_seq', 'posint'), enumField(e, 'verdict', VERDICTS)),
  LOGIN: (e) => first(customer(e.customer), field(e, 'device_id', 'string'), field(e, 'geo', 'string'), field(e, 'success', 'bool')),
  SIM_SWAP: (e) => customer(e.customer),
  DEVICE_CHANGE: (e) => first(customer(e.customer), field(e, 'old_device_id', 'string'), field(e, 'new_device_id', 'string')),
  PASSWORD_RESET: (e) => first(customer(e.customer), field(e, 'device_id', 'string'), field(e, 'method', 'string')),
  BENEFICIARY_ADD: (e) => first(customer(e.customer), beneficiary(e)),
  SALARY_CREDIT: (e) => first(customer(e.customer), field(e, 'account_id', 'string'), field(e, 'amount', 'posint'), field(e, 'source', 'string')),
  REMITTANCE_IN: (e) => first(customer(e.customer), field(e, 'account_id', 'string'), field(e, 'amount', 'posint'), field(e, 'source_country', 'string')),
  TRANSFER: (e) => first(
    customer(e.customer), field(e, 'account_id', 'string'), field(e, 'amount', 'posint'),
    enumField(e, 'rail', RAILS), field(e, 'device_id', 'string'), field(e, 'geo', 'string'),
    counterparty(e), optionalMemo(e),
  ),
  MFS_CASHOUT: (e) => first(
    customer(e.customer), field(e, 'account_id', 'string'), field(e, 'amount', 'posint'),
    field(e, 'agent_id', 'string'), field(e, 'geo', 'string'), optionalMemo(e),
  ),
  CARD_TXN: (e) => first(
    customer(e.customer), field(e, 'account_id', 'string'), field(e, 'amount', 'posint'),
    field(e, 'card_id', 'string'), merchant(e), enumField(e, 'entry_mode', ENTRY_MODES),
  ),
  BILL_PAY: (e) => first(customer(e.customer), field(e, 'account_id', 'string'), field(e, 'amount', 'posint'), field(e, 'biller_category', 'string')),
};

/** @returns {string|null} structural error code, or null if valid. */
export function validate(event) {
  // Envelope presence.
  for (const k of ['session_id', 'seq', 'type', 'ts', 'received_at']) {
    if (absent(event[k])) return MISSING;
  }
  // Envelope types.
  if (!isStr(event.session_id)) return INVALID;
  if (!isInt(event.seq) || event.seq < 1) return INVALID;
  if (!isStr(event.type)) return INVALID;
  if (!isValidTs(event.ts)) return INVALID;
  if (!isValidTs(event.received_at)) return INVALID;
  // Type.
  if (!EVENT_TYPES.has(event.type)) return 'UNKNOWN_TYPE';
  // Type-specific.
  return TYPE_RULES[event.type](event);
}
