// Phiếu giao cho chi nhánh (KIỂM KHO CN đọc, bằng SYNC_SECRET) và báo lệch số lượng chi nhánh gửi về.
// Kho duyệt thì sửa đơn theo đúng đường "Sửa đơn" sẵn có: hàng thiếu về lại kho, đơn tính lại tiền, đã trả thì hoàn tiền, ghi nợ thì giảm nợ.
import { HttpError, int, dec, r3, str } from './util.js';
import { applyOrderEdit } from './edit-orders.js';

const SHIPPED = ['da_xac_nhan', 'dang_giao', 'da_giao', 'hoan_thanh'];
const parse = v => (typeof v === 'string' ? JSON.parse(v) : v);

export function registerDiffRoutes(app, need, { env, itemsOf, addPayment }) {
  const secretOk = req => {
    if (!env.SYNC_SECRET) throw new HttpError(503, 'Chưa cài khóa bí mật SYNC_SECRET cho Kho Tổng');
    const a = String(req.headers['x-sync-secret'] || ''), b = env.SYNC_SECRET; let diff = a.length ^ b.length; for (let i = 0; i < b.length; i++) diff |= (a.charCodeAt(i) || 0) ^ b.charCodeAt(i);
    if (diff) throw new HttpError(403, 'Khóa bí mật không đúng');
  };

  // Phiếu giao 7 ngày gần nhất của một chi nhánh (hoặc lọc theo ?code=), 3 truy vấn gộp thay vì 61 câu N+1.
  app.get('/internal/bills', async (req, res) => {
    secretOk(req);
    const { db } = req, branch = int(req.query.branch, 'chi nhánh', 1);
    const code = str(req.query.code, 'mã phiếu', { max: 60 });
    const orders = code
      ? await db.all(`SELECT o.id, o.code, o.status, o.updated_at FROM orders o JOIN users u ON u.id = o.customer_id
          WHERE u.kk_branch_id = ? AND o.code = ? AND o.status IN ('da_xac_nhan','dang_giao','da_giao','hoan_thanh') AND o.updated_at > now() - interval '7 days' ORDER BY o.id DESC LIMIT 1`, branch, code)
      : await db.all(`SELECT o.id, o.code, o.status, o.updated_at FROM orders o JOIN users u ON u.id = o.customer_id
          WHERE u.kk_branch_id = ? AND o.status IN ('da_xac_nhan','dang_giao','da_giao','hoan_thanh') AND o.updated_at > now() - interval '7 days' ORDER BY o.id DESC LIMIT 30`, branch);
    if (!orders.length) return res.json({ bills: [] });
    const oids = orders.map(o => o.id);
    const [allItems, allDiffs] = await Promise.all([
      db.all(`SELECT i.order_id, i.sku, i.name, p.unit, i.qty, i.price FROM order_items i JOIN products p ON p.id = i.product_id
        WHERE i.order_id = ANY(?::int[]) AND i.qty > 0 ORDER BY i.order_id, i.id`, oids),
      db.all(`SELECT DISTINCT ON (order_id) order_id, status, reason, items, note FROM order_diffs
        WHERE order_id = ANY(?::int[]) ORDER BY order_id, id DESC`, oids),
    ]);
    const itemMap = new Map();
    for (const i of allItems) (itemMap.get(i.order_id) || itemMap.set(i.order_id, []).get(i.order_id)).push({ code: i.sku, name: i.name, unit: i.unit || '', qty: i.qty, price: i.price });
    const diffMap = new Map();
    for (const d of allDiffs) diffMap.set(d.order_id, { status: d.status, reason: d.reason, items: parse(d.items), note: d.note });
    const bills = orders.map(o => ({
      code: o.code, status: o.status,
      date: new Date(new Date(o.updated_at).getTime() + 7 * 3600e3).toISOString().slice(0, 10),
      items: itemMap.get(o.id) || [],
      diff: diffMap.get(o.id) || null,
    }));
    res.json({ bills });
  });

  app.post('/internal/lech', async (req, res) => {
    secretOk(req);
    const { db } = req, b = req.body ?? {}, branch = int(b.branch_id, 'chi nhánh', 1), code = str(b.code, 'mã phiếu', { required: true, max: 60 });
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 300) throw new HttpError(400, 'Danh sách hàng lệch không hợp lệ');
    const out = await db.tx(async t => {
      const o = await t.get('SELECT o.id, o.status FROM orders o JOIN users u ON u.id = o.customer_id WHERE o.code = ? AND u.kk_branch_id = ? FOR UPDATE OF o', code, branch);
      if (!o) throw new HttpError(404, 'Không tìm thấy phiếu giao của chi nhánh này');
      if (!SHIPPED.includes(o.status)) throw new HttpError(409, 'Đơn đã hủy hoặc chưa xác nhận nên không báo lệch được');
      if (await t.get("SELECT 1 FROM order_diffs WHERE order_id = ? AND status = 'cho_duyet'", o.id)) return { ok: true, duplicate: true }; // chi nhánh gửi lại: không tạo thêm
      const items = await itemsOf(t, o.id), lines = [];
      for (const w of b.items) {
        const it = items.find(i => i.sku === w.code); if (!it) throw new HttpError(400, `Phiếu không có mã hàng ${String(w.code).slice(0, 40)}`);
        const actual = dec(w.actual, 'Số lượng thực nhận', 0, 1e6); if (r3(actual - it.qty) === 0) continue;
        lines.push({ product_id: it.product_id, code: it.sku, name: it.name, unit: it.unit || '', ordered: it.qty, actual, price: it.price });
      }
      if (!lines.length) throw new HttpError(400, 'Không có dòng nào lệch');
      await t.run('INSERT INTO order_diffs (order_id, branch_id, items, note, sent_by) VALUES (?,?,?::text::jsonb,?,?)', o.id, branch, JSON.stringify(lines), str(b.note, 'ghi chú', { max: 300 }) || '', str(b.by, 'người gửi', { max: 120 }) || '');
      return { ok: true };
    });
    res.json(out);
  });

  // Kho từ chối và chi nhánh chấp nhận số của phiếu giao: đóng báo lệch.
  app.post('/internal/lech-dong-y', async (req, res) => {
    secretOk(req);
    const { db } = req, branch = int(req.body?.branch_id, 'chi nhánh', 1), code = str(req.body?.code, 'mã phiếu', { required: true, max: 60 });
    const d = await db.get('SELECT d.id, d.status FROM order_diffs d JOIN orders o ON o.id = d.order_id JOIN users u ON u.id = o.customer_id WHERE o.code = ? AND u.kk_branch_id = ? ORDER BY d.id DESC LIMIT 1', code, branch);
    if (!d || !['tu_choi', 'cn_dong_y'].includes(d.status)) throw new HttpError(409, 'Phiếu này không có báo lệch bị từ chối');
    await db.run("UPDATE order_diffs SET status = 'cn_dong_y' WHERE id = ?", d.id);
    res.json({ ok: true });
  });

  app.get('/api/order-diffs', need('admin'), async (req, res) => {
    const rows = await req.db.all(`SELECT d.*, o.code, u.full_name AS cust FROM order_diffs d JOIN orders o ON o.id = d.order_id LEFT JOIN users u ON u.id = o.customer_id WHERE d.status = 'cho_duyet' ORDER BY d.id`);
    res.json(rows.map(r => ({ ...r, items: parse(r.items) })));
  });

  app.post('/api/order-diffs/:id/decide', need('admin'), async (req, res) => {
    const { db } = req, id = int(req.params.id, 'id', 1), approve = req.body?.approve === true, reason = str(req.body?.reason, 'lý do', { required: !approve, max: 300 }) || '';
    await db.tx(async t => {
      const d = await t.get('SELECT * FROM order_diffs WHERE id = ? FOR UPDATE', id);
      if (!d) throw new HttpError(404, 'Không tìm thấy báo lệch');
      if (d.status !== 'cho_duyet') throw new HttpError(409, 'Báo lệch này đã được xử lý');
      if (approve) {
        const lines = parse(d.items), cur = await itemsOf(t, d.order_id);
        // đơn bị sửa sau khi chi nhánh gửi báo lệch thì không áp số cũ lên đơn mới
        if (lines.some(l => r3((cur.find(i => i.product_id === l.product_id)?.qty ?? -1) - l.ordered) !== 0)) throw new HttpError(409, 'Đơn đã được sửa sau khi chi nhánh báo lệch. Hãy từ chối để chi nhánh đối chiếu lại.');
        await applyOrderEdit(t, d.order_id, { reason: ('Chi nhánh báo lệch' + (d.note ? ': ' + d.note : '')).slice(0, 300), want: new Map(lines.map(l => [l.product_id, { qty: l.actual }])), userId: req.user.id, addPayment });
      }
      await t.run('UPDATE order_diffs SET status = ?, reason = ?, decided_by = ?, decided_at = now() WHERE id = ?', approve ? 'da_duyet' : 'tu_choi', reason, req.user.id, id);
    });
    res.json({ ok: true });
  });
}
