---
name: security-review
description: Security checklist for the Mission 01 Express + Neon API: secrets, input validation, parameterized SQL, safe errors, file uploads, dependencies. Use before deploying or submitting, or after adding an endpoint that takes user input or files.
---
<!-- Adapted from github.com/affaan-m/everything-claude-code @ 4adeee6 (MIT); trimmed to what an HTTP-graded API needs. -->

# Security review (Mission 01)

Run before 21:15 BST. Report each item as ✅ / ❌ with the fix.

## 1. Secrets
- No API keys, passwords or connection strings in code. Read them only from `process.env`.
- Fail fast at startup if a required var is missing: `if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL not configured')`.
- `.env` gitignored, `.env.example` committed with empty values, nothing secret in git history (`git log -p | grep -iE "sk-|secret|password"`).
- Production secrets live in the server env file, not baked into the Docker image.

## 2. Input validation
- Every body, query and param goes through a zod schema with `safeParse` before use.
- Use whitelists (enums, `z.string().max(...)`, `z.number().int().min(...)`), not blacklists.
- Cap body size: `express.json({ limit: '5mb' })`.
- Error responses follow the spec's shape and don't leak internals.

## 3. SQL injection
- Never build SQL with template strings or `+`. Always use parameterized queries with `pg`: put the values in the params array and use Postgres' numbered placeholders in the SQL text.
- Dynamic `ORDER BY` / column names: map the user value through a fixed whitelist object, never interpolate it.

## 4. File uploads (Neon Object Storage)
- Check size, MIME type and extension against an allowlist before uploading.
- Generate the object key yourself (`uploads/<uuid>.<ext>`); never use the client's filename as the key.
- Keep the bucket private; hand out short-lived presigned GET URLs.

## 5. Sensitive data exposure
- Never log secrets, full connection strings or request bodies containing credentials.
- 500 responses: a generic message in the spec's shape. Log the stack server-side only. No `error.stack` in responses.

## 6. Dependencies
- `npm audit --audit-level=high` shows nothing critical.
- `package-lock.json` committed; Docker uses `npm ci`.

## Pre-submit checklist
- [ ] No secrets in code or history
- [ ] All inputs validated with zod
- [ ] All SQL parameterized
- [ ] Uploads validated, keys server-generated, bucket private
- [ ] No stack traces or secrets in responses or logs
- [ ] `npm audit` clean of high/critical
- [ ] HTTPS on the deployed URL
