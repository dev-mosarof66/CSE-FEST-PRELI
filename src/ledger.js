// Ledger (CONTRACT.md §6): available balance, holds (open/released/captured),
// freeze set, and per-Dhaka-hour hold-capacity buckets.

export function createLedger(accounts, holdCapacityPerHour) {
  const acct = new Map(); // account_id -> { opening, credits, debits, reserved }
  for (const a of accounts) {
    acct.set(a.account_id, { opening: a.balance, credits: 0, debits: 0, reserved: 0 });
  }
  const frozen = new Set();
  const holds = new Map(); // seq -> { account_id, amount, open }
  const capUsed = new Map(); // "YYYY-MM-DDTHH" -> count
  const cap = Number.isFinite(holdCapacityPerHour) ? holdCapacityPerHour : Infinity;

  function available(id) {
    const a = acct.get(id);
    if (!a) return 0;
    return a.opening + a.credits - a.debits - a.reserved;
  }

  return {
    has: (id) => acct.has(id),
    isFrozen: (id) => frozen.has(id),
    freeze: (id) => { frozen.add(id); },
    available,

    credit(id, amount) {
      const a = acct.get(id);
      if (a) a.credits += amount;
    },
    debit(id, amount) {
      const a = acct.get(id);
      if (a) a.debits += amount;
    },
    hold(id, amount, seq) {
      const a = acct.get(id);
      if (a) a.reserved += amount;
      holds.set(seq, { account_id: id, amount, open: true });
    },
    getHold: (seq) => holds.get(seq),
    /** FRAUD on an open hold: return the reserve to the sender. */
    releaseHold(seq) {
      const h = holds.get(seq);
      if (!h || !h.open) return false;
      const a = acct.get(h.account_id);
      if (a) a.reserved -= h.amount;
      h.open = false;
      return true;
    },
    /** LEGIT on an open hold: turn the reservation into a final debit. */
    captureHold(seq) {
      const h = holds.get(seq);
      if (!h || !h.open) return false;
      const a = acct.get(h.account_id);
      if (a) { a.reserved -= h.amount; a.debits += h.amount; }
      h.open = false;
      return true;
    },

    /** Try to consume one unit of this hour's hold capacity. */
    tryUseCapacity(hourKey) {
      const used = capUsed.get(hourKey) || 0;
      if (used >= cap) return false;
      capUsed.set(hourKey, used + 1);
      return true;
    },
  };
}
