import { readFileSync } from 'node:fs';
import pg from 'pg';

export function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function createPool() {
  const pool = new pg.Pool({
    connectionString: required('DATABASE_URL'),
    max: 5,
    connectionTimeoutMillis: 2_000,
    query_timeout: 5_000,
  });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on('error', (err) => log('database connection lost', { error: err.message }));
  return pool;
}

export function log(message, fields = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), message, ...fields }));
}

export const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
