# BYTE CITY AI Hackathon (RUET CSE Fest 2K27): Mission 01 prelim

Event facts and rules: `.claude/EVENT.md`. **Window: 10 Dec 2026, 18:00–22:00 BST.** Deliverable: a public HTTPS API scored by an automated HTTP grader, plus GitHub repo + commit hash + README. Keep the API live and unchanged until 12 Dec 22:00.

**Stack (fixed):** Node + Express + zod · Neon Postgres (`pg`, pooled `DATABASE_URL`) · Neon Object Storage via `@aws-sdk/client-s3` (`forcePathStyle: true`, `AWS_*` env + `AWS_BUCKET_NAME`) · Google Gemini for the AI part (`@google/genai`, `GEMINI_API_KEY`) · Docker. Details: `/hack-stack`.

**Team:** Mosarof (lead + endpoints incl. AI), Badhan (endpoints), Shanjid (deployment on Render) on Claude Code; Najmul (tests + video) on Antigravity. Flow: `RUNBOOK.md`. Tool-neutral rules everyone follows: `AGENTS.md` (keep it in sync with these rules).

## Workflow (project skills in .claude/skills)

1. `/hack-kickoff`: problem PDF → `PLAN.md` (+ timeline)
2. `/hack-stack`: scaffold + wiring for Express/Neon/storage (after 18:00, in the new repo)
3. `/hack-api`: `CONTRACT.md`, exact endpoints/status codes/JSON, grader-simulator tests
4. `/hack-deploy`: `/health` live on HTTPS within the first 45 min, then redeploy per green endpoint
5. `/hack-ai-feature`: the LLM part (timeouts, fallbacks, caching, deterministic output)
6. `/hack-submit`: from 21:00 BST, in parallel with the video
7. `/hack-demo`: API demo video, recorded 21:00–21:15 BST against the final deployed URL (also the pitch for the onsite final)

## Third-party (adapted from affaan-m/everything-claude-code, MIT; trimmed for Mission 01)

- Skills: `backend-patterns`, `security-review` (run before the 20:45 freeze)
- Agents: `build-error-resolver` (server won't start / tests crash), `security-reviewer`
- Credit these in the README AI-disclosure section.

## Harness (.claude/settings.json)

- SessionStart hook prints BST time + minutes to deadline + current focus.
- PreToolUse hook blocks `git add .env*` and commits that stage env files, API keys, AWS secrets, or Postgres URLs with passwords.
- File tools can't read/edit `.env*`; use `node --env-file` to load it. `git push`, `gh repo create`, ssh and Neon deploys always ask.

## Rules

- Contract precision over features; never return a 500 or a non-spec error shape.
- The deployed URL must never stay broken; run contract tests against prod after each deploy.
- Repo created after 18:00; small, regular commits.
- **Never push to `main`.** Every push: new branch from latest main → `git push -u origin <branch>` → `gh pr create --base main --fill`. Mosarof merges. Enforced by `.githooks/pre-push` and GitHub branch protection.
- Secrets only in `.env` (gitignored) / server env file; `.env.example` committed.
- README must credit every AI model and coding assistant used.
- VPS: ask first; never touch the off-limits projects in the global CLAUDE.md.
- Push, deploy, make public and submit only with the user's go-ahead.
