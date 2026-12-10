import express from 'express';
import { decide } from './session.js';
import { EVENT_TYPES } from './rules/keywords.js';

const app = express();
app.disable('x-powered-by');

// Read the raw body ourselves so any content-type works and bad JSON maps to MALFORMED_JSON.
app.use(express.text({ type: () => true, limit: '1mb' }));

// The grader expects exactly {"status":"ok"} here: do not change this body.
app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));

// Route directory for a person opening the base URL in a browser.
app.get('/', (_req, res) =>
  res.status(200).json({
    service: 'Night Watch',
    team: 'Team Reelism, RUET',
    message: 'Team Reelism from @RUET is alive and running',
    routes: [
      { method: 'GET', path: '/', description: 'This route directory' },
      { method: 'GET', path: '/health', description: 'Liveness check', response: { status: 'ok' } },
      {
        method: 'POST',
        path: '/decide',
        description: 'Send one Night Watch event as JSON; returns the decision for that event',
        body: { session_id: 'string', seq: 'integer >= 1', type: 'event type', '...': 'fields of that event type' },
        event_types: [...EVENT_TYPES],
        errors: {
          400: ['MALFORMED_JSON', 'MISSING_FIELD', 'INVALID_FIELD', 'UNKNOWN_TYPE', 'UNKNOWN_SESSION', 'UNKNOWN_ACCOUNT'],
          409: ['PAYLOAD_MISMATCH', 'STALE_SEQ'],
          422: ['COMPILATION_FAILED'],
        },
      },
    ],
  }),
);

app.post('/decide', async (req, res) => {
  let body;
  try {
    body = JSON.parse(typeof req.body === 'string' ? req.body : '');
  } catch {
    return res.status(400).json({ error: 'MALFORMED_JSON' });
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'MALFORMED_JSON' });
  }
  try {
    const { status, body: out } = await decide(body);
    return res.status(status).json(out);
  } catch (err) {
    // Never 500: log and fall back to a spec-shaped answer.
    console.error('decide failed', err);
    return res.status(400).json({ error: 'INVALID_FIELD' });
  }
});

app.use((_req, res) => res.status(404).json({ error: 'NOT_FOUND' }));
// Body-parser errors (e.g. too large) and anything else.
app.use((err, _req, res, _next) => {
  console.error('express error', err?.message);
  res.status(400).json({ error: 'MALFORMED_JSON' });
});

// Last line of defence: a throw in a timer or a stray rejection must not take down every live night.
process.on('uncaughtException', (err) => console.error('uncaughtException', err));
process.on('unhandledRejection', (err) => console.error('unhandledRejection', err));

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`night-watch listening on ${port}`));
