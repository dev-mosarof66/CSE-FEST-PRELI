---
name: backend-patterns
description: Backend patterns for the Mission 01 Express + pg (Neon) API: route/service/repository split, query efficiency, transactions, central error handling, retries, in-memory caching, structured logging. Use when designing endpoints or their data access.
---
<!-- Adapted from github.com/affaan-m/everything-claude-code @ 4adeee6 (MIT); rewritten for plain-JS Express + pg. -->

# Backend patterns (Express + pg)

`CONTRACT.md` always wins: paths, status codes, field names and error shape come from the problem spec, not from this file. Wiring (pool, S3 client, layout) is in `hack-stack`.

## Layering (keep it thin)
- **Route** (`src/routes/*.js`): parse and validate with zod, call the service, map the result to the spec's response shape.
- **Service**: business logic and AI calls. No `req`/`res` in here.
- **Repository**: SQL only, one function per query, always parameterized.

Skip a layer when it adds nothing. A 4-hour build doesn't need interfaces or classes.

## Query efficiency
- Select only the columns you return: no `SELECT *` (less data, and no surprise fields in responses).
- **Avoid N+1:** fetch related rows in one query (a `JOIN`, or `WHERE id = ANY(...)` with an array param), then group them in JS with a `Map`.
- Paginate lists with `LIMIT`/`OFFSET` (or whatever the spec says), and keep a sane maximum limit.
- Index the columns you filter or sort on, in an idempotent migration (`CREATE INDEX IF NOT EXISTS`).
- `pg` returns `bigint`/`numeric` as strings and dates as `Date` objects: convert them when mapping to the response.

## Transactions (multi-statement writes)
```js
const client = await pool.connect();
try {
  await client.query('BEGIN');
  // ... several client.query(text, values) calls ...
  await client.query('COMMIT');
} catch (e) {
  await client.query('ROLLBACK');
  throw e;
} finally {
  client.release();
}
```
Use the same `client` for every statement inside the transaction, never `pool.query`.

## Central error handling
```js
export class HttpError extends Error {
  constructor(status, body) { super(body?.message ?? 'error'); this.status = status; this.body = body; }
}
// last middleware in app.js
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json(err.body);   // body already in spec shape
  if (err.type === 'entity.parse.failed') return res.status(400).json(/* spec's bad-request body */);
  console.error(err);                                                            // stack stays server-side
  res.status(500).json(/* spec's generic error body */);
});
```
Throw `new HttpError(404, {...})` from services; never build error JSON in many places.

## Retry with backoff (external calls: LLM, storage)
```js
export async function withRetry(fn, { tries = 3, baseMs = 300 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; if (i < tries - 1) await new Promise(r => setTimeout(r, baseMs * 2 ** i)); }
  }
  throw last;
}
```
Keep the total retry time under the grader's timeout. Retry only transient errors (timeouts, 429, 5xx), not 4xx.

## Caching (no Redis)
Graders repeat requests. Cache expensive results (LLM calls, heavy queries) in an in-memory `Map` keyed by normalized input, with a TTL and a size cap:
```js
const cache = new Map();
export async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.val;
  const val = await fn();
  if (cache.size > 1000) cache.delete(cache.keys().next().value);
  cache.set(key, { val, exp: Date.now() + ttlMs });
  return val;
}
```

## Structured logging
Log one JSON line per request (method, path, status, ms, request id) and per error, which is enough to debug from `docker logs`. Never log secrets or full request bodies.
```js
app.use((req, res, next) => {
  const t = Date.now(), id = crypto.randomUUID();
  res.on('finish', () => console.log(JSON.stringify({ id, m: req.method, p: req.path, s: res.statusCode, ms: Date.now() - t })));
  next();
});
```
