// Chạy: npm run test:cloud. Kiểm thử xóa từng cái / hàng loạt, dọn dữ liệu thử, mật khẩu khách (PGlite, không đụng dữ liệu thật).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newEnv, ADMIN_PASSWORD } from './cloud-harness.js';

let env, A, S, admin, nv, kho;
before(async () => {
  env = await newEnv(); A = env.base; S = env.shopBase;
  admin = await login('admin', ADMIN_PASSWORD);
  for (const [u, role] of [['nv1', 'nhan_vien'], ['kho1', 'kho']]) await post('/api/users', admin, { username: u, password: 'matkhau1', full_name: u, role });
  nv = await login('nv1', 'matkhau1'); kho = await login('kho1', 'matkhau1');
});
after(() => env.close());

async function call(path, { method = 'GET', body, cookie } = {}) {
  const url = path.startsWith('shop:') ? S + path.slice(5) : A + path;
  const res = await env.fetch(url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const post = (path, cookie, body) => call(path, { method: 'POST', cookie, body });
const login = async (u, p, app = '') => (await call(app + '/api/auth/login', { method: 'POST', body: { username: u, password: p } })).cookie;
const del = (kind, ids, cookie = admin) => post(`/api/${kind}/delete`, cookie, { ids });
const sql = (q, ...p) => env.db.all(q, ...p);
const one = async (q, ...p) => (await env.db.get(q, ...p));
const prod = async (sku, extra = {}) => (await post('/api/products', admin, { sku, name: sku, price: 100, cost: 50, low_stock: 0, ...extra })).data;
const stockOf = async id => (await one('SELECT stock FROM products WHERE id = ?', id)).stock;
const receive = (items, extra = {}) => post('/api/stock-ins', admin, { items, ...extra });

test('mật khẩu khách: tạo ở trang Khách hàng chưa đăng nhập được, admin đặt mật khẩu thì vào được', async () => {
  const c = (await post('/api/customers', nv, { full_name: 'Quán A', phone: '0900000001' })).data;
  assert.equal(c.has_login, 0);
  const r = await post('shop:/api/auth/login', null, { username: c.username, password: 'matkhau1' });
  assert.equal(r.status, 401); assert.match(r.data.error, /chưa được cấp mật khẩu/);
  assert.equal((await post('/api/customers', nv, { full_name: 'Quán B', password: 'matkhau1' })).status, 403, 'nhân viên không được đặt mật khẩu khách');
  assert.equal((await post(`/api/customers/${c.id}/password`, nv, { password: 'matkhau1' })).status, 403);
  assert.equal((await post(`/api/customers/${c.id}/password`, admin, { password: '123' })).status, 400);
  const set = await post(`/api/customers/${c.id}/password`, admin, { password: 'matkhau1' });
  assert.equal(set.status, 200); assert.equal(set.data.has_login, 1);
  assert.ok(await login(c.username.toUpperCase(), 'matkhau1', 'shop:'), 'đăng nhập web đặt hàng, gõ hoa vẫn được');
  // admin tạo khách kèm mật khẩu: vào được ngay
  const d = (await post('/api/customers', admin, { full_name: 'Quán D', password: 'matkhau2' })).data;
  assert.equal(d.has_login, 1); assert.ok(await login(d.username, 'matkhau2', 'shop:'));
  assert.deepEqual((await call('/api/customers', { cookie: admin })).data.map(x => [x.full_name, x.has_login]).sort(), [['Quán A', 1], ['Quán D', 1]]);
});

test('chỉ admin / quản lý kho được xóa; xóa phải kèm danh sách hợp lệ', async () => {
  const p = await prod('QUY1');
  assert.equal((await del('products', [p.id], nv)).status, 403);
  assert.equal((await del('products', [(await prod('QUY2')).id], kho)).data.deleted.length, 1);
  assert.equal((await del('users', [1], kho)).status, 403, 'quản lý kho không xóa tài khoản');
  assert.equal((await call('/api/admin/cleanup', { method: 'POST', cookie: kho, body: { confirm: 'XOA', scopes: ['ncc'] } })).status, 403);
  assert.equal((await call('/api/products/delete', { method: 'POST', body: { ids: [p.id] } })).status, 401);
  assert.equal((await del('products', [])).status, 400);
  assert.equal((await del('products', ['abc'])).status, 400);
  assert.equal((await call('/api/admin/export', { cookie: nv })).status, 403);
  assert.equal((await call('/api/audit-log', { cookie: kho })).status, 403);
});

test('xóa sản phẩm: chưa có lịch sử thì xóa, đã nhập/bán thì chặn, hàng loạt trả đủ cả hai nhóm', async () => {
  const free = await prod('SPX1'), used = await prod('SPX2'), free2 = await prod('SPX3');
  await receive([{ product_id: used.id, qty: 5 }]);
  const r = (await del('products', [free.id, used.id, free2.id])).data;
  assert.deepEqual(r.deleted.map(x => x.name).sort(), ['SPX1', 'SPX3']);
  assert.equal(r.blocked.length, 1); assert.equal(r.blocked[0].id, used.id); assert.match(r.blocked[0].reason, /Ngừng bán/);
  assert.equal((await sql('SELECT 1 FROM products WHERE id IN (?,?)', free.id, free2.id)).length, 0);
  assert.equal(await stockOf(used.id), 5, 'sản phẩm bị chặn giữ nguyên');
  const log = (await call('/api/audit-log', { cookie: admin })).data.filter(x => x.entity === 'products');
  assert.equal(log.length, 3); assert.ok(log.every(x => x.has_snapshot && x.user_name));
  const snap = (await call('/api/audit-log/' + log[0].id, { cookie: admin })).data.snapshot;
  assert.ok(snap.product.sku, 'nhật ký lưu nội dung đã xóa');
  assert.equal((await del('products', [free.id])).data.blocked[0].reason, 'Không còn sản phẩm này', 'xóa 2 lần không lỗi hệ thống');
});

test('xóa khách hàng: còn công nợ thì chặn, hết nợ thì xóa và đơn cũ vẫn giữ tên khách', async () => {
  const p = await prod('KH1'); await receive([{ product_id: p.id, qty: 20 }]);
  const c = (await post('/api/customers', admin, { full_name: 'Quán Nợ', phone: '0911' })).data;
  const o = (await post('/api/pos/checkout', admin, { items: [{ product_id: p.id, qty: 2 }], pay_status: 'unpaid', customer_id: c.id })).data;
  const blocked = (await del('customers', [c.id])).data;
  assert.equal(blocked.deleted.length, 0); assert.match(blocked.blocked[0].reason, /công nợ 200/);
  await post(`/api/customers/${c.id}/payments`, admin, { amount: 200 });
  assert.equal((await del('customers', [c.id])).data.deleted.length, 1);
  const kept = await one('SELECT customer_id, customer_name FROM orders WHERE id = ?', o.id);
  assert.deepEqual([kept.customer_id, kept.customer_name], [null, 'Quán Nợ']);
});

test('xóa nhà cung cấp và phân loại', async () => {
  const s = (await post('/api/suppliers', admin, { name: 'NCC Nợ' })).data, s2 = (await post('/api/suppliers', admin, { name: 'NCC Sạch' })).data;
  const p = await prod('NCC1');
  await receive([{ product_id: p.id, qty: 4, cost: 10 }], { supplier_id: s.id, pay_status: 'unpaid' });
  const r = (await del('suppliers', [s.id, s2.id])).data;
  assert.deepEqual(r.deleted.map(x => x.name), ['NCC Sạch']); assert.match(r.blocked[0].reason, /nợ nhà cung cấp 40/);
  const c1 = (await post('/api/categories', admin, { name: 'Loại 1' })).data, c2 = (await post('/api/categories', admin, { name: 'Loại 2' })).data;
  const q = await prod('CAT1', { category_id: c1.id });
  assert.equal((await del('categories', [c1.id, c2.id])).data.deleted.length, 2);
  assert.equal((await one('SELECT category_id FROM products WHERE id = ?', q.id)).category_id, null, 'sản phẩm về Chưa phân loại');
});

test('xóa đơn hàng: đơn đã bán tự hoàn kho, đơn chờ xác nhận xóa thẳng, thanh toán xóa theo', async () => {
  const p = await prod('DON1'); await receive([{ product_id: p.id, qty: 10 }]);
  const sale = (await post('/api/pos/checkout', admin, { items: [{ product_id: p.id, qty: 3 }], paid: 300 })).data;
  assert.equal(await stockOf(p.id), 7);
  const kh = (await post('/api/customers', admin, { full_name: 'KH đặt', password: 'matkhau1' })).data;
  const ck = await login(kh.username, 'matkhau1', 'shop:');
  await post('shop:/api/shop/me', ck, {}); await call('shop:/api/shop/me', { method: 'PATCH', cookie: ck, body: { full_name: 'KH đặt', phone: '0987654321', address: 'HCM' } });
  const online = (await post('shop:/api/shop/orders', ck, { items: [{ product_id: p.id, qty: 4 }] })).data;
  assert.equal(await stockOf(p.id), 7, 'đơn chờ xác nhận chưa trừ kho');
  const r = (await del('orders', [sale.id, online.id])).data;
  assert.equal(r.deleted.length, 2);
  assert.equal(await stockOf(p.id), 10, 'đơn bán quầy được hoàn kho, đơn chờ xác nhận không đổi kho');
  assert.equal((await sql('SELECT 1 FROM orders WHERE id IN (?,?)', sale.id, online.id)).length, 0);
  const moves = await sql("SELECT reason, note FROM stock_moves WHERE product_id = ? ORDER BY id", p.id);
  assert.deepEqual(moves.map(m => m.reason), ['nhap_kho', 'ban_quay', 'huy_don']); assert.match(moves.at(-1).note, /Xóa đơn DH/);
  // đơn đã xác nhận + đã thu tiền: xóa kéo theo thanh toán
  const o2 = (await post('shop:/api/shop/orders', ck, { items: [{ product_id: p.id, qty: 2 }] })).data;
  await post(`/api/orders/${o2.id}/status`, admin, { status: 'da_xac_nhan', pay_status: 'paid' });
  assert.equal(await stockOf(p.id), 8); assert.equal((await sql('SELECT 1 FROM payments WHERE order_id = ?', o2.id)).length, 1);
  assert.equal((await del('orders', [o2.id])).data.deleted.length, 1);
  assert.equal(await stockOf(p.id), 10); assert.equal((await sql('SELECT 1 FROM payments WHERE order_id = ?', o2.id)).length, 0);
  assert.equal((await call('/api/audit-log', { cookie: admin })).data.filter(x => x.entity === 'orders').length, 3);
});

test('xóa đơn nhập: trừ lại tồn kho và lô; hàng đã bán thì chặn, kho không đổi', async () => {
  const p = await prod('NHAP1');
  const a = (await receive([{ product_id: p.id, qty: 10, cost: 5 }])).data, b = (await receive([{ product_id: p.id, qty: 4, cost: 5 }])).data;
  assert.equal(await stockOf(p.id), 14);
  assert.equal((await sql('SELECT qty_received FROM product_lots WHERE product_id = ?', p.id))[0].qty_received, 14, 'cùng ngày chung 1 lô');
  const r1 = (await del('stock-ins', [b.id])).data;
  assert.equal(r1.deleted.length, 1); assert.equal(await stockOf(p.id), 10);
  assert.equal((await sql('SELECT qty_received, qty_left FROM product_lots WHERE product_id = ?', p.id))[0].qty_left, 10);
  await post('/api/pos/checkout', admin, { items: [{ product_id: p.id, qty: 8 }] }); // còn 2, đơn nhập 10 không trừ lại được
  const r2 = (await del('stock-ins', [a.id])).data;
  assert.equal(r2.deleted.length, 0); assert.match(r2.blocked[0].reason, /Không hoàn lại được tồn kho/);
  assert.equal(await stockOf(p.id), 2, 'bị chặn thì tồn kho không đổi');
  assert.equal((await sql('SELECT 1 FROM stock_ins WHERE id = ?', a.id)).length, 1);
  // đơn nhập có thanh toán công nợ: xóa kéo theo thanh toán
  const sup = (await post('/api/suppliers', admin, { name: 'NCC Y' })).data;
  const c = (await receive([{ product_id: p.id, qty: 3, cost: 10 }], { supplier_id: sup.id, pay_status: 'unpaid' })).data;
  await post(`/api/stock-ins/${c.id}/pay`, admin, { amount: 30 });
  assert.equal((await del('stock-ins', [c.id])).data.deleted.length, 1);
  assert.equal((await sql('SELECT 1 FROM payments WHERE stock_in_id = ?', c.id)).length, 0);
  assert.equal(await stockOf(p.id), 2);
});

test('xóa tài khoản: không tự xóa, không xóa admin cuối, người đã lập đơn nhập thì chặn', async () => {
  const me = (await call('/api/auth/me', { cookie: admin })).data.user;
  assert.match((await del('users', [me.id])).data.blocked[0].reason, /chính tài khoản/);
  assert.match((await del('users', [me.id], admin)).data.blocked[0].reason, /chính tài khoản/);
  const ad2 = (await post('/api/users', admin, { username: 'admin2', password: 'matkhau1', full_name: 'A2', role: 'admin' })).data;
  const ad2c = await login('admin2', 'matkhau1');
  assert.equal((await del('users', [ad2.id])).data.deleted.length, 1, 'còn admin khác thì xóa được admin2');
  assert.equal((await call('/api/orders', { cookie: ad2c })).status, 401, 'phiên của tài khoản bị xóa mất hiệu lực');
  const khoId = (await call('/api/users', { cookie: admin })).data.find(u => u.username === 'kho1').id;
  const p = await prod('TK1'); await post('/api/stock-ins', kho, { items: [{ product_id: p.id, qty: 1 }] });
  assert.match((await del('users', [khoId])).data.blocked[0].reason, /Khóa tài khoản/);
  const nvId = (await call('/api/users', { cookie: admin })).data.find(u => u.username === 'nv1').id;
  assert.equal((await del('users', [nvId])).data.deleted.length, 1);
  const c = (await post('/api/customers', admin, { full_name: 'KH tài khoản' })).data;
  assert.equal((await del('users', [c.id])).data.deleted.length, 1, 'khách đi theo quy tắc xóa khách');
});

test('dọn dữ liệu thử: phải gõ XOA, theo nhóm, sản phẩm chỉ xóa được khi hết giao dịch', async () => {
  const p = await prod('DON_A'); await receive([{ product_id: p.id, qty: 5 }]);
  await post('/api/pos/checkout', admin, { items: [{ product_id: p.id, qty: 1 }] });
  assert.equal((await post('/api/admin/cleanup', kho, { scopes: ['giao_dich'], confirm: 'XOA' })).status, 403);
  assert.equal((await post('/api/admin/cleanup', admin, { scopes: ['giao_dich'], confirm: 'xoa' })).status, 400);
  assert.equal((await post('/api/admin/cleanup', admin, { scopes: [], confirm: 'XOA' })).status, 400);
  assert.equal((await post('/api/admin/cleanup', admin, { scopes: ['linh_tinh'], confirm: 'XOA' })).status, 400);
  const bad = await post('/api/admin/cleanup', admin, { scopes: ['san_pham'], confirm: 'XOA' });
  assert.equal(bad.status, 409); assert.match(bad.data.error, /Giao dịch/);
  assert.ok((await sql('SELECT 1 FROM products')).length > 0, 'bị chặn thì không xóa gì');
  const g = (await post('/api/admin/cleanup', admin, { scopes: ['giao_dich'], confirm: 'XOA' })).data;
  assert.ok(g.counts.don_hang >= 1);
  for (const t of ['orders', 'order_items', 'stock_ins', 'stock_in_items', 'stock_moves', 'payments', 'returns', 'product_lots']) assert.equal((await sql(`SELECT 1 FROM ${t}`)).length, 0, t);
  assert.ok((await sql('SELECT stock FROM products')).every(x => x.stock === 0), 'tồn kho về 0 cùng giao dịch');
  assert.ok((await sql('SELECT 1 FROM products')).length > 0, 'sản phẩm còn nguyên khi chỉ dọn giao dịch');
  const all = (await post('/api/admin/cleanup', admin, { scopes: ['san_pham', 'khach', 'ncc'], confirm: 'XOA' })).data;
  assert.ok(all.counts.san_pham > 0);
  for (const t of ['products', 'categories', 'suppliers']) assert.equal((await sql(`SELECT 1 FROM ${t}`)).length, 0, t);
  assert.equal((await sql("SELECT 1 FROM users WHERE role = 'khach'")).length, 0);
  assert.ok((await sql("SELECT 1 FROM users WHERE role = 'admin'")).length >= 1, 'tài khoản nhân sự không bị dọn');
  assert.ok((await call('/api/audit-log', { cookie: admin })).data.some(x => x.action === 'don_du_lieu'));
});

test('sao lưu toàn bộ dữ liệu: JSON đủ bảng, không lộ mật khẩu', async () => {
  const r = await env.fetch(A + '/api/admin/export', { headers: { Cookie: admin } });
  assert.equal(r.status, 200); assert.match(r.headers.get('content-disposition'), /attachment; filename="sao-luu-keng-bbq-\d{4}-\d\d-\d\d\.json"/);
  const j = await r.json();
  assert.ok(j.tables.users.length >= 1 && j.tables.products && j.tables.orders && j.tables.audit_log);
  assert.ok(j.tables.users.every(u => !('password_hash' in u)));
  assert.doesNotMatch(JSON.stringify(j), /\$2[aby]\$/, 'không có mã băm mật khẩu');
});
