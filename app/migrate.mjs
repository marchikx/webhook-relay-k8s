import { PostgresOutboxStore } from '@xmarchik/webhook-relay';
import { createPool, log } from './config.mjs';

const pool = createPool();
await new PostgresOutboxStore(pool).migrate();
await pool.end();
log('schema is up to date');
