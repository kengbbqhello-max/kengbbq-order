// Tổng hợp chỉ-đọc cho Dashboard Tổng của KẺNG BBQ TỔNG (GET /internal/summary). Kho Tổng chỉ có một kho, nên không lọc theo chi nhánh.
// Định dạng chung: kpis / charts / tables / alerts. Ngày tính theo giờ Việt Nam (UTC+7), cùng cách tính với /api/dashboard.
const r0 = n => Math.round(n || 0);

export function khoSummary(db, days = 7) {
  const all = (sql, ...a) => db.prepare(sql).all(...a), get = (sql, ...a) => db.prepare(sql).get(...a);
  const d = Number(days) || 7, doneAt = "CASE o.channel WHEN 'online' THEN o.updated_at ELSE o.created_at END", done = "o.status IN ('hoan_thanh','da_giao')";
  const day = `date(${doneAt}, '+7 hours')`, inRange = `${done} AND ${day} > date('now', '+7 hours', '-${d} days')`, todayCond = `${done} AND ${day} = date('now', '+7 hours')`; // d là số nguyên đã ép kiểu
  const kpi = cond => get(`SELECT COUNT(DISTINCT o.id) orders, COALESCE(SUM(i.price * i.qty), 0) revenue, COALESCE(SUM((i.price - i.cost) * i.qty), 0) profit FROM orders o JOIN order_items i ON i.order_id = o.id WHERE ${cond}`);
  const today = kpi(todayCond), range = kpi(inRange);
  const vnToday = Date.now() + 7 * 3600e3, today10 = Array.from({ length: Math.min(d, 90) }, (_, i) => new Date(vnToday - (Math.min(d, 90) - 1 - i) * 86400e3).toISOString().slice(0, 10));
  const daily = Object.fromEntries(all(`SELECT ${day} AS day, SUM(CASE WHEN o.channel = 'quay' THEN o.total ELSE 0 END) quay, SUM(CASE WHEN o.channel = 'online' THEN o.total ELSE 0 END) online FROM orders o WHERE ${inRange} GROUP BY day`).map(r => [r.day, r]));
  const dates = today10, moveVal = reason => get(`SELECT COALESCE(SUM(-m.delta * m.unit_cost), 0) v FROM stock_moves m WHERE m.reason = ? AND date(m.created_at, '+7 hours') > date('now', '+7 hours', '-${d} days')`, reason).v;
  const low = all('SELECT name, stock, low_stock, unit FROM products WHERE active = 1 AND stock <= low_stock ORDER BY stock, name LIMIT 15');
  const pendingOnline = all("SELECT code, customer_name, total, status, created_at FROM orders WHERE channel = 'online' AND status IN ('cho_xac_nhan','da_xac_nhan','dang_giao') ORDER BY created_at LIMIT 15");
  const top = all(`SELECT i.name, SUM(i.qty) qty, SUM(i.price * i.qty) revenue FROM orders o JOIN order_items i ON i.order_id = o.id WHERE ${inRange} GROUP BY i.product_id ORDER BY revenue DESC LIMIT 8`);
  const stockValue = get('SELECT COALESCE(SUM(stock * cost), 0) v FROM products WHERE active = 1').v, receivable = get("SELECT COALESCE(SUM(MAX(total - paid, 0)), 0) v FROM orders WHERE status <> 'da_huy'").v, payable = get('SELECT COALESCE(SUM(MAX(total - paid, 0)), 0) v FROM stock_ins').v;
  const waitConfirm = pendingOnline.filter(o => o.status === 'cho_xac_nhan').length, alerts = [], writeOff = r0(moveVal('huy_hang'));
  if (waitConfirm) alerts.push({ level: 'warn', text: `${waitConfirm} đơn online chờ xác nhận` });
  if (low.length) alerts.push({ level: 'warn', text: `${low.length} mặt hàng dưới mức tồn tối thiểu` });
  if (range.revenue > 0 && writeOff / range.revenue > 0.05) alerts.push({ level: 'bad', text: `Hàng hủy bằng ${Math.round(writeOff / range.revenue * 100)}% doanh thu trong ${d} ngày` });
  return {
    site: 'kho', alerts,
    kpis: [{ label: 'Doanh thu hôm nay', value: r0(today.revenue), fmt: 'vnd' }, { label: 'Đơn hôm nay', value: today.orders }, { label: `Doanh thu (${d} ngày)`, value: r0(range.revenue), fmt: 'vnd' }, { label: `Lợi nhuận gộp (${d} ngày)`, value: r0(range.profit), fmt: 'vnd' },
      { label: 'Đơn online chờ xử lý', value: pendingOnline.length }, { label: 'Hàng sắp hết', value: low.length }, { label: 'Giá trị tồn kho', value: r0(stockValue), fmt: 'vnd' }, { label: 'Khách còn nợ', value: r0(receivable), fmt: 'vnd' }, { label: 'Nợ nhà cung cấp', value: r0(payable), fmt: 'vnd' }, { label: `Giá trị hủy (${d} ngày)`, value: writeOff, fmt: 'vnd' }],
    charts: [
      { title: 'Doanh thu theo ngày', type: 'bar', labels: dates, series: [{ name: 'Tại quầy', data: dates.map(x => r0(daily[x]?.quay)) }, { name: 'Online', data: dates.map(x => r0(daily[x]?.online)) }] },
      { title: 'Top mặt hàng theo doanh thu', type: 'bar', labels: top.map(t => t.name), series: [{ name: 'Doanh thu', data: top.map(t => r0(t.revenue)) }] }],
    tables: [
      { title: 'Đơn online đang xử lý', cols: ['Mã đơn', 'Khách', 'Tổng', 'Trạng thái'], rows: pendingOnline.map(o => [o.code, o.customer_name, { v: o.total, fmt: 'vnd' }, { cho_xac_nhan: 'Chờ xác nhận', da_xac_nhan: 'Đã xác nhận', dang_giao: 'Đang giao' }[o.status]]) },
      { title: 'Hàng sắp hết', cols: ['Mặt hàng', 'Tồn', 'Tối thiểu'], rows: low.map(p => [p.name, `${p.stock} ${p.unit}`, p.low_stock]) },
      { title: 'Top mặt hàng', cols: ['Mặt hàng', 'Số lượng', 'Doanh thu'], rows: top.map(t => [t.name, t.qty, { v: r0(t.revenue), fmt: 'vnd' }]) }],
  };
}
