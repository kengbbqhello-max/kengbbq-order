// v14: sửa đơn nhập / đơn xuất (đơn bán) sau khi đã lưu: số lượng, giá, đã thanh toán hay chưa.
// Mọi thay đổi đi qua cùng đường với lúc tạo đơn: tồn kho và lô chỉnh bằng moveStock (có lịch sử kho), tiền chênh ghi vào sổ tiền (payments),
// công nợ tự tính lại từ total - paid, và mỗi lần sửa ghi vào edit_log kèm lý do để truy vết.
import { HttpError, int, dec, r3, str } from './util.js';
import { moveStock } from './core.js';

const payStatus = v => { if (v === undefined || v === null || v === '') return undefined; if (v !== 'paid' && v !== 'unpaid') throw new HttpError(400, 'Trạng thái thanh toán không hợp lệ'); return v; };
const logEdit = (t, kind, ref, userId, reason, before, after) => t.run('INSERT INTO edit_log (kind, ref_id, ref_code, user_id, reason, before, after) VALUES (?,?,?,?,?,?::text::jsonb,?::text::jsonb)',
  kind, ref.id, ref.code ?? '', userId, reason, JSON.stringify(before), JSON.stringify(after));
const mapOf = (list, mk) => { if (list === undefined) return new Map(); if (!Array.isArray(list)) throw new HttpError(400, 'Danh sách dòng không hợp lệ'); return new Map(list.map(i => [int(i.product_id, 'Sản phẩm', 1), mk(i)])); };

// Sửa số lượng/giá một đơn bán đã trừ kho, trong giao dịch t. want: Map product_id → { qty?, price? }.
export async function applyOrderEdit(t, id, { reason, pay, want, userId, addPayment }) {
    const o = await t.get('SELECT * FROM orders WHERE id = ? FOR UPDATE', id);
    if (!o) throw new HttpError(404, 'Không tìm thấy đơn hàng');
    if (!['da_xac_nhan', 'dang_giao', 'da_giao', 'hoan_thanh'].includes(o.status)) throw new HttpError(409, 'Đơn chờ xử lý thì chỉnh số lượng ở bước Xác nhận; đơn đã hủy không sửa được.');
    const items = await t.all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', id);
    for (const k of want.keys()) if (!items.some(i => i.product_id === k)) throw new HttpError(400, 'Có sản phẩm không thuộc đơn này');
    const snap = list => list.map(i => ({ product_id: i.product_id, name: i.name, qty: i.qty, price: i.price }));
    const before = { items: snap(items), total: o.total, paid: o.paid };
    for (const it of items) {
      const w = want.get(it.product_id); if (!w) continue;
      const nq = w.qty ?? it.qty, np = w.price ?? it.price, delta = r3(it.qty - nq); // bán ít đi thì hàng về kho (delta dương)
      if (delta) await moveStock(t, it.product_id, delta, 'sua_don_xuat', { orderId: id, userId: userId, note: reason });
      if (delta || np !== it.price) await t.run('UPDATE order_items SET ordered_qty = COALESCE(ordered_qty, qty), qty = ?, price = ? WHERE id = ?', nq, np, it.id);
      it.qty = nq; it.price = np;
    }
    if (!items.some(i => i.qty > 0)) throw new HttpError(400, 'Đơn phải còn ít nhất 1 sản phẩm. Nếu không giao nữa hãy hủy đơn.');
    const total = items.reduce((s, i) => s + Math.round(i.price * i.qty), 0), had = Math.min(Math.max(o.paid, 0), o.total); // đơn quầy: paid có thể lớn hơn total (tiền khách đưa), chỉ tính phần thực thu
    if (pay === 'unpaid' && !o.customer_id) throw new HttpError(400, 'Ghi nợ cần đơn có khách hàng (chọn khách khi bán)');
    const target = pay === 'paid' ? total : pay === 'unpaid' ? 0 : (o.total > 0 && had >= o.total ? total : Math.min(had, total));
    const diff = target - had, src = o.channel === 'quay' ? 'ban_quay' : 'cong_no';
    if (diff > 0) await addPayment(t, 'thu', { customerId: o.customer_id, orderId: id, amount: diff, note: `Điều chỉnh khi sửa đơn: ${reason}`, userId: userId, source: src });
    if (diff < 0) await addPayment(t, 'chi', { customerId: o.customer_id, orderId: id, amount: -diff, note: `Hoàn lại khi sửa đơn: ${reason}`, userId: userId, source: 'hoan_tien' });
    await t.run('UPDATE orders SET total = ?, paid = ?, updated_by = ?, updated_at = now() WHERE id = ?', total, target, userId, id);
    const after = { items: snap(items), total, paid: target };
    if (JSON.stringify(before) === JSON.stringify({ ...after, paid: o.paid }) && target === o.paid) throw new HttpError(400, 'Không có gì thay đổi để lưu');
    await logEdit(t, 'don_xuat', o, userId, reason, before, after);
}

export function registerEditRoutes(app, need, { getStockIn, getOrder, addPayment }) {
  // ---------- sửa đơn nhập (admin, kho) ----------
  app.patch('/api/stock-ins/:id/edit', need('admin', 'kho'), async (req, res) => {
    const { db } = req, id = int(req.params.id, 'id', 1), b = req.body ?? {};
    const reason = str(b.reason, 'lý do sửa', { required: true, max: 300 }), pay = payStatus(b.pay_status);
    const ship = b.ship_fee === undefined ? undefined : int(b.ship_fee, 'Phí ship', 0, 1e12);
    const want = mapOf(b.items, i => ({ qty: i.qty === undefined ? undefined : dec(i.qty, 'Số lượng nhập', 0.1, 1e6), cost: i.cost === undefined ? undefined : int(i.cost, 'Giá nhập', 0, 1e12) }));
    await db.tx(async t => {
      const si = await t.get('SELECT * FROM stock_ins WHERE id = ? FOR UPDATE', id);
      if (!si) throw new HttpError(404, 'Không tìm thấy đơn nhập');
      const items = await t.all('SELECT i.*, p.name FROM stock_in_items i JOIN products p ON p.id = i.product_id WHERE i.stock_in_id = ? ORDER BY i.id', id);
      for (const k of want.keys()) if (!items.some(i => i.product_id === k)) throw new HttpError(400, 'Có sản phẩm không thuộc đơn nhập này');
      const snap = list => list.map(i => ({ product_id: i.product_id, name: i.name, qty: i.qty, cost: i.cost }));
      const before = { items: snap(items), ship_fee: si.ship_fee, total: si.total, paid: si.paid };
      for (const it of items) {
        const w = want.get(it.product_id); if (!w) continue;
        const nq = w.qty ?? it.qty, nc = w.cost ?? it.cost, delta = r3(nq - it.qty);
        if (delta) {
          const lot = it.lot_id ? await t.get('SELECT * FROM product_lots WHERE id = ? FOR UPDATE', it.lot_id) : null;
          if (lot && delta < 0 && lot.qty_left < -delta) throw new HttpError(409, `Không giảm được ${it.name}: lô ${lot.lot_sku} chỉ còn ${lot.qty_left} (phần còn lại đã bán). Hãy dùng "Trả hàng NCC" hoặc kiểm kho.`);
          if (lot && delta > 0) await t.run('UPDATE product_lots SET qty_left = round(qty_left + ?, 3), qty_received = round(qty_received + ?, 3) WHERE id = ?', delta, delta, lot.id);
          if (lot && delta < 0) await t.run('UPDATE product_lots SET qty_received = round(qty_received + ?, 3) WHERE id = ?', delta, lot.id); // qty_left do moveStock trừ
          await moveStock(t, it.product_id, delta, 'sua_don_nhap', { stockInId: id, lotId: it.lot_id, userId: req.user.id, note: reason });
        }
        if (delta || nc !== it.cost) await t.run('UPDATE stock_in_items SET qty = ?, cost = ? WHERE id = ?', nq, nc, it.id);
        it.qty = nq; it.cost = nc;
      }
      const goods = items.reduce((s, i) => s + Math.round(i.qty * i.cost), 0), shipFee = ship ?? si.ship_fee, total = goods + shipFee;
      if (pay === 'unpaid' && !si.supplier_id) throw new HttpError(400, 'Đơn nhập chưa thanh toán cần có nhà cung cấp để theo dõi công nợ');
      const target = pay === 'paid' ? total : pay === 'unpaid' ? 0 : (si.total > 0 && si.paid >= si.total ? total : Math.min(si.paid, total)); // không đổi trạng thái: đã trả đủ thì vẫn đủ
      const diff = target - si.paid;
      if (diff > 0) await addPayment(t, 'chi', { supplierId: si.supplier_id, stockInId: id, amount: diff, note: `Điều chỉnh khi sửa đơn nhập: ${reason}`, userId: req.user.id, source: 'nhap_hang' });
      if (diff < 0) await addPayment(t, 'thu', { supplierId: si.supplier_id, stockInId: id, amount: -diff, note: `Hoàn lại khi sửa đơn nhập: ${reason}`, userId: req.user.id, source: 'hoan_tien' });
      await t.run('UPDATE stock_ins SET goods_total = ?, ship_fee = ?, total = ?, paid = ? WHERE id = ?', goods, shipFee, total, target, id);
      const after = { items: snap(items), ship_fee: shipFee, total, paid: target };
      if (JSON.stringify(before) === JSON.stringify(after)) throw new HttpError(400, 'Không có gì thay đổi để lưu');
      await logEdit(t, 'don_nhap', si, req.user.id, reason, before, after);
    });
    res.json(await getStockIn(db, id));
  });

  // ---------- sửa đơn xuất đã trừ kho: đã xác nhận / đang giao / đã giao / hoàn thành (chỉ admin) ----------
  app.patch('/api/orders/:id/edit', need('admin'), async (req, res) => {
    const { db } = req, id = int(req.params.id, 'id', 1), b = req.body ?? {};
    const reason = str(b.reason, 'lý do sửa', { required: true, max: 300 }), pay = payStatus(b.pay_status);
    const want = mapOf(b.items, i => ({ qty: i.qty === undefined ? undefined : dec(i.qty, 'Số lượng', 0, 1e6), price: i.price === undefined ? undefined : int(i.price, 'Đơn giá', 0, 1e12) }));
    await db.tx(t => applyOrderEdit(t, id, { reason, pay, want, userId: req.user.id, addPayment }));
    res.json(await getOrder(db, id));
  });
}
