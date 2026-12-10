# Mission 01 runbook: 10 Dec 2026, all times BST

| Who | Tool | Role |
|---|---|---|
| **Mosarof** | Claude Code | **Lead + endpoints (incl. AI):** CONTRACT.md, PLAN.md, skeleton, `app.js`/error handler, merges PRs, submits the form |
| **Badhan** | Claude Code | **Endpoints:** his share of the endpoints, security pass before the freeze |
| **Najmul** | Antigravity | **Tests + video:** contract tests from the PDF, runs them against prod, `DEMO.md`, records + uploads the video |
| **Shanjid** | Claude Code | **Deployment (Render):** HTTPS deploy, manual deploys from `main`, uptime monitor, README |

Rules for everyone: **`AGENTS.md`**. Contract: **`CONTRACT.md`**. Done = `npm test` passes. **Nobody pushes to `main`**: new branch → PR → Mosarof merges.

## Before 18:00
- All: Node 22+, Git, your own GitHub account; VS Code + REST Client.
- Mosarof: start a **new** Claude Code session in `d:\AI Hackathon\PRELI` (VS Code: Ctrl+Shift+P → "Developer: Reload Window"; CLI: `/exit`, then `claude`). Invite the others to the Neon project. Create the **Gemini API key** in Google AI Studio and check its quota/billing (the free tier has low per-minute limits, which a grader can exceed).
- Shanjid: create a Render account (free instance) and connect GitHub. Create an uptimerobot.com account (free); the monitor itself gets added after the first deploy.
- Najmul: add `AGENTS.md` to Antigravity's rules; install OBS or use Win+G and record a test clip with audio.
- Badhan, Shanjid: nothing else. After 18:00, clone the repo and open Claude Code in the cloned folder.
- **Don't create the GitHub repo before 18:00.**

## 18:00–18:20 Kickoff (all)
1. Download the problem PDF and rulebook; everyone reads them (10 min). Note the video rules too.
2. Mosarof: `/hack-kickoff` → `CONTRACT.md` (exact copy of the spec) + `PLAN.md` (endpoints split between Mosarof and Badhan).
3. 2-minute agreement on unclear points; Mosarof decides and writes the decisions into `CONTRACT.md`.

## 18:20–18:45 Repo, skeleton, live URL
- Mosarof: create the repo + first commit (the only direct push to `main`), then "protect main" (PRs required). Add collaborators. Run `/hack-stack` for the skeleton with one finished example route → PR → merge by ~18:30.
- Shanjid: `/hack-deploy` → Render web service from `main`, **auto-deploy off**, health check `/health`, env vars set in the dashboard → `curl https://<service>.onrender.com/health` = 200 **by 18:45** → add an UptimeRobot HTTP(s) monitor on that URL, every 5 min (keeps the free instance awake).
- Najmul: clone, `npm install`, write `tests/*.test.js` from every PDF example and error case in `CONTRACT.md` → PR.
- Badhan: clone, `npm install`, create the Neon branch `dev-badhan` and point your `.env` at it.

## 18:45–20:45 Build loop
```
git checkout main && git pull && git checkout -b feat/<resource>
build to CONTRACT.md (/hack-api, /hack-ai-feature for the AI part)
npm test passes → small commits → git push -u origin feat/<resource> → gh pr create --base main --fill
Mosarof squash-merges → Shanjid clicks Manual Deploy → Najmul runs the tests against prod
```
- Mosarof + Badhan build endpoints; only edit your own route files (`app.js` is Mosarof's).
- Najmul: adds edge-case tests, runs `BASE_URL=https://<service>.onrender.com npm test` after each deploy and posts failures.
- Shanjid: deploys after each merge, writes the README in parallel.
- Server won't start? Use the `build-error-resolver` agent.
- Check-ins: **19:00** health live + endpoints assigned · **20:00** every endpoint returns the right shape, cut what's broken · **20:15** Najmul writes `DEMO.md` + `demo.http`, Badhan runs `/security-review`.

## 20:45–21:00 Freeze
- No features. Mosarof merges the last fixes. Shanjid does the **final Manual Deploy**, Najmul runs the full prod tests, Shanjid notes the deployed commit hash. No more deploys.

## 21:00–21:15 Video + checks (in parallel)
- Najmul: warm up the API, record the 3–4 minute video **alone** from `DEMO.md`.
- Mosarof: `/hack-submit`. Shanjid: confirm UptimeRobot shows 100% up + README. Badhan: final secrets scan + AI disclosure section.

## 21:15–21:40 Upload + submit
1. Najmul uploads the video (YouTube Unlisted / public Drive link), tests it in incognito, sends the link.
2. Shanjid adds the video link to the README on a new branch → PR → Mosarof merges. **Don't deploy** (auto-deploy is off, so the live API stays on the frozen commit).
3. Mosarof checks: deployed commit = form commit hash, regular commits from all 4, no secrets.
4. **Mosarof submits the form by 21:40:** Team ID, HTTPS URL, repo URL, commit hash, video link.

## After 22:00 → 12 Dec 22:00
No deploys. Keep the UptimeRobot monitor running (it keeps the free instance awake); Shanjid watches its alerts and the Render dashboard. Keep the Gemini key within quota (check usage in Google AI Studio). If the service goes down, restart it (same commit). Share/make the repo public per the rules.

## AI disclosure (README)
Claude Code (Opus 5.5): Mosarof, Badhan, Shanjid · Antigravity (+ model used): Najmul · plus the exact model IDs the API calls.
