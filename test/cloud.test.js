// Chạy: npm run test:cloud. Kiểm thử bản Cloudflare + Postgres bằng PGlite (Postgres thật trong bộ nhớ), không đụng dữ liệu thật.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newEnv, ADMIN_PASSWORD } from './cloud-harness.js';
import { vnDate } from '../src/cloud/util.js';
import { ensureLot, moveStock } from '../src/cloud/core.js';

let env, base, shopBase;
before(async () => { env = await newEnv(); base = env.base; shopBase = env.shopBase; });
after(() => env.close());

// Đường dẫn bắt đầu bằng "shop:" gọi sang web đặt hàng của khách.
async function call(path, { method = 'GET', body, cookie } = {}) {
  const url = path.startsWith('shop:') ? shopBase + path.slice(5) : base + path;
  const res = await env.fetch(url, { method, redirect: 'manual',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  return { status: res.status, data, setCookie: res.headers.get('set-cookie'), location: res.headers.get('location') };
}
const login = async (username, password, app = '') => (await call(app + '/api/auth/login', { method: 'POST', body: { username, password } })).setCookie?.split(';')[0];
const stockOf = async (cookie, id) => (await call('/api/products?q=', { cookie })).data.find(p => p.id === id).stock;
const post = (path, cookie, body) => call(path, { method: 'POST', cookie, body });

test('toàn bộ luồng: phân quyền, lô nhập, bán quầy, khách đặt hàng, xác nhận từng sản phẩm, hủy hàng, dashboard', async () => {
  assert.equal((await post('/api/auth/login', null, { username: 'admin', password: 'sai' })).status, 401);
  const admin = await login('admin', ADMIN_PASSWORD);
  assert.ok(admin);

  for (const [username, role, extra] of [['kho1', 'kho'], ['nv1', 'nhan_vien'],
    ['kh1', 'khach', { full_name: 'Kẻng BBQ chi nhánh 1', phone: '0912345678', address: '1 Lê Lợi, Q1' }],
    ['kh2', 'khach', { full_name: 'Chi nhánh 2' }]])
    assert.equal((await post('/api/users', admin, { username, password: 'matkhau1', full_name: username, role, ...extra })).status, 201);
  const kho = await login('kho1', 'matkhau1');
  const nv = await login('nv1', 'matkhau1');
  // Tài khoản khách không đăng nhập được web quản trị, nhân viên không đăng nhập được web khách
  const wrong = await post('/api/auth/login', null, { username: 'kh1', password: 'matkhau1' });
  assert.equal(wrong.status, 403); assert.match(wrong.data.error, /web đặt hàng/); assert.equal(wrong.setCookie, null);
  assert.equal((await post('shop:/api/auth/login', null, { username: 'nv1', password: 'matkhau1' })).status, 403);
  const khLogin = await post('shop:/api/auth/login', null, { username: 'kh1', password: 'matkhau1' });
  assert.match(khLogin.setCookie, /^ksid=.*Max-Age=31536000/, 'khách ghi nhớ đăng nhập 365 ngày');
  assert.equal(khLogin.data.home, '/');
  const kh1 = khLogin.setCookie.split(';')[0];
  const noRemember = await post('shop:/api/auth/login', null, { username: 'kh2', password: 'matkhau1', remember: false });
  assert.doesNotMatch(noRemember.setCookie, /Max-Age/, 'không ghi nhớ: cookie mất khi đóng trình duyệt');
  const kh2 = noRemember.setCookie.split(';')[0];

  // Phân quyền nội bộ
  assert.equal((await post('/api/products', nv, { sku: 'X', name: 'X', price: 1, low_stock: 1 })).status, 403);
  assert.equal((await call('/api/dashboard', { cookie: nv })).status, 403);
  assert.equal((await call('/api/dashboard', { cookie: kho })).status, 403);
  assert.equal((await post('/api/pos/checkout', kho, { items: [] })).status, 400, 'quản lý kho được bán (qua quyền, lỗi do giỏ trống)');
  assert.equal((await call('/api/users', { cookie: kho })).status, 403, 'quản lý kho không tạo / xem tài khoản');
  assert.equal((await call('/api/orders')).status, 401);
  assert.equal((await call('/api/stock-moves', { cookie: nv })).status, 403);
  assert.equal((await call('/dashboard.html')).location, '/dang-nhap.html');
  assert.equal((await call('/dashboard.html', { cookie: nv })).location, '/ban-hang.html');
  assert.equal((await call('/nhap-hang.html', { cookie: nv })).location, '/ban-hang.html', 'nhân viên bán hàng không vào trang nhập hàng');
  assert.equal((await call('/nhap-hang.html', { cookie: kho })).status, 200);

  // Web khách: bắt đăng nhập, phiên nhân viên không dùng được; web quản trị không có trang/API khách
  assert.equal((await call('shop:/')).location, '/dang-nhap.html');
  assert.equal((await call('shop:/', { cookie: kh1 })).status, 200);
  assert.equal((await call('shop:/dang-nhap.html', { cookie: kh1 })).location, '/');
  assert.equal((await call('shop:/', { cookie: nv })).location, '/dang-nhap.html');
  assert.equal((await call('shop:/api/shop/products', { cookie: nv })).status, 401);
  assert.equal((await call('shop:/api/orders', { cookie: kh1 })).status, 404, 'web khách không có API quản trị');
  assert.equal((await call('/dashboard.html', { cookie: kh1 })).location, '/dang-nhap.html');
  assert.equal((await call('/api/orders', { cookie: kh1 })).status, 401);
  assert.equal((await call('/api/shop/products', { cookie: kh1 })).status, 404);

  // Bộ đọc mã vạch bằng camera là file tĩnh, không cần đăng nhập
  assert.equal((await call('/vendor/zxing.min.js')).status, 200);

  // Sản phẩm: bắt buộc tồn min
  assert.equal((await post('/api/products', kho, { sku: 'A1', name: 'Ba chỉ bò', price: 20000 })).status, 400);
  const p = (await post('/api/products', kho, { sku: 'A1', barcode: '8930000000011', name: 'Ba chỉ bò', price: 20000, cost: 12000, low_stock: 5 })).data;
  assert.equal(p.stock, 0); assert.equal(p.low_stock, 5);
  assert.equal((await post('/api/products', kho, { sku: 'A2', barcode: 'A1', name: 'Trùng', price: 1, low_stock: 0 })).status, 409);

  // Nhập kho: mỗi ngày nhập = 1 SKU lô, quét SKU lô ra đúng sản phẩm
  const si = await post('/api/stock-ins', kho, { supplier: 'NCC A', items: [{ product_id: p.id, qty: 10 }] });
  assert.equal(si.status, 201);
  const lotSku = `A1-${vnDate().slice(2).replaceAll('-', '')}`;
  assert.equal(si.data.lots[0].lot_sku, lotSku); assert.equal(si.data.lots[0].received_date, vnDate());
  await post('/api/stock-ins', kho, { items: [{ product_id: p.id, qty: 0 + 1 }] });
  await post('/api/stock-adjust', kho, { product_id: p.id, new_stock: 10, note: 'trả lại số cũ' });
  const lots = (await call(`/api/products/${p.id}/lots`, { cookie: kho })).data;
  assert.equal(lots.length, 1, 'cùng ngày nhập thì cùng 1 lô'); assert.equal(lots[0].qty_received, 11);
  assert.equal((await call('/api/products/lookup/' + lotSku, { cookie: nv })).data.id, p.id);
  assert.equal((await call('/api/products/lookup/8930000000011', { cookie: nv })).data.id, p.id);
  assert.equal((await post('/api/products', kho, { sku: lotSku, name: 'Trùng lô', price: 1, low_stock: 0 })).status, 409);

  // Bán tại quầy: trừ kho ngay, giá lấy từ DB
  const sale = await post('/api/pos/checkout', nv, { items: [{ product_id: p.id, qty: 3, price: 1 }], paid: 100000 });
  assert.equal(sale.status, 201); assert.equal(sale.data.total, 60000);
  assert.equal(await stockOf(nv, p.id), 7);
  assert.equal((await post('/api/pos/checkout', nv, { items: [{ product_id: p.id, qty: 8 }] })).status, 409);
  assert.equal(await stockOf(nv, p.id), 7, 'bán thiếu hàng không được trừ kho');

  // Trang khách không lộ dữ liệu nội bộ
  const pub = (await call('shop:/api/shop/products', { cookie: kh1 })).data.find(x => x.id === p.id);
  assert.deepEqual(Object.keys(pub).sort(), ['category', 'id', 'market_price', 'name', 'price', 'unit'], 'không lộ tồn kho, giá vốn');

  // Khách chưa có thông tin giao hàng thì phải nhập 1 lần
  assert.equal((await post('shop:/api/shop/orders', kh2, { items: [{ product_id: p.id, qty: 1 }] })).status, 400);
  assert.equal((await call('shop:/api/shop/me', { method: 'PATCH', cookie: kh2, body: { full_name: 'Chi nhánh 2', phone: '123', address: 'HCM' } })).status, 400);
  assert.equal((await call('shop:/api/shop/me', { method: 'PATCH', cookie: kh2, body: { full_name: 'Chi nhánh 2', phone: '0987654321', address: 'HCM' } })).status, 200);

  // Khách đặt hàng: dùng thông tin đã lưu, chưa trừ kho
  const ord = await post('shop:/api/shop/orders', kh1, { items: [{ product_id: p.id, qty: 5 }], note: 'giao sáng' });
  assert.equal(ord.status, 201); assert.equal(ord.data.address, '1 Lê Lợi, Q1'); assert.equal(ord.data.total, 100000);
  assert.equal(await stockOf(nv, p.id), 7);
  assert.equal((await call('shop:/api/shop/orders', { cookie: kh1 })).data.length, 1);
  assert.equal((await call('shop:/api/shop/orders', { cookie: kh2 })).data.length, 0);
  assert.equal((await call('shop:/api/shop/orders/' + ord.data.id, { cookie: kh2 })).status, 404, 'không xem được đơn của khách khác');
  assert.equal(ord.data.items[0].stock, undefined, 'đơn của khách không lộ tồn kho');
  assert.equal((await call('/api/orders/' + ord.data.id, { cookie: nv })).data.items[0].stock, 7, 'nhân viên thấy tồn khi xác nhận');

  // Nhân viên xác nhận từng sản phẩm, chỉnh số lượng giao thực tế: 5 → 4
  const id = ord.data.id;
  const conf = await post(`/api/orders/${id}/status`, nv, { status: 'da_xac_nhan', items: [{ product_id: p.id, qty: 4 }] });
  assert.equal(conf.status, 200);
  assert.equal(conf.data.total, 80000, 'bill mới theo số lượng giao thực tế');
  assert.deepEqual([conf.data.items[0].ordered_qty, conf.data.items[0].qty], [5, 4]);
  assert.equal(await stockOf(nv, p.id), 3, 'trừ kho theo số lượng giao thực tế');
  const seen = (await call('shop:/api/shop/orders/' + id, { cookie: kh1 })).data;
  assert.equal(seen.status, 'da_xac_nhan'); assert.equal(seen.items[0].qty, 4); assert.equal(seen.items[0].ordered_qty, 5);
  assert.equal((await post(`/api/orders/${id}/status`, nv, { status: 'da_xac_nhan' })).status, 409, 'xác nhận 2 lần');
  assert.equal(await stockOf(nv, p.id), 3);
  assert.equal((await post(`/api/orders/${id}/status`, nv, { status: 'da_huy' })).status, 200);
  assert.equal(await stockOf(nv, p.id), 7, 'hủy sau xác nhận thì hoàn đúng số đã trừ');

  // Đơn thứ 2: khách đặt vượt tồn kho vẫn được; thiếu hàng thì chặn lúc xác nhận
  const big = await post('shop:/api/shop/orders', kh2, { items: [{ product_id: p.id, qty: 500 }] });
  assert.equal(big.status, 201, 'khách đặt không phụ thuộc tồn kho');
  assert.equal((await post(`/api/orders/${big.data.id}/status`, nv, { status: 'da_huy' })).status, 200);
  const o2 = await post('shop:/api/shop/orders', kh2, { items: [{ product_id: p.id, qty: 6 }] });
  await post('/api/pos/checkout', nv, { items: [{ product_id: p.id, qty: 2 }] }); // còn 5
  assert.equal((await post(`/api/orders/${o2.data.id}/status`, nv, { status: 'da_xac_nhan' })).status, 409);
  assert.equal((await post(`/api/orders/${o2.data.id}/status`, nv, { status: 'da_xac_nhan', items: [{ product_id: p.id, qty: 0 }] })).status, 400);
  const still = (await call('shop:/api/shop/orders/' + o2.data.id, { cookie: kh2 })).data;
  assert.equal(still.status, 'cho_xac_nhan'); assert.equal(still.items[0].qty, 6, 'lỗi thì không đổi số lượng');
  assert.equal(await stockOf(nv, p.id), 5);

  // Hủy đơn quầy: chỉ admin
  assert.equal((await post(`/api/orders/${sale.data.id}/status`, nv, { status: 'da_huy' })).status, 403);
  assert.equal((await post(`/api/orders/${sale.data.id}/status`, admin, { status: 'da_huy' })).status, 200);
  assert.equal(await stockOf(admin, p.id), 8);

  // Báo hủy hàng và lệch kiểm kê
  assert.equal((await post('/api/stock-writeoff', nv, { product_id: p.id, qty: 1, note: 'hỏng' })).status, 403);
  assert.equal((await post('/api/stock-writeoff', kho, { product_id: p.id, qty: 1 })).status, 400, 'bắt buộc lý do');
  assert.equal((await post('/api/stock-writeoff', kho, { product_id: p.id, qty: 99, note: 'hỏng' })).status, 409);
  assert.equal((await post('/api/stock-writeoff', kho, { product_id: p.id, qty: 1, note: 'hết hạn' })).data.stock, 7);
  assert.equal((await post('/api/stock-adjust', kho, { product_id: p.id, new_stock: 6, note: 'kiểm kho' })).data.stock, 6);

  // Lịch sử kho đầy đủ, khớp tồn hiện tại
  const moves = (await call(`/api/stock-moves?product_id=${p.id}`, { cookie: kho })).data;
  assert.deepEqual(moves.map(m => m.reason).reverse(),
    ['nhap_kho', 'nhap_kho', 'dieu_chinh', 'ban_quay', 'don_online', 'huy_don', 'ban_quay', 'huy_don', 'huy_hang', 'dieu_chinh']);
  assert.equal(moves.at(-1).lot_sku, lotSku);
  assert.equal(moves.reduce((s, m) => s + m.delta, 0), 6);

  // Dashboard: doanh thu, báo hủy, lệch thực tế so với lý thuyết
  const d = (await call('/api/dashboard?days=7', { cookie: admin })).data;
  assert.equal(d.today.revenue, 40000); assert.equal(d.today.profit, 16000);
  assert.equal(d.write_offs.length, 1); assert.equal(d.write_off_value, 12000); assert.equal(d.write_offs[0].note, 'hết hạn');
  assert.deepEqual([d.variances[0].theory, d.variances[0].actual, d.variances[0].delta], [7, 6, -1]);
  assert.equal(d.variance_short, 12000 * 2); // 2 lần thiếu 1 (11→10 và 7→6)

  // Cảnh báo hết hàng theo tồn min
  assert.equal((await call('/api/stock-alerts', { cookie: nv })).data.length, 0);
  await post('/api/stock-writeoff', kho, { product_id: p.id, qty: 1, note: 'đổ vỡ' }); // còn 5 = min
  const alerts = (await call('/api/stock-alerts', { cookie: nv })).data;
  assert.equal(alerts.length, 1); assert.equal(alerts[0].stock, 5);
  assert.equal((await call('/api/products?low=1', { cookie: kho })).data.length, 1);

  // Khóa tài khoản thì phiên bị hủy
  const nvId = (await call('/api/users', { cookie: admin })).data.find(u => u.username === 'nv1').id;
  await call('/api/users/' + nvId, { method: 'PATCH', cookie: admin, body: { active: false } });
  assert.equal((await call('/api/orders', { cookie: nv })).status, 401);
});

test('xuất kho theo lô: nhập trước xuất trước, quét lô mới khi lô cũ còn hàng thì cảnh báo nhưng vẫn bán', async () => {
  const env = await newEnv(), db = env.db;
  try {
    const req = async (path, { method = 'GET', body, cookie } = {}) => {
      const res = await env.fetch(env.base + path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
      return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
    };
    const admin = (await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: ADMIN_PASSWORD } })).cookie;
    const p = (await req('/api/products', { method: 'POST', cookie: admin, body: { sku: 'BO', name: 'Ba chỉ bò', price: 100, cost: 50, low_stock: 0 } })).data;
    // 2 lô ở 2 ngày khác nhau: 01/12 (5) và 05/12 (4)
    const [l1, l2] = await db.tx(async t => {
      const out = [];
      for (const [i, d] of ['2026-12-01', '2026-12-05'].entries()) {
        const lot = await ensureLot(t, p.id, [5, 4][i], d); await moveStock(t, p.id, [5, 4][i], 'nhap_kho', { lotId: lot.id }); out.push(lot);
      }
      return out;
    });
    const left = async () => (await db.all('SELECT lot_sku, qty_left FROM product_lots WHERE product_id = ? ORDER BY received_date', p.id)).map(l => l.qty_left);

    // Tìm không dấu, viết hoa
    for (const q of ['ba chi', 'BA CHỈ BÒ', 'bo']) assert.equal((await req('/api/products?q=' + encodeURIComponent(q), { cookie: admin })).data.length, 1, q);

    // Quét mã sản phẩm (không theo lô) → bán FIFO: trừ lô 01/12 trước
    let r = await req('/api/pos/checkout', { method: 'POST', cookie: admin, body: { items: [{ product_id: p.id, qty: 3 }] } });
    assert.equal(r.status, 201); assert.deepEqual(await left(), [2, 4]);

    // Quét tem lô mới 05/12 khi lô 01/12 còn 2 → API báo lô cũ còn hàng
    const scan = (await req('/api/products/lookup/' + l2.lot_sku, { cookie: admin })).data;
    assert.equal(scan.lot.lot_sku, l2.lot_sku);
    assert.deepEqual(scan.older_lots.map(l => [l.lot_sku, l.qty_left]), [[l1.lot_sku, 2]]);
    assert.equal((await req('/api/products/lookup/' + l1.lot_sku, { cookie: admin })).data.older_lots.length, 0);
    // ... nhưng vẫn cho bán, và trừ đúng lô đã quét
    r = await req('/api/pos/checkout', { method: 'POST', cookie: admin, body: { items: [{ product_id: p.id, qty: 1, lot_id: l2.id }] } });
    assert.equal(r.status, 201); assert.deepEqual(await left(), [2, 3]);
    const mv = await db.get('SELECT l.lot_sku FROM stock_moves m JOIN product_lots l ON l.id = m.lot_id WHERE m.order_id = ?', r.data.id);
    assert.equal(mv.lot_sku, l2.lot_sku, 'lịch sử kho ghi đúng lô xuất');

    // Quét lô nhưng bán nhiều hơn số còn của lô → phần thiếu lấy FIFO từ lô cũ
    r = await req('/api/pos/checkout', { method: 'POST', cookie: admin, body: { items: [{ product_id: p.id, qty: 4, lot_id: l2.id }] } });
    assert.equal(r.status, 201); assert.deepEqual(await left(), [1, 0]);
    assert.equal((await db.get('SELECT stock FROM products WHERE id = ?', p.id)).stock, 1);
  } finally { await env.close(); }
});


test('phân loại, đơn nhập có phí ship, công nợ khách / NCC, trả hàng hoàn tiền', async () => {
  const env = await newEnv();
  const url = env.base;
  try {
    const req = async (path, body, cookie, method = body ? 'POST' : 'GET') => {
      const res = await env.fetch(url + path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
      return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
    };
    const a = (await req('/api/auth/login', { username: 'admin', password: ADMIN_PASSWORD })).cookie;
    const get = path => req(path, undefined, a).then(r => r.data);

    // Phân loại
    const cat = (await req('/api/categories', { name: 'Thịt bò' }, a)).data;
    assert.equal((await req('/api/categories', { name: 'thịt bò' }, a)).status, 409);
    const p = (await req('/api/products', { sku: 'B1', name: 'Bò', price: 100, cost: 40, low_stock: 0, category_id: cat.id }, a)).data;
    assert.equal(p.category_id, cat.id);
    assert.equal((await get('/api/products?category=' + cat.id)).length, 1);
    assert.equal((await get('/api/products?category=0')).length, 0);
    // Sắp xếp: phân loại theo thứ tự đã chọn, sản phẩm trong phân loại theo thứ tự đã chọn, chưa phân loại xếp cuối
    const cat2 = (await req('/api/categories', { name: 'Rau nấm' }, a)).data;
    const mk = (sku, category_id) => req('/api/products', { sku, name: sku, price: 1, low_stock: 0, category_id }, a).then(r => r.data.id);
    const [n1, n2, x] = [await mk('N1', cat2.id), await mk('N2', cat2.id), await mk('X', null)];
    assert.deepEqual((await get('/api/products')).map(p => p.sku), ['N1', 'N2', 'B1', 'X'], 'mặc định: phân loại theo tên, sản phẩm theo tên');
    assert.equal((await req('/api/categories/reorder', { ids: [cat.id, cat2.id] }, a)).status, 200);
    assert.equal((await req('/api/products/reorder', { ids: [n2, n1] }, a)).status, 200);
    assert.deepEqual((await get('/api/products')).map(p => p.sku), ['B1', 'N2', 'N1', 'X']);
    assert.deepEqual((await get('/api/categories')).map(c => c.name), ['Thịt bò', 'Rau nấm']);
    assert.equal((await req('/api/products/reorder', { ids: ['abc'] }, a)).status, 400);
    for (const id of [n1, n2, x]) await req('/api/products/' + id, { active: false }, a, 'PATCH');

    // Đơn nhập chưa thanh toán: bắt buộc NCC, tổng = hàng + ship
    const sup = (await req('/api/suppliers', { name: 'NCC Bò' }, a)).data;
    assert.equal((await req('/api/stock-ins', { items: [{ product_id: p.id, qty: 10, cost: 50 }], pay_status: 'unpaid' }, a)).status, 400);
    const pn = (await req('/api/stock-ins', { supplier_id: sup.id, items: [{ product_id: p.id, qty: 10, cost: 50 }], ship_fee: 20, pay_status: 'unpaid' }, a)).data;
    assert.deepEqual([pn.goods_total, pn.ship_fee, pn.total, pn.paid], [500, 20, 520, 0]);
    assert.match(pn.code, /^PN\d{6}$/);
    assert.equal((await get('/api/suppliers/' + sup.id)).debt, 520);

    // Trả nợ NCC 1 phần, không cho trả quá nợ
    assert.equal((await req(`/api/suppliers/${sup.id}/payments`, { amount: 600 }, a)).status, 400);
    assert.equal((await req(`/api/suppliers/${sup.id}/payments`, { amount: 200 }, a)).data.debt, 320);
    // Trả 2 sản phẩm cho NCC: trừ kho, giảm tiền đơn nhập
    const back = (await req(`/api/stock-ins/${pn.id}/return`, { items: [{ product_id: p.id, qty: 2 }], note: 'hàng lỗi' }, a)).data;
    assert.deepEqual([back.total, back.paid, back.returns.length], [420, 200, 1]);
    assert.equal((await req(`/api/stock-ins/${pn.id}/return`, { items: [{ product_id: p.id, qty: 9 }] }, a)).status, 400, 'không trả quá số đã nhập');
    assert.equal((await get('/api/products?q=B1'))[0].stock, 8);

    // Khách hàng: bán ghi nợ cần chọn khách
    const kh = (await req('/api/customers', { full_name: 'Quán A', phone: '0900000001' }, a)).data;
    assert.match(kh.username, /^kh\d{5}$/);
    assert.equal((await req('/api/auth/login', { username: kh.username, password: '' })).status, 401, 'khách tạo ở đây chưa đăng nhập được');
    assert.equal((await req('/api/pos/checkout', { items: [{ product_id: p.id, qty: 3 }], pay_status: 'unpaid' }, a)).status, 400);
    const o = (await req('/api/pos/checkout', { items: [{ product_id: p.id, qty: 3 }], pay_status: 'unpaid', customer_id: kh.id }, a)).data;
    assert.deepEqual([o.total, o.paid, o.customer_name], [300, 0, 'Quán A']);
    assert.equal((await get('/api/customers/' + kh.id)).debt, 300);

    // Khách trả 1 sản phẩm: cộng kho, giảm nợ, không hoàn tiền vì chưa trả
    const r1 = (await req(`/api/orders/${o.id}/return`, { items: [{ product_id: p.id, qty: 1 }] }, a)).data;
    assert.deepEqual([r1.total, r1.returns[0].value, r1.returns[0].refund], [200, 100, 0]);
    assert.equal((await get('/api/products?q=B1'))[0].stock, 6);
    // Thu nợ
    assert.equal((await req(`/api/customers/${kh.id}/payments`, { amount: 300 }, a)).status, 400);
    assert.equal((await req(`/api/customers/${kh.id}/payments`, { amount: 200, note: 'chuyển khoản' }, a)).data.debt, 0);
    assert.equal((await get('/api/customers/' + kh.id)).payments.length, 1);

    // Đơn đã trả tiền mặt (khách đưa 500, thối 400), trả lại hết: hoàn đúng 100
    const o2 = (await req('/api/pos/checkout', { items: [{ product_id: p.id, qty: 1 }], paid: 500 }, a)).data;
    const r2 = (await req(`/api/orders/${o2.id}/return`, { items: [{ product_id: p.id, qty: 1 }] }, a)).data;
    assert.deepEqual([r2.total, r2.paid, r2.returns[0].refund], [0, 0, 100]);

    // Giá theo thời giá: nhân viên nhập giá lúc bán / nhập / xác nhận; sản phẩm thường vẫn khóa giá
    const tg = (await req('/api/products', { sku: 'TG1', name: 'Tôm sú', price: 300, cost: 200, low_stock: 0, market_price: true }, a)).data;
    assert.equal(tg.market_price, 1);
    assert.equal((await req('/api/stock-ins', { items: [{ product_id: tg.id, qty: 10 }] }, a)).status, 400, 'thời giá: bắt buộc nhập giá nhập');
    await req('/api/stock-ins', { items: [{ product_id: tg.id, qty: 10, cost: 250 }] }, a);
    const sale = (await req('/api/pos/checkout', { items: [{ product_id: tg.id, qty: 2, price: 350 }, { product_id: p.id, qty: 1, price: 1 }] }, a)).data;
    assert.equal(sale.total, 350 * 2 + 100, 'giá thời giá theo nhân viên nhập, sản phẩm thường giữ giá hệ thống');
    const ref = (await get('/api/products?q=TG1'))[0];
    assert.deepEqual([ref.price, ref.cost], [350, 250], 'giá tham khảo cập nhật theo lần bán / nhập gần nhất');
    // Đơn khách đặt: khách không tự đặt giá; nhân viên chốt giá khi xác nhận
    const kc = (await req('/api/users', { username: 'kctg', password: 'matkhau1', full_name: 'CN', role: 'khach', phone: '0900000002', address: 'HN' }, a)).data;
    try {
      const su = env.shopBase;
      const kcCookie = (await env.fetch(su + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'kctg', password: 'matkhau1' }) })).headers.get('set-cookie').split(';')[0];
      const so = await (await env.fetch(su + '/api/shop/orders', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: kcCookie }, body: JSON.stringify({ items: [{ product_id: tg.id, qty: 3, price: 1 }] }) })).json();
      assert.equal(so.total, 350 * 3, 'khách không sửa được giá');
      const cf = (await req(`/api/orders/${so.id}/status`, { status: 'da_xac_nhan', items: [{ product_id: tg.id, qty: 3, price: 320 }] }, a)).data;
      assert.deepEqual([cf.total, cf.items[0].price], [960, 320]);
      assert.equal((await get('/api/products?q=TG1'))[0].price, 320);
      assert.equal(kc.role, 'khach');
    } finally { /* web khách dùng chung database */ }

    // Dashboard: tổng phải thu / phải trả
    const d = await get('/api/dashboard?days=7');
    assert.deepEqual([d.receivable, d.payable], [960, 220]);
    assert.equal(d.creditors[0].name, 'NCC Bò');
    // Lịch sử kho có đủ lý do mới
    const reasons = (await get('/api/stock-moves?product_id=' + p.id)).map(m => m.reason);
    assert.ok(reasons.includes('tra_ncc') && reasons.includes('tra_hang'));
  } finally { await env.close(); }
});

test('giới hạn đăng nhập sai tính theo từng người (IP thật từ Cloudflare), cookie bảo mật trên HTTPS', async () => {
  const env = await newEnv();
  const url = 'https://admin.test/api/auth/login';
  // Cloudflare gửi IP thật của người dùng trong CF-Connecting-IP.
  const login = (ip, password, u = url) => env.fetch(u, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
    body: JSON.stringify({ username: 'admin', password }) });
  try {
    for (let i = 0; i < 10; i++) assert.equal((await login('203.0.113.1', 'sai')).status, 401);
    assert.equal((await login('203.0.113.1', 'sai')).status, 429, 'người gõ sai nhiều bị chặn');
    const other = await login('203.0.113.2', ADMIN_PASSWORD);
    assert.equal(other.status, 200, 'chi nhánh khác không bị khóa theo');
    assert.match(other.headers.get('set-cookie'), /; Secure/, 'qua HTTPS thì cookie có Secure');
    assert.doesNotMatch((await login('203.0.113.3', ADMIN_PASSWORD, 'http://admin.test/api/auth/login')).headers.get('set-cookie'), /; Secure/, 'http thường vẫn đăng nhập được');
  } finally { await env.close(); }
});

test('mật khẩu: đổi mật khẩu, hash cũ (scrypt) không đăng nhập được thay vì báo lỗi hệ thống, quản trị đặt lại mật khẩu', async () => {
  const env = await newEnv();
  try {
    await env.db.run("INSERT INTO users (username, password_hash, full_name, role) VALUES ('cu', 'abc:def', 'Cũ', 'kho')");
    const login = (username, password) => env.fetch(env.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    assert.equal((await login('cu', 'abc')).status, 401, 'hash kiểu cũ: từ chối, không lỗi 500');
    const admin = (await login('admin', ADMIN_PASSWORD)).headers.get('set-cookie').split(';')[0];
    const call = (path, body, method = 'POST') => env.fetch(env.base + path, { method, headers: { 'Content-Type': 'application/json', Cookie: admin }, body: JSON.stringify(body) });
    const cuId = (await (await env.fetch(env.base + '/api/users', { headers: { Cookie: admin } })).json()).find(u => u.username === 'cu').id;
    assert.equal((await call('/api/users/' + cuId, { password: 'moi-123456' }, 'PATCH')).status, 200);
    assert.equal((await login('cu', 'moi-123456')).status, 200, 'admin đặt lại mật khẩu thì đăng nhập được');
    assert.equal((await call('/api/auth/password', { old_password: 'sai', new_password: 'abcdef' })).status, 400);
    assert.equal((await call('/api/auth/password', { old_password: ADMIN_PASSWORD, new_password: 'abcdef' })).status, 200);
    assert.equal((await login('admin', ADMIN_PASSWORD)).status, 401);
    assert.equal((await login('ADMIN', 'abcdef')).status, 200, 'tên đăng nhập không phân biệt hoa thường');
  } finally { await env.close(); }
});

