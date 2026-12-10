// OWNER: Mosarof. CONTRACT.md §9: Gemini compiles each rule text into the AST of §7.
// CompiledRule = { id, priority, enabled, when, then: { decision, reason, freeze }, stop }

/** @returns {Promise<{ok:true, rules:object[]} | {ok:false}>} */
export async function compileRuleset(ruleset) {
  // STUB
  return { ok: false };
}
