// Keyword table (Rule Language §2). FEATURES drives facts.js; KEYWORDS is the set of graded names.

export const OUT4 = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];
export const MONEY_OUT = new Set(OUT4);
export const MONEY_IN = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);

export const BUILTINS = [
  'account.balance',
  'txn.hour',
  'txn.geo_is_home',
  'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new',
  'counterparty.first_seen_days',
  'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
];

const failed = (e) => e.success === false;
const succeeded = (e) => e.success === true;
const hasAmount = (e) => Number.isInteger(e.amount);

/**
 * agg: count | sum | max | distinct:<path> | latest:<path> | mins
 * win: minutes, or null = no window (latest / mins since)
 * cur: current event also counts if it qualifies
 */
export const FEATURES = {
  'f.agents_90m': { types: ['MFS_CASHOUT'], key: 'account_id', win: 90, cur: true, agg: 'distinct:agent_id' },
  'f.bills_20m': { types: ['BILL_PAY'], key: 'account_id', win: 20, agg: 'count' },
  'f.card_30m': { types: ['CARD_TXN'], key: 'card_id', win: 30, agg: 'count' },
  'f.card_cnt_5m': { types: ['CARD_TXN'], key: 'card_id', win: 5, agg: 'count' },
  'f.card_count_10m': { types: ['CARD_TXN'], key: 'card_id', win: 10, agg: 'count' },
  'f.card_txn_15m': { types: ['CARD_TXN'], key: 'card_id', win: 15, agg: 'count' },
  'f.card_max_120m': { types: ['CARD_TXN'], key: 'card_id', win: 120, cur: true, agg: 'max' },
  'f.card_max_30m': { types: ['CARD_TXN'], key: 'card_id', win: 30, agg: 'max' },
  'f.small_card_10m': { types: ['CARD_TXN'], key: 'card_id', win: 10, agg: 'count', filter: (e) => Number.isInteger(e.amount) && e.amount <= 100 },
  'f.cash_count_60m': { types: ['MFS_CASHOUT'], key: 'customer.id', win: 60, agg: 'count' },
  'f.cash_max_45m': { types: ['MFS_CASHOUT'], key: 'account_id', win: 45, agg: 'max' },
  'f.cashouts_10m': { types: ['MFS_CASHOUT'], key: 'account_id', win: 10, agg: 'count' },
  'f.cp_senders_30m': { types: ['TRANSFER'], key: 'counterparty.account_id', win: 30, cur: true, agg: 'distinct:account_id' },
  'f.senders_15m': { types: ['TRANSFER'], key: 'counterparty.account_id', win: 15, cur: true, agg: 'distinct:account_id' },
  'f.senders_to_cp_60m': { types: ['TRANSFER'], key: 'counterparty.account_id', win: 60, cur: true, agg: 'distinct:account_id' },
  'f.payers_60m': { types: ['TRANSFER'], key: 'counterparty.account_id', win: 60, agg: 'distinct:account_id' },
  'f.cust_amt_60m': { types: ['TRANSFER', 'LOGIN'], key: 'customer.id', win: 60, agg: 'sum' },
  'f.dev_big_60m': { types: ['TRANSFER', 'MFS_CASHOUT'], key: 'device_id', win: 60, agg: 'count', filter: (e) => Number.isInteger(e.amount) && e.amount >= 10000 },
  'f.dev_fail_30m': { types: ['LOGIN'], key: 'device_id', win: 30, agg: 'count', filter: failed },
  'f.dev_people_60m': { types: ['LOGIN', 'TRANSFER'], key: 'device_id', win: 60, agg: 'distinct:customer.id' },
  'f.devices_60m': { types: ['LOGIN'], key: 'customer.id', win: 60, agg: 'distinct:device_id' },
  'f.failed_25m': { types: ['LOGIN'], key: 'customer.id', win: 25, agg: 'count', filter: failed },
  'f.out_cnt_60m': { types: OUT4, key: 'account_id', win: 60, agg: 'count' },
  'f.out_sum_30m_inc': { types: OUT4, key: 'account_id', win: 30, cur: true, agg: 'sum' },
  'f.out_new_sum_90m': { types: ['TRANSFER'], key: 'account_id', win: 90, agg: 'sum', filter: (e) => e.counterparty == null || e.counterparty.first_seen == null },
  'f.tr_max_60m': { types: ['TRANSFER'], key: 'account_id', win: 60, agg: 'max' },
  'f.last_memo': { types: ['TRANSFER'], key: 'account_id', win: null, agg: 'latest:memo' },
  'f.last_out_memo': { types: ['TRANSFER', 'MFS_CASHOUT'], key: 'account_id', win: null, agg: 'latest:memo' },
  'f.last_reset_method': { types: ['PASSWORD_RESET'], key: 'customer.id', win: null, agg: 'latest:method' },
  'f.new_device': { types: ['DEVICE_CHANGE'], key: 'customer.id', win: null, agg: 'latest:new_device_id' },
  'f.mins_since_device_change': { types: ['DEVICE_CHANGE'], key: 'customer.id', win: null, agg: 'mins' },
  'f.mins_since_fail': { types: ['LOGIN'], key: 'customer.id', win: null, agg: 'mins', filter: failed },
  'f.mins_since_login': { types: ['LOGIN'], key: 'customer.id', win: null, agg: 'mins', filter: succeeded },
  'f.mins_since_out': { types: OUT4, key: 'account_id', win: null, agg: 'mins' },
  'f.mins_since_reset': { types: ['PASSWORD_RESET'], key: 'customer.id', win: null, agg: 'mins' },
  'f.mins_since_sim_swap': { types: ['SIM_SWAP'], key: 'customer.id', win: null, agg: 'mins' },
};
for (const n of [20, 30, 45, 60]) FEATURES[`f.failed_logins_${n}m`] = { types: ['LOGIN'], key: 'customer.id', win: n, agg: 'count', filter: failed };
for (const n of [10, 15, 20, 25, 30]) FEATURES[`f.out_count_${n}m`] = { types: OUT4, key: 'account_id', win: n, agg: 'count' };
for (const n of [15, 30, 60, 90]) FEATURES[`f.out_sum_${n}m`] = { types: OUT4, key: 'account_id', win: n, agg: 'sum' };
// sums skip events without an integer amount
for (const spec of Object.values(FEATURES)) if (spec.agg === 'sum') { const f = spec.filter; spec.filter = f ? (e) => hasAmount(e) && f(e) : hasAmount; }

/** Graded fact names (built-ins + features). event.* are read but never echoed. */
export const KEYWORDS = new Set([...BUILTINS, ...Object.keys(FEATURES)]);

/** Known event.* paths (for compile-time sanity checks only; any event path is legal). */
export const EVENT_FIELDS = [
  'type', 'amount', 'account_id', 'customer.id', 'customer.segment', 'customer.age_band', 'customer.account_age_days',
  'customer.last_active_days', 'customer.avg_monthly_out', 'customer.home_geo', 'geo', 'device_id', 'rail', 'memo',
  'counterparty.account_id', 'counterparty.bank', 'counterparty.name', 'counterparty.first_seen', 'agent_id', 'card_id',
  'merchant.id', 'merchant.category', 'merchant.country', 'entry_mode', 'biller_category', 'source', 'source_country',
  'success', 'old_device_id', 'new_device_id', 'method', 'beneficiary.account_id', 'beneficiary.bank', 'beneficiary.name',
  'ref_seq', 'verdict',
].map((p) => `event.${p}`);
