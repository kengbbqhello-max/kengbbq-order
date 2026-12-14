// Tổng hợp chỉ-đọc cho Dashboard Tổng của KẺNG BBQ TỔNG (GET /internal/summary), bản Postgres của summary.js. Kho Tổng chỉ có một kho nên không lọc theo chi nhánh.
// Định dạng chung: kpis / charts / tables / alerts. Ngày tính theo giờ Việt Nam (UTC+7), cùng cách tính với /api/dashboard.
const r0 = n => Math.round(Number(n) || 0);
const vnDay = ms => new Date(ms + 7 * 3600e3).toISOString().slice(0, 10);
const VN = "'Asia/Ho_Chi_Minh'";

export async function khoSummary(db, days = 7) {
  const d = Math.min(Math.max(Number(days) || 7, 1), 3660), now = Date.now(), today = vnDay(now);
  const dates = Array.from({ length: d }, (_, i) => vnDay(now - (d - 1 - i) * 86400e3));
  const rangeStart = `${dates[0]}T00:00:00+07:00`, todayStart = `${today}T00:00:00+07:00`, tomorrowStart = `${vnDay(now + 86400e3)}T00:00:00+07:00`;
  const done = "o.status IN ('hoan_thanh','da_giao')", doneAt = "CASE o.channel WHEN 'online' THEN o.updated_at ELSE o.created_at END";
  const day = `to_char((${doneAt}) AT TIME ZONE ${VN}, 'YYYY-MM-DD')`;
  const inRange = `${done} AND ((o.channel <> 'online' AND o.created_at >= ?::timestamptz) OR (o.channel = 'online' AND o.updated_at >= ?::timestamptz))`;
  const isToday = `((o.channel <> 'online' AND o.created_at >= ?::timestamptz AND o.created_at < ?::timestamptz) OR (o.channel = 'online' AND o.updated_at >= ?::timestamptz AND o.updated_at < ?::timestamptz))`;
  // 6 truy vấn gộp song song (SARGABLE timestamptz + COUNT(*) OVER() lấy tổng thực).
  const [kpiRow, dailyRows, low, pendingOnline, top, scalars] = await Promise.all([
    db.get(`SELECT
      COUNT(DISTINCT o.id) FILTER (WHERE ${isToday}) AS t_orders,
      COALESCE(SUM(i.price * i.qty) FILTER (WHERE ${isToday}), 0) AS t_revenue,
      COUNT(DISTINCT o.id) AS r_orders,
      COALESCE(SUM(i.price * i.qty), 0) AS r_revenue,
      COALESCE(SUM((i.price - i.cost) * i.qty), 0) AS r_profit
      FROM orders o JOIN order_items i ON i.order_id = o.id WHERE ${inRange}`,
      todayStart, tomorrowStart, todayStart, tomorrowStart, todayStart, tomorrowStart, todayStart, tomorrowStart, rangeStart, rangeStart),
    db.all(`SELECT ${day} AS day, SUM(CASE WHEN o.channel = 'quay' THEN o.total ELSE 0 END) quay, SUM(CASE WHEN o.channel = 'online' THEN o.total ELSE 0 END) online FROM orders o WHERE ${inRange} GROUP BY 1`, rangeStart, rangeStart),
    db.all('SELECT name, stock, low_stock, unit, COUNT(*) OVER() AS total_cnt FROM products WHERE active = 1 AND stock <= low_stock ORDER BY stock, name LIMIT 15'),
    db.all("SELECT code, customer_name, total, status, created_at, COUNT(*) OVER() AS total_cnt, SUM((status = 'cho_xac_nhan')::int) OVER() AS wait_cnt FROM orders WHERE channel = 'online' AND status IN ('cho_xac_nhan','da_xac_nhan','dang_giao') ORDER BY created_at LIMIT 15"),
    db.all(`SELECT i.name, SUM(i.qty) qty, SUM(i.price * i.qty) revenue FROM orders o JOIN order_items i ON i.order_id = o.id WHERE ${inRange} GROUP BY i.product_id, i.name ORDER BY revenue DESC LIMIT 8`, rangeStart, rangeStart),
    db.get(`SELECT
      COALESCE((SELECT SUM(-m.delta * m.unit_cost) FROM stock_moves m WHERE m.reason = 'huy_hang' AND m.created_at >= ?::timestamptz), 0) AS wo,
      COALESCE((SELECT SUM(stock * cost) FROM products WHERE active = 1), 0) AS stock_v,
      COALESCE((SELECT SUM(GREATEST(total - paid, 0)) FROM orders WHERE status <> 'da_huy'), 0) AS recv_v,
      COALESCE((SELECT SUM(GREATEST(total - paid, 0)) FROM stock_ins), 0) AS pay_v`, rangeStart),
  ]);
  const t = { orders: kpiRow.t_orders, revenue: kpiRow.t_revenue };
  const range = { orders: kpiRow.r_orders, revenue: kpiRow.r_revenue, profit: kpiRow.r_profit };
  const daily = Object.fromEntries(dailyRows.map(r => [r.day, r])), writeOff = r0(scalars.wo), stockValue = scalars.stock_v, receivable = scalars.recv_v, payable = scalars.pay_v;
  const lowTotal = Number(low[0]?.total_cnt ?? 0), pendingTotal = Number(pendingOnline[0]?.total_cnt ?? 0);
  const waitConfirm = Number(pendingOnline[0]?.wait_cnt ?? 0), alerts = [];
  if (waitConfirm) alerts.push({ level: 'warn', text: `${waitConfirm} đơn online chờ xác nhận` });
  if (lowTotal) alerts.push({ level: 'warn', text: `${lowTotal} mặt hàng dưới mức tồn tối thiểu` });
  if (range.revenue > 0 && writeOff / range.revenue > 0.05) alerts.push({ level: 'bad', text: `Hàng hủy bằng ${Math.round(writeOff / range.revenue * 100)}% doanh thu trong ${d} ngày` });
  return {
    site: 'kho', alerts,
    kpis: [{ label: 'Doanh thu hôm nay', value: r0(t.revenue), fmt: 'vnd' }, { label: 'Đơn hôm nay', value: Number(t.orders) }, { label: `Doanh thu (${d} ngày)`, value: r0(range.revenue), fmt: 'vnd' }, { label: `Lợi nhuận gộp (${d} ngày)`, value: r0(range.profit), fmt: 'vnd' },
      { label: 'Đơn online chờ xử lý', value: pendingTotal }, { label: 'Hàng sắp hết', value: lowTotal }, { label: 'Giá trị tồn kho', value: r0(stockValue), fmt: 'vnd' }, { label: 'Khách còn nợ', value: r0(receivable), fmt: 'vnd' }, { label: 'Nợ nhà cung cấp', value: r0(payable), fmt: 'vnd' }, { label: `Giá trị hủy (${d} ngày)`, value: writeOff, fmt: 'vnd' }],
    charts: [
      { title: 'Doanh thu theo ngày', type: 'bar', labels: dates, series: [{ name: 'Tại quầy', data: dates.map(x => r0(daily[x]?.quay)) }, { name: 'Online', data: dates.map(x => r0(daily[x]?.online)) }] },
      { title: 'Top mặt hàng theo doanh thu', type: 'bar', labels: top.map(x => x.name), series: [{ name: 'Doanh thu', data: top.map(x => r0(x.revenue)) }] }],
    tables: [
      { title: 'Đơn online đang xử lý', cols: ['Mã đơn', 'Khách', 'Tổng', 'Trạng thái'], rows: pendingOnline.map(o => [o.code, o.customer_name, { v: o.total, fmt: 'vnd' }, { cho_xac_nhan: 'Chờ xác nhận', da_xac_nhan: 'Đã xác nhận', dang_giao: 'Đang giao' }[o.status]]) },
      { title: 'Hàng sắp hết', cols: ['Mặt hàng', 'Tồn', 'Tối thiểu'], rows: low.map(p => [p.name, `${p.stock} ${p.unit}`, p.low_stock]) },
      { title: 'Top mặt hàng', cols: ['Mặt hàng', 'Số lượng', 'Doanh thu'], rows: top.map(x => [x.name, x.qty, { v: r0(x.revenue), fmt: 'vnd' }]) }],
  };
}
