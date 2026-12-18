// Web đặt hàng của khách (chuyển từ shop-server.js): cookie riêng, chỉ nhận tài khoản vai trò "khach".
// Không có route quản trị nào ở đây, nên khách không thể vào trang admin/kho từ web này.
import { createRouter } from './mini.js';
import { HttpError, int, str, rateLimit } from './util.js';
import { setupAuth, buildLines, insertOrder, itemsOf } from './core.js';
import { signSession, cookieStr } from './session-cookie.js';

const meCols = 'id, username, full_name, phone, address';

// Lọc theo customer_id: khách chỉ xem được đơn của chính mình.
async function mine(db, id, customerId) {
  const o = await db.get(`SELECT id, code, status, customer_name, phone, address, note, total, created_at, updated_at
                          FROM orders WHERE id = ? AND customer_id = ?`, id, customerId);
  if (!o) throw new HttpError(404, 'Không tìm thấy đơn hàng');
  o.items = (await itemsOf(db, o.id)).map(({ stock, ...i }) => i); // không lộ tồn kho cho khách
  return o;
}

export function createShopApp(env = {}) {
  const app = createRouter();
  const sessionSecret = env.SESSION_SECRET || env.SYNC_SECRET || '';
  const need = setupAuth(app, {
    cookie: 'ksid', roles: ['khach'], rememberDays: 365, home: () => '/',
    sessionSecret, scope: 'order_shop',
    wrongAppMessage: () => 'Đây là web đặt hàng cho khách. Nhân viên vui lòng đăng nhập ở web quản trị.',
  });

  app.get('/api/public/shop', (req, res) => res.json({ name: env.SHOP_NAME || 'CHI NHÁNH ORDER', phone: env.STORE_PHONE || '' }));

  app.get('/api/shop/me', need(), async (req, res) => res.json(await req.db.get(`SELECT ${meCols} FROM users WHERE id = ?`, req.user.id)));
  app.patch('/api/shop/me', need(), async (req, res) => {
    const { db } = req, b = req.body ?? {};
    const phone = str(b.phone, 'số điện thoại', { required: true, max: 20 });
    if (!/^[0-9+ .-]{8,20}$/.test(phone)) throw new HttpError(400, 'Số điện thoại không hợp lệ');
    await db.run('UPDATE users SET full_name = ?, phone = ?, address = ? WHERE id = ?',
      str(b.full_name, 'tên người nhận', { required: true, max: 100 }), phone, str(b.address, 'địa chỉ giao hàng', { required: true, max: 300 }), req.user.id);
    const updated = await db.get(`SELECT ${meCols} FROM users WHERE id = ?`, req.user.id);
    if (sessionSecret && req.sid && updated) {
      const sv = await signSession(sessionSecret, 'order_shop', req.sid, { id: updated.id, username: updated.username, full_name: updated.full_name, role: req.user.role }, 180);
      if (sv) res.setHeader('Set-Cookie', cookieStr('sc_ksid', sv, { secure: req.secure }));
    }
    res.json(updated);
  });

  // Khách thấy toàn bộ hàng đang bán, không thấy tồn kho. Đặt bao nhiêu cũng được: kho chốt số giao thực tế khi xác nhận.
  // Theo đúng thứ tự phân loại / sản phẩm mà kho đã sắp xếp. category trống = "Sản phẩm khác".
  app.get('/api/shop/products', need(), async (req, res) =>
    res.json(await req.db.all(`SELECT p.id, p.name, p.unit, p.price, p.market_price, c.name AS category FROM products p LEFT JOIN categories c ON c.id = p.category_id
                               WHERE p.active = 1 ORDER BY c.id IS NULL, c.sort_order, c.name, p.sort_order, p.name`)));

  app.post('/api/shop/orders', need(), rateLimit(20, 3600_000, 'Bạn đặt quá nhiều đơn, vui lòng thử lại sau'), async (req, res) => {
    const { db } = req, b = req.body ?? {};
    const me = await db.get('SELECT full_name, phone, address FROM users WHERE id = ?', req.user.id);
    if (!me.phone || !me.address) throw new HttpError(400, 'Vui lòng nhập thông tin giao hàng trước khi đặt');
    const id = await db.tx(async t => {
      const { lines, total } = await buildLines(t, b.items, 9999);
      return insertOrder(t, { channel: 'online', status: 'cho_xac_nhan', lines, total, customerId: req.user.id,
        customer: { name: me.full_name, phone: me.phone, address: me.address, note: str(b.note, 'ghi chú', { max: 500 }) } });
    });
    res.status(201).json(await mine(db, id, req.user.id));
  });

  app.get('/api/shop/orders', need(), async (req, res) =>
    res.json(await req.db.all('SELECT id, code, status, total, created_at FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 100', req.user.id)));
  app.get('/api/shop/orders/:id', need(), async (req, res) => res.json(await mine(req.db, int(req.params.id, 'id', 1), req.user.id)));

  // Trang cần đăng nhập. Trả địa chỉ cần chuyển tới, hoặc null = phục vụ file tĩnh.
  const gate = req => {
    const p = req.path.replace(/\.html$/, '');
    if (['/', '/index', '/don'].includes(p)) return req.user ? null : '/dang-nhap';
    if (p === '/dang-nhap') return req.user ? '/' : null;
    return null;
  };
  return { app, gate };
}
