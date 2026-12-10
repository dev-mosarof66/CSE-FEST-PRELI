// OWNER: Badhan. Session store, per-session serial queue, orderer (gap timeout), dup / stale / mismatch.
// See CONTRACT.md §4-§5. decide() is the only entry point server.js calls.

export const ACK = Object.freeze({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });

/** @returns {Promise<{status:number, body:object}>} */
export async function decide(event) {
  // STUB: replace with validate -> session lookup -> orderer -> pipeline.handleEvent
  return { status: 200, body: { ...ACK, reason_codes: [...ACK.reason_codes], matched_rules: [], actions: [] } };
}
