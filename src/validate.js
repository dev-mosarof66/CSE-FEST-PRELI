// OWNER: Badhan. CONTRACT.md §2 and §4 (check order).
// Returns null if valid, else an error code string: MISSING_FIELD | INVALID_FIELD | UNKNOWN_TYPE.

export const MONEY_IN = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
export const MONEY_OUT = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']);

/** @returns {string|null} */
export function validate(event) {
  // STUB
  return null;
}
