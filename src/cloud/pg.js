// Lớp truy cập Postgres dùng chung (node-postgres `pg`).
// Dùng `pg` (Extended Query chuẩn 1-RTT, tránh lỗi prepare:false + unsafe 2-RTT & DISCARD ALL của postgres.js qua Hyperdrive).
import { Pool, types } from 'pg';

types.setTypeParser(20, Number);
types.setTypeParser(1700, Number);

const toPg = text => { let n = 0; return text.replace(/\?/g, () => '$' + ++n); };

function wrap(exec, transaction, stats = null) {
  const timed = async (text, p) => {
    const t0 = performance.now();
    try { return await exec(text, p); }
    finally { if (stats) { stats.q++; stats.ms += performance.now() - t0; } }
  };
  const db = {
    all: async (text, ...p) => (await timed(toPg(text), p)).rows,
    get: async (text, ...p) => (await timed(toPg(text), p)).rows[0],
    run: async (text, ...p) => ({ changes: (await timed(toPg(text), p)).count }),
    insert: async (text, ...p) => (await timed(toPg(text) + ' RETURNING id', p)).rows[0].id,
    tx: fn => {
      if (!transaction) throw new Error('Không lồng transaction');
      return transaction(exec2 => fn(wrap(exec2, null, stats)));
    },
  };
  return db;
}

export function connectPostgres(url, { ssl = !/localhost|127.0.0.1/.test(url), max = 4, pool: customPool } = {}) {
  const pool = customPool || new Pool({
    connectionString: url,
    ssl: ssl ? { rejectUnauthorized: false } : false,
    max,
    idleTimeoutMillis: 5000,
    connectionTimeoutMillis: 10000,
  });
  pool.on?.('error', () => {});
  const stats = { q: 0, ms: 0 };
  const exec = client => async (text, params) => {
    const r = await client.query(text, params);
    return { rows: r.rows, count: r.rowCount ?? r.rows.length };
  };
  const transaction = async fn => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(exec(client));
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  };
  return { db: wrap(exec(pool), transaction, stats), stats, close: () => pool.end().catch(() => {}) };
}

export function readCache(db) {
  const seen = new Map();
  const memo = kind => (text, ...p) => {
    const k = kind + text + JSON.stringify(p);
    if (!seen.has(k)) seen.set(k, db[kind](text, ...p));
    return seen.get(k).then(r => Array.isArray(r) ? r.map(x => ({ ...x })) : r && { ...r });
  };
  const write = kind => (...a) => { seen.clear(); return db[kind](...a); };
  return { all: memo('all'), get: memo('get'), run: write('run'), insert: write('insert'), tx: write('tx') };
}

export async function edgeCacheJson(request, waitUntil, key, ttlSec, compute, { bypass = false, shouldCache = null } = {}) {
  const cache = globalThis.caches?.default;
  if (!cache || !request) return await compute();
  const origin = new URL(request.url).origin;
  const cacheReq = new Request(`${origin}/__edge_cache/${encodeURIComponent(key)}`, { method: 'GET' });
  if (!bypass) {
    try {
      const hit = await cache.match(cacheReq);
      if (hit) return (await hit.json()).d;
    } catch {}
  }
  const data = await compute();
  if (data !== undefined && data !== null && (!shouldCache || shouldCache(data))) {
    const res = new Response(JSON.stringify({ t: Date.now(), d: data }), {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${ttlSec}` },
    });
    const p = cache.put(cacheReq, res).catch(() => {});
    if (waitUntil) waitUntil(p);
  }
  return data;
}

export function wrapPglite(pg) {
  const exec = s => async (text, params) => { const r = await s.query(text, params); return { rows: r.rows, count: r.affectedRows ?? r.rows.length }; };
  return wrap(exec(pg), fn => pg.transaction(tx => fn(exec(tx))));
}
export const pgliteParsers = { 20: Number, 1700: Number };
