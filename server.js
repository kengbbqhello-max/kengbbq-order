import express from 'express';
import crypto from 'node:crypto';
import bwipjs from 'bwip-js';
import { join, dirname, resolve } from 'node:path';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import https from 'node:https';
import selfsigned from 'selfsigned';
import { fileURLToPath } from 'node:url';
import { openDb, HttpError, hashPassword, verifyPassword, tx, moveStock, applyOrderStock, ensureLot } from './db.js';
import { NOW, int, str, norm, lanUrl, setupAuth, errorHandlers, buildLines, insertOrder, itemsOf } from './common.js';
import { khoSummary } from './summary.js';
import { verifySso, ssoFail } from './sso.js';
import { createShopApp, shopUrl, SHOP_PORT, SHOP_NAME } from './shop-server.js';

const here = dirname(fileURLToPath(import.meta.url));
const ROLES = ['admin', 'kho', 'nhan_vien'];          // nhân sự nội bộ — chỉ những vai trò này vào được web quản trị
const ALL_ROLES = [...ROLES, 'khach'];                 // + tài khoản khách (đăng nhập ở web đặt hàng riêng)
const STORE_NAME = process.env.STORE_NAME || 'TỔNG KHO'; // tên web quản trị (kèm logo Kẻng BBQ)

// Trang quản trị: ai được mở. Chưa đăng nhập thì chuyển về trang đăng nhập.
const PAGES = {
  '/ban-hang.html': ['admin', 'nhan_vien'],
  '/don-hang.html': ['admin', 'nhan_vien'],
  '/san-pham.html': ROLES,
  '/nhap-hang.html': ['admin', 'kho'],
  '/kho.html': ['admin', 'kho'],
  '/in-tem.html': ['admin', 'kho'],
  '/dashboard.html': ['admin'],
  '/nguoi-dung.html': ['admin'],
  '/qr-cua-hang.html': ROLES,
  '/khach-hang.html': ['admin', 'nhan_vien'],
  '/nha-cung-cap.html': ['admin', 'kho'],
};
const HOME = { admin: '/dashboard.html', kho: '/san-pham.html', nhan_vien: '/ban-hang.html' };

// Luồng trạng thái đơn hợp lệ.
const NEXT = {
  cho_xac_nhan: ['da_xac_nhan', 'da_huy'],
  da_xac_nhan: ['dang_giao', 'da_giao', 'da_huy'],
  dang_giao: ['da_giao', 'da_huy'],
  hoan_thanh: ['da_huy'],
};

export function createApp(db = openDb()) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback'); // Cloudflare Tunnel chạy trên chính máy này: lấy IP thật + https từ header của nó, người ngoài không giả được
  app.use(express.json({ limit: '100kb' }));

  // Dashboard Tổng (KẺNG BBQ TỔNG) đọc số liệu tổng hợp, chỉ đọc, bằng khóa bí mật SYNC_SECRET. Chưa đặt khóa thì tắt hẳn.
  app.get('/internal/summary', (req, res) => {
    const want = Buffer.from(process.env.SYNC_SECRET || ''), got = Buffer.from(String(req.headers['x-sync-secret'] || ''));
    if (!want.length) return res.status(503).json({ error: 'Chưa cài khóa bí mật SYNC_SECRET cho Kho Tổng' });
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return res.status(403).json({ error: 'Khóa bí mật không đúng' });
    res.json(khoSummary(db, Math.min(Math.max(Number(req.query.days) || 7, 1), 90)));
  });

  const need = setupAuth(app, db, {
    cookie: 'sid', roles: ROLES, rememberDays: 7, home: role => HOME[role],
    wrongAppMessage: () => `Tài khoản khách hàng đăng nhập ở web đặt hàng: ${shopUrl()}`,
  });

  // KẺNG BBQ TỔNG: đăng nhập một lần bằng mã 30 giây ký SYNC_SECRET (xem sso.js); không có tên tài khoản trong mã thì vào bằng tài khoản admin.
  app.get('/sso', (req, res) => {
    try {
      const p = verifySso(req.query.code, process.env.SYNC_SECRET || '', 'kho');
      const u = p.a ? db.prepare("SELECT id, role FROM users WHERE username = ? AND role IN ('admin','kho','nhan_vien') AND active = 1").get(p.a)
        : db.prepare("SELECT id, role FROM users WHERE role = 'admin' AND active = 1 ORDER BY (username = 'admin') DESC, id LIMIT 1").get();
      if (!u) throw Object.assign(new Error('Chưa có tài khoản admin'), { status: 403 });
      const token = crypto.randomBytes(32).toString('hex');
      db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now','+7 days'))").run(token, u.id);
      res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 86400}${req.secure ? '; Secure' : ''}`);
      res.redirect(HOME[u.role]);
    } catch (e) { res.status(e.status || 500).type('html').send(ssoFail(e.status ? e.message : 'Lỗi máy chủ')); }
  });

  // ---------- chặn trang quản trị trước khi phục vụ file tĩnh ----------
  app.get('/', (req, res) => res.redirect(req.user ? HOME[req.user.role] : '/dang-nhap.html'));
  app.get(Object.keys(PAGES), (req, res, next) => {
    if (!req.user) return res.redirect('/dang-nhap.html');
    if (!PAGES[req.path].includes(req.user.role)) return res.redirect(HOME[req.user.role]);
    next();
  });
  app.use('/shop', (req, res) => res.redirect(shopUrl())); // trang khách cũ đã tách sang web riêng
  // Bộ đọc mã vạch bằng camera (chạy trên trình duyệt)
  app.get('/vendor/zxing.min.js', (req, res) => res.set('Cache-Control', 'max-age=86400').sendFile(join(here, 'node_modules/@zxing/library/umd/index.min.js')));
  // Bộ đọc mã vạch WASM mới (/scanner.js) — bản dự phòng chạy trên máy cũng dùng được quét nhanh
  app.get('/vendor/zxing-wasm-reader.js', (req, res) => res.set('Cache-Control', 'max-age=86400').sendFile(join(here, 'node_modules/zxing-wasm/dist/iife/reader/index.js')));
  app.get('/vendor/zxing_reader.wasm', (req, res) => res.set('Cache-Control', 'max-age=86400').sendFile(join(here, 'node_modules/zxing-wasm/dist/reader/zxing_reader.wasm')));
  app.use(express.static(join(here, 'public')));

  // ---------- công nợ, thanh toán, trả hàng (dùng chung cho khách và NCC) ----------
  // Đơn tính công nợ: đã chốt giao (không tính đơn chờ xác nhận / đã hủy). Nợ mỗi đơn = tổng - đã trả (không âm).
  const DEBT_ORDER = "status NOT IN ('cho_xac_nhan','da_huy')";
  const addPayment = (kind, { customerId = null, supplierId = null, orderId = null, stockInId = null, amount, note = '', userId }) =>
    db.prepare('INSERT INTO payments (kind, customer_id, supplier_id, order_id, stock_in_id, amount, note, user_id) VALUES (?,?,?,?,?,?,?,?)')
      .run(kind, customerId, supplierId, orderId, stockInId, amount, note, userId);
  // Trả nợ cho danh sách chứng từ (đơn bán: kind thu, đơn nhập: kind chi), cũ trước mới sau. amount trống = trả hết.
  function payDebt(kind, docs, amount, { note = '', userId }) {
    const table = kind === 'thu' ? 'orders' : 'stock_ins';
    const debt = docs.reduce((s, d) => s + Math.max(d.total - d.paid, 0), 0);
    if (!debt) throw new HttpError(400, 'Không còn công nợ để thanh toán');
    let rest = amount === undefined || amount === null || amount === '' ? debt : int(amount, 'Số tiền', 1, 1e12);
    if (rest > debt) throw new HttpError(400, `Số tiền lớn hơn công nợ (${debt.toLocaleString('vi-VN')} ₫)`);
    for (const d of docs) {
      const n = Math.min(rest, Math.max(d.total - d.paid, 0)); if (!n) continue;
      db.prepare(`UPDATE ${table} SET paid = MAX(paid, 0) + ? WHERE id = ?`).run(n, d.id);
      addPayment(kind, kind === 'thu' ? { customerId: d.customer_id, orderId: d.id, amount: n, note, userId } : { supplierId: d.supplier_id, stockInId: d.id, amount: n, note, userId });
      rest -= n;
    }
  }
  // Kiểm tra dòng trả hàng: [{product_id, qty}] so với các dòng của chứng từ (rows có id, product_id, qty, price).
  function returnLines(items, rows) {
    if (!Array.isArray(items)) throw new HttpError(400, 'Chọn sản phẩm cần trả');
    const lines = items.filter(i => Number(i.qty) > 0).map(i => {
      const productId = int(i.product_id, 'Sản phẩm', 1), qty = int(i.qty, 'Số lượng trả', 1, 1e6);
      const row = rows.find(r => r.product_id === productId);
      if (!row) throw new HttpError(400, 'Sản phẩm không có trong chứng từ');
      if (qty > row.qty) throw new HttpError(400, `Chỉ trả được tối đa ${row.qty} ${db.prepare('SELECT name FROM products WHERE id = ?').get(productId).name}`);
      return { product_id: productId, qty, price: row.price, row, name: db.prepare('SELECT name FROM products WHERE id = ?').get(productId).name };
    });
    if (!lines.length) throw new HttpError(400, 'Nhập số lượng trả cho ít nhất 1 sản phẩm');
    return lines;
  }
  // Sau khi trả hàng: phần đã thanh toán vượt tổng mới được hoàn lại (paid > total ở đơn quầy là tiền khách đưa, có tiền thối).
  const afterReturn = (paid, oldTotal, newTotal) => {
    const eff = Math.min(Math.max(paid, 0), oldTotal), refund = Math.max(0, eff - newTotal);
    return { refund, paid: eff - refund };
  };
  const insertReturn = (kind, { orderId = null, stockInId = null, customerId = null, supplierId = null, value, refund, lines, note, userId }) =>
    db.prepare('INSERT INTO returns (kind, order_id, stock_in_id, customer_id, supplier_id, value, refund, items, note, user_id) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(kind, orderId, stockInId, customerId, supplierId, value, refund,
        JSON.stringify(lines.map(l => ({ product_id: l.product_id, name: l.name, qty: l.qty, price: l.price }))), str(note, 'lý do', { max: 300 }), userId);

  // ---------- khách hàng (công nợ, lịch sử mua) ----------
  const custDebt = `(SELECT COALESCE(SUM(MAX(total - paid, 0)), 0) FROM orders WHERE customer_id = u.id AND ${DEBT_ORDER})`;
  const getCustomer = id => {
    const c = db.prepare(`SELECT u.id, u.username, u.full_name, u.phone, u.address, u.active, u.created_at, ${custDebt} AS debt
                          FROM users u WHERE u.id = ? AND u.role = 'khach'`).get(id);
    if (!c) throw new HttpError(404, 'Không tìm thấy khách hàng');
    return c;
  };
  app.get('/api/customers', need('admin', 'nhan_vien'), (req, res) => {
    const q = norm(str(req.query.q, 'từ khóa', { max: 100 }));
    const rows = db.prepare(`SELECT u.id, u.username, u.full_name, u.phone, u.address, u.active, ${custDebt} AS debt,
                              (SELECT COUNT(*) FROM orders WHERE customer_id = u.id AND status <> 'da_huy') AS orders,
                              (SELECT MAX(created_at) FROM orders WHERE customer_id = u.id) AS last_order
                              FROM users u WHERE u.role = 'khach' ORDER BY debt DESC, u.full_name`).all();
    res.json(q ? rows.filter(c => norm(`${c.full_name} ${c.phone} ${c.username}`).includes(q)) : rows);
  });
  const custInput = b => ({ full_name: str(b.full_name, 'tên khách hàng', { required: true, max: 100 }),
    phone: str(b.phone, 'số điện thoại', { max: 20 }), address: str(b.address, 'địa chỉ', { max: 300 }) });
  // Khách tạo ở đây chưa có mật khẩu đăng nhập. Muốn cho khách đặt online: admin đặt mật khẩu ở trang Tài khoản (tên đăng nhập = mã KH).
  app.post('/api/customers', need('admin', 'nhan_vien'), (req, res) => {
    const c = custInput(req.body ?? {});
    const id = tx(db, () => {
      const id = Number(db.prepare("INSERT INTO users (username, password_hash, full_name, role, phone, address) VALUES (?,?,?,'khach',?,?)")
        .run('tmp-' + crypto.randomUUID(), hashPassword(crypto.randomBytes(24).toString('hex')), c.full_name, c.phone, c.address).lastInsertRowid);
      db.prepare('UPDATE users SET username = ? WHERE id = ?').run('kh' + String(id).padStart(5, '0'), id);
      return id;
    });
    res.status(201).json(getCustomer(id));
  });
  app.patch('/api/customers/:id', need('admin', 'nhan_vien'), (req, res) => {
    const id = getCustomer(int(req.params.id, 'id', 1)).id, c = custInput(req.body ?? {});
    db.prepare('UPDATE users SET full_name = ?, phone = ?, address = ? WHERE id = ?').run(c.full_name, c.phone, c.address, id);
    res.json(getCustomer(id));
  });
  app.get('/api/customers/:id', need('admin', 'nhan_vien'), (req, res) => {
    const c = getCustomer(int(req.params.id, 'id', 1));
    c.orders = db.prepare(`SELECT id, code, channel, status, total, paid, MAX(total - paid, 0) * (${DEBT_ORDER}) AS debt, created_at FROM orders
                           WHERE customer_id = ? ORDER BY id DESC LIMIT 300`).all(c.id);
    c.returns = db.prepare(`SELECT r.*, o.code AS order_code FROM returns r LEFT JOIN orders o ON o.id = r.order_id WHERE r.customer_id = ? ORDER BY r.id DESC`).all(c.id);
    c.payments = db.prepare(`SELECT p.*, o.code AS order_code, u.full_name AS user_name FROM payments p LEFT JOIN orders o ON o.id = p.order_id
                             LEFT JOIN users u ON u.id = p.user_id WHERE p.customer_id = ? ORDER BY p.id DESC`).all(c.id);
    res.json(c);
  });
  app.post('/api/customers/:id/payments', need('admin', 'nhan_vien'), (req, res) => {
    const c = getCustomer(int(req.params.id, 'id', 1));
    tx(db, () => payDebt('thu', db.prepare(`SELECT id, customer_id, total, paid FROM orders WHERE customer_id = ? AND ${DEBT_ORDER} AND total > paid ORDER BY id`).all(c.id),
      req.body?.amount, { note: str(req.body?.note, 'ghi chú', { max: 300 }), userId: req.user.id }));
    res.json(getCustomer(c.id));
  });

  // ---------- nhà cung cấp ----------
  const supDebt = '(SELECT COALESCE(SUM(MAX(total - paid, 0)), 0) FROM stock_ins WHERE supplier_id = s.id)';
  const getSupplier = id => {
    const s = db.prepare(`SELECT s.*, ${supDebt} AS debt FROM suppliers s WHERE s.id = ?`).get(id);
    if (!s) throw new HttpError(404, 'Không tìm thấy nhà cung cấp');
    return s;
  };
  app.get('/api/suppliers', need('admin', 'kho'), (req, res) => {
    const q = norm(str(req.query.q, 'từ khóa', { max: 100 }));
    const rows = db.prepare(`SELECT s.*, ${supDebt} AS debt, (SELECT COUNT(*) FROM stock_ins WHERE supplier_id = s.id) AS purchases,
                              (SELECT MAX(created_at) FROM stock_ins WHERE supplier_id = s.id) AS last_purchase
                              FROM suppliers s ORDER BY s.active DESC, debt DESC, s.name`).all();
    res.json(q ? rows.filter(r => norm(`${r.name} ${r.phone}`).includes(q)) : rows);
  });
  const supInput = b => ({ name: str(b.name, 'tên nhà cung cấp', { required: true, max: 200 }), phone: str(b.phone, 'số điện thoại', { max: 20 }),
    address: str(b.address, 'địa chỉ', { max: 300 }), note: str(b.note, 'ghi chú', { max: 500 }), active: b.active === undefined ? 1 : (b.active ? 1 : 0) });
  app.post('/api/suppliers', need('admin', 'kho'), (req, res) => {
    const v = supInput(req.body ?? {});
    const r = db.prepare('INSERT INTO suppliers (name, phone, address, note, active) VALUES (?,?,?,?,?)').run(v.name, v.phone, v.address, v.note, v.active);
    res.status(201).json(getSupplier(r.lastInsertRowid));
  });
  app.patch('/api/suppliers/:id', need('admin', 'kho'), (req, res) => {
    const id = getSupplier(int(req.params.id, 'id', 1)).id, v = supInput(req.body ?? {});
    db.prepare('UPDATE suppliers SET name = ?, phone = ?, address = ?, note = ?, active = ? WHERE id = ?').run(v.name, v.phone, v.address, v.note, v.active, id);
    res.json(getSupplier(id));
  });
  app.get('/api/suppliers/:id', need('admin', 'kho'), (req, res) => {
    const s = getSupplier(int(req.params.id, 'id', 1));
    s.purchases = db.prepare(`SELECT id, code, total, ship_fee, paid, MAX(total - paid, 0) AS debt, created_at,
                              (SELECT SUM(qty) FROM stock_in_items WHERE stock_in_id = stock_ins.id) AS item_count
                              FROM stock_ins WHERE supplier_id = ? ORDER BY id DESC LIMIT 300`).all(s.id);
    s.returns = db.prepare(`SELECT r.*, si.code AS stock_in_code FROM returns r LEFT JOIN stock_ins si ON si.id = r.stock_in_id WHERE r.supplier_id = ? ORDER BY r.id DESC`).all(s.id);
    s.payments = db.prepare(`SELECT p.*, si.code AS stock_in_code, u.full_name AS user_name FROM payments p LEFT JOIN stock_ins si ON si.id = p.stock_in_id
                             LEFT JOIN users u ON u.id = p.user_id WHERE p.supplier_id = ? ORDER BY p.id DESC`).all(s.id);
    res.json(s);
  });
  app.post('/api/suppliers/:id/payments', need('admin', 'kho'), (req, res) => {
    const s = getSupplier(int(req.params.id, 'id', 1));
    tx(db, () => payDebt('chi', db.prepare('SELECT id, supplier_id, total, paid FROM stock_ins WHERE supplier_id = ? AND total > paid ORDER BY id').all(s.id),
      req.body?.amount, { note: str(req.body?.note, 'ghi chú', { max: 300 }), userId: req.user.id }));
    res.json(getSupplier(s.id));
  });

  // ---------- người dùng (admin) ----------
  const userCols = 'id, username, full_name, role, phone, address, active, created_at';
  app.get('/api/users', need('admin'), (req, res) => res.json(db.prepare(`SELECT ${userCols} FROM users ORDER BY role = 'khach', id`).all()));

  app.post('/api/users', need('admin'), (req, res) => {
    const b = req.body ?? {};
    const username = str(b.username, 'tên đăng nhập', { required: true, max: 50 });
    if (!/^[a-zA-Z0-9_.]+$/.test(username)) throw new HttpError(400, 'Tên đăng nhập chỉ gồm chữ không dấu, số, dấu chấm, gạch dưới');
    const pw = str(b.password, 'mật khẩu', { required: true, max: 100 });
    if (pw.length < 6) throw new HttpError(400, 'Mật khẩu tối thiểu 6 ký tự');
    if (!ALL_ROLES.includes(b.role)) throw new HttpError(400, 'Vai trò không hợp lệ');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(409, 'Tên đăng nhập đã tồn tại');
    const r = db.prepare('INSERT INTO users (username, password_hash, full_name, role, phone, address) VALUES (?,?,?,?,?,?)')
      .run(username, hashPassword(pw), str(b.full_name, 'họ tên', { required: true, max: 100 }), b.role,
        str(b.phone, 'số điện thoại', { max: 20 }), str(b.address, 'địa chỉ', { max: 300 }));
    res.status(201).json(db.prepare(`SELECT ${userCols} FROM users WHERE id = ?`).get(r.lastInsertRowid));
  });

  app.patch('/api/users/:id', need('admin'), (req, res) => {
    const id = int(req.params.id, 'id', 1);
    const b = req.body ?? {};
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!u) throw new HttpError(404, 'Không tìm thấy người dùng');
    if (id === req.user.id && ((b.role && b.role !== 'admin') || b.active === false || b.active === 0))
      throw new HttpError(400, 'Không thể tự hạ quyền hoặc tự khóa tài khoản của mình');
    if (b.role !== undefined && !ALL_ROLES.includes(b.role)) throw new HttpError(400, 'Vai trò không hợp lệ');
    const full_name = b.full_name !== undefined ? str(b.full_name, 'họ tên', { required: true, max: 100 }) : u.full_name;
    const phone = b.phone !== undefined ? str(b.phone, 'số điện thoại', { max: 20 }) : u.phone;
    const address = b.address !== undefined ? str(b.address, 'địa chỉ', { max: 300 }) : u.address;
    const active = b.active !== undefined ? (b.active ? 1 : 0) : u.active;
    let hash = u.password_hash;
    if (b.password) {
      const pw = str(b.password, 'mật khẩu', { max: 100 });
      if (pw.length < 6) throw new HttpError(400, 'Mật khẩu tối thiểu 6 ký tự');
      hash = hashPassword(pw);
    }
    db.prepare('UPDATE users SET full_name = ?, role = ?, active = ?, password_hash = ?, phone = ?, address = ? WHERE id = ?')
      .run(full_name, b.role ?? u.role, active, hash, phone, address, id);
    if (!active || b.password || (b.role && b.role !== u.role)) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    res.json(db.prepare(`SELECT ${userCols} FROM users WHERE id = ?`).get(id));
  });

  // ---------- sản phẩm ----------
  const prodCols = 'id, sku, barcode, name, unit, price, cost, stock, low_stock, active, updated_at, category_id, sort_order, market_price';

  // ---------- phân loại sản phẩm ----------
  app.get('/api/categories', need(...ROLES), (req, res) =>
    res.json(db.prepare('SELECT c.id, c.name, c.sort_order, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS n FROM categories c ORDER BY c.sort_order, c.name').all()));
  // Sắp xếp lại: gửi danh sách id theo thứ tự mới, thứ tự = vị trí trong danh sách.
  const reorder = table => (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 2000) throw new HttpError(400, 'Danh sách sắp xếp không hợp lệ');
    const set = db.prepare(`UPDATE ${table} SET sort_order = ? WHERE id = ?`);
    tx(db, () => ids.forEach((id, i) => set.run(i, int(id, 'id', 1))));
    res.json({ ok: true });
  };
  app.post('/api/categories/reorder', need('admin', 'kho'), reorder('categories'));
  app.post('/api/products/reorder', need('admin', 'kho'), reorder('products'));
  const catName = b => str(b?.name, 'tên phân loại', { required: true, max: 100 });
  app.post('/api/categories', need('admin', 'kho'), (req, res) => {
    const name = catName(req.body);
    if (db.prepare('SELECT 1 FROM categories WHERE name = ?').get(name)) throw new HttpError(409, `Phân loại "${name}" đã có`);
    res.status(201).json(db.prepare('SELECT * FROM categories WHERE id = ?').get(db.prepare('INSERT INTO categories (name) VALUES (?)').run(name).lastInsertRowid));
  });
  app.patch('/api/categories/:id', need('admin', 'kho'), (req, res) => {
    const id = int(req.params.id, 'id', 1), name = catName(req.body);
    if (db.prepare('SELECT 1 FROM categories WHERE name = ? AND id <> ?').get(name, id)) throw new HttpError(409, `Phân loại "${name}" đã có`);
    if (!db.prepare('UPDATE categories SET name = ? WHERE id = ?').run(name, id).changes) throw new HttpError(404, 'Không tìm thấy phân loại');
    res.json({ id, name });
  });
  app.delete('/api/categories/:id', need('admin', 'kho'), (req, res) => {
    db.prepare('DELETE FROM categories WHERE id = ?').run(int(req.params.id, 'id', 1)); // sản phẩm thuộc phân loại này về "Chưa phân loại"
    res.json({ ok: true });
  });
  app.get('/api/products', need(...ROLES), (req, res) => {
    const q = norm(str(req.query.q, 'từ khóa', { max: 100 }));
    const onlyActive = req.query.all === '1' ? '' : 'AND p.active = 1';
    const onlyLow = req.query.low === '1' ? 'AND p.stock <= p.low_stock' : '';
    const cat = req.query.category === '0' ? 'AND p.category_id IS NULL' : req.query.category ? `AND p.category_id = ${int(req.query.category, 'Phân loại', 1)}` : '';
    // Lọc bằng JS để tìm không dấu / không phân biệt hoa thường tiếng Việt (SQLite LIKE chỉ bỏ hoa thường chữ ASCII).
    // shortcut: đọc hết sản phẩm mỗi lần tìm, ổn tới vài chục nghìn mã; nhiều hơn thì thêm cột tên không dấu có index.
    // Theo thứ tự phân loại, rồi thứ tự sản phẩm trong phân loại (Chưa phân loại xếp cuối).
    const rows = db.prepare(`SELECT ${prodCols.split(', ').map(c => 'p.' + c).join(', ')} FROM products p LEFT JOIN categories c ON c.id = p.category_id
                              WHERE 1 ${onlyActive} ${onlyLow} ${cat}
                              ORDER BY c.id IS NULL, c.sort_order, c.name, p.sort_order, p.name`).all();
    res.json((q ? rows.filter(p => norm(`${p.name} ${p.sku} ${p.barcode ?? ''}`).includes(q)) : rows).slice(0, 500));
  });

  // Tìm 1 sản phẩm theo mã quét: mã vạch, SKU, hoặc SKU lô in trên tem (SKU-YYMMDD).
  app.get('/api/products/lookup/:code', need(...ROLES), (req, res) => {
    const code = str(req.params.code, 'mã', { required: true, max: 64 });
    const p = db.prepare(`SELECT ${prodCols} FROM products WHERE (barcode = ? OR sku = ? COLLATE NOCASE) AND active = 1`).get(code, code)
      ?? db.prepare(`SELECT ${prodCols.split(', ').map(c => 'p.' + c).join(', ')} FROM product_lots l JOIN products p ON p.id = l.product_id
                     WHERE l.lot_sku = ? AND p.active = 1`).get(code);
    if (!p) throw new HttpError(404, `Không tìm thấy sản phẩm có mã "${code}"`);
    // Quét tem lô: trả về lô đó và các lô nhập trước còn hàng (để cảnh báo nhập trước xuất trước).
    const lot = db.prepare('SELECT id, lot_sku, received_date, qty_left FROM product_lots WHERE lot_sku = ? AND product_id = ?').get(code, p.id);
    if (lot) {
      p.lot = lot;
      p.older_lots = db.prepare(`SELECT id, lot_sku, received_date, qty_left FROM product_lots
                                 WHERE product_id = ? AND qty_left > 0 AND (received_date < ? OR (received_date = ? AND id < ?)) ORDER BY received_date`)
        .all(p.id, lot.received_date, lot.received_date, lot.id);
    }
    res.json(p);
  });

  app.get('/api/products/:id/lots', need('admin', 'kho'), (req, res) =>
    res.json(db.prepare('SELECT id, lot_sku, received_date, qty_received, qty_left FROM product_lots WHERE product_id = ? ORDER BY received_date DESC LIMIT 60')
      .all(int(req.params.id, 'id', 1))));

  // Cảnh báo hết hàng: sản phẩm đang bán có tồn ≤ tồn tối thiểu.
  app.get('/api/stock-alerts', need(...ROLES), (req, res) =>
    res.json(db.prepare('SELECT id, sku, name, unit, stock, low_stock FROM products WHERE active = 1 AND stock <= low_stock ORDER BY stock, name').all()));

  function productInput(b, old = {}) {
    const pick = (k, fn) => (b[k] !== undefined ? fn(b[k]) : old[k]);
    const p = {
      sku: pick('sku', v => str(v, 'SKU', { required: true, max: 64 })),
      barcode: pick('barcode', v => str(v, 'mã vạch', { max: 64 }) || null) ?? null,
      name: pick('name', v => str(v, 'tên sản phẩm', { required: true, max: 200 })),
      unit: pick('unit', v => str(v, 'đơn vị', { max: 20 }) || 'cái') ?? 'cái',
      price: pick('price', v => int(v, 'Giá bán')),
      cost: pick('cost', v => int(v, 'Giá vốn')) ?? 0,
      low_stock: pick('low_stock', v => int(v, 'Tồn tối thiểu', 0, 1e6)),
      active: pick('active', v => (v ? 1 : 0)) ?? 1,
      category_id: pick('category_id', v => (v === null || v === '' ? null : int(v, 'Phân loại', 1))) ?? null,
      market_price: pick('market_price', v => (v ? 1 : 0)) ?? 0,
    };
    if (p.category_id && !db.prepare('SELECT 1 FROM categories WHERE id = ?').get(p.category_id)) throw new HttpError(400, 'Phân loại không tồn tại');
    if (!p.sku || !p.name || p.price === undefined) throw new HttpError(400, 'Cần có SKU, tên và giá bán');
    if (p.low_stock === undefined) throw new HttpError(400, 'Vui lòng nhập tồn tối thiểu (min) để hệ thống cảnh báo hết hàng');
    for (const [val, label] of [[p.sku, 'SKU'], [p.barcode, 'Mã vạch']]) {
      if (!val) continue;
      const dup = db.prepare('SELECT id FROM products WHERE (sku = ? OR barcode = ?) AND id <> ?').get(val, val, old.id ?? 0)
        || db.prepare('SELECT id FROM product_lots WHERE lot_sku = ?').get(val);
      if (dup) throw new HttpError(409, `${label} "${val}" đã được dùng cho sản phẩm hoặc lô hàng khác`);
    }
    return p;
  }

  app.post('/api/products', need('admin', 'kho'), (req, res) => {
    const p = productInput(req.body ?? {});
    const r = db.prepare('INSERT INTO products (sku, barcode, name, unit, price, cost, low_stock, active, category_id, market_price) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(p.sku, p.barcode, p.name, p.unit, p.price, p.cost, p.low_stock, p.active, p.category_id, p.market_price);
    res.status(201).json(db.prepare(`SELECT ${prodCols} FROM products WHERE id = ?`).get(r.lastInsertRowid));
  });

  app.patch('/api/products/:id', need('admin', 'kho'), (req, res) => {
    const old = db.prepare('SELECT * FROM products WHERE id = ?').get(int(req.params.id, 'id', 1));
    if (!old) throw new HttpError(404, 'Không tìm thấy sản phẩm');
    const p = productInput(req.body ?? {}, old);
    db.prepare(`UPDATE products SET sku=?, barcode=?, name=?, unit=?, price=?, cost=?, low_stock=?, active=?, category_id=?, market_price=?, updated_at=${NOW} WHERE id=?`)
      .run(p.sku, p.barcode, p.name, p.unit, p.price, p.cost, p.low_stock, p.active, p.category_id, p.market_price, old.id);
    res.json(db.prepare(`SELECT ${prodCols} FROM products WHERE id = ?`).get(old.id));
  });

  // ---------- kho ----------
  // Đơn nhập hàng: nhiều sản phẩm, giá nhập từng dòng, phí ship, NCC, trạng thái thanh toán. Cộng kho ngay khi lưu.
  app.post('/api/stock-ins', need('admin', 'kho'), (req, res) => {
    const b = req.body ?? {};
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 200) throw new HttpError(400, 'Phiếu nhập cần từ 1 đến 200 dòng');
    const items = b.items.map(i => ({ product_id: int(i.product_id, 'Sản phẩm', 1), qty: int(i.qty, 'Số lượng nhập', 1, 1e6),
      cost: i.cost === undefined || i.cost === null || i.cost === '' ? null : int(i.cost, 'Giá nhập', 0, 1e12) }));
    const shipFee = int(b.ship_fee ?? 0, 'Phí ship', 0, 1e12);
    const supplierId = b.supplier_id ? int(b.supplier_id, 'Nhà cung cấp', 1) : null;
    const sup = supplierId && db.prepare('SELECT name FROM suppliers WHERE id = ?').get(supplierId);
    if (supplierId && !sup) throw new HttpError(400, 'Nhà cung cấp không tồn tại');
    const paidAll = b.pay_status !== 'unpaid'; // mặc định đã thanh toán (như trước khi có công nợ)
    if (!paidAll && !supplierId) throw new HttpError(400, 'Đơn nhập chưa thanh toán cần chọn nhà cung cấp để theo dõi công nợ');
    const supplierName = sup?.name ?? str(b.supplier, 'nhà cung cấp');
    const result = tx(db, () => {
      const r = db.prepare('INSERT INTO stock_ins (supplier, supplier_id, note, ship_fee, user_id) VALUES (?,?,?,?,?)')
        .run(supplierName, supplierId, str(b.note, 'ghi chú', { max: 500 }), shipFee, req.user.id);
      const id = Number(r.lastInsertRowid);
      const addItem = db.prepare('INSERT INTO stock_in_items (stock_in_id, product_id, lot_id, qty, cost) VALUES (?,?,?,?,?)');
      let goods = 0;
      const lots = items.map(i => {
        const lot = ensureLot(db, i.product_id, i.qty); // mỗi ngày nhập = 1 SKU lô riêng
        const prod = db.prepare('SELECT name, cost, market_price FROM products WHERE id = ?').get(i.product_id);
        if (!prod) throw new HttpError(400, 'Sản phẩm không tồn tại');
        if (prod.market_price && i.cost === null) throw new HttpError(400, `Nhập giá nhập cho sản phẩm thời giá "${prod.name}"`);
        const cost = i.cost ?? prod.cost; // để trống = giá vốn hiện tại
        if (prod.market_price) db.prepare('UPDATE products SET cost = ? WHERE id = ?').run(cost, i.product_id); // giá tham khảo = giá nhập gần nhất
        addItem.run(id, i.product_id, lot.id, i.qty, cost);
        goods += cost * i.qty;
        moveStock(db, i.product_id, i.qty, 'nhap_kho', { stockInId: id, lotId: lot.id, userId: req.user.id, note: supplierName });
        return { product_id: i.product_id, lot_sku: lot.lot_sku, received_date: lot.received_date, qty: i.qty };
      });
      const total = goods + shipFee;
      db.prepare('UPDATE stock_ins SET code = ?, goods_total = ?, total = ?, paid = ? WHERE id = ?')
        .run('PN' + String(id).padStart(6, '0'), goods, total, paidAll ? total : 0, id);
      return { id, lots };
    });
    res.status(201).json({ ...getStockIn(result.id), lots: result.lots, lines: items.length });
  });

  const getStockIn = id => {
    const s = db.prepare(`SELECT s.*, u.full_name AS user_name FROM stock_ins s LEFT JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(id);
    if (!s) throw new HttpError(404, 'Không tìm thấy đơn nhập');
    s.items = db.prepare(`SELECT i.product_id, p.name, p.sku, p.unit, i.qty, i.cost, l.lot_sku FROM stock_in_items i
                          JOIN products p ON p.id = i.product_id LEFT JOIN product_lots l ON l.id = i.lot_id WHERE i.stock_in_id = ? ORDER BY i.id`).all(id);
    s.returns = db.prepare('SELECT * FROM returns WHERE stock_in_id = ? ORDER BY id').all(id);
    return s;
  };
  app.get('/api/stock-ins', need('admin', 'kho'), (req, res) => {
    const by = req.query.supplier_id ? 'WHERE supplier_id = ' + int(req.query.supplier_id, 'Nhà cung cấp', 1) : '';
    res.json(db.prepare(`SELECT id, code, supplier, supplier_id, total, ship_fee, paid, MAX(total - paid, 0) AS debt, created_at,
                          (SELECT SUM(qty) FROM stock_in_items WHERE stock_in_id = stock_ins.id) AS item_count
                          FROM stock_ins ${by} ORDER BY id DESC LIMIT 200`).all());
  });
  app.get('/api/stock-ins/:id', need('admin', 'kho'), (req, res) => res.json(getStockIn(int(req.params.id, 'id', 1))));
  app.post('/api/stock-ins/:id/pay', need('admin', 'kho'), (req, res) => {
    const id = int(req.params.id, 'id', 1);
    tx(db, () => payDebt('chi', [db.prepare('SELECT id, supplier_id, total, paid FROM stock_ins WHERE id = ?').get(id)].filter(Boolean),
      req.body?.amount, { note: str(req.body?.note, 'ghi chú', { max: 300 }), userId: req.user.id }));
    res.json(getStockIn(id));
  });

  // Trả hàng cho NCC: trừ kho (ưu tiên đúng lô đã nhập), giảm tiền đơn nhập, phần đã trả vượt tổng mới = NCC hoàn tiền.
  app.post('/api/stock-ins/:id/return', need('admin', 'kho'), (req, res) => {
    const id = int(req.params.id, 'id', 1);
    const b = req.body ?? {};
    tx(db, () => {
      const si = db.prepare('SELECT * FROM stock_ins WHERE id = ?').get(id);
      if (!si) throw new HttpError(404, 'Không tìm thấy đơn nhập');
      const lines = returnLines(b.items, db.prepare('SELECT id, product_id, qty, cost AS price, lot_id FROM stock_in_items WHERE stock_in_id = ?').all(id));
      for (const l of lines) {
        db.prepare('UPDATE stock_in_items SET qty = qty - ? WHERE id = ?').run(l.qty, l.row.id);
        moveStock(db, l.product_id, -l.qty, 'tra_ncc', { stockInId: id, lotId: l.row.lot_id, userId: req.user.id, note: str(b.note, 'lý do', { max: 300 }) });
      }
      const goods = db.prepare('SELECT COALESCE(SUM(qty * cost), 0) AS v FROM stock_in_items WHERE stock_in_id = ?').get(id).v;
      const total = goods + si.ship_fee;
      const { refund, paid } = afterReturn(si.paid, si.total, total);
      db.prepare('UPDATE stock_ins SET goods_total = ?, total = ?, paid = ? WHERE id = ?').run(goods, total, paid, id);
      insertReturn('ncc', { stockInId: id, supplierId: si.supplier_id, value: si.total - total, refund, lines, note: b.note, userId: req.user.id });
    });
    res.json(getStockIn(id));
  });

  // Báo hủy hàng (hỏng, hết hạn, đổ vỡ): trừ kho, ghi lý do, tính giá trị theo giá vốn.
  app.post('/api/stock-writeoff', need('admin', 'kho'), (req, res) => {
    const b = req.body ?? {};
    const productId = int(b.product_id, 'Sản phẩm', 1);
    const qty = int(b.qty, 'Số lượng hủy', 1, 1e6);
    const note = str(b.note, 'lý do hủy', { required: true, max: 500 });
    const stock = tx(db, () => moveStock(db, productId, -qty, 'huy_hang', { note, userId: req.user.id }));
    res.json({ stock });
  });

  app.post('/api/stock-adjust', need('admin', 'kho'), (req, res) => {
    const b = req.body ?? {};
    const productId = int(b.product_id, 'Sản phẩm', 1);
    const target = int(b.new_stock, 'Tồn kho thực tế', 0, 1e9);
    const note = str(b.note, 'lý do', { required: true, max: 500 });
    const balance = tx(db, () => {
      const p = db.prepare('SELECT stock FROM products WHERE id = ?').get(productId);
      if (!p) throw new HttpError(404, 'Không tìm thấy sản phẩm');
      if (p.stock === target) throw new HttpError(400, 'Tồn kho không thay đổi');
      return moveStock(db, productId, target - p.stock, 'dieu_chinh', { note, userId: req.user.id });
    });
    res.json({ stock: balance });
  });

  app.get('/api/stock-moves', need('admin', 'kho'), (req, res) => {
    const where = []; const args = [];
    if (req.query.product_id) { where.push('m.product_id = ?'); args.push(int(req.query.product_id, 'Sản phẩm', 1)); }
    if (req.query.reason) { where.push('m.reason = ?'); args.push(str(req.query.reason, 'loại', { max: 20 })); }
    if (req.query.from) { where.push("date(m.created_at, '+7 hours') >= ?"); args.push(str(req.query.from, 'từ ngày', { max: 10 })); }
    if (req.query.to) { where.push("date(m.created_at, '+7 hours') <= ?"); args.push(str(req.query.to, 'đến ngày', { max: 10 })); }
    res.json(db.prepare(`SELECT m.id, m.delta, m.balance_after, m.reason, m.note, m.created_at, m.order_id, m.stock_in_id,
                                p.name, p.sku, o.code AS order_code, u.full_name AS user_name, l.lot_sku
                         FROM stock_moves m JOIN products p ON p.id = m.product_id
                         LEFT JOIN orders o ON o.id = m.order_id LEFT JOIN users u ON u.id = m.user_id
                         LEFT JOIN product_lots l ON l.id = m.lot_id
                         ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY m.id DESC LIMIT 1000`).all(...args));
  });

  // ---------- mã vạch, QR ----------
  const svg = (res, opts) => {
    try { res.type('image/svg+xml').set('Cache-Control', 'max-age=86400').send(bwipjs.toSVG(opts)); }
    catch (e) { throw new HttpError(400, 'Không tạo được mã: ' + String(e.message || e).slice(0, 100)); }
  };
  app.get('/api/barcode.svg', need('admin', 'kho'), (req, res) =>
    svg(res, { bcid: 'code128', text: str(req.query.text, 'mã', { required: true, max: 64 }), height: 10, includetext: true, textxalign: 'center' }));
  app.get('/api/qr.svg', need(...ROLES), (req, res) =>
    svg(res, { bcid: 'qrcode', text: str(req.query.text, 'nội dung', { required: true, max: 500 }), scale: 4 }));
  app.get('/api/shop-url', need(...ROLES), (req, res) => res.json({ url: shopUrl() }));

  // ---------- đơn hàng ----------
  const getOrder = id => {
    const o = db.prepare(`SELECT o.*, u.full_name AS updated_by_name FROM orders o LEFT JOIN users u ON u.id = o.updated_by WHERE o.id = ?`).get(id);
    if (!o) throw new HttpError(404, 'Không tìm thấy đơn hàng');
    o.items = itemsOf(db, id);
    o.returns = db.prepare('SELECT * FROM returns WHERE order_id = ? ORDER BY id').all(id);
    delete o.token;
    return o;
  };

  app.post('/api/pos/checkout', need('admin', 'nhan_vien'), (req, res) => {
    const b = req.body ?? {};
    const id = tx(db, () => {
      const { lines, total } = buildLines(db, b.items, 999, { staffPrice: true });
      for (const l of lines) if (l.market_price) db.prepare('UPDATE products SET price = ? WHERE id = ?').run(l.price, l.id); // giá tham khảo = giá bán gần nhất
      const cust = b.customer_id ? getCustomer(int(b.customer_id, 'Khách hàng', 1)) : null;
      const unpaid = b.pay_status === 'unpaid'; // ghi nợ: khách trả sau, tính vào công nợ
      if (unpaid && !cust) throw new HttpError(400, 'Bán chưa thanh toán (ghi nợ) cần chọn khách hàng');
      const paid = unpaid ? 0 : b.paid === undefined || b.paid === null || b.paid === '' ? total : int(b.paid, 'Tiền khách đưa');
      if (!unpaid && paid < total) throw new HttpError(400, 'Tiền khách đưa chưa đủ');
      const id = insertOrder(db, { channel: 'quay', status: 'hoan_thanh', lines, total, paid, customerId: cust?.id ?? null,
        customer: { name: str(b.customer_name, 'tên khách', { max: 100 }) || cust?.full_name || '', phone: cust?.phone, address: cust?.address,
          note: str(b.note, 'ghi chú', { max: 500 }) }, userId: req.user.id });
      // Trừ kho theo từng dòng quét: dòng có lot_id (quét tem lô) trừ đúng lô đó, còn lại xuất FIFO.
      for (const i of b.items)
        moveStock(db, Number(i.product_id), -Number(i.qty), 'ban_quay', { orderId: id, userId: req.user.id,
          lotId: i.lot_id ? int(i.lot_id, 'Lô', 1) : null });
      db.prepare('UPDATE orders SET stock_taken = 1 WHERE id = ?').run(id);
      return id;
    });
    res.status(201).json(getOrder(id));
  });

  app.get('/api/orders', need('admin', 'nhan_vien'), (req, res) => {
    const where = []; const args = [];
    if (req.query.channel) { where.push('channel = ?'); args.push(str(req.query.channel, 'kênh', { max: 10 })); }
    if (req.query.status) { where.push('status = ?'); args.push(str(req.query.status, 'trạng thái', { max: 20 })); }
    if (req.query.q) { const q = `%${str(req.query.q, 'từ khóa', { max: 100 })}%`; where.push('(code LIKE ? OR customer_name LIKE ? OR phone LIKE ?)'); args.push(q, q, q); }
    if (req.query.unpaid === '1') where.push(`${DEBT_ORDER} AND total > paid`);
    res.json(db.prepare(`SELECT id, code, channel, status, customer_name, phone, address, total, paid, MAX(total - paid, 0) * (${DEBT_ORDER}) AS debt, created_at, updated_at,
                         (SELECT SUM(qty) FROM order_items WHERE order_id = orders.id) AS item_count
                         FROM orders ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 300`).all(...args));
  });

  app.get('/api/orders/:id', need('admin', 'nhan_vien'), (req, res) => res.json(getOrder(int(req.params.id, 'id', 1))));

  // Đổi trạng thái đơn. Khi xác nhận đơn online, nhân viên gửi kèm items = số lượng giao thực tế từng mã hàng.
  app.post('/api/orders/:id/status', need('admin', 'nhan_vien'), (req, res) => {
    const id = int(req.params.id, 'id', 1);
    const b = req.body ?? {};
    const to = b.status;
    tx(db, () => {
      const o = db.prepare('SELECT id, channel, status, stock_taken, total FROM orders WHERE id = ?').get(id);
      if (!o) throw new HttpError(404, 'Không tìm thấy đơn hàng');
      if (!(NEXT[o.status] || []).includes(to)) throw new HttpError(409, 'Không thể chuyển đơn sang trạng thái này (có thể đơn vừa được người khác cập nhật, hãy tải lại)');
      if (o.channel === 'quay' && req.user.role !== 'admin') throw new HttpError(403, 'Chỉ admin được hủy đơn tại quầy');
      // WHERE status = cũ: bấm 2 lần hoặc 2 người cùng bấm thì chỉ 1 lần có hiệu lực.
      const r = db.prepare(`UPDATE orders SET status = ?, updated_by = ?, updated_at = ${NOW} WHERE id = ? AND status = ?`).run(to, req.user.id, id, o.status);
      if (r.changes !== 1) throw new HttpError(409, 'Đơn vừa được cập nhật, hãy tải lại');

      if (to === 'da_xac_nhan' && o.channel === 'online' && Array.isArray(b.items)) {
        const actual = new Map(b.items.map(i => [int(i.product_id, 'Sản phẩm', 1), i]));
        for (const l of db.prepare('SELECT i.id, i.product_id, p.market_price FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = ?').all(id)) {
          const it = actual.get(l.product_id); if (!it) continue;
          db.prepare('UPDATE order_items SET ordered_qty = COALESCE(ordered_qty, qty), qty = ? WHERE id = ?').run(int(it.qty, 'Số lượng giao thực tế', 0, 9999), l.id);
          if (l.market_price && it.price !== undefined && it.price !== null && it.price !== '') { // thời giá: nhân viên chốt giá khi xác nhận
            const price = int(it.price, 'Đơn giá', 0, 1e12);
            db.prepare('UPDATE order_items SET price = ? WHERE id = ?').run(price, l.id);
            db.prepare('UPDATE products SET price = ? WHERE id = ?').run(price, l.product_id);
          }
        }
        const sum = db.prepare('SELECT COALESCE(SUM(qty), 0) AS n, COALESCE(SUM(price * qty), 0) AS total FROM order_items WHERE order_id = ?').get(id);
        if (!sum.n) throw new HttpError(400, 'Không còn sản phẩm nào để giao, hãy hủy đơn thay vì xác nhận');
        db.prepare('UPDATE orders SET total = ? WHERE id = ?').run(sum.total, id);
      }
      // Nhân viên chọn "Đã thanh toán" khi xác nhận đơn, hoặc khi giao xong khách trả tiền (COD).
      if ((to === 'da_xac_nhan' || to === 'da_giao') && b.pay_status === 'paid') {
        const cur = db.prepare('SELECT id, customer_id, total, paid FROM orders WHERE id = ?').get(id);
        if (cur.total > cur.paid) payDebt('thu', [cur], undefined, { note: to === 'da_giao' ? 'Thu khi giao hàng' : 'Thanh toán khi xác nhận', userId: req.user.id });
      }
      if (to === 'da_xac_nhan' || (to === 'da_giao' && !o.stock_taken)) {
        applyOrderStock(db, id, -1, 'don_online', req.user.id);
        db.prepare('UPDATE orders SET stock_taken = 1 WHERE id = ?').run(id);
      }
      if (to === 'da_huy' && o.stock_taken) {
        applyOrderStock(db, id, +1, 'huy_don', req.user.id);
        db.prepare('UPDATE orders SET stock_taken = 0 WHERE id = ?').run(id);
      }
    });
    res.json(getOrder(id));
  });

  // Thu tiền đơn (toàn bộ hoặc 1 phần).
  app.post('/api/orders/:id/pay', need('admin', 'nhan_vien'), (req, res) => {
    const id = int(req.params.id, 'id', 1);
    tx(db, () => {
      const o = db.prepare('SELECT id, customer_id, total, paid, status FROM orders WHERE id = ?').get(id);
      if (!o) throw new HttpError(404, 'Không tìm thấy đơn hàng');
      if (['cho_xac_nhan', 'da_huy'].includes(o.status)) throw new HttpError(400, 'Đơn chưa xác nhận hoặc đã hủy');
      payDebt('thu', [o], req.body?.amount, { note: str(req.body?.note, 'ghi chú', { max: 300 }), userId: req.user.id });
    });
    res.json(getOrder(id));
  });

  // Khách trả hàng: cộng lại kho, giảm tiền đơn. Đơn đã trả tiền thì hoàn tiền phần chênh, đơn ghi nợ thì giảm công nợ.
  app.post('/api/orders/:id/return', need('admin', 'nhan_vien'), (req, res) => {
    const id = int(req.params.id, 'id', 1);
    const b = req.body ?? {};
    tx(db, () => {
      const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!o) throw new HttpError(404, 'Không tìm thấy đơn hàng');
      if (!['hoan_thanh', 'da_giao'].includes(o.status)) throw new HttpError(400, 'Chỉ trả hàng cho đơn đã bán / đã giao');
      const lines = returnLines(b.items, db.prepare('SELECT id, product_id, qty, price FROM order_items WHERE order_id = ?').all(id));
      for (const l of lines) {
        db.prepare('UPDATE order_items SET ordered_qty = COALESCE(ordered_qty, qty), qty = qty - ? WHERE id = ?').run(l.qty, l.row.id);
        moveStock(db, l.product_id, l.qty, 'tra_hang', { orderId: id, userId: req.user.id, note: str(b.note, 'lý do', { max: 300 }) });
      }
      const total = db.prepare('SELECT COALESCE(SUM(price * qty), 0) AS v FROM order_items WHERE order_id = ?').get(id).v;
      const { refund, paid } = afterReturn(o.paid, o.total, total);
      db.prepare(`UPDATE orders SET total = ?, paid = ?, updated_by = ?, updated_at = ${NOW} WHERE id = ?`).run(total, paid, req.user.id, id);
      insertReturn('khach', { orderId: id, customerId: o.customer_id, value: o.total - total, refund, lines, note: b.note, userId: req.user.id });
    });
    res.json(getOrder(id));
  });

  // ---------- dashboard (admin) ----------
  app.get('/api/dashboard', need('admin'), (req, res) => {
    const days = int(req.query.days ?? 30, 'Số ngày', 1, 366);
    // Ngày tính theo giờ Việt Nam (UTC+7). Đơn online tính doanh thu vào ngày giao (updated_at của trạng thái da_giao).
    const doneAt = "CASE o.channel WHEN 'online' THEN o.updated_at ELSE o.created_at END";
    const inRange = `o.status IN ('hoan_thanh','da_giao') AND date(${doneAt}, '+7 hours') > date('now', '+7 hours', '-${days} days')`;
    const today = `o.status IN ('hoan_thanh','da_giao') AND date(${doneAt}, '+7 hours') = date('now', '+7 hours')`;
    const movesInRange = `date(m.created_at, '+7 hours') > date('now', '+7 hours', '-${days} days')`;
    const kpi = sql => db.prepare(`SELECT COUNT(DISTINCT o.id) AS orders, COALESCE(SUM(i.price * i.qty), 0) AS revenue,
                                   COALESCE(SUM((i.price - i.cost) * i.qty), 0) AS profit, COALESCE(SUM(i.qty), 0) AS items
                                   FROM orders o JOIN order_items i ON i.order_id = o.id WHERE ${sql}`).get();
    const moves = reason => db.prepare(`SELECT m.created_at, p.name, p.sku, p.unit, m.delta, m.balance_after - m.delta AS theory,
                                          m.balance_after AS actual, m.delta * m.unit_cost AS value, m.note, u.full_name AS user_name
                                        FROM stock_moves m JOIN products p ON p.id = m.product_id LEFT JOIN users u ON u.id = m.user_id
                                        WHERE m.reason = ? AND ${movesInRange} ORDER BY m.id DESC LIMIT 100`).all(reason);
    const writeOffs = moves('huy_hang'), variances = moves('dieu_chinh');
    res.json({
      days,
      today: kpi(today),
      range: kpi(inRange),
      daily: db.prepare(`SELECT date(${doneAt}, '+7 hours') AS day,
                           SUM(CASE WHEN o.channel = 'quay' THEN o.total ELSE 0 END) AS quay,
                           SUM(CASE WHEN o.channel = 'online' THEN o.total ELSE 0 END) AS online
                         FROM orders o WHERE ${inRange} GROUP BY day ORDER BY day`).all(),
      top: db.prepare(`SELECT i.name, SUM(i.qty) AS qty, SUM(i.price * i.qty) AS revenue
                       FROM orders o JOIN order_items i ON i.order_id = o.id WHERE ${inRange}
                       GROUP BY i.product_id ORDER BY qty DESC LIMIT 5`).all(),
      online: db.prepare(`SELECT status, COUNT(*) AS n FROM orders WHERE channel = 'online' GROUP BY status`).all(),
      low_stock: db.prepare('SELECT id, sku, name, stock, low_stock, unit FROM products WHERE active = 1 AND stock <= low_stock ORDER BY stock, name LIMIT 20').all(),
      stock_value: db.prepare('SELECT COALESCE(SUM(stock * cost), 0) AS v FROM products WHERE active = 1').get().v,
      write_offs: writeOffs,
      write_off_value: -writeOffs.reduce((s, m) => s + m.value, 0),
      variances,
      variance_short: -variances.filter(m => m.delta < 0).reduce((s, m) => s + m.value, 0),
      variance_over: variances.filter(m => m.delta > 0).reduce((s, m) => s + m.value, 0),
      // Công nợ: khách nợ mình (phải thu) và mình nợ NCC (phải trả).
      receivable: db.prepare(`SELECT COALESCE(SUM(MAX(total - paid, 0)), 0) AS v FROM orders WHERE ${DEBT_ORDER}`).get().v,
      payable: db.prepare('SELECT COALESCE(SUM(MAX(total - paid, 0)), 0) AS v FROM stock_ins').get().v,
      debtors: db.prepare(`SELECT u.id, u.full_name AS name, u.phone, ${custDebt} AS debt FROM users u WHERE u.role = 'khach' AND ${custDebt} > 0 ORDER BY debt DESC LIMIT 10`).all(),
      creditors: db.prepare(`SELECT s.id, s.name, s.phone, ${supDebt} AS debt FROM suppliers s WHERE ${supDebt} > 0 ORDER BY debt DESC LIMIT 10`).all(),
    });
  });

  app.get('/api/public/shop', (req, res) => res.json({ name: SHOP_NAME, phone: process.env.STORE_PHONE || '', shop_url: shopUrl() }));

  errorHandlers(app);
  return app;
}

// Chứng chỉ HTTPS tự ký, tạo 1 lần lưu trong data/. Điện thoại cần HTTPS mới cho mở camera quét mã.
// shortcut: chứng chỉ tự ký nên trình duyệt cảnh báo lần đầu; có tên miền thật thì dùng HTTPS của reverse proxy (Caddy/Nginx).
async function httpsCert() {
  const file = join(here, 'data', 'https-cert.json');
  if (existsSync(file)) {
    const cert = JSON.parse(readFileSync(file, 'utf8'));
    if (new Date(new X509Certificate(cert.cert).validTo) - Date.now() > 30 * 86400e3) return cert; // còn hạn trên 30 ngày thì dùng tiếp
  }
  const notAfterDate = new Date(); notAfterDate.setFullYear(notAfterDate.getFullYear() + 10); // selfsigned v5 bỏ qua "days"
  const pems = await selfsigned.generate([{ name: 'commonName', value: STORE_NAME }], { notAfterDate, keySize: 2048 });
  const cert = { key: pems.private, cert: pems.cert };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(cert));
  return cert;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const port = Number(process.env.PORT) || 3000;
  const httpsPort = Number(process.env.HTTPS_PORT ?? 3443); // 0 = tắt HTTPS
  // Cổng đã bị chiếm (thường do app đang chạy ở cửa sổ khác): báo dễ hiểu thay vì lỗi tiếng Anh dài.
  const busy = p => e => {
    if (e.code !== 'EADDRINUSE') throw e;
    console.error(`
Cổng ${p} đang được dùng: app đang chạy ở cửa sổ khác (chay.bat hoặc VS Code). Tắt cửa sổ đó rồi chạy lại.
`);
    process.exit(1);
  };
  const db = openDb(); // 1 database dùng chung cho cả 2 web
  const admin = db.prepare("SELECT password_hash FROM users WHERE username = 'admin' AND active = 1").get();
  if (admin && verifyPassword('admin123', admin.password_hash))
    console.warn('\n⚠  CẢNH BÁO: tài khoản admin vẫn dùng mật khẩu mặc định. Hãy đổi ngay (nút "Đổi mật khẩu"), nhất là khi đưa web ra internet.\n');
  const app = createApp(db);
  app.listen(port, '0.0.0.0', err => { // Express 5 gọi callback cả khi lỗi
    if (err) return;
    console.log(`${STORE_NAME} · Kẻng BBQ đang chạy:`);
    console.log(`  Web quản trị (nhân sự):   http://localhost:${port}`);
  }).on('error', busy(port));
  if (httpsPort) https.createServer(await httpsCert(), app).listen(httpsPort, '0.0.0.0', () => {
    console.log(`  Quét mã bằng camera điện thoại: ${lanUrl(httpsPort).replace('http:', 'https:')}  (lần đầu bấm "Nâng cao" → "Tiếp tục")`);
  }).on('error', busy(httpsPort));
  createShopApp(db).listen(SHOP_PORT, '0.0.0.0', err => {
    if (err) return;
    console.log(`  Web đặt hàng (khách):     http://localhost:${SHOP_PORT}  (điện thoại: ${shopUrl()})`);
  }).on('error', busy(SHOP_PORT));
}
