// SessionStart: tell Claude the BST time and how long is left in Mission 01.
const DEADLINE_UTC = Date.UTC(2026, 11, 10, 16, 0); // 22:00 BST (UTC+6)
const START_UTC = Date.UTC(2026, 11, 10, 12, 0);    // 18:00 BST
const now = Date.now();
const bst = new Date(now + 6 * 3600e3).toISOString().slice(11, 16);
const mins = Math.round((DEADLINE_UTC - now) / 60000);
let msg;
if (now < START_UTC) msg = `Now ${bst} BST. Problems unlock at 18:00 BST (in ${Math.round((START_UTC - now) / 60000)} min). Do not create the GitHub repo before 18:00.`;
else if (mins > 0) {
  const phase = mins > 195 ? "read PDF + rulebook, write CONTRACT.md/PLAN.md" :
                mins > 180 ? "get /health deployed on HTTPS now" :
                mins > 75  ? "build endpoints one by one; contract tests green, commit, redeploy (freeze at 20:45)" :
                mins > 60  ? "FEATURE FREEZE: final deploy + contract tests against prod" :
                mins > 45  ? "record the demo video (hack-demo) against the live URL; others run /hack-submit" :
                             "upload video, finish README, submit the form by 21:40";
  msg = `Now ${bst} BST. ${mins} min left until the 22:00 BST Mission 01 deadline. Focus: ${phase}.`;
} else msg = `Now ${bst} BST. Mission 01 deadline passed. Deployed API must stay live and UNCHANGED until 12 Dec 22:00 BST: no redeploys.`;
process.stdout.write(JSON.stringify({ systemMessage: msg, hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: msg } }));
