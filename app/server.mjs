// Accepts events over HTTP, stores them in Postgres and delivers them to one fixed receiver.
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { PostgresOutboxStore, processOnce } from '@xmarchik/webhook-relay';
import { createPool, log, required, version } from './config.mjs';

const MAX_BODY_BYTES = 256 * 1024;
const IDLE_WAIT_MS = 500;
const ID_PATTERN = /^[\w.:-]{1,128}$/;

const targetUrl = required('TARGET_URL');
const hmacSecret = required('HMAC_SECRET');
const apiToken = Buffer.from(`Bearer ${required('API_TOKEN')}`);
const leaseMs = Number(process.env.LEASE_MS ?? 15_000);
const port = Number(process.env.PORT ?? 8080);
const pool = createPool();
const store = new PostgresOutboxStore(pool);
let stopping = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function authorized(req) {
  const given = Buffer.from(req.headers.authorization ?? '');
  return given.length === apiToken.length && timingSafeEqual(given, apiToken);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function acceptEvent(req) {
  if (!authorized(req)) return [401, { error: 'unauthorized' }];
  const id = req.headers['x-event-id'];
  if (!ID_PATTERN.test(id ?? '')) return [400, { error: 'x-event-id is required' }];
  const body = await readBody(req);
  if (body === null) return [413, { error: 'body is too large' }];
  const saved = await store.enqueue({ id, targetUrl, body });
  return [202, { id: saved.id, status: saved.status }];
}

async function route(req) {
  if (req.url === '/healthz') return [200, { version }];
  if (req.url === '/readyz') {
    if (stopping) return [503, { error: 'stopping' }];
    await pool.query('SELECT 1');
    return [200, { version }];
  }
  if (req.method === 'POST' && req.url === '/events') return acceptEvent(req);
  return [404, { error: 'not found' }];
}

const server = createServer(async (req, res) => {
  let status = 503;
  let payload = { error: 'database is unavailable' };
  try {
    [status, payload] = await route(req);
  } catch (err) {
    log('request failed', { path: req.url, error: err.message });
  }
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
});

async function deliverForever() {
  while (!stopping) {
    try {
      const result = await processOnce({ store, workerId: hostname(), leaseMs, hmacSecret, fetch });
      if (result.outcome === 'idle') await sleep(IDLE_WAIT_MS);
      else log('delivery', result);
    } catch (err) {
      log('delivery loop paused', { error: err.message });
      await sleep(IDLE_WAIT_MS * 4);
    }
  }
}

async function shutdown(signal, delivering) {
  if (stopping) return;
  stopping = true;
  log('stopping', { signal });
  await delivering; // finish the attempt in flight so its result is recorded
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
}

server.listen(port, () => log('listening', { port, version }));
const delivering = deliverForever();
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => shutdown(signal, delivering));
