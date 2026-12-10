# AGENTS.md: shared rules for every teammate and every AI tool

Applies to Claude Code, Antigravity and anything else used on this repo. If your tool supports workspace rules, load this file into them; otherwise paste it as context together with `CONTRACT.md`.

## The job
BYTE CITY AI Hackathon, Mission 01 (10 Dec 2026, 18:00–22:00 BST). Build a **public HTTPS JSON API** that an **automated grader** tests over HTTP. There's no UI. The API must stay live and **unchanged until 12 Dec 22:00 BST**.

## Source of truth
1. **`CONTRACT.md`**: exact endpoints, request/response JSON, status codes and error bodies, copied from the problem PDF. Never guess or improve the format. If it's unclear, ask the lead (A).
2. **`tests/*.test.js`**: an endpoint is done only when `npm test` passes, locally and against prod.
3. **`PLAN.md`**: who owns which endpoint, plus the timeline.

## Stack (fixed)
- Node 22+, **Express**, ESM (`"type": "module"`), plain JavaScript, **zod** for validation.
- **Neon Postgres** via `pg` (`DATABASE_URL`, pooled). Always use parameterized queries; never build SQL from strings.
- **Neon Object Storage** via `@aws-sdk/client-s3` with **`forcePathStyle: true`** (creds from the `AWS_*` env vars, bucket in `AWS_BUCKET_NAME`). Store object **keys** in Postgres, not file bytes.
- Docker for deployment. Run locally with `npm run dev`, test with `npm test`.

## How to write an endpoint
- One file per resource: `src/routes/<resource>.js` (router) and `tests/<resource>.test.js`. **Only edit your own files.** `src/app.js`, the error handler and `package.json` belong to A.
- Validate input with zod `safeParse`. On failure, return **the status and body from `CONTRACT.md`**.
- Build each response by explicitly mapping to the spec's field names and types (pg returns bigint/numeric as strings: convert them). Never `res.json(row)`.
- Errors: throw the shared `HttpError(status, body)`; the central handler sends it. Never send stack traces or HTML.
- Start by returning a valid stub, so the shape is right early, then make it correct.
- `GET /health` must always return 200 and must never touch the DB or AI.
- The AI part uses **Google Gemini** (`@google/genai`, `GEMINI_API_KEY`). Any LLM call needs a hard timeout, a spec-shaped fallback (never a 500) and caching of repeated inputs.

## Git: every change goes through a pull request
- **Never push to `main`.** A shared pre-push hook blocks it, and GitHub branch protection rejects it.
- For every push, make a new branch from the latest main:
  ```
  git checkout main && git pull
  git checkout -b feat/<what-you-did>        # e.g. feat/orders, fix/health-timeout
  ... commit small and often ...
  npm test                                  # must pass
  git push -u origin feat/<what-you-did>
  gh pr create --base main --fill           # no gh? open the link GitHub prints after the push
  ```
- Mosarof (A) reviews and merges PRs (squash merge, branch deleted). Tell him in the team chat when your PR is ready.
- After a merge, start your next change on a **new** branch from the updated main.
- Commit from **your own GitHub account** (the rules require regular commits).
- Migrations: `db/migrations/00N_<your-initial>_<name>.sql`, idempotent (`IF NOT EXISTS`).
- `main` must always be deployable. **Only B deploys.** No deploys after the 20:45 freeze.

## Secrets
- Never commit `.env` or any key, password or connection string. Secrets live in `.env` (gitignored) and on the server only.
- A shared pre-commit hook (`.githooks/`) blocks these. It switches on with `npm install`, or run `git config core.hooksPath .githooks` once.
- Use your own Neon branch (`dev-<initial>`) for development. `main` is production.

## AI disclosure (required in the README)
Tell A which AI tools you used (for example Antigravity + model, Claude Code + model, ChatGPT). The README must credit every model and coding assistant used by any member, plus the models the API itself calls.
