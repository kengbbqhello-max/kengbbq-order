// Chạy: npm run test:cloud. Báo cáo tổng tồn kho: tồn đầu / nhập / xuất / tồn cuối và giá trị, dựng lại từ sổ kho theo ngày.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newEnv, ADMIN_PASSWORD } from './cloud-harness.js';

let env, admin, kho, nv, A, ids;
before(async () => {
  env = await newEnv();
  admin = await login('admin', ADMIN_PASSWORD);
  for (const [u, role] of [['kho1', 'kho'], ['nv1', 'nhan_vien']]) await post('/api/users', admin, { username: u, password: 'matkhau1', full_name: u, role });
  kho = await login('kho1', 'matkhau1'); nv = await login('nv1', 'matkhau1');
  ids = await seed();
});
after(() => env.close());

async function call(path, { method = 'GET', body, cookie } = {}) {
  const res = await env.fetch(env.base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: res.status, data: j, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const post = (p, c, b) => call(p, { method: 'POST', cookie: c, body: b });
const login = async (u, p) => (await call('/api/auth/login', { method: 'POST', body: { username: u, password: p } })).cookie;
const day = n => new Date(Date.now() + 7 * 3600e3 - n * 86400e3).toISOString().slice(0, 10);
// Đưa các biến động kho vừa tạo (trong 10 giây qua) về trưa ngày "n ngày trước" giờ Việt Nam.
const backdate = n => env.db.run(`UPDATE stock_moves SET created_at = ((date_trunc('day', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') - interval '${n} days' + interval '12 hours') AT TIME ZONE 'Asia/Ho_Chi_Minh') WHERE created_at > now() - interval '10 seconds'`);
const report = (q = '', c = admin) => call('/api/stock/report' + (q ? '?' + q : ''), { cookie: c });

async function seed() {
  const cat = (await post('/api/categories', admin, { name: 'Thịt' })).data;
  const a = (await post('/api/products', admin, { sku: 'BCH', name: 'Ba chỉ heo', unit: 'kg', price: 300, cost: 80, low_stock: 0, category_id: cat.id })).data;
  const b = (await post('/api/products', admin, { sku: 'NGUNG', name: 'Hàng ngừng bán', price: 1, cost: 1, low_stock: 0, active: false })).data;
  const c = (await post('/api/products', admin, { sku: 'RAU', name: 'Rau', unit: 'bó', price: 10, cost: 5, low_stock: 0 })).data;
  await post('/api/stock-ins', admin, { items: [{ product_id: a.id, qty: 10, cost: 100 }] }); await backdate(10);   // D-10: nhập 10 @100
  await post('/api/stock-ins', admin, { items: [{ product_id: a.id, qty: 10, cost: 200 }] }); await backdate(5);    // D-5: nhập 10 @200 → bình quân 150
  const sale = (await post('/api/pos/checkout', admin, { items: [{ product_id: a.id, qty: 6 }] })).data; await backdate(3); // D-3: bán 6
  await post('/api/stock-adjust', admin, { product_id: a.id, new_stock: 13, note: 'kiểm kho' });                     // D-1: kiểm kho giảm 1
  await post(`/api/orders/${sale.id}/return`, admin, { items: [{ product_id: a.id, qty: 1 }] }); await backdate(1);  // D-1: khách trả 1
  return { a, b, c, cat };
}

test('báo cáo tồn kho: tồn đầu, nhập, xuất, tồn cuối và giá trị theo từng khoảng ngày', async () => {
  // D-6 → D-2: đầu kỳ còn 10 (bình quân 100), nhập 10, bán 6, cuối kỳ 14 (bình quân 150)
  const r1 = (await report(`from=${day(6)}&to=${day(2)}`)).data;
  const x = r1.rows.find(r => r.sku === 'BCH');
  assert.deepEqual([x.ton_dau, x.nhap, x.xuat, x.ton_cuoi], [10, 10, 6, 14]);
  assert.deepEqual([x.don_gia_ton_dau, x.gia_tri_ton_dau, x.don_gia_ton_cuoi, x.gia_tri_ton_cuoi], [100, 1000, 150, 2100]);
  assert.deepEqual([x.nhap_kho, x.ban_quay, x.khach_tra, x.kiem_kho_giam], [10, 6, 0, 0]);
  assert.deepEqual([x.ten, x.don_vi, x.phan_loai, x.tu_ngay, x.den_ngay], ['Ba chỉ heo', 'kg', 'Thịt', day(6), day(2)]);
  // D-1 → hôm nay: tồn đầu 14; khách trả +1, kiểm kho −1; tồn cuối = tồn hiện tại
  const y = (await report(`from=${day(1)}&to=${day(0)}`)).data.rows.find(r => r.sku === 'BCH');
  assert.deepEqual([y.ton_dau, y.nhap, y.xuat, y.ton_cuoi, y.khach_tra, y.kiem_kho_giam], [14, 1, 1, 14, 1, 1]);
  assert.deepEqual([y.gia_tri_ton_dau, y.gia_tri_ton_cuoi], [2100, 2100]);
  // trước mọi giao dịch: tồn 0, dùng giá vốn hiện tại của sản phẩm
  const z = (await report(`from=${day(20)}&to=${day(11)}`)).data.rows.find(r => r.sku === 'BCH');
  assert.deepEqual([z.ton_dau, z.nhap, z.xuat, z.ton_cuoi, z.gia_tri_ton_cuoi, z.don_gia_ton_cuoi], [0, 0, 0, 0, 0, 80]);
  // không chọn ngày: từ đầu đến nay
  const all = (await report()).data; const w = all.rows.find(r => r.sku === 'BCH');
  assert.equal(all.from_open, true);
  assert.deepEqual([w.ton_dau, w.nhap, w.xuat, w.ton_cuoi, w.nhap_kho, w.khach_tra, w.ban_quay, w.kiem_kho_giam], [0, 21, 7, 14, 20, 1, 6, 1]);
  assert.equal(w.ton_dau + w.nhap - w.xuat, w.ton_cuoi, 'tồn cuối = tồn đầu + nhập − xuất');
  assert.equal((await call('/api/products?q=BCH', { cookie: admin })).data[0].stock, w.ton_cuoi, 'tồn cuối khớp tồn kho hiện tại');
  // ngày trước hôm nay: bán 6 sau ngày chốt phải được trừ ngược
  const mid = (await report(`from=${day(30)}&to=${day(4)}`)).data.rows.find(r => r.sku === 'BCH');
  assert.deepEqual([mid.ton_cuoi, mid.nhap, mid.xuat], [20, 20, 0]);
});

test('báo cáo tồn kho: tổng cộng, lọc, sản phẩm ngừng bán và quyền truy cập', async () => {
  const r = (await report(`from=${day(6)}&to=${day(2)}`)).data;
  assert.equal(r.rows.some(x => x.sku === 'NGUNG'), false, 'sản phẩm ngừng bán không phát sinh thì không hiện');
  assert.equal(r.rows.some(x => x.sku === 'RAU'), true, 'sản phẩm đang bán luôn hiện, kể cả khi không phát sinh');
  assert.equal(r.totals.ton_cuoi, 14); assert.equal(r.totals.gia_tri_ton_cuoi, 2100); assert.equal(r.totals.nhap, 10); assert.equal(r.totals.xuat, 6);
  assert.deepEqual(r.rows.map(x => x.sku), ['BCH', 'RAU'], 'theo thứ tự phân loại rồi sản phẩm; chưa phân loại xếp cuối');
  assert.deepEqual((await report(`from=${day(6)}&to=${day(2)}&category=${ids.cat.id}`)).data.rows.map(x => x.sku), ['BCH']);
  assert.deepEqual((await report(`from=${day(6)}&to=${day(2)}&category=0`)).data.rows.map(x => x.sku), ['RAU']);
  assert.deepEqual((await report(`from=${day(6)}&to=${day(2)}&q=rau`)).data.rows.map(x => x.sku), ['RAU']);
  assert.equal((await report('', kho)).status, 200, 'quản lý kho xem được');
  assert.equal((await report('', nv)).status, 403, 'nhân viên bán hàng không xem');
  assert.equal((await report('from=abc')).status, 400); assert.equal((await report(`from=${day(1)}&to=${day(5)}`)).status, 400);
  // sản phẩm ngừng bán nhưng có phát sinh thì hiện
  await post('/api/stock-ins', admin, { items: [{ product_id: ids.b.id, qty: 3, cost: 7 }] });
  const b = (await report()).data.rows.find(x => x.sku === 'NGUNG'); assert.deepEqual([b.nhap, b.ton_cuoi, b.gia_tri_ton_cuoi], [3, 3, 21]);
  // hạng mục trong Xuất dữ liệu trả đúng cột và số liệu như báo cáo
  const ex = (await call(`/api/export/ton_kho_tong?from=${day(6)}&to=${day(2)}`, { cookie: admin })).data;
  const e = ex.rows.find(x => x.sku === 'BCH'); assert.deepEqual([e.stt, e.ton_dau, e.nhap, e.xuat, e.ton_cuoi, e.gia_tri_ton_cuoi], [1, 10, 10, 6, 14, 2100]);
});
