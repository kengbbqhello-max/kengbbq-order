// Xóa dữ liệu (chỉ admin): xóa từng cái / hàng loạt, dọn dữ liệu thử, sao lưu toàn bộ, nhật ký xóa.
// Mỗi mục xóa trong 1 transaction riêng: mục nào vi phạm quy tắc thì bị CHẶN kèm lý do, các mục khác vẫn xóa bình thường.
import { HttpError, int, str } from './util.js';
import { moveStock } from './core.js';

const DEBT_ORDER = "status NOT IN ('cho_xac_nhan','da_huy')";
const vnd = n => Number(n).toLocaleString('vi-VN') + ' ₫';
const json = o => JSON.stringify(o);

async function audit(t, user, action, entity, entityId, label, snapshot) {
  await t.run('INSERT INTO audit_log (user_id, action, entity, entity_id, label, snapshot) VALUES (?,?,?,?,?,?::jsonb)',
    user.id, action, entity, entityId, label, json(snapshot ?? null));
}
const row = (t, table, id) => t.get(`SELECT to_jsonb(x) AS j FROM ${table} x WHERE id = ?`, id).then(r => r?.j);
const noHash = u => { if (u) delete u.password_hash; return u; };

// ---------- quy tắc xóa từng loại: trả về tên đã xóa, hoặc ném HttpError(409, lý do) ----------
async function delProduct(t, id, user) {
  const p = await t.get('SELECT * FROM products WHERE id = ? FOR UPDATE', id);
  if (!p) throw new HttpError(404, 'Không còn sản phẩm này');
  const n = (await t.get(`SELECT (SELECT COUNT(*) FROM order_items WHERE product_id = ?) + (SELECT COUNT(*) FROM stock_in_items WHERE product_id = ?)
                           + (SELECT COUNT(*) FROM stock_moves WHERE product_id = ?) AS n`, id, id, id)).n;
  if (n > 0) throw new HttpError(409, 'Đã có lịch sử nhập / bán / kho. Hãy dùng Sửa → Ngừng bán để ẩn thay vì xóa');
  await audit(t, user, 'xoa', 'products', id, `${p.sku} — ${p.name}`, { product: p, lots: await t.all('SELECT * FROM product_lots WHERE product_id = ?', id) });
  await t.run('DELETE FROM products WHERE id = ?', id); // lô của sản phẩm xóa theo
  return p.name;
}

async function delCustomer(t, id, user) {
  const u = await t.get("SELECT * FROM users WHERE id = ? AND role = 'khach' FOR UPDATE", id);
  if (!u) throw new HttpError(404, 'Không còn khách hàng này');
  const debt = (await t.get(`SELECT COALESCE(SUM(GREATEST(total - paid, 0)), 0) AS d FROM orders WHERE customer_id = ? AND ${DEBT_ORDER}`, id)).d;
  if (debt > 0) throw new HttpError(409, `Còn công nợ ${vnd(debt)}. Thu hết nợ trước khi xóa`);
  await audit(t, user, 'xoa', 'customers', id, u.full_name, noHash(u)); // đơn cũ vẫn giữ tên khách, chỉ mất liên kết
  await t.run('DELETE FROM users WHERE id = ?', id);
  return u.full_name;
}

async function delSupplier(t, id, user) {
  const s = await t.get('SELECT * FROM suppliers WHERE id = ? FOR UPDATE', id);
  if (!s) throw new HttpError(404, 'Không còn nhà cung cấp này');
  const debt = (await t.get('SELECT COALESCE(SUM(GREATEST(total - paid, 0)), 0) AS d FROM stock_ins WHERE supplier_id = ?', id)).d;
  if (debt > 0) throw new HttpError(409, `Còn nợ nhà cung cấp ${vnd(debt)}. Thanh toán hết nợ trước khi xóa`);
  await audit(t, user, 'xoa', 'suppliers', id, s.name, s);
  await t.run('DELETE FROM suppliers WHERE id = ?', id);
  return s.name;
}

async function delCategory(t, id, user) {
  const c = await t.get('SELECT * FROM categories WHERE id = ? FOR UPDATE', id);
  if (!c) throw new HttpError(404, 'Không còn phân loại này');
  await audit(t, user, 'xoa', 'categories', id, c.name, c); // sản phẩm thuộc phân loại về "Chưa phân loại"
  await t.run('DELETE FROM categories WHERE id = ?', id);
  return c.name;
}

// Đơn đã trừ kho thì hoàn lại tồn kho trước khi xóa (giống hủy đơn); thanh toán và phiếu trả hàng của đơn xóa theo.
async function delOrder(t, id, user) {
  const o = await t.get('SELECT * FROM orders WHERE id = ? FOR UPDATE', id);
  if (!o) throw new HttpError(404, 'Không còn đơn này');
  const snap = { order: o, items: await t.all('SELECT * FROM order_items WHERE order_id = ?', id),
    payments: await t.all('SELECT * FROM payments WHERE order_id = ?', id), returns: await t.all('SELECT * FROM returns WHERE order_id = ?', id) };
  if (o.stock_taken) {
    for (const r of await t.all('SELECT product_id, SUM(qty) AS qty FROM order_items WHERE order_id = ? GROUP BY product_id HAVING SUM(qty) > 0 ORDER BY product_id', id))
      await moveStock(t, r.product_id, r.qty, 'huy_don', { orderId: id, userId: user.id, note: `Xóa đơn ${o.code}` });
    snap.stock_restored = true;
  }
  await audit(t, user, 'xoa', 'orders', id, o.code, snap);
  await t.run('DELETE FROM payments WHERE order_id = ?', id);
  await t.run('DELETE FROM returns WHERE order_id = ?', id);
  await t.run('DELETE FROM orders WHERE id = ?', id);
  return o.code;
}

// Đơn nhập: trừ lại tồn kho (ưu tiên đúng lô đã nhập). Hàng đã bán hết thì không trừ được → chặn.
async function delStockIn(t, id, user) {
  const s = await t.get('SELECT * FROM stock_ins WHERE id = ? FOR UPDATE', id);
  if (!s) throw new HttpError(404, 'Không còn đơn nhập này');
  const items = await t.all('SELECT * FROM stock_in_items WHERE stock_in_id = ? ORDER BY product_id', id);
  const snap = { stock_in: s, items, payments: await t.all('SELECT * FROM payments WHERE stock_in_id = ?', id), returns: await t.all('SELECT * FROM returns WHERE stock_in_id = ?', id) };
  for (const i of items.filter(i => i.qty > 0)) {
    try { await moveStock(t, i.product_id, -i.qty, 'dieu_chinh', { stockInId: id, lotId: i.lot_id, userId: user.id, note: `Xóa đơn nhập ${s.code}` }); }
    catch (e) { throw e instanceof HttpError ? new HttpError(409, 'Không hoàn lại được tồn kho vì hàng đã bán / xuất. ' + e.message) : e; }
  }
  await audit(t, user, 'xoa', 'stock_ins', id, s.code || '#' + id, snap);
  await t.run('DELETE FROM payments WHERE stock_in_id = ?', id);
  await t.run('DELETE FROM returns WHERE stock_in_id = ?', id);
  await t.run('DELETE FROM stock_ins WHERE id = ?', id); // dòng nhập xóa theo
  for (const i of items.filter(i => i.lot_id)) { // dọn lô nhập không còn đơn nào
    await t.run('UPDATE product_lots SET qty_received = GREATEST(qty_received - ?, 0) WHERE id = ?', i.qty, i.lot_id); // qty_left đã giảm khi trừ kho
    await t.run('DELETE FROM product_lots WHERE id = ? AND qty_received <= 0 AND qty_left <= 0', i.lot_id);
  }
  return s.code || '#' + id;
}

async function delUser(t, id, user) {
  const u = await t.get('SELECT * FROM users WHERE id = ? FOR UPDATE', id);
  if (!u) throw new HttpError(404, 'Không còn tài khoản này');
  if (id === user.id) throw new HttpError(409, 'Không thể xóa chính tài khoản đang đăng nhập');
  if (u.role === 'khach') return delCustomer(t, id, user);
  if (u.role === 'admin' && !(await t.get("SELECT 1 AS x FROM users WHERE role = 'admin' AND active = 1 AND id <> ?", id)))
    throw new HttpError(409, 'Không thể xóa admin cuối cùng');
  const n = (await t.get('SELECT COUNT(*) AS n FROM stock_ins WHERE user_id = ?', id)).n;
  if (n > 0) throw new HttpError(409, `Đã lập ${n} đơn nhập. Hãy Khóa tài khoản thay vì xóa`);
  await audit(t, user, 'xoa', 'users', id, `${u.username} (${u.full_name})`, noHash(u));
  await t.run('DELETE FROM users WHERE id = ?', id);
  return u.username;
}

// Phiếu thu chi và danh mục thu chi: xóa tự do (có ghi nhật ký)
async function delCashEntry(t, id, user) {
  const e = await t.get('SELECT * FROM cash_entries WHERE id = ? FOR UPDATE', id);
  if (!e) throw new HttpError(404, 'Không còn phiếu này');
  await audit(t, user, 'xoa', 'cash_entries', id, `${e.code} — ${e.category_name} ${vnd(e.amount)}`, e);
  await t.run('DELETE FROM cash_entries WHERE id = ?', id);
  return e.code;
}
async function delCashCategory(t, id, user) {
  const c = await t.get('SELECT * FROM cash_categories WHERE id = ? FOR UPDATE', id);
  if (!c) throw new HttpError(404, 'Không còn danh mục này');
  await audit(t, user, 'xoa', 'cash_categories', id, `${c.kind === 'thu' ? 'Thu' : 'Chi'}: ${c.name}`, c); // phiếu cũ giữ tên danh mục
  await t.run('DELETE FROM cash_categories WHERE id = ?', id);
  return c.name;
}

const KINDS = {
  products: { fn: delProduct, name: 'SELECT name FROM products WHERE id = ?' },
  customers: { fn: delCustomer, name: "SELECT full_name AS name FROM users WHERE id = ? AND role = 'khach'" },
  suppliers: { fn: delSupplier, name: 'SELECT name FROM suppliers WHERE id = ?' },
  categories: { fn: delCategory, name: 'SELECT name FROM categories WHERE id = ?' },
  orders: { fn: delOrder, name: 'SELECT code AS name FROM orders WHERE id = ?' },
  'stock-ins': { fn: delStockIn, name: "SELECT COALESCE(code, '#' || id) AS name FROM stock_ins WHERE id = ?" },
  users: { fn: delUser, name: 'SELECT username AS name FROM users WHERE id = ?' },
  'cash-entries': { fn: delCashEntry, name: 'SELECT code AS name FROM cash_entries WHERE id = ?' },
  'cash-categories': { fn: delCashCategory, name: 'SELECT name FROM cash_categories WHERE id = ?' },
};

const EXPORT_TABLES = ['users', 'categories', 'products', 'suppliers', 'product_lots', 'stock_ins', 'stock_in_items', 'orders', 'order_items', 'stock_moves', 'returns', 'payments', 'cash_categories', 'cash_entries', 'app_settings', 'audit_log'];

export function registerDeleteRoutes(app, need) {
  const admin = need('admin');

  // POST /api/<loại>/delete  { ids: [...] }  → { deleted: [{id,name}], blocked: [{id,name,reason}] }
  for (const [kind, k] of Object.entries(KINDS)) {
    app.post(`/api/${kind}/delete`, admin, async (req, res) => {
      const ids = req.body?.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 500) throw new HttpError(400, 'Chọn từ 1 đến 500 mục để xóa');
      const deleted = [], blocked = [];
      for (const raw of [...new Set(ids)]) {
        const id = int(raw, 'id', 1);
        const name = (await req.db.get(k.name, id))?.name ?? '#' + id;
        try { await req.db.tx(t => k.fn(t, id, req.user)); deleted.push({ id, name }); }
        catch (e) { if (e instanceof HttpError) blocked.push({ id, name, reason: e.message }); else throw e; }
      }
      res.json({ deleted, blocked });
    });
  }

  // Dọn dữ liệu thử: gõ XOA để xác nhận. Chạy trọn trong 1 transaction, theo thứ tự đúng.
  app.post('/api/admin/cleanup', admin, async (req, res) => {
    const b = req.body ?? {};
    if (b.confirm !== 'XOA') throw new HttpError(400, 'Gõ đúng chữ XOA (viết hoa) để xác nhận');
    const scopes = new Set(Array.isArray(b.scopes) ? b.scopes : []);
    const valid = ['giao_dich', 'san_pham', 'khach', 'ncc'];
    if (!scopes.size || [...scopes].some(s => !valid.includes(s))) throw new HttpError(400, 'Chọn nhóm dữ liệu cần dọn');
    const counts = {};
    await req.db.tx(async t => {
      const del = async (key, sql) => { counts[key] = (await t.run(sql)).changes; };
      if (scopes.has('giao_dich')) {
        await del('thanh_toan', 'DELETE FROM payments');
        await del('phieu_thu_chi', 'DELETE FROM cash_entries');
        await del('tra_hang', 'DELETE FROM returns');
        await del('lich_su_kho', 'DELETE FROM stock_moves');
        await del('don_hang', 'DELETE FROM orders');
        await del('don_nhap', 'DELETE FROM stock_ins');
        await del('lo_hang', 'DELETE FROM product_lots');
        await t.run('UPDATE products SET stock = 0, updated_at = now()');
      }
      if (scopes.has('san_pham')) {
        const hist = (await t.get(`SELECT (SELECT COUNT(*) FROM order_items) + (SELECT COUNT(*) FROM stock_in_items) + (SELECT COUNT(*) FROM stock_moves) AS n`)).n;
        if (hist > 0) throw new HttpError(409, 'Còn đơn hàng / đơn nhập / lịch sử kho nên chưa xóa được sản phẩm. Hãy chọn thêm nhóm "Giao dịch".');
        await del('san_pham', 'DELETE FROM products');
        await del('phan_loai', 'DELETE FROM categories');
      }
      if (scopes.has('khach')) await del('khach_hang', "DELETE FROM users WHERE role = 'khach'");
      if (scopes.has('ncc')) await del('nha_cung_cap', 'DELETE FROM suppliers');
      await audit(t, req.user, 'don_du_lieu', 'cleanup', null, [...scopes].join(', '), counts);
    });
    res.json({ ok: true, counts });
  });

  // Tải bản sao lưu toàn bộ dữ liệu (JSON), không gồm mật khẩu và phiên đăng nhập. Supabase Free không tự sao lưu.
  app.get('/api/admin/export', admin, async (req, res) => {
    const out = { xuat_luc: new Date().toISOString(), tables: {} };
    for (const t of EXPORT_TABLES) out.tables[t] = await req.db.all(`SELECT * FROM ${t} ORDER BY id`);
    for (const u of out.tables.users) delete u.password_hash;
    res.set('content-disposition', `attachment; filename="sao-luu-keng-bbq-${new Date().toISOString().slice(0, 10)}.json"`).json(out);
  });

  app.get('/api/audit-log', admin, async (req, res) => {
    res.json(await req.db.all(`SELECT a.id, a.action, a.entity, a.entity_id, a.label, a.created_at, u.full_name AS user_name,
                                      (a.snapshot IS NOT NULL) AS has_snapshot
                               FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 200`));
  });
  app.get('/api/audit-log/:id', admin, async (req, res) => {
    const r = await req.db.get('SELECT * FROM audit_log WHERE id = ?', int(req.params.id, 'id', 1));
    if (!r) throw new HttpError(404, 'Không tìm thấy');
    res.json(r);
  });
}
