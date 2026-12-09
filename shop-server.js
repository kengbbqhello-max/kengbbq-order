// Web đặt hàng của khách — chạy ở cổng riêng (mặc định 3001), cookie riêng, chỉ nhận tài khoản vai trò "khach".
// Không có route quản trị nào ở đây, nên khách không thể vào trang admin/kho từ web này.
import express from 'express';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, tx } from './db.js';
import { int, str, rateLimit, lanUrl, setupAuth, errorHandlers, buildLines, insertOrder, itemsOf } from './common.js';

const here = dirname(fileURLToPath(import.meta.url));
export const SHOP_PORT = Number(process.env.SHOP_PORT) || 3001;
export const shopUrl = () => lanUrl(SHOP_PORT, process.env.SHOP_URL);
export const SHOP_NAME = process.env.SHOP_NAME || 'CHI NHÁNH ORDER'; // tên web đặt hàng (kèm logo Kẻng BBQ)

export function createShopApp(db) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback'); // Cloudflare Tunnel chạy trên chính máy này: lấy IP thật + https từ header của nó, người ngoài không giả được
  app.use(express.json({ limit: '100kb' }));

  const need = setupAuth(app, db, {
    cookie: 'ksid', roles: ['khach'], rememberDays: 365, home: () => '/',
    wrongAppMessage: () => 'Đây là web đặt hàng cho khách. Nhân viên vui lòng đăng nhập ở web quản trị.',
  });

  // Trang cần đăng nhập
  app.get(['/', '/index.html', '/don.html'], (req, res, next) => (req.user ? next() : res.redirect('/dang-nhap.html')));
  app.get('/dang-nhap.html', (req, res, next) => (req.user ? res.redirect('/') : next()));
  app.use(express.static(join(here, 'public-shop')));
  for (const f of ['style.css', 'app.js', 'icons.js', 'scanner.js', 'logo.png']) app.get('/' + f, (req, res) => res.sendFile(join(here, 'public', f)));

  app.get('/api/public/shop', (req, res) => res.json({ name: SHOP_NAME, phone: process.env.STORE_PHONE || '' }));

  const meCols = 'id, username, full_name, phone, address';
  app.get('/api/shop/me', need(), (req, res) => res.json(db.prepare(`SELECT ${meCols} FROM users WHERE id = ?`).get(req.user.id)));
  app.patch('/api/shop/me', need(), (req, res) => {
    const b = req.body ?? {};
    const phone = str(b.phone, 'số điện thoại', { required: true, max: 20 });
    if (!/^[0-9+ .-]{8,20}$/.test(phone)) throw new HttpError(400, 'Số điện thoại không hợp lệ');
    db.prepare('UPDATE users SET full_name = ?, phone = ?, address = ? WHERE id = ?').run(
      str(b.full_name, 'tên người nhận', { required: true, max: 100 }), phone,
      str(b.address, 'địa chỉ giao hàng', { required: true, max: 300 }), req.user.id);
    res.json(db.prepare(`SELECT ${meCols} FROM users WHERE id = ?`).get(req.user.id));
  });

  // Khách thấy toàn bộ hàng đang bán, không thấy tồn kho. Đặt bao nhiêu cũng được: kho chốt số giao thực tế khi xác nhận.
  // Theo đúng thứ tự phân loại / sản phẩm mà kho đã sắp xếp. category trống = "Sản phẩm khác".
  app.get('/api/shop/products', need(), (req, res) =>
    res.json(db.prepare(`SELECT p.id, p.name, p.unit, p.price, p.market_price, c.name AS category FROM products p LEFT JOIN categories c ON c.id = p.category_id
                          WHERE p.active = 1 ORDER BY c.id IS NULL, c.sort_order, c.name, p.sort_order, p.name`).all()));

  app.post('/api/shop/orders', need(), rateLimit(20, 3600_000, 'Bạn đặt quá nhiều đơn, vui lòng thử lại sau'), (req, res) => {
    const b = req.body ?? {};
    const me = db.prepare('SELECT full_name, phone, address FROM users WHERE id = ?').get(req.user.id);
    if (!me.phone || !me.address) throw new HttpError(400, 'Vui lòng nhập thông tin giao hàng trước khi đặt');
    const id = tx(db, () => {
      const { lines, total } = buildLines(db, b.items, 9999);
      return insertOrder(db, { channel: 'online', status: 'cho_xac_nhan', lines, total, customerId: req.user.id,
        customer: { name: me.full_name, phone: me.phone, address: me.address, note: str(b.note, 'ghi chú', { max: 500 }) } });
    });
    res.status(201).json(mine(id, req.user.id));
  });

  app.get('/api/shop/orders', need(), (req, res) =>
    res.json(db.prepare(`SELECT id, code, status, total, created_at FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 100`).all(req.user.id)));

  // Lọc theo customer_id: khách chỉ xem được đơn của chính mình.
  function mine(id, customerId) {
    const o = db.prepare(`SELECT id, code, status, customer_name, phone, address, note, total, created_at, updated_at
                          FROM orders WHERE id = ? AND customer_id = ?`).get(id, customerId);
    if (!o) throw new HttpError(404, 'Không tìm thấy đơn hàng');
    o.items = itemsOf(db, o.id).map(({ stock, ...i }) => i); // không lộ tồn kho cho khách
    return o;
  }
  app.get('/api/shop/orders/:id', need(), (req, res) => res.json(mine(int(req.params.id, 'id', 1), req.user.id)));

  errorHandlers(app);
  return app;
}
