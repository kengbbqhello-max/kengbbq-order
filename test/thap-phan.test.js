// Chạy: npm run test:cloud. Số lượng thập phân (kg lẻ): nhập, bán, trả, hủy, kiểm kho, lô, báo cáo, nhập file, xuất dữ liệu.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newEnv, ADMIN_PASSWORD } from './cloud-harness.js';

let env, admin, p;
before(async () => { env = await newEnv(); admin = (await call('/api/auth/login', { method: 'POST', body: { username: 'admin', password: ADMIN_PASSWORD } })).cookie; });
after(() => env.close());
async function call(path, { method = 'GET', body, cookie = admin } = {}) {
  const res = await env.fetch(env.base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: res.status, data: j, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const post = (u, b) => call(u, { method: 'POST', body: b });
const stock = async () => (await call('/api/products?all=1&q=BCH')).data[0].stock;

test('số lượng lẻ: nhập, bán (tiền làm tròn từng dòng), trả, hủy, kiểm kho; chống sai số 0,1 + 0,2', async () => {
  p = (await post('/api/products', { sku: 'BCH', name: 'Ba chỉ heo', unit: 'kg', price: 320000, cost: 200000, low_stock: 1.5 })).data;
  assert.equal(p.low_stock, 1.5, 'tồn tối thiểu lẻ');
  assert.equal((await post('/api/stock-ins', { items: [{ product_id: p.id, qty: 0.1 }] })).status, 201);
  assert.equal((await post('/api/stock-ins', { items: [{ product_id: p.id, qty: 0.2 }] })).status, 201);
  assert.equal(await stock(), 0.3, '0,1 + 0,2 phải đúng 0,3');
  const si = (await post('/api/stock-ins', { items: [{ product_id: p.id, qty: 10.2, cost: 100000 }] })).data;
  assert.equal((await call('/api/stock-ins/' + si.id)).data.goods_total, 1020000, 'tiền nhập = 10,2 × 100.000');
  assert.equal(await stock(), 10.5);
  // bán lẻ
  const sale = (await post('/api/pos/checkout', { items: [{ product_id: p.id, qty: 1.375 }] })).data;
  assert.equal((await call('/api/orders/' + sale.id)).data.total, 440000, '1,375 × 320.000');
  assert.equal(await stock(), 9.125);
  const s2 = (await post('/api/pos/checkout', { items: [{ product_id: p.id, qty: 0.333 }] })).data;
  assert.equal((await call('/api/orders/' + s2.id)).data.total, 106560, '0,333 × 320.000 = 106.560');
  // từ chối: quá 3 chữ số, chữ, âm, 0, vượt tồn
  for (const q of [1.5555, 'abc', -1, 0, '']) assert.equal((await post('/api/pos/checkout', { items: [{ product_id: p.id, qty: q }] })).status, 400, `qty=${q}`);
  assert.equal((await post('/api/pos/checkout', { items: [{ product_id: p.id, qty: 50.5 }] })).status, 409, 'không đủ hàng');
  assert.equal(await stock(), 8.792);
  // trả hàng một phần lẻ: 0,125 kg × 320.000 = 40.000
  const ret = await post(`/api/orders/${sale.id}/return`, { items: [{ product_id: p.id, qty: 0.125 }] });
  assert.equal(ret.status, 200); assert.equal(ret.data.total, 400000); assert.equal(await stock(), 8.917);
  assert.equal((await post(`/api/orders/${sale.id}/return`, { items: [{ product_id: p.id, qty: 5 }] })).status, 400, 'trả quá số đã mua');
  // hủy hàng và kiểm kho lẻ
  assert.equal((await post('/api/stock-writeoff', { product_id: p.id, qty: 0.417, note: 'hỏng' })).data.stock, 8.5);
  assert.equal((await post('/api/stock-adjust', { product_id: p.id, new_stock: 8.25, note: 'kiểm' })).data.stock, 8.25);
  const mv = (await call('/api/stock-moves?product_id=' + p.id)).data; const last = mv[0] ?? mv.rows?.[0];
  assert.equal(Math.round(((last.delta ?? 0)) * 1000) / 1000, -0.25, 'lịch sử kho ghi đúng số lẻ');
});

test('số lượng lẻ: lô FIFO, báo cáo tồn kho, xuất dữ liệu, nhập từ file', async () => {
  const lots = (await call(`/api/products/${p.id}/lots`)).data;
  const left = Math.round(lots.reduce((s, l) => s + l.qty_left, 0) * 1000) / 1000;
  assert.ok(left <= 8.25 && left >= 0, 'tổng lô không vượt tồn'); assert.ok(lots.every(l => l.qty_left >= 0));
  const r = (await call('/api/stock/report')).data.rows.find(x => x.sku === 'BCH');
  assert.equal(r.ton_cuoi, 8.25); assert.equal(Math.round((r.ton_dau + r.nhap - r.xuat) * 1000) / 1000, r.ton_cuoi, 'tồn đầu + nhập − xuất = tồn cuối với số lẻ');
  assert.equal(r.nhap_kho, 10.5);
  const ex = (await call('/api/export/lich_su_kho')).data;
  assert.ok(ex.rows.some(x => x.so_luong_thay_doi === -1.375), 'xuất dữ liệu giữ số lẻ');
  assert.equal((await call('/api/export/catalog')).data.datasets.find(d => d.key === 'lich_su_kho').columns.find(c => c.key === 'so_luong_thay_doi').type, 'qty');
  const imp = (await post('/api/products/import', { rows: [{ sku: 'BCH', stock: 12.75, low_stock: 2.5 }, { sku: 'NEW', name: 'Sườn', price: 1000, stock: 3.5 }, { sku: 'BAD', name: 'x', price: 1, stock: 1.2345 }], apply: true })).data;
  assert.deepEqual(imp.rows.map(x => x.action), ['sua', 'them', 'loi']);
  assert.equal(await stock(), 12.75);
});
