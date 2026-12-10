// PreToolUse(Bash): block git add/commit that would put .env files or secrets into the repo.
const { execSync } = require("child_process");
let input = "";
process.stdin.on("data", (d) => (input += d)).on("end", () => {
  let cmd = "";
  try { cmd = JSON.parse(input).tool_input?.command || ""; } catch { process.exit(0); }
  const block = (why) => { process.stderr.write(`BLOCKED by commit-guard: ${why}`); process.exit(2); };
  const isEnv = (f) => /(^|[\/\\])\.env(\.(?!example$)[\w.-]+)?$/.test(f);

  if (/\bgit\b[^;&|]*\badd\b/.test(cmd) && /(^|\s)\S*\.env(\.(?!example\b)[\w.-]+)?(\s|$)/.test(cmd))
    block("refusing to `git add` a .env file. Keep secrets in .env (gitignored); commit .env.example instead.");

  if (!/\bgit\b[^;&|]*\bcommit\b/.test(cmd)) process.exit(0);
  const sh = (c) => { try { return execSync(c, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return null; } };
  if (sh("git rev-parse --is-inside-work-tree") === null) process.exit(0);
  const all = /\s(-a|--all|-am|-\w*a\w*m)\b/.test(cmd);
  const files = (sh("git diff --cached --name-only") || "") + (all ? sh("git diff --name-only") || "" : "");
  const bad = files.split(/\r?\n/).filter(Boolean).filter(isEnv);
  if (bad.length) block(`staged env file(s): ${bad.join(", ")}. Run: git rm --cached ${bad.join(" ")} and add them to .gitignore.`);
  const diff = (sh("git diff --cached -U0") || "") + (all ? sh("git diff -U0") || "" : "");
  const added = diff.split(/\r?\n/).filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n");
  const patterns = [
    [/sk-ant-[A-Za-z0-9_-]{10,}/, "Anthropic API key"],
    [/sk-[A-Za-z0-9]{32,}/, "API key (sk-...)"],
    [/AIza[0-9A-Za-z_-]{35}/, "Google/Gemini API key"],
    [/AKIA[0-9A-Z]{16}/, "AWS access key id"],
    [/AWS_SECRET_ACCESS_KEY\s*[=:]\s*['"]?[A-Za-z0-9\/+_-]{16,}/, "AWS/Neon storage secret"],
    [/postgres(ql)?:\/\/[^\s:'"]+:[^\s@'"]+@/, "Postgres URL with password"],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
    [/(api[_-]?key|secret|token|password)\s*[=:]\s*['"][A-Za-z0-9_\-\/+]{20,}['"]/i, "hardcoded secret"],
  ];
  for (const [re, name] of patterns) if (re.test(added)) block(`staged changes contain a ${name}. Move it to .env / process.env and unstage it.`);
  process.exit(0);
});
