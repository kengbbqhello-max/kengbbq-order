// Nối Kho Tổng (bản Cloudflare + Postgres) với KẺNG BBQ TỔNG và KIỂM KHO CN: /internal/summary và đẩy sản phẩm sang KIỂM KHO. Chạy trong npm run test:cloud.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newEnv, ADMIN_PASSWORD } from './cloud-harness.js';

let env; const realFetch = globalThis.fetch;
before(async () => { env = await newEnv(); });
after(() => { globalThis.fetch = realFetch; return env.close(); });
const call = async (path, { method = 'GET', body, cookie, headers = {} } = {}) => {
  const res = await env.fetch(env.base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
};
const login = async (username, password) => (await call('/api/auth/login', { method: 'POST', body: { username, password } })).cookie;

test('/internal/summary: cần khóa bí mật, trả đúng định dạng chung cho Dashboard Tổng', async () => {
  assert.equal((await call('/internal/summary')).status, 403);
  assert.equal((await call('/internal/summary', { headers: { 'X-Sync-Secret': 'sai' } })).status, 403);
  const ok = await call('/internal/summary?days=7', { headers: { 'X-Sync-Secret': 'test-secret' } });
  assert.equal(ok.status, 200); assert.equal(ok.data.site, 'kho');
  assert.ok(ok.data.kpis.length >= 8 && ok.data.charts.length >= 2 && ok.data.tables.length >= 3);
  for (const c of ok.data.charts) for (const s of c.series) assert.equal(s.data.length, c.labels.length);
  assert.equal(ok.data.charts[0].labels.length, 7);
  assert.equal((await call('/internal/summary?days=3', { headers: { 'X-Sync-Secret': 'test-secret' } })).data.charts[0].labels.length, 3);
});

test('đồng bộ sản phẩm sang KIỂM KHO CN: chỉ admin, gửi đúng dữ liệu + khóa, lỗi bên kia báo rõ', async () => {
  await env.pg.query("insert into categories (name, sort_order) values ('Bò', 1), ('Heo', 2)");
  await env.pg.query("insert into products (sku, name, unit, price, category_id, sort_order, barcode, market_price) values ('BC01', 'Ba chỉ bò Mỹ', 'kg', 295000, 1, 1, '893001', 1), ('SUON01', 'Sườn heo', 'kg', 165000, 2, 1, null, 0)");
  const admin = await login('admin', ADMIN_PASSWORD);
  assert.equal((await call('/api/users', { method: 'POST', cookie: admin, body: { username: 'kho1', password: 'matkhau1', full_name: 'Kho', role: 'kho' } })).status, 201);
  const kho = await login('kho1', 'matkhau1'), sent = []; let reply = { status: 200, body: { ok: true } };
  globalThis.fetch = async (u, init) => { sent.push({ url: String(u), secret: init.headers['X-Sync-Secret'], body: JSON.parse(init.body) }); return Response.json(reply.body, { status: reply.status }); };
  assert.equal((await call('/api/kiemkho/dong-bo', { method: 'POST', cookie: kho })).status, 403);
  assert.equal((await call('/api/kiemkho/dong-bo', { method: 'POST' })).status, 401);
  const ok = await call('/api/kiemkho/dong-bo', { method: 'POST', cookie: admin });
  assert.equal(ok.status, 200); assert.equal(ok.data.count, 2); assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://kk.test/internal/products'); assert.equal(sent[0].secret, 'test-secret');
  const p = sent[0].body.products.find(x => x.code === 'BC01');
  assert.deepEqual({ ...p }, { code: 'BC01', name: 'Ba chỉ bò Mỹ', unit: 'kg', price: 295000, active: true, category: 'Bò', sort_order: 1, barcode: '893001', market_price: true });
  assert.deepEqual(sent[0].body.categories, [{ name: 'Bò', sort_order: 0 }, { name: 'Heo', sort_order: 1 }]);
  reply = { status: 403, body: { error: 'Khóa bí mật không đúng' } };
  const bad = await call('/api/kiemkho/dong-bo', { method: 'POST', cookie: admin }); assert.equal(bad.status, 502); assert.match(bad.data.error, /từ chối/);
  globalThis.fetch = async () => { throw new Error('mạng'); };
  assert.equal((await call('/api/kiemkho/dong-bo', { method: 'POST', cookie: admin })).status, 502);
});
