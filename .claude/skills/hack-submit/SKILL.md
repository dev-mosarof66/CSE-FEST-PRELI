---
name: hack-submit
description: "Final Mission 01 submission check: live HTTPS /health, contract tests against prod, repo rules, README with AI disclosure, commit hash, form fields. Use for: are we ready to submit, submission checklist, write the README, final check, before we submit."
---

# Submission check (Mission 01)

Start at **21:00 BST**, in parallel with the video recording (the deadline is 22:00). Facts are in `.claude/EVENT.md`. Report each item as ✅ / ❌ / ⚠️ with the fix.

1. **Live URL:** `curl -i https://<host>/health` returns 200 over HTTPS with a valid cert. The URL is not localhost, not a tunnel, and has no trailing path.
2. **Contract against prod:** `BASE_URL=https://<host> npm test` passes, and every endpoint in `CONTRACT.md` responds within limits.
3. **Deployed = submitted:** the commit running on the server equals the commit hash going into the form (`git rev-parse HEAD`), and it is pushed to GitHub.
4. **Repo rules:** created after 18:00 BST on 10 Dec (`gh repo view --json createdAt`), with regular commits spread over the window (`git log --format='%h %ad %s' --date=iso`). It is public, or will be shared after the deadline as the rules allow.
5. **Secrets:** nothing in the repo or its history. Grep for `sk-`, `sk-ant`, `api_key`, `token`, `password`, and check for a committed `.env`. `.env.example` is present. If a key was ever committed, **rotate it** before submitting.
6. **README.md:** one-line description, endpoints table (method, path, request, response), architecture/approach (where the AI is used and why), tech stack, local setup + run + test commands, env vars, deployed base URL, and an **AI disclosure section** naming every model the API calls (exact model IDs) and every coding assistant used (for example "Claude Code, Opus 5.5").
7. **Video:** recorded against the final deployed URL (`hack-demo`), within any length limit, uploaded as public/unlisted, opens in a logged-out browser, linked in the README.
8. **Form fields ready:** Team ID, HTTPS base URL, repo URL, full commit hash, video link (if the form asks). Submit with a buffer of 15 minutes or more.
9. **Freeze plan:** no redeploys until 12 Dec 22:00, an uptime monitor on `/health`, and enough LLM credit for 4 days of grader traffic.

Pushing, making the repo public and submitting the form happen only with the user's explicit go-ahead.
