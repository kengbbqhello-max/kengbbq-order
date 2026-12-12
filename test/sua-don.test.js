// Chạy: npm run test:cloud. Sửa đơn nhập / đơn xuất: tồn kho, lô, tiền, công nợ, nhật ký, quyền, báo cáo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newEnv, ADMIN_PASSWORD } from './cloud-harness.js';

let env, admin, kho, nv, p, sup, cust;
before(async () => {
  env = await newEnv();
  admin = await login('admin', ADMIN_PASSWORD);
  for (const [u, role] of [['kho1', 'kho'], ['nv1', 'nhan_vien']]) await call('/api/users', { method: 'POST', cookie: admin, body: { username: u, password: 'matkhau1', full_name: u, role } });
  cust = (await call('/api/users', { method: 'POST', cookie: admin, body: { username: 'kh1', password: 'matkhau1', full_name: 'CN 1', role: 'khach', phone: '0900000001', address: 'HN' } })).data;
  kho = await login('kho1', 'matkhau1'); nv = await login('nv1', 'matkhau1');
  p = (await call('/api/products', { method: 'POST', cookie: admin, body: { sku: 'BCH', name: 'Ba chỉ', unit: 'kg', price: 300, cost: 100, low_stock: 1 } })).data;
  sup = (await call('/api/suppliers', { method: 'POST', cookie: admin, body: { name: 'NCC Bò' } })).data;
});
after(() => env.close());
async function call(path, { method = 'GET', body, cookie = admin } = {}) {
  const res = await env.fetch(env.base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: res.status, data: j, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const login = async (u, pw) => (await call('/api/auth/login', { method: 'POST', cookie: '', body: { username: u, password: pw } })).cookie;
const patch = (path, body, cookie = admin) => call(path, { method: 'PATCH', body, cookie });
const stock = async () => (await call('/api/products?all=1&q=BCH')).data[0].stock;
const pays = async () => (await env.db.all('SELECT kind, source, amount FROM payments ORDER BY id'));
const net = rows => rows.reduce((s, r) => s + (r.kind === 'thu' ? r.amount : -r.amount), 0);

test('sửa đơn nhập: số lượng, giá, trạng thái thanh toán; tồn kho, lô, sổ tiền và nhật ký khớp', async () => {
  const si = (await call('/api/stock-ins', { method: 'POST', body: { supplier_id: sup.id, items: [{ product_id: p.id, qty: 10, cost: 100 }] } })).data;
  assert.deepEqual([si.total, si.paid], [1000, 1000]);
  const r = await patch(`/api/stock-ins/${si.id}/edit`, { items: [{ product_id: p.id, qty: 12.5, cost: 110 }], reason: 'Nhập nhầm số lượng và giá' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.goods_total, r.data.total, r.data.paid], [1375, 1375, 1375], 'đơn đã trả đủ thì vẫn đủ sau khi sửa');
  assert.equal(r.data.items[0].qty, 12.5); assert.equal(r.data.items[0].cost, 110);
  assert.equal(await stock(), 12.5);
  const lot = (await call(`/api/products/${p.id}/lots`)).data[0]; assert.deepEqual([lot.qty_received, lot.qty_left], [12.5, 12.5], 'lô cộng thêm phần tăng');
  assert.equal(r.data.edits.length, 1); assert.equal(r.data.edits[0].reason, 'Nhập nhầm số lượng và giá'); assert.equal(r.data.edits[0].before.items[0].qty, 10); assert.equal(r.data.edits[0].after.total, 1375);
  assert.equal(net(await pays()), -1375, 'sổ tiền: đã chi tổng cộng 1.375 (1.000 lúc nhập + 375 bù thêm)');
  // đổi sang chưa thanh toán: hoàn lại khoản đã trả, công nợ NCC = tổng đơn
  const u = await patch(`/api/stock-ins/${si.id}/edit`, { pay_status: 'unpaid', reason: 'Thực ra chưa trả' });
  assert.deepEqual([u.data.paid, u.data.total], [0, 1375]); assert.equal(net(await pays()), 0, 'khoản đã trả được hoàn lại trong sổ tiền');
  assert.equal((await call('/api/suppliers/' + sup.id)).data.debt, 1375);
  const back = await patch(`/api/stock-ins/${si.id}/edit`, { pay_status: 'paid', ship_fee: 25, reason: 'Trả rồi, có phí ship' });
  assert.deepEqual([back.data.total, back.data.paid], [1400, 1400]); assert.equal(net(await pays()), -1400);
  assert.equal(back.data.edits.length, 3, 'mỗi lần sửa một dòng nhật ký, mới nhất trước'); assert.equal(back.data.edits[0].reason, 'Trả rồi, có phí ship');
  // kiểm tra lỗi
  assert.equal((await patch(`/api/stock-ins/${si.id}/edit`, { pay_status: 'paid' })).status, 400, 'thiếu lý do');
  assert.equal((await patch(`/api/stock-ins/${si.id}/edit`, { reason: 'x' })).status, 400, 'không có gì đổi');
  assert.equal((await patch(`/api/stock-ins/${si.id}/edit`, { items: [{ product_id: p.id, qty: 1.55 }], reason: 'x' })).status, 400, 'số lẻ quá 1 chữ số');
  assert.equal((await patch(`/api/stock-ins/${si.id}/edit`, { items: [{ product_id: 99999, qty: 1 }], reason: 'x' })).status, 400, 'sản phẩm không thuộc đơn');
  assert.equal((await patch(`/api/stock-ins/${si.id}/edit`, { pay_status: 'paid', reason: 'x' }, nv)).status, 403, 'nhân viên bán hàng không sửa đơn nhập');
  assert.equal((await patch(`/api/stock-ins/${si.id}/edit`, { ship_fee: 30, reason: 'kho sửa phí ship' }, kho)).status, 200, 'quản lý kho được sửa đơn nhập');
  // đơn nhập lẻ (không NCC) không ghi nợ được
  const lone = (await call('/api/stock-ins', { method: 'POST', body: { items: [{ product_id: p.id, qty: 1, cost: 100 }] } })).data;
  assert.equal((await patch(`/api/stock-ins/${lone.id}/edit`, { pay_status: 'unpaid', reason: 'x' })).status, 400);
});

test('sửa đơn nhập: không giảm số lượng dưới phần đã bán, không làm tồn âm', async () => {
  const st0 = await stock();
  const si = (await call('/api/stock-ins', { method: 'POST', body: { supplier_id: sup.id, items: [{ product_id: p.id, qty: 5, cost: 100 }] } })).data;
  // lô hôm nay gộp chung nên bán hết phần còn lại của lô rồi thử giảm
  await call('/api/pos/checkout', { method: 'POST', body: { items: [{ product_id: p.id, qty: st0 + 5 - 1 }] } }); // còn lại 1
  const r = await patch(`/api/stock-ins/${si.id}/edit`, { items: [{ product_id: p.id, qty: 2 }], reason: 'giảm' });
  assert.equal(r.status, 409); assert.match(r.data.error, /đã bán|còn/);
  assert.equal(await stock(), 1, 'không đổi gì khi bị từ chối');
  assert.equal((await patch(`/api/stock-ins/${si.id}/edit`, { items: [{ product_id: p.id, qty: 4 }], reason: 'giảm 1' })).status, 200, 'giảm vừa phần còn lại thì được');
  assert.equal(await stock(), 0);
});

test('sửa đơn xuất: số lượng, giá, thanh toán; kho, công nợ, sổ tiền, nhật ký khớp; quyền và trạng thái', async () => {
  await call('/api/stock-ins', { method: 'POST', body: { items: [{ product_id: p.id, qty: 20, cost: 100 }] } });
  const before = await stock(), payBefore = net(await pays());
  const sale = (await call('/api/pos/checkout', { method: 'POST', body: { items: [{ product_id: p.id, qty: 4 }] } })).data;
  assert.equal(sale.total, 1200);
  const r = await patch(`/api/orders/${sale.id}/edit`, { items: [{ product_id: p.id, qty: 3, price: 320 }], reason: 'Khách lấy 3 kg, giá 320' });
  assert.equal(r.status, 200); assert.deepEqual([r.data.total, r.data.paid], [960, 960], 'đã trả đủ thì hoàn phần chênh');
  assert.equal(await stock(), before - 3, 'bán ít đi 1 → hàng về kho');
  assert.equal(net(await pays()) - payBefore, 960, 'sổ tiền: thu 1.200, hoàn 240');
  assert.equal(r.data.edits.length, 1); assert.deepEqual(r.data.edits[0].before.items[0], { product_id: p.id, name: 'Ba chỉ', qty: 4, price: 300 }); assert.equal(r.data.edits[0].after.items[0].price, 320);
  assert.equal(r.data.items[0].ordered_qty, 4, 'giữ số lượng ban đầu để so sánh');
  // thêm hàng: bán nhiều hơn → kho trừ thêm, thu thêm tiền
  const up = await patch(`/api/orders/${sale.id}/edit`, { items: [{ product_id: p.id, qty: 5 }], reason: 'Lấy thêm' });
  assert.deepEqual([up.data.total, up.data.paid], [1600, 1600]); assert.equal(await stock(), before - 5);
  assert.equal((await patch(`/api/orders/${sale.id}/edit`, { items: [{ product_id: p.id, qty: 9999 }], reason: 'quá tồn' })).status, 409, 'không đủ hàng thì từ chối');
  assert.equal((await patch(`/api/orders/${sale.id}/edit`, { items: [{ product_id: p.id, qty: 0 }], reason: 'bỏ hết' })).status, 400, 'phải còn ít nhất 1 sản phẩm');
  assert.equal((await patch(`/api/orders/${sale.id}/edit`, { pay_status: 'unpaid', reason: 'x' })).status, 400, 'ghi nợ cần khách hàng');
  assert.equal((await patch(`/api/orders/${sale.id}/edit`, { reason: 'x', pay_status: 'paid' }, nv)).status, 403, 'chỉ admin sửa đơn xuất');
  assert.equal((await patch(`/api/orders/${sale.id}/edit`, { reason: 'x' }, kho)).status, 400, 'quản lý kho sửa được đơn (lỗi do không đổi gì)');
  assert.equal((await patch(`/api/orders/${sale.id}/edit`, { reason: 'x' })).status, 400, 'không đổi gì');
  // đơn ghi nợ của khách: sửa giá rồi đánh dấu đã thanh toán
  const debt = (await call('/api/pos/checkout', { method: 'POST', body: { customer_id: cust.id, pay_status: 'unpaid', items: [{ product_id: p.id, qty: 2 }] } })).data;
  assert.equal((await call('/api/customers/' + cust.id)).data.debt, 600);
  const e2 = await patch(`/api/orders/${debt.id}/edit`, { items: [{ product_id: p.id, price: 250 }], reason: 'Giảm giá cho khách quen' });
  assert.deepEqual([e2.data.total, e2.data.paid], [500, 0]); assert.equal((await call('/api/customers/' + cust.id)).data.debt, 500, 'công nợ tính lại theo giá mới');
  const e3 = await patch(`/api/orders/${debt.id}/edit`, { pay_status: 'paid', reason: 'Khách đã chuyển khoản' });
  assert.deepEqual([e3.data.total, e3.data.paid], [500, 500]); assert.equal((await call('/api/customers/' + cust.id)).data.debt, 0);
  assert.equal((await env.db.get("SELECT source, kind, amount FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1", debt.id)).amount, 500);
  // đơn chờ xác nhận không sửa bằng chức năng này
  const online = await env.fetch(env.shopBase + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'kh1', password: 'matkhau1' }) });
  const kc = online.headers.get('set-cookie').split(';')[0];
  const so = await (await env.fetch(env.shopBase + '/api/shop/orders', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: kc }, body: JSON.stringify({ items: [{ product_id: p.id, qty: 1 }] }) })).json();
  assert.equal((await patch(`/api/orders/${so.id}/edit`, { reason: 'x', pay_status: 'paid' })).status, 409);
});

test('sửa đơn: lịch sử kho, báo cáo tồn kho và xuất dữ liệu vẫn khớp sau khi sửa', async () => {
  const mv = (await call('/api/stock-moves?reason=sua_don_nhap')).data; assert.ok((mv.rows ?? mv).length >= 1, 'có lịch sử kho "Sửa đơn nhập"');
  assert.ok(((await call('/api/stock-moves?reason=sua_don_xuat')).data.rows ?? (await call('/api/stock-moves?reason=sua_don_xuat')).data).length >= 1);
  const r = (await call('/api/stock/report')).data.rows.find(x => x.sku === 'BCH');
  assert.equal(Math.round((r.ton_dau + r.nhap - r.xuat) * 10) / 10, r.ton_cuoi, 'tồn đầu + nhập − xuất = tồn cuối');
  assert.equal(r.ton_cuoi, await stock());
  const parts = r.nhap_kho + r.khach_tra + r.hoan_kho_don + r.kiem_kho_tang, outs = r.ban_quay + r.don_online + r.huy_hang + r.tra_ncc + r.kiem_kho_giam;
  assert.equal(Math.round((parts - r.nhap) * 10) / 10, 0, 'các nhóm NHẬP cộng lại bằng NHẬP'); assert.equal(Math.round((outs - r.xuat) * 10) / 10, 0, 'các nhóm XUẤT cộng lại bằng XUẤT');
  assert.equal((await call('/api/export/lich_su_kho')).status, 200);
});

test('đơn khách đặt đã hủy: soạn hàng lại, kho chỉ trừ khi xác nhận; đơn đã xác nhận sửa được', async () => {
  const { id } = await env.db.get("INSERT INTO orders (code, channel, status, customer_id, total) VALUES ('DHLAI', 'online', 'cho_xac_nhan', ?, 600) RETURNING id", cust.id);
  await env.db.run("INSERT INTO order_items (order_id, product_id, name, sku, price, cost, qty) VALUES (?, ?, 'Ba chỉ', 'BCH', 300, 100, 2)", id, p.id);
  await call('/api/stock-ins', { method: 'POST', body: { items: [{ product_id: p.id, qty: 10, cost: 100 }] } });
  const st = await stock(), to = status => call(`/api/orders/${id}/status`, { method: 'POST', body: { status } });
  assert.equal((await to('da_xac_nhan')).status, 200);
  assert.equal((await patch(`/api/orders/${id}/edit`, { items: [{ product_id: p.id, qty: 1.5 }], reason: 'khách bớt' })).status, 200);
  assert.equal(await stock(), st - 1.5);
  assert.equal((await to('da_huy')).status, 200);
  assert.equal(await stock(), st);
  const back = await to('cho_xac_nhan');
  assert.equal(back.status, 200); assert.equal(back.data.status, 'cho_xac_nhan');
  assert.equal(await stock(), st, 'mở lại chưa trừ kho');
  assert.equal((await to('da_xac_nhan')).status, 200);
  assert.equal(await stock(), st - 1.5);
});

test('truy xuất theo sản phẩm: chỉ ra đơn xuất / đơn nhập chứa hàng đó, kèm số lượng', async () => {
  const find = async (path, product) => (await call(`${path}?product=${encodeURIComponent(product)}`)).data;
  for (const path of ['/api/orders', '/api/stock-ins']) {
    const rows = await find(path, 'ba ch');
    assert.ok(rows.length > 0, path); assert.match(rows[0].found, /^Ba chỉ × [\d.]+ kg/);
    assert.deepEqual(await find(path, 'không có hàng này'), []);
    assert.equal((await find(path, 'bch')).length, rows.length, 'tìm theo mã ra như theo tên');
  }
});

test('lịch sử sửa lưu dạng chuỗi (lỗi mã hóa 2 lần trên web thật) vẫn mở được đơn', async () => {
  const si = (await call('/api/stock-ins', { method: 'POST', body: { items: [{ product_id: p.id, qty: 1, cost: 100 }] } })).data;
  await env.db.run("INSERT INTO edit_log (kind, ref_id, ref_code, reason, before, after) VALUES ('don_nhap', ?, '', 'cũ', to_jsonb(?::text), to_jsonb(?::text))", si.id, '{"items":[],"total":1}', '{"items":[],"total":2}');
  const r = await call(`/api/stock-ins/${si.id}`);
  assert.equal(r.data.edits[0].after.total, 2);
});
