// Chạy: npm run test:cloud. Kiểm thử sổ thu chi, dòng tiền tự động và xuất dữ liệu phân tích (PGlite, không đụng dữ liệu thật).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newEnv, ADMIN_PASSWORD } from './cloud-harness.js';

let env, admin, nv, kho, data;
before(async () => {
  env = await newEnv();
  admin = await login('admin', ADMIN_PASSWORD);
  for (const [u, role] of [['nv1', 'nhan_vien'], ['kho1', 'kho']]) await post('/api/users', admin, { username: u, password: 'matkhau1', full_name: u, role });
  nv = await login('nv1', 'matkhau1'); kho = await login('kho1', 'matkhau1');
  data = await seed();
});
after(() => env.close());

async function call(path, { method = 'GET', body, cookie } = {}) {
  const res = await env.fetch(env.base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let j; try { j = JSON.parse(text); } catch { j = text; }
  return { status: res.status, data: j, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const post = (p, c, b) => call(p, { method: 'POST', cookie: c, body: b });
const login = async (u, p) => (await call('/api/auth/login', { method: 'POST', body: { username: u, password: p } })).cookie;
const get = (p, c = admin) => call(p, { cookie: c });
const todayVN = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

// Kịch bản có số liệu biết trước. Giá bán 100, giá vốn 50.
async function seed() {
  const cat = (await post('/api/categories', admin, { name: 'Thịt' })).data;
  const p = (await post('/api/products', admin, { sku: 'TH1', name: 'Thịt bò', price: 100, cost: 50, low_stock: 1, category_id: cat.id })).data;
  const p2 = (await post('/api/products', admin, { sku: 'RAU1', name: 'Rau', price: 20, cost: 10, low_stock: 0 })).data;
  const sup = (await post('/api/suppliers', admin, { name: 'NCC A' })).data;
  const nhap1 = (await post('/api/stock-ins', admin, { supplier_id: sup.id, items: [{ product_id: p.id, qty: 10, cost: 50 }] })).data;          // trả ngay 500 → chi 500
  const nhap2 = (await post('/api/stock-ins', admin, { supplier_id: sup.id, items: [{ product_id: p2.id, qty: 5, cost: 10 }], pay_status: 'unpaid' })).data; // nợ 50
  const kh = (await post('/api/customers', admin, { full_name: 'Quán Xuất', phone: '0900000007', password: 'matkhau1' })).data;
  const ban1 = (await post('/api/pos/checkout', admin, { items: [{ product_id: p.id, qty: 3 }], paid: 500 })).data;                                 // tổng 300, đã thu 300 (khách đưa 500)
  const ban2 = (await post('/api/pos/checkout', admin, { items: [{ product_id: p.id, qty: 2 }], pay_status: 'unpaid', customer_id: kh.id })).data; // ghi nợ 200
  await post(`/api/customers/${kh.id}/payments`, admin, { amount: 100 });                                                                             // thu nợ 100 → còn nợ 100
  await post(`/api/orders/${ban1.id}/return`, admin, { items: [{ product_id: p.id, qty: 1 }], note: 'lỗi' });                                         // tổng 300→200, hoàn khách 100
  await post(`/api/stock-ins/${nhap1.id}/return`, admin, { items: [{ product_id: p.id, qty: 1 }], note: 'hàng lỗi' });                                 // trả NCC 1 cái (50), đã trả đủ → NCC hoàn 50
  await post('/api/stock-writeoff', admin, { product_id: p2.id, qty: 1, note: 'hỏng' });
  const cats = (await get('/api/cash/categories')).data;
  const catId = (kind, name) => cats.find(c => c.kind === kind && c.name === name).id;
  await post('/api/cash/entries', admin, { kind: 'thu', category_id: catId('thu', 'Vốn góp / đầu tư'), amount: 1000, method: 'tien_mat', counterparty: 'Chủ quán' });
  await post('/api/cash/entries', nv, { kind: 'chi', category_id: catId('chi', 'Điện nước'), amount: 200, method: 'chuyen_khoan', note: 'Tiền điện tháng 12' });
  return { cat, p, p2, sup, kh, ban1, ban2, nhap1, nhap2, catId };
}

test('thu chi: danh mục, lập phiếu, quyền và kiểm tra dữ liệu', async () => {
  const cats = (await get('/api/cash/categories', nv)).data;
  assert.ok(cats.length >= 9 && cats.some(c => c.kind === 'thu') && cats.some(c => c.kind === 'chi'));
  assert.equal((await get('/api/cash/categories', kho)).status, 403, 'quản lý kho không dùng thu chi');
  assert.equal((await post('/api/cash/categories', nv, { kind: 'chi', name: 'Trà đá' })).status, 403);
  const nc = (await post('/api/cash/categories', admin, { kind: 'chi', name: 'Trà đá' })); assert.equal(nc.status, 201);
  assert.equal((await post('/api/cash/categories', admin, { kind: 'chi', name: 'trà ĐÁ' })).status, 409);
  assert.equal((await post('/api/cash/categories', admin, { kind: 'xyz', name: 'A' })).status, 400);
  const { catId } = data;
  assert.equal((await post('/api/cash/entries', nv, { kind: 'chi', category_id: catId('thu', 'Thu khác'), amount: 5 })).status, 400, 'danh mục thu không dùng cho phiếu chi');
  assert.equal((await post('/api/cash/entries', nv, { kind: 'chi', category_id: catId('chi', 'Chi khác'), amount: 0 })).status, 400);
  assert.equal((await post('/api/cash/entries', nv, { kind: 'chi', amount: 5 })).status, 400, 'bắt buộc chọn danh mục');
  assert.equal((await post('/api/cash/entries', kho, { kind: 'chi', category_id: catId('chi', 'Chi khác'), amount: 5 })).status, 403);
  // nhân viên không chọn được ngày khác; admin chọn được
  const a = (await post('/api/cash/entries', nv, { kind: 'chi', category_id: catId('chi', 'Chi khác'), amount: 30000, entry_at: '2020-01-01', counterparty: 'Bác xe ôm' })).data;
  assert.match(a.code, /^PC\d{6}$/); assert.equal(a.entry_at.slice(0, 10) !== '2020-01-01', true);
  const b = (await post('/api/cash/entries', admin, { kind: 'thu', category_id: catId('thu', 'Thu khác'), amount: 7000, entry_at: '2026-01-05' })).data;
  assert.match(b.code, /^PT\d{6}$/);
  assert.equal(new Date(b.entry_at).toISOString().slice(0, 10), '2026-01-05');
  assert.equal((await get('/api/cash/entries?from=2026-01-05&to=2026-01-05')).data.length, 1);
  assert.equal((await get('/api/cash/entries?kind=thu')).data.every(e => e.kind === 'thu'), true);
  assert.equal((await get('/api/cash/entries?q=xe%20%C3%B4m')).data.length, 1);
  assert.equal((await call('/api/cash/entries/' + a.id, { method: 'PATCH', cookie: nv, body: { amount: 1 } })).status, 403, 'nhân viên không sửa phiếu');
  const upd = await call('/api/cash/entries/' + a.id, { method: 'PATCH', cookie: admin, body: { amount: 35000, note: 'đã sửa' } });
  assert.equal(upd.status, 200); assert.equal(upd.data.amount, 35000);
  // xóa: chỉ admin, có nhật ký
  assert.equal((await post('/api/cash-entries/delete', nv, { ids: [a.id] })).status, 403);
  const del = (await post('/api/cash-entries/delete', admin, { ids: [a.id, b.id] })).data;
  assert.equal(del.deleted.length, 2);
  assert.ok((await get('/api/audit-log')).data.some(x => x.entity === 'cash_entries'));
  assert.equal((await post('/api/cash-categories/delete', admin, { ids: [nc.data.id] })).data.deleted.length, 1);
});

test('dòng tiền: hệ thống tự ghi tiền bán hàng, nhập hàng, công nợ, hoàn tiền; báo cáo khớp số liệu', async () => {
  const { kh } = data;
  // Công nợ chỉ hiện khoản thu nợ, không lẫn tiền bán quầy
  const detail = (await get('/api/customers/' + kh.id)).data;
  assert.deepEqual(detail.payments.map(x => [x.kind, x.amount]), [['thu', 100]]);
  assert.equal(detail.debt, 100);
  assert.equal((await get('/api/cash/report', nv)).status, 403, 'báo cáo dòng tiền chỉ admin');
  const rp = (await get(`/api/cash/report?from=${todayVN}&to=${todayVN}`)).data;
  // thu hệ thống: bán quầy 300 + thu nợ 100 + NCC hoàn 50 = 450; chi hệ thống: nhập hàng 500 + hoàn khách 100 = 600
  assert.deepEqual([rp.he_thong.thu, rp.he_thong.chi], [450, 600]);
  // phiếu tay còn lại sau bài test trước: vốn góp 1000 (thu) và điện nước 200 (chi) — hai phiếu của test trước đã xóa
  assert.equal(rp.totals.thu, 450 + 1000); assert.equal(rp.totals.chi, 600 + 200); assert.equal(rp.totals.net, 1450 - 800);
  const cat = n => rp.byCategory.filter(r => r.danh_muc === n).reduce((s, r) => s + r.so_tien, 0);
  assert.equal(cat('Bán hàng tại quầy'), 300); assert.equal(cat('Thanh toán nhập hàng'), 500); assert.equal(cat('Hoàn tiền trả hàng cho khách'), 100);
  assert.equal(cat('Thu nợ / thanh toán đơn của khách'), 100); assert.equal(cat('Nhà cung cấp hoàn tiền khi trả hàng'), 50);
  assert.equal(cat('Vốn góp / đầu tư'), 1000); assert.equal(cat('Điện nước'), 200);
  assert.deepEqual(rp.series.map(s => [s.ky, s.thu, s.chi]), [[todayVN, 1450, 800]]);
  assert.equal((await get(`/api/cash/report?from=${todayVN.slice(0, 7)}-01&to=${todayVN}&group=month`)).data.series[0].ky, todayVN.slice(0, 7));
  assert.equal(rp.balances, null, 'chưa nhập số dư đầu kỳ');
  // số dư đầu kỳ
  assert.equal((await call('/api/cash/opening', { method: 'PUT', cookie: nv, body: {} })).status, 403);
  assert.equal((await call('/api/cash/opening', { method: 'PUT', cookie: admin, body: { as_of: 'xx', tien_mat: 1 } })).status, 400);
  assert.equal((await call('/api/cash/opening', { method: 'PUT', cookie: admin, body: { as_of: todayVN, tien_mat: 1000, chuyen_khoan: 500 } })).status, 200);
  const b = (await get(`/api/cash/report?from=${todayVN}&to=${todayVN}`)).data.balances;
  // tiền mặt = 1000 + (450 − 600 hệ thống) + 1000 vốn góp = 1850; ngân hàng = 500 − 200 điện nước = 300
  assert.deepEqual([b.start.tien_mat, b.start.chuyen_khoan], [1000, 500]);
  assert.deepEqual([b.end.tien_mat, b.end.chuyen_khoan, b.end.tong], [1850, 300, 2150]);
  assert.equal((await get('/api/cash/opening')).data.as_of, todayVN);
  assert.equal((await get('/api/cash/report?from=2026-12-31&to=2026-01-01')).status, 400);
});

test('xuất dữ liệu: đủ 20 hạng mục, cột khớp từ điển, quyền admin', async () => {
  assert.equal((await get('/api/export/catalog', nv)).status, 403); assert.equal((await get('/api/export/don_hang', nv)).status, 403);
  assert.equal((await get('/api/export/khong_co')).status, 404);
  assert.equal((await get('/api/export/don_hang?from=abc')).status, 400);
  const cat = (await get('/api/export/catalog')).data.datasets;
  assert.equal(cat.length, 20);
  assert.deepEqual(cat.map(d => d.key).sort(), ['chi_tiet_don_hang', 'chi_tiet_don_nhap', 'don_hang', 'don_nhap', 'dong_tien', 'khach_hang', 'lich_su_kho', 'nha_cung_cap', 'nhat_ky_xoa', 'san_pham',
    'thanh_toan', 'thu_chi', 'ton_kho_theo_lo', 'ton_kho_tong', 'tong_hop_doanh_thu_ngay', 'tong_hop_phan_loai', 'tong_hop_san_pham', 'tra_hang', 'tuoi_no_khach', 'tuoi_no_ncc']);
  for (const d of cat) {
    assert.ok(d.columns.length >= 5, d.key);
    for (const c of d.columns) { assert.ok(c.label, `${d.key}.${c.key} thiếu tên cột`); assert.ok(['text', 'int', 'qty', 'money', 'date', 'datetime', 'flag', 'percent'].includes(c.type), `${d.key}.${c.key} kiểu ${c.type}`); }
    assert.equal(new Set(d.columns.map(c => c.key)).size, d.columns.length, `${d.key} trùng khóa cột`);
    const r = await get(`/api/export/${d.key}?limit=1000`);
    assert.equal(r.status, 200, `${d.key}: ${JSON.stringify(r.data).slice(0, 200)}`);
    assert.equal(r.data.total, r.data.rows.length, `${d.key} total`);
    if (d.key !== 'nhat_ky_xoa') assert.ok(r.data.rows.length > 0, `${d.key} phải có dữ liệu trong kịch bản`);
    for (const row of r.data.rows) assert.deepEqual(Object.keys(row).sort(), d.columns.map(c => c.key).sort(), `${d.key}: cột trả về khác từ điển`);
  }
});

test('xuất dữ liệu: số liệu đơn hàng, chi tiết, doanh thu, công nợ, dòng tiền khớp kịch bản', async () => {
  const { ban1, ban2, p } = data;
  const rows = async (k, q = '') => (await get(`/api/export/${k}?limit=1000${q}`)).data.rows;
  const dh = await rows('don_hang');
  const o1 = dh.find(r => r.id === ban1.id), o2 = dh.find(r => r.id === ban2.id);
  assert.deepEqual([o1.tong_tien, o1.da_thu, o1.con_no, o1.gia_von_tong, o1.loi_nhuan, o1.tinh_doanh_thu, o1.kenh_nhan, o1.trang_thai_nhan], [200, 200, 0, 100, 100, 1, 'Bán tại quầy', 'Hoàn thành']);
  assert.deepEqual([o2.tong_tien, o2.da_thu, o2.con_no, o2.khach_ten], [200, 100, 100, 'Quán Xuất']);
  assert.match(o1.thoi_gian, /^\d{4}-\d\d-\d\d \d\d:\d\d$/); assert.equal(o1.ngay, todayVN); assert.equal(o1.nam, Number(todayVN.slice(0, 4))); assert.equal(o1.thang, Number(todayVN.slice(5, 7)));
  assert.ok(o1.thu_so >= 1 && o1.thu_so <= 7 && o1.gio >= 0 && o1.gio <= 23);
  const ct = (await rows('chi_tiet_don_hang')).find(r => r.don_id === ban1.id);
  assert.deepEqual([ct.so_luong, ct.so_luong_dat, ct.don_gia, ct.gia_von, ct.doanh_thu, ct.loi_nhuan, ct.phan_loai, ct.san_pham_id], [2, 3, 100, 50, 200, 100, 'Thịt', p.id]);
  // doanh thu ngày: 2 đơn quầy đều hoàn thành, mỗi đơn 200, vốn 100 → doanh thu 400, lợi nhuận 200
  const th = (await rows('tong_hop_doanh_thu_ngay'))[0];
  assert.deepEqual([th.ngay, th.so_don, th.so_don_quay, th.doanh_thu, th.gia_von, th.loi_nhuan, th.bien_loi_nhuan_pct], [todayVN, 2, 2, 400, 200, 200, 50]);
  const sp = (await rows('tong_hop_san_pham')).find(r => r.san_pham_id === p.id);
  assert.deepEqual([sp.so_luong_ban, sp.doanh_thu, sp.loi_nhuan, sp.ton_hien_tai, sp.gia_tri_ton], [4, 400, 200, 5, 250]);
  const pl = (await rows('tong_hop_phan_loai')); assert.equal(pl.find(r => r.phan_loai === 'Thịt').doanh_thu, 400); assert.ok(pl.some(r => r.phan_loai === 'Chưa phân loại'));
  // công nợ
  const no = await rows('tuoi_no_khach'); assert.deepEqual(no.map(r => [r.ma_don, r.con_no, r.nhom_tuoi]), [[ban2.code, 100, '0-7 ngày']]);
  assert.deepEqual((await rows('tuoi_no_ncc')).map(r => [r.ma_don_nhap, r.con_no]), [[data.nhap2.code, 50]]);
  const kh = (await rows('khach_hang'))[0]; assert.deepEqual([kh.ten, kh.co_tai_khoan_dat_hang, kh.cong_no, kh.so_don], ['Quán Xuất', 1, 100, 1]);
  const ncc = (await rows('nha_cung_cap'))[0]; assert.deepEqual([ncc.ten, ncc.so_don_nhap, ncc.cong_no], ['NCC A', 2, 50]);
  const sanpham = (await rows('san_pham')).find(r => r.id === p.id); assert.deepEqual([sanpham.ton_kho, sanpham.gia_tri_ton, sanpham.phan_loai, sanpham.canh_bao_ton_thap], [5, 250, 'Thịt', 0]);
  const lo = await rows('ton_kho_theo_lo'); assert.ok(lo.every(r => r.so_luong_con > 0 && (r.tuoi_lo_ngay === null || r.tuoi_lo_ngay >= 0)));
  const loTH = lo.filter(r => r.san_pham_id === p.id);
  assert.deepEqual(loTH.map(r => [r.lo_sku.startsWith('TH1-') ? 'lo' : r.lo_sku, r.so_luong_con]).sort(), [['CHUA_THEO_LO', 1], ['lo', 4]]);
  assert.equal(loTH.reduce((s, r) => s + r.so_luong_con, 0), 5, 'cộng các dòng lô = tồn kho');
  // sổ kho: nhập − bán − trả NCC + khách trả… cộng lại = tồn hiện tại
  const moves = (await rows('lich_su_kho')).filter(r => r.san_pham_id === p.id);
  assert.equal(moves.reduce((s, r) => s + r.so_luong_thay_doi, 0), 5); assert.ok(moves.some(r => r.loai_nhan === 'Khách trả hàng') && moves.some(r => r.loai_nhan === 'Trả hàng nhà cung cấp'));
  // dòng tiền hợp nhất cộng lại ra dòng tiền ròng của báo cáo
  const dt = await rows('dong_tien'); assert.equal(dt.reduce((s, r) => s + r.so_tien_co_dau, 0), 1450 - 800);
  assert.ok(dt.some(r => r.nguon === 'thu_cong') && dt.some(r => r.nguon === 'he_thong'));
  assert.equal((await rows('thanh_toan')).length, (await rows('dong_tien')).length - 2, 'thanh_toan = dòng tiền hệ thống, không gồm 2 phiếu lập tay');
  const tc = await rows('thu_chi'); assert.deepEqual(tc.map(r => [r.loai_nhan, r.so_tien, r.hinh_thuc_nhan]).sort(), [['Chi', 200, 'Chuyển khoản'], ['Thu', 1000, 'Tiền mặt']]);
  const th2 = await rows('tra_hang'); assert.equal(th2.length, 2); assert.ok(th2.some(r => r.loai === 'khach' && r.hoan_tien === 100) && th2.some(r => r.loai === 'ncc' && r.hoan_tien === 50));
  assert.match(th2[0].san_pham_tra, /Thịt bò x1/);
  const dn = await rows('don_nhap'); assert.equal(dn.length, 2); assert.equal((await rows('chi_tiet_don_nhap')).length, 2);
});

test('xuất dữ liệu: lọc theo ngày và phân trang', async () => {
  const q = (k, extra) => get(`/api/export/${k}?${extra}`);
  assert.equal((await q('don_hang', `from=${todayVN}&to=${todayVN}`)).data.total, 2);
  const none = (await q('don_hang', 'from=2020-01-01&to=2020-01-31')).data; assert.deepEqual([none.total, none.rows.length, none.next], [0, 0, null]);
  assert.equal((await q('tong_hop_doanh_thu_ngay', 'from=2020-01-01&to=2020-01-31')).data.rows.length, 0);
  const p1 = (await q('lich_su_kho', 'limit=3&offset=0')).data; assert.equal(p1.rows.length, 3); assert.equal(p1.next, 3); assert.ok(p1.total > 3);
  const seen = new Set(p1.rows.map(r => r.id)); let off = p1.next;
  while (off !== null) { const pg = (await q('lich_su_kho', `limit=3&offset=${off}`)).data; for (const r of pg.rows) { assert.ok(!seen.has(r.id), 'trang không lặp dòng'); seen.add(r.id); } off = pg.next; }
  assert.equal(seen.size, p1.total, 'ghép các trang ra đủ số dòng');
  assert.equal((await q('don_hang', 'limit=5000')).status, 400);
});
