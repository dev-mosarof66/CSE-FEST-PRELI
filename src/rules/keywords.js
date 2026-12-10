// Keyword table (CONTRACT.md §8, RL §2): event types, built-in facts, and every feature spec.
// Feature specs drive facts.js. A rule can only read what this table defines.

export const CONTROL_TYPES = new Set(['SESSION_START', 'RULES_UPDATE', 'SESSION_END']);
export const MONEY_IN = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
export const MONEY_OUT = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']);
export const OUT4 = MONEY_OUT; // the four outgoing-payment types
export const NON_MONEY = new Set([
  'ANALYST_VERDICT', 'LOGIN', 'SIM_SWAP', 'DEVICE_CHANGE', 'PASSWORD_RESET', 'BENEFICIARY_ADD',
]);

export const EVENT_TYPES = new Set([
  ...CONTROL_TYPES, ...MONEY_IN, ...MONEY_OUT, ...NON_MONEY,
]);

export const BUILTIN_FACTS = new Set([
  'account.balance', 'txn.hour', 'txn.geo_is_home', 'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new', 'counterparty.first_seen_days', 'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
]);

// --- key extractors ---------------------------------------------------------
export function keyOf(event, code) {
  switch (code) {
    case 'account_id': return event.account_id;
    case 'card_id': return event.card_id;
    case 'customer_id': return event.customer?.id;
    case 'cp_account_id': return event.counterparty?.account_id;
    case 'device_id': return event.device_id;
    default: return undefined;
  }
}

// --- filters ----------------------------------------------------------------
const hasAmount = (e) => typeof e.amount === 'number';
const F = {
  smallCard: (e) => typeof e.amount === 'number' && e.amount <= 100,
  bigAmount: (e) => typeof e.amount === 'number' && e.amount >= 10000,
  failLogin: (e) => e.success === false,
  okLogin: (e) => e.success === true,
  hasAmount,
  newPayee: (e) => e.counterparty != null && (e.counterparty.first_seen === null || e.counterparty.first_seen === undefined),
};

// --- feature specs ----------------------------------------------------------
// agg: {kind:'count'} | {kind:'distinct', field} | {kind:'sum'} | {kind:'max'}
//    | {kind:'latest', field} | {kind:'minsSince'}
// none: value returned when the current event has the key but nothing matched.
const FEATURES = {};
function def(name, spec) { FEATURES[name] = spec; }
function defFamily(base, windows, spec) {
  for (const n of windows) def(`${base}${n}m`, { ...spec, window: n });
}

// distinct-field for distinct aggregates
def('f.agents_90m', { events: new Set(['MFS_CASHOUT']), key: 'account_id', window: 90, cur: true, agg: { kind: 'distinct', field: (e) => e.agent_id }, none: 0 });
def('f.bills_20m', { events: new Set(['BILL_PAY']), key: 'account_id', window: 20, cur: false, agg: { kind: 'count' }, none: 0 });
def('f.card_30m', { events: new Set(['CARD_TXN']), key: 'card_id', window: 30, cur: false, agg: { kind: 'count' }, none: 0 });
def('f.card_cnt_5m', { events: new Set(['CARD_TXN']), key: 'card_id', window: 5, cur: false, agg: { kind: 'count' }, none: 0 });
def('f.card_count_10m', { events: new Set(['CARD_TXN']), key: 'card_id', window: 10, cur: false, agg: { kind: 'count' }, none: 0 });
def('f.card_txn_15m', { events: new Set(['CARD_TXN']), key: 'card_id', window: 15, cur: false, agg: { kind: 'count' }, none: 0 });
def('f.card_max_120m', { events: new Set(['CARD_TXN']), key: 'card_id', window: 120, cur: true, agg: { kind: 'max' }, none: undefined });
def('f.card_max_30m', { events: new Set(['CARD_TXN']), key: 'card_id', window: 30, cur: false, agg: { kind: 'max' }, none: undefined });
def('f.small_card_10m', { events: new Set(['CARD_TXN']), key: 'card_id', window: 10, cur: false, filter: F.smallCard, agg: { kind: 'count' }, none: 0 });
def('f.cash_count_60m', { events: new Set(['MFS_CASHOUT']), key: 'customer_id', window: 60, cur: false, agg: { kind: 'count' }, none: 0 });
def('f.cash_max_45m', { events: new Set(['MFS_CASHOUT']), key: 'account_id', window: 45, cur: false, agg: { kind: 'max' }, none: undefined });
def('f.cashouts_10m', { events: new Set(['MFS_CASHOUT']), key: 'account_id', window: 10, cur: false, agg: { kind: 'count' }, none: 0 });
def('f.cp_senders_30m', { events: new Set(['TRANSFER']), key: 'cp_account_id', window: 30, cur: true, agg: { kind: 'distinct', field: (e) => e.account_id }, none: 0 });
def('f.senders_15m', { events: new Set(['TRANSFER']), key: 'cp_account_id', window: 15, cur: true, agg: { kind: 'distinct', field: (e) => e.account_id }, none: 0 });
def('f.senders_to_cp_60m', { events: new Set(['TRANSFER']), key: 'cp_account_id', window: 60, cur: true, agg: { kind: 'distinct', field: (e) => e.account_id }, none: 0 });
def('f.payers_60m', { events: new Set(['TRANSFER']), key: 'cp_account_id', window: 60, cur: false, agg: { kind: 'distinct', field: (e) => e.account_id }, none: 0 });
def('f.cust_amt_60m', { events: new Set(['TRANSFER', 'LOGIN']), key: 'customer_id', window: 60, cur: false, filter: F.hasAmount, agg: { kind: 'sum' }, none: 0 });
def('f.dev_big_60m', { events: new Set(['TRANSFER', 'MFS_CASHOUT']), key: 'device_id', window: 60, cur: false, filter: F.bigAmount, agg: { kind: 'count' }, none: 0 });
def('f.dev_fail_30m', { events: new Set(['LOGIN']), key: 'device_id', window: 30, cur: false, filter: F.failLogin, agg: { kind: 'count' }, none: 0 });
def('f.dev_people_60m', { events: new Set(['LOGIN', 'TRANSFER']), key: 'device_id', window: 60, cur: false, agg: { kind: 'distinct', field: (e) => e.customer?.id }, none: 0 });
def('f.devices_60m', { events: new Set(['LOGIN']), key: 'customer_id', window: 60, cur: false, agg: { kind: 'distinct', field: (e) => e.device_id }, none: 0 });
def('f.failed_25m', { events: new Set(['LOGIN']), key: 'customer_id', window: 25, cur: false, filter: F.failLogin, agg: { kind: 'count' }, none: 0 });
defFamily('f.failed_logins_', [20, 30, 45, 60], { events: new Set(['LOGIN']), key: 'customer_id', cur: false, filter: F.failLogin, agg: { kind: 'count' }, none: 0 });
def('f.out_cnt_60m', { events: OUT4, key: 'account_id', window: 60, cur: false, agg: { kind: 'count' }, none: 0 });
defFamily('f.out_count_', [10, 15, 20, 25, 30], { events: OUT4, key: 'account_id', cur: false, agg: { kind: 'count' }, none: 0 });
defFamily('f.out_sum_', [15, 30, 60, 90], { events: OUT4, key: 'account_id', cur: false, filter: F.hasAmount, agg: { kind: 'sum' }, none: 0 });
def('f.out_sum_30m_inc', { events: OUT4, key: 'account_id', window: 30, cur: true, filter: F.hasAmount, agg: { kind: 'sum' }, none: 0 });
def('f.out_new_sum_90m', { events: new Set(['TRANSFER']), key: 'account_id', window: 90, cur: false, filter: F.newPayee, agg: { kind: 'sum' }, none: 0 });
def('f.tr_max_60m', { events: new Set(['TRANSFER']), key: 'account_id', window: 60, cur: false, agg: { kind: 'max' }, none: undefined });
def('f.last_memo', { events: new Set(['TRANSFER']), key: 'account_id', window: Infinity, cur: false, agg: { kind: 'latest', field: (e) => e.memo }, none: undefined });
def('f.last_out_memo', { events: new Set(['TRANSFER', 'MFS_CASHOUT']), key: 'account_id', window: Infinity, cur: false, agg: { kind: 'latest', field: (e) => e.memo }, none: undefined });
def('f.last_reset_method', { events: new Set(['PASSWORD_RESET']), key: 'customer_id', window: Infinity, cur: false, agg: { kind: 'latest', field: (e) => e.method }, none: undefined });
def('f.new_device', { events: new Set(['DEVICE_CHANGE']), key: 'customer_id', window: Infinity, cur: false, agg: { kind: 'latest', field: (e) => e.new_device_id }, none: undefined });
def('f.mins_since_device_change', { events: new Set(['DEVICE_CHANGE']), key: 'customer_id', window: Infinity, cur: false, agg: { kind: 'minsSince' }, none: undefined });
def('f.mins_since_fail', { events: new Set(['LOGIN']), key: 'customer_id', window: Infinity, cur: false, filter: F.failLogin, agg: { kind: 'minsSince' }, none: undefined });
def('f.mins_since_login', { events: new Set(['LOGIN']), key: 'customer_id', window: Infinity, cur: false, filter: F.okLogin, agg: { kind: 'minsSince' }, none: undefined });
def('f.mins_since_out', { events: OUT4, key: 'account_id', window: Infinity, cur: false, agg: { kind: 'minsSince' }, none: undefined });
def('f.mins_since_reset', { events: new Set(['PASSWORD_RESET']), key: 'customer_id', window: Infinity, cur: false, agg: { kind: 'minsSince' }, none: undefined });
def('f.mins_since_sim_swap', { events: new Set(['SIM_SWAP']), key: 'customer_id', window: Infinity, cur: false, agg: { kind: 'minsSince' }, none: undefined });

export const FEATURE_SPECS = FEATURES;

/** Every non-event.* keyword a rule may read (built-ins + features). */
export const NON_EVENT_KEYWORDS = new Set([...BUILTIN_FACTS, ...Object.keys(FEATURES)]);

export function isKnownKeyword(name) {
  return typeof name === 'string' && (name.startsWith('event.') || NON_EVENT_KEYWORDS.has(name));
}
