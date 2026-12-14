// Cloudflare Pages Functions: mọi yêu cầu /api/*, /internal/*, /sso đi qua đây (xem build.mjs → _routes.json).
import { handle } from '../src/cloud/handler.js';
import { connectPostgres, readCache } from '../src/cloud/pg.js';

export async function onRequest({ request, env, waitUntil }) {
  const url = env.HYPERDRIVE?.connectionString || env.DATABASE_URL;
  if (!url) return Response.json({ error: 'Chưa cấu hình kết nối database (Hyperdrive hoặc DATABASE_URL)' }, { status: 500 });
  const t0 = performance.now();
  const { db: raw, stats, close } = connectPostgres(url, { ssl: !env.HYPERDRIVE, max: 4 });
  const db = request.method === 'GET' ? readCache(raw) : raw;
  const bg = [];
  const track = p => { const pr = Promise.resolve(p).catch(() => {}); bg.push(pr); waitUntil(pr); };
  try {
    const res = await handle(request, { env, db, assets: r => env.ASSETS.fetch(r), waitUntil: track });
    const tot = performance.now() - t0;
    const h = new Headers(res.headers);
    h.set('Server-Timing', `db;dur=${stats.ms.toFixed(1)};desc="${stats.q}q", tot;dur=${tot.toFixed(1)}`);
    if (tot > 800 || res.status >= 500) console.log(JSON.stringify({ app: env.APP_MODE === 'shop' ? 'order' : 'tongkho', m: request.method, p: new URL(request.url).pathname, s: res.status, tot: Math.round(tot), dbMs: Math.round(stats.ms), dbQ: stats.q }));
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
  } finally {
    waitUntil((async () => {
      while (bg.length) {
        const batch = bg.splice(0);
        await Promise.allSettled(batch);
      }
      await close();
    })());
  }
}
