// Chạy: npm run test:cloud. Cập nhật / thêm sản phẩm hàng loạt từ file: xem trước, áp dụng, lỗi từng dòng, quyền.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newEnv, ADMIN_PASSWORD } from './cloud-harness.js';

let env, admin, nv;
before(async () => {
  env = await newEnv();
  admin = await login('admin', ADMIN_PASSWORD);
  await call('/api/users', { method: 'POST', cookie: admin, body: { username: 'nv1', password: 'matkhau1', full_name: 'nv', role: 'nhan_vien' } });
  nv = await login('nv1', 'matkhau1');
});
after(() => env.close());
async function call(path, { method = 'GET', body, cookie } = {}) {
  const res = await env.fetch(env.base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: res.status, data: j, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const login = async (u, p) => (await call('/api/auth/login', { method: 'POST', body: { username: u, password: p } })).cookie;
const imp = (rows, apply = false, cookie = admin) => call('/api/products/import', { method: 'POST', cookie, body: { rows, apply } });
const prod = async sku => (await call('/api/products?all=1&q=' + sku, { cookie: admin })).data.find(p => p.sku === sku);

test('nhập file: xem trước không ghi gì, áp dụng thì thêm / sửa / tạo phân loại / chỉnh tồn', async () => {
  const cat = (await call('/api/categories', { method: 'POST', cookie: admin, body: { name: 'Thịt' } })).data;
  await call('/api/products', { method: 'POST', cookie: admin, body: { sku: 'BCH', name: 'Ba chỉ heo', unit: 'kg', price: 300, cost: 200, low_stock: 2, category_id: cat.id } });
  const rows = [
    { sku: 'BCH', price: '320.000 đ', stock: 15 },                                   // sửa giá (chữ có dấu chấm và đ), chỉnh tồn
    { sku: 'NEW1', name: 'Rau muống', unit: 'bó', price: 10, category: 'Rau củ', low_stock: 3, stock: 7, active: 'Có' }, // thêm, tạo phân loại mới
    { sku: 'BCH2', name: '', price: 5 },                                              // lỗi: thiếu tên
    { sku: 'bch', price: 1 },                                                         // lỗi: trùng mã trong file (không phân biệt hoa thường)
    { sku: 'NEW2', name: 'X', price: 'abc' },                                         // lỗi: giá không phải số
  ];
  const dry = (await imp(rows)).data;
  assert.equal(dry.applied, false);
  assert.deepEqual(dry.summary, { them: 1, sua: 1, khong_doi: 0, loi: 3 });
  assert.deepEqual(dry.rows.map(r => r.action), ['sua', 'them', 'loi', 'loi', 'loi']);
  assert.match(dry.rows[0].changes.join('|'), /Giá bán: 300 → 320000/); assert.match(dry.rows[0].changes.join('|'), /Tồn kho: 0 → 15/);
  assert.match(dry.rows[2].error, /tên/i); assert.match(dry.rows[3].error, /nhiều lần/);
  assert.equal((await prod('BCH')).price, 300, 'xem trước không được ghi dữ liệu');
  assert.equal(await prod('NEW1'), undefined);
  assert.equal((await call('/api/categories', { cookie: admin })).data.length, 1, 'xem trước không tạo phân loại');

  const done = (await imp(rows, true)).data;
  assert.equal(done.applied, true); assert.deepEqual(done.summary, dry.summary);
  const b = await prod('BCH'); assert.deepEqual([b.price, b.cost, b.stock, b.name, b.category_id], [320000, 200, 15, 'Ba chỉ heo', cat.id], 'ô trống giữ nguyên');
  const n = await prod('NEW1'); assert.deepEqual([n.name, n.unit, n.price, n.stock, n.low_stock, n.active], ['Rau muống', 'bó', 10, 7, 3, 1]);
  const cats = (await call('/api/categories', { cookie: admin })).data; assert.equal(cats.length, 2); assert.equal(cats.find(c => c.name === 'Rau củ').id, n.category_id);
  assert.equal(await prod('NEW2'), undefined, 'dòng lỗi không được ghi');
  const mv = (await call('/api/stock-moves?product_id=' + b.id, { cookie: admin })).data; assert.ok(JSON.stringify(mv).includes('Excel'), 'có ghi sổ kho khi chỉnh tồn');
  // nhập lại đúng file đó: không còn gì đổi
  const again = (await imp([{ sku: 'BCH', price: 320000, stock: 15 }, { sku: 'NEW1', name: 'Rau muống', price: 10, stock: 7 }], true)).data;
  assert.deepEqual(again.summary, { them: 0, sua: 0, khong_doi: 2, loi: 0 });
});

test('nhập file: ngừng bán, mã vạch trùng, giới hạn dòng và quyền', async () => {
  const r = (await imp([{ sku: 'NEW1', active: 'Không' }, { sku: 'NEW3', name: 'Y', price: 1, barcode: 'BCH' }, { sku: 'NEW4', active: 'có thể' }], true)).data;
  assert.deepEqual(r.rows.map(x => x.action), ['sua', 'loi', 'loi']);
  assert.match(r.rows[1].error, /đã được dùng/); assert.match(r.rows[2].error, /Có \/ Không/);
  assert.equal((await prod('NEW1')).active, 0);
  assert.equal((await imp([])).status, 400);
  assert.equal((await imp(Array.from({ length: 1001 }, (_, i) => ({ sku: 'S' + i })))).status, 400);
  assert.equal((await imp([{ sku: 'A' }], false, nv)).status, 403, 'nhân viên bán hàng không được nhập file');
  assert.equal((await imp([{ sku: 'A' }], false, '')).status, 401);
});

test('nhập file: sản phẩm có barcode trùng sku khi đổi barcode không làm rò trùng sku ở dòng sau', async () => {
  await call('/api/products', { method: 'POST', cookie: admin, body: { sku: 'SAME1', barcode: 'SAME1', name: 'Món trùng mã', unit: 'kg', price: 100, cost: 50, low_stock: 0 } });
  const r = await imp([
    { sku: 'SAME1', barcode: 'BC-NEW-1' },
    { sku: 'OTHER1', name: 'Món khác', unit: 'kg', price: 120, barcode: 'SAME1' },
  ], true);
  assert.equal(r.status, 200, 'không được văng lỗi 500 PG unique');
  assert.deepEqual(r.data.rows.map(x => x.action), ['sua', 'loi']);
  assert.match(r.data.rows[1].error, /đã được dùng/);
  assert.equal((await prod('SAME1')).barcode, 'BC-NEW-1');
  assert.equal(await prod('OTHER1'), undefined);
});
