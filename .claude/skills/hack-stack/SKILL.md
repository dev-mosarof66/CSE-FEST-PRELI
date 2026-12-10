---
name: hack-stack
description: "The team's fixed Mission 01 stack: Node + Express API, Neon Postgres (pg), Neon Object Storage (S3-compatible via the AWS SDK), Docker. Layout, wiring, env vars, error handling, migrations, tests. Use for: scaffold the project, set up express, connect the database, set up the bucket, upload files, add a table, how do we structure the API."
---

# Stack: Express + Neon Postgres + Neon Object Storage

The stack is decided: don't propose alternatives. Scaffold only **after 18:00 BST**, into the new repo (`.claude/EVENT.md`). For deeper Neon questions, load `neon:neon-postgres` / `neon:neon-object-storage`.

## Env (already in `.env`, never read it or print it)

| Var | Use |
|---|---|
| `DATABASE_URL` | Neon **pooled** URL (`-pooler`, `sslmode=require`), for app traffic |
| `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Neon Object Storage (branch-scoped S3 creds; region `ap-southeast-1`). The AWS SDK reads these automatically |
| `AWS_BUCKET_NAME` | bucket name (custom, read it explicitly) |
| `PORT` | default 8080 |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini key and model name for the AI part (`hack-ai-feature`) |

Load it with Node's built-in `node --env-file-if-exists=.env` (Node ≥ 22: no dotenv, no nodemon; use `--watch` for dev). Write `.env.example` with the same keys and empty values. Since the harness denies the file tools on `.env*`, create it with a shell heredoc.

## Packages

`npm i express pg zod @aws-sdk/client-s3 @aws-sdk/s3-request-presigner` (+ `multer` only if the spec takes multipart uploads, + `@google/genai` for the AI part). Use ESM (`"type": "module"`) and plain JavaScript (no TS build step, which saves time).

## Layout

```
src/index.js        # listen on PORT, graceful shutdown (close pool)
src/app.js          # express(), json limit, CORS, routes, 404 + error handlers (exported for tests)
src/db.js           # pg Pool
src/storage.js      # S3 client + put/get/presign helpers
src/errors.js       # HttpError + spec-shaped error responder
src/routes/*.js     # one router per resource from CONTRACT.md
db/migrations/*.sql # numbered, idempotent (CREATE TABLE IF NOT EXISTS)
scripts/migrate.js  # runs migrations in order inside a transaction
tests/contract.test.js  # node:test + fetch against BASE_URL
Dockerfile, .dockerignore, .gitignore, .env.example, README.md
```

## Wiring rules

**DB (`src/db.js`)**: `new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000 })`. Always use parameterized queries (`$1`), never string-built SQL. Add `pool.on('error', log)` so an idle-client error doesn't crash the process. Neon scales to zero, so the first query after idle can take a few hundred ms. Keep the pool warm, or tolerate it with the timeout above.

**Migrations**: run `npm run migrate` against the **direct** (non-pooler) host. Derive it by removing `-pooler` from the hostname, or put `DATABASE_URL_UNPOOLED` in `.env`. Keep migrations idempotent so a re-run on deploy is safe.

**Storage (`src/storage.js`)**: `new S3Client({ forcePathStyle: true })`. **`forcePathStyle: true` is required by Neon.** The endpoint, region and creds come from the `AWS_*` env vars. Helpers: `putObject(key, body, contentType)`, `getObject(key)` (`Body.transformToByteArray()`), and `presignGet(key, expiresIn=3600)` via `getSignedUrl`. Store the **key** in Postgres, never the bytes. Use keys like `<resource>/<uuid>.<ext>`.

**Express app**:
- `app.use(express.json({ limit: '5mb' }))`. A malformed JSON body throws `entity.parse.failed`: map it to the spec's 400 shape.
- CORS: set `Access-Control-Allow-Origin: *` with a tiny middleware (no package needed) unless the spec says otherwise.
- `GET /health` → `200 {"status":"ok"}` with **no DB or S3 call** (the submission requirement). Optionally add `GET /health/deep` that checks `SELECT 1` plus `HeadBucket`, for your own monitoring.
- Validate every request with **zod** `safeParse`. On failure, respond with the spec's status and error body (`hack-api`).
- Express 5 forwards rejected promises from async handlers to the error handler. On Express 4, wrap handlers.
- Final middleware order: routes → 404 JSON handler → error handler that returns the spec-shaped JSON and logs the stack server-side. Never send HTML or a stack trace.
- Use `app.set('trust proxy', 1)` behind nginx.

**Tests**: `node --test tests/` with global `fetch` against `process.env.BASE_URL ?? 'http://localhost:8080'`, covering the PDF examples plus edge cases (`hack-api` §4). Run them against prod after each deploy: `BASE_URL=https://<host> npm test`.

## Scripts (package.json)

`prepare`: `git config core.hooksPath .githooks` (turns on the shared secret-guard pre-commit hook for every teammate on `npm install`) · `dev`: `node --env-file-if-exists=.env --watch src/index.js` · `start`: `node src/index.js` (env comes from the host in prod) · `migrate` · `test`.

## Docker

`node:22-alpine` (or `node:24-alpine`), `WORKDIR /app`, `COPY package*.json` → `npm ci --omit=dev` → `COPY src db scripts`, `ENV NODE_ENV=production PORT=8080`, `EXPOSE 8080`, `USER node`, `CMD ["node","src/index.js"]`. Add a `.dockerignore` covering `node_modules`, `.env*` (keep `.env.example`) and `.git`. On the server, pass env with `--env-file` or compose `env_file:`, never baked in.
