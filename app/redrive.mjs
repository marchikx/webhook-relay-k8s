// Lists events that ran out of attempts; with --send puts them back in the queue.
import { PostgresOutboxStore } from '@xmarchik/webhook-relay';
import { createPool, log } from './config.mjs';

const pool = createPool();
const store = new PostgresOutboxStore(pool);
const dead = await store.listDeadLetters();
for (const { id, attemptCount, lastError } of dead) log('dead event', { id, attemptCount, lastError });
if (process.argv.includes('--send')) for (const { id } of dead) await store.redrive(id);
console.log(dead.length);
await pool.end();
