import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newEnv, ADMIN_PASSWORD } from './cloud-harness.js';
import { ensureLot } from '../src/cloud/core.js';
import { khoSummary } from '../src/cloud/summary.js';
import { edgeCacheJson } from '../src/cloud/pg.js';

let env, admin;
before(async () => {
  env = await newEnv();
  const r = await env.fetch(env.base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  admin = r.headers.get('set-cookie').split(';')[0];
});
after(() => env.close());

async function call(path, { method = 'GET', body, cookie = admin } = {}) {
  const res = await env.fetch(env.base + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await res.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: res.status, data: j };
}

test('P1-2: /api/stock/report trả phan_loai_id và lọc category=0 đúng sản phẩm Chưa phân loại', async () => {
  const cat = (await call('/api/categories', { method: 'POST', body: { name: 'Thịt bò' } })).data;
  await call('/api/products', { method: 'POST', body: { sku: 'C1', name: 'Có loại', unit: 'kg', price: 100, cost: 50, low_stock: 0, category_id: cat.id } });
  await call('/api/products', { method: 'POST', body: { sku: 'C0', name: 'Chưa loại', unit: 'kg', price: 100, cost: 50, low_stock: 0 } });

  const all = (await call('/api/stock/report')).data;
  const r1 = all.rows.find(r => r.sku === 'C1');
  const r0 = all.rows.find(r => r.sku === 'C0');
  assert.equal(r1.phan_loai_id, cat.id);
  assert.equal(r0.phan_loai_id, null);

  const only0 = (await call('/api/stock/report?category=0')).data;
  assert.ok(only0.rows.some(r => r.sku === 'C0'));
  assert.equal(only0.rows.some(r => r.sku === 'C1'), false);

  const onlyCat = (await call('/api/stock/report?category=' + cat.id)).data;
  assert.ok(onlyCat.rows.some(r => r.sku === 'C1'));
  assert.equal(onlyCat.rows.some(r => r.sku === 'C0'), false);
});

test('P1-4: nhập hàng sản phẩm thời giá ghi unit_cost mới vào stock_moves (kể cả 2 dòng cùng SP)', async () => {
  const p = (await call('/api/products', {
    method: 'POST',
    body: { sku: 'TG1', name: 'Tôm thời giá', unit: 'kg', price: 200000, cost: 100000, low_stock: 0, market_price: true },
  })).data;
  const r = await call('/api/stock-ins', {
    method: 'POST',
    body: {
      items: [
        { product_id: p.id, qty: 2, cost: 135000 },
        { product_id: p.id, qty: 1, cost: 145000 },
      ],
    },
  });
  assert.equal(r.status, 201);
  const moves = await env.db.all('SELECT unit_cost, delta FROM stock_moves WHERE product_id = ? ORDER BY id', p.id);
  assert.equal(moves.length, 2);
  assert.equal(moves[0].unit_cost, 135000);
  assert.equal(moves[1].unit_cost, 145000);
  const prod = await env.db.get('SELECT cost FROM products WHERE id = ?', p.id);
  assert.equal(prod.cost, 145000);
});

test('P1-7: import Excel parse số thập phân Việt Nam (12,5 / 1.250,5) chính xác', async () => {
  const res = await call('/api/products/import', {
    method: 'POST',
    body: {
      apply: true,
      rows: [
        { sku: 'IMP1', name: 'Nấm kim', unit: 'kg', price: '120.000 đ', cost: '80.000', low_stock: '12,5', stock: '1.250,5' },
      ],
    },
  });
  assert.equal(res.status, 200);
  const p = await env.db.get('SELECT low_stock, stock, price, cost FROM products WHERE sku = ?', 'IMP1');
  assert.equal(p.low_stock, 12.5);
  assert.equal(p.stock, 1250.5);
  assert.equal(p.price, 120000);
  assert.equal(p.cost, 80000);
});

test('Đợt 1: ensureLot 1-RTT cộng dồn đúng trong ngày & /api/stock-moves?from=abc trả 400', async () => {
  const p = (await call('/api/products', { method: 'POST', body: { sku: 'LOT1', name: 'Hàng lô', unit: 'kg', price: 100, cost: 50, low_stock: 0 } })).data;
  const l1 = await ensureLot(env.db, p.id, 3, '2026-12-15');
  assert.equal(l1.lot_sku, 'LOT1-261215');
  assert.equal(l1.qty_received, 3);
  const l2 = await ensureLot(env.db, p.id, 2.5, '2026-12-15');
  assert.equal(l2.id, l1.id);
  assert.equal(l2.qty_received, 5.5);
  assert.equal(l2.qty_left, 5.5);

  const badDate = await call('/api/stock-moves?from=abc');
  assert.equal(badDate.status, 400);
  const badCal = await call('/api/stock-moves?to=2026-02-31');
  assert.equal(badCal.status, 400);
  const okDate = await call('/api/stock-moves?from=2026-01-01&to=2026-12-31');
  assert.equal(okDate.status, 200);
});

test('P2: khoSummary đếm đúng tổng thực >15 mặt hàng sắp hết & P1-6 edgeCacheJson bypass vẫn put()', async () => {
  for (let i = 1; i <= 18; i++) {
    await env.db.run(
      'INSERT INTO products (sku, name, unit, price, cost, stock, low_stock, active) VALUES (?,?,?,?,?,?,?,1)',
      `LOW${i}`, `Hàng ít ${i}`, 'kg', 100, 50, 0, 5,
    );
  }
  const sum = await khoSummary(env.db, 7);
  const kpiLow = sum.kpis.find(k => k.label === 'Hàng sắp hết');
  assert.ok(kpiLow.value >= 18, `phải đếm tổng thực >= 18, nhận ${kpiLow.value}`);
  assert.equal(sum.tables.find(t => t.title === 'Hàng sắp hết').rows.length, 15, 'bảng vẫn giới hạn 15 dòng');

  // P1-6: edgeCacheJson bypass=true vẫn ghi cache.put()
  const store = new Map();
  const prevCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(req) { const v = store.get(req.url); return v ? v.clone() : undefined; },
      async put(req, res) { store.set(req.url, res.clone()); },
    },
  };
  try {
    const wait = [];
    const req = new Request('https://kho.test/internal/summary?days=7');
    await edgeCacheJson(req, p => wait.push(p), 'k1', 45, async () => ({ v: 1 }));
    await Promise.all(wait.splice(0));
    const fresh = await edgeCacheJson(req, p => wait.push(p), 'k1', 45, async () => ({ v: 2 }), { bypass: true });
    await Promise.all(wait.splice(0));
    assert.equal(fresh.v, 2);
    const after = await edgeCacheJson(req, p => wait.push(p), 'k1', 45, async () => ({ v: 3 }));
    assert.equal(after.v, 2, 'sau bypass=true phải đọc lại được v=2 từ cache');

    // Đợt 2B: SWR nền thật + chống chạy đúp trong cùng isolate + xả hàng đợi trước khi đóng pool
    store.set('https://kho.test/__edge_cache/swr1', new Response(JSON.stringify({ t: Date.now() - 40_000, d: { v: 10 } }), {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' },
    }));
    let calls = 0, closed = false;
    const bg = [];
    const track = p => { const pr = Promise.resolve(p).catch(() => {}); bg.push(pr); };
    const slowCompute = async () => {
      calls++;
      await new Promise(r => setTimeout(r, 20));
      assert.equal(closed, false, 'pool không được đóng trước khi SWR nền chạy xong');
      return { v: 20 };
    };
    const [h1, h2] = await Promise.all([
      edgeCacheJson(req, track, 'swr1', 300, slowCompute, { swrSec: 30 }),
      edgeCacheJson(req, track, 'swr1', 300, slowCompute, { swrSec: 30 }),
    ]);
    assert.equal(h1.v, 10);
    assert.equal(h2.v, 10);
    while (bg.length) await Promise.allSettled(bg.splice(0));
    closed = true;
    assert.equal(calls, 1, 'inflightSwr phải chống chạy trùng 2 lần');
    const h3 = await edgeCacheJson(req, track, 'swr1', 300, async () => ({ v: 99 }), { swrSec: 30 });
    assert.equal(h3.v, 20, 'lần sau phải đọc giá trị mới đã làm mới dưới nền');
  } finally {
    globalThis.caches = prevCaches;
  }
});

test('mobile topbar Kho Tổng có nút Đăng xuất 1 chạm trong .top-act và sửa hover', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const style = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(app, /<div class="top-act"><a class="icon-btn" href="\/san-pham\?low=1"[^>]*>.*<\/a><button class="icon-btn" data-logout/);
  assert.match(style, /\.topbar \.top-act\s*\{/);
  assert.match(style, /\.topbar \.icon-btn:hover\s*\{/);
  assert.match(style, /\.tabbar button:not\(\.on\):hover\s*\{/);
});
