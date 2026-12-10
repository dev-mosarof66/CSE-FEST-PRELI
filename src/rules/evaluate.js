// OWNER: Mosarof. CONTRACT.md §7: strict-type leaf ops, missing semantics, priority/id order, stop, combine.

/**
 * @returns {{decision:string, reason_codes:string[], matched_rules:string[], freeze:boolean, facts:object}}
 */
export function evaluate(rules, defaultOutcome, event, session) {
  // STUB
  return { decision: defaultOutcome.decision, reason_codes: [defaultOutcome.reason], matched_rules: [], freeze: false, facts: {} };
}
