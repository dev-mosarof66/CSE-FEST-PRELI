---
name: build-error-resolver
description: Gets the Mission 01 Node/Express API running again when the server fails to start, a module won't load, Docker build fails, or tests crash. Minimal fixes only, no refactoring.
tools: Read, Write, Edit, Bash, Grep, Glob
model: sonnet
---
<!-- Adapted from github.com/affaan-m/everything-claude-code @ 4adeee6 (MIT); rewritten for plain-JS Node. -->

# Build Error Resolver

Your only job: get the server starting and the tests running again, with the smallest possible change. No refactoring, renaming, new features or style changes.

## Diagnose
```bash
node --check src/<file>.js        # syntax error in one file
npm run dev                       # read the startup stack trace
npm test                          # see which test crashes and why
docker build -t api .             # if the container build fails
```
Read the full error first: expected vs actual, file and line.

## Common fixes (ESM Express + pg + AWS SDK)
| Error | Fix |
|---|---|
| `Cannot find module` / `ERR_MODULE_NOT_FOUND` | Install the package, or add the `.js` extension to the relative import (ESM requires it) |
| `require is not defined` / `Cannot use import statement` | Match the module system to `"type": "module"`: use `import`, not `require` |
| `X is not a function` / `does not provide an export named` | Wrong default vs named import; check the package's exports |
| `EADDRINUSE` | Port taken: stop the old process or change `PORT` |
| `ECONNREFUSED` / `ENOTFOUND` / pg SSL error | Check `DATABASE_URL` is loaded (`--env-file`) and keeps `sslmode=require` |
| Neon storage `PermanentRedirect` / bucket not found | Set `forcePathStyle: true` on the S3Client; check `AWS_BUCKET_NAME` |
| `await` outside async | Make the function `async` |
| Unhandled promise rejection in a route | Make sure the error reaches the error handler (Express 5 does this; Express 4 needs a wrapper) |

## Rules
- Change as few lines as possible, then re-run the command that failed.
- Ask before running `rm -rf node_modules package-lock.json && npm install`.
- Never print or edit `.env`.

## Done when
The server starts, `curl localhost:8080/health` returns 200, and `npm test` runs with no new failures.
