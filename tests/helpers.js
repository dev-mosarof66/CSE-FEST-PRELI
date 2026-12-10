import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const MAX_LATENCY_MS = 8000;

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function uid(prefix = 'S') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export async function ensureServer(options = {}) {
  const { envOverrides = {}, skipEnvFile = false, forceLocal = false } = options;
  const envBase = process.env.BASE_URL?.trim();
  if (envBase && !forceLocal) {
    return {
      baseUrl: envBase.replace(/\/$/, ''),
      spawned: false,
      close: async () => {},
    };
  }

  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const args = skipEnvFile
    ? ['src/server.js']
    : ['--env-file-if-exists=.env', '--env-file-if-exists=.env.local', 'src/server.js'];
  const child = spawn(process.execPath, args, {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: String(port), ...envOverrides },
    stdio: 'ignore',
  });

  let exited = false;
  let exitInfo = null;
  child.once('exit', (code, signal) => {
    exited = true;
    exitInfo = { code, signal };
  });

  const deadline = Date.now() + 5000;
  let ready = false;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`src/server.js exited prematurely (${JSON.stringify(exitInfo)})`);
    }
    try {
      const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(500) });
      if (res.status === 200) {
        ready = true;
        break;
      }
    } catch {
      // Server not listening yet
    }
    await sleep(100);
  }

  if (!ready) {
    if (!exited) child.kill();
    throw new Error(`Timed out waiting for local server on ${baseUrl}/health`);
  }

  const close = async () => {
    if (exited) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 2000);
      timer.unref();
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill();
    });
  };

  return { baseUrl, spawned: true, close };
}

export async function postDecide(baseUrl, payloadOrRawString) {
  const url = `${baseUrl.replace(/\/$/, '')}/decide`;
  const body = typeof payloadOrRawString === 'string'
    ? payloadOrRawString
    : JSON.stringify(payloadOrRawString);

  const start = performance.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal: AbortSignal.timeout(9000),
  });
  const rawText = await res.text();
  const elapsedMs = Math.round(performance.now() - start);

  assert.ok(
    elapsedMs <= MAX_LATENCY_MS,
    `POST /decide took ${elapsedMs}ms (> ${MAX_LATENCY_MS}ms limit)`
  );

  const contentType = res.headers.get('content-type') || '';
  assert.ok(
    contentType.toLowerCase().includes('application/json'),
    `Expected application/json Content-Type, got "${contentType}" (status=${res.status}, body=${rawText})`
  );

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = undefined;
  }

  return { status: res.status, body: parsed, rawText, elapsedMs };
}

export function makeCustomer(overrides = {}) {
  return {
    id: 'C-100',
    segment: 'SALARIED',
    age_band: '26-35',
    account_age_days: 365,
    last_active_days: 1,
    avg_monthly_out: 30000,
    home_geo: 'Dhaka',
    ...overrides,
  };
}

export function makeSessionStart(sessionId, configOverrides = {}) {
  const defaultConfig = {
    night_start: '2026-12-10T22:00:00+06:00',
    night_end: '2026-12-11T04:00:00+06:00',
    hold_capacity_per_hour: 5,
    gap_timeout_ms: 1500,
    accounts: [{ account_id: 'A-100', customer_id: 'C-100', balance: 100000 }],
    rules: {
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [],
    },
  };

  return {
    session_id: sessionId,
    seq: 1,
    type: 'SESSION_START',
    ts: '2026-12-10T22:00:00+06:00',
    received_at: '2026-12-10T22:00:00+06:00',
    config: {
      ...defaultConfig,
      ...configOverrides,
    },
  };
}

export function makeTransfer(sessionId, seq, ts, overrides = {}) {
  const { customer, counterparty, ...rest } = overrides;

  let resolvedCustomer;
  if (Object.hasOwn(overrides, 'customer')) {
    resolvedCustomer = customer && typeof customer === 'object' ? makeCustomer(customer) : customer;
  } else {
    resolvedCustomer = makeCustomer();
  }

  let resolvedCounterparty;
  const defaultCounterparty = {
    account_id: 'X-100',
    bank: 'Eastern Bank',
    name: 'Payee',
    first_seen: null,
  };
  if (Object.hasOwn(overrides, 'counterparty')) {
    resolvedCounterparty = counterparty && typeof counterparty === 'object'
      ? { ...defaultCounterparty, ...counterparty }
      : counterparty;
  } else {
    resolvedCounterparty = defaultCounterparty;
  }

  return {
    session_id: sessionId,
    seq,
    type: 'TRANSFER',
    ts,
    received_at: ts,
    customer: resolvedCustomer,
    account_id: 'A-100',
    amount: 1000,
    rail: 'NPSB',
    device_id: 'D-100',
    geo: 'Dhaka',
    counterparty: resolvedCounterparty,
    ...rest,
  };
}
