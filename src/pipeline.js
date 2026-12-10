// OWNER: Badhan. CONTRACT.md §6 pipeline steps 1-7, verdict effects, response shapes, explanation.
// Called by the orderer only, strictly in seq order, one event at a time per session.

/** @returns {Promise<{status:number, body:object}>} */
export async function handleEvent(session, event) {
  // STUB
  throw new Error('not implemented');
}
