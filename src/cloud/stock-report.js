// Báo cáo tổng tồn kho: mỗi sản phẩm có Tồn đầu, Nhập, Xuất, Tồn cuối (số lượng) và giá trị tồn đầu / cuối trong khoảng ngày.
// Dựng lại từ sổ biến động kho (stock_moves): mọi thay đổi tồn kho đều có 1 dòng ở đó nên tính ngược được tồn tại bất kỳ thời điểm nào.
//   Tồn cuối = tồn hiện tại − tổng biến động SAU ngày cuối;   Tồn đầu = Tồn cuối − Nhập + Xuất.
//   Nhập = tổng các lần tăng kho trong kỳ; Xuất = tổng các lần giảm kho trong kỳ (kèm chi tiết theo loại).
// Đơn giá tồn = giá nhập bình quân gia quyền của TẤT CẢ lần nhập kho từ đầu đến thời điểm chốt (đầu kỳ / cuối kỳ);
// sản phẩm chưa có lần nhập nào thì dùng giá vốn hiện tại của sản phẩm.
import { HttpError, int } from './util.js';

const VN = 'Asia/Ho_Chi_Minh';
const DAY_RE = /^\d{4}-\d\d-\d\d$/;
export const todayVN = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

export function stockRange(q) {
  const f = q.from || '1970-01-01', t = q.to || todayVN();
  for (const [v, n] of [[f, 'Từ ngày'], [t, 'Đến ngày']]) if (!DAY_RE.test(v) || Number.isNaN(Date.parse(v))) throw new HttpError(400, `${n} không hợp lệ (dạng YYYY-MM-DD)`);
  if (f > t) throw new HttpError(400, 'Từ ngày phải trước đến ngày');
  return { from: f, to: t, open: !q.from };
}

// Trả về { text, args } của truy vấn báo cáo (chưa có ORDER BY).
// Ngày đã được stockRange() kiểm tra đúng dạng YYYY-MM-DD nên nhúng thẳng vào câu SQL là an toàn.
export function stockReportQuery({ from, to }) {
  if (!DAY_RE.test(from) || !DAY_RE.test(to)) throw new HttpError(400, 'Ngày không hợp lệ');
  const FROM = `('${from}'::date::timestamp AT TIME ZONE '${VN}')`, END = `(('${to}'::date + 1)::timestamp AT TIME ZONE '${VN}')`; // đầu ngày "từ" và đầu ngày SAU "đến"
  const inP = `m.created_at >= ${FROM} AND m.created_at < ${END}`;
  const text = `WITH pur AS ( -- các lần nhập kho kèm đơn giá nhập thật của dòng đơn nhập
      SELECT m.product_id, m.created_at, m.delta AS q, COALESCE((SELECT SUM(i.cost * i.qty)::numeric / NULLIF(SUM(i.qty), 0) FROM stock_in_items i WHERE i.stock_in_id = m.stock_in_id AND i.product_id = m.product_id), m.unit_cost) AS c
      FROM stock_moves m WHERE m.reason = 'nhap_kho' AND m.delta > 0),
    avgc AS (SELECT product_id,
      SUM(q * c) FILTER (WHERE created_at < ${FROM}) / NULLIF(SUM(q) FILTER (WHERE created_at < ${FROM}), 0) AS a_dau,
      SUM(q * c) FILTER (WHERE created_at < ${END}) / NULLIF(SUM(q) FILTER (WHERE created_at < ${END}), 0) AS a_cuoi FROM pur GROUP BY product_id),
    mv AS (SELECT m.product_id,
      COALESCE(SUM(m.delta) FILTER (WHERE m.created_at >= ${END}), 0) AS sau,
      COALESCE(SUM(m.delta) FILTER (WHERE ${inP} AND m.delta > 0), 0) AS nhap, COALESCE(-SUM(m.delta) FILTER (WHERE ${inP} AND m.delta < 0), 0) AS xuat,
      COALESCE(SUM(m.delta) FILTER (WHERE ${inP} AND (m.reason = 'nhap_kho' OR (m.reason = 'sua_don_nhap' AND m.delta > 0))), 0) AS nhap_kho, COALESCE(SUM(m.delta) FILTER (WHERE ${inP} AND (m.reason = 'tra_hang' OR (m.reason = 'sua_don_xuat' AND m.delta > 0))), 0) AS khach_tra,
      COALESCE(SUM(m.delta) FILTER (WHERE ${inP} AND m.reason = 'huy_don'), 0) AS hoan_kho_don, COALESCE(SUM(m.delta) FILTER (WHERE ${inP} AND m.reason = 'dieu_chinh' AND m.delta > 0), 0) AS kiem_kho_tang,
      COALESCE(-SUM(m.delta) FILTER (WHERE ${inP} AND (m.reason = 'ban_quay' OR (m.reason = 'sua_don_xuat' AND m.delta < 0 AND o.channel = 'quay'))), 0) AS ban_quay, COALESCE(-SUM(m.delta) FILTER (WHERE ${inP} AND (m.reason = 'don_online' OR (m.reason = 'sua_don_xuat' AND m.delta < 0 AND o.channel = 'online'))), 0) AS don_online,
      COALESCE(-SUM(m.delta) FILTER (WHERE ${inP} AND m.reason = 'huy_hang'), 0) AS huy_hang, COALESCE(-SUM(m.delta) FILTER (WHERE ${inP} AND (m.reason = 'tra_ncc' OR (m.reason = 'sua_don_nhap' AND m.delta < 0))), 0) AS tra_ncc,
      COALESCE(-SUM(m.delta) FILTER (WHERE ${inP} AND m.reason = 'dieu_chinh' AND m.delta < 0), 0) AS kiem_kho_giam FROM stock_moves m LEFT JOIN orders o ON o.id = m.order_id GROUP BY m.product_id)
    SELECT * FROM (SELECT p.id AS san_pham_id, p.sku, p.name AS ten, p.unit AS don_vi, c.name AS phan_loai, c.sort_order AS c_ord, p.sort_order AS p_ord, p.active AS dang_ban,
      '${from}'::text AS tu_ngay, '${to}'::text AS den_ngay, COALESCE(v.nhap, 0)::numeric AS nhap, COALESCE(v.xuat, 0)::numeric AS xuat,
      (p.stock - COALESCE(v.sau, 0) - COALESCE(v.nhap, 0) + COALESCE(v.xuat, 0))::numeric AS ton_dau, round(COALESCE(a.a_dau, p.cost))::bigint AS don_gia_ton_dau,
      round((p.stock - COALESCE(v.sau, 0) - COALESCE(v.nhap, 0) + COALESCE(v.xuat, 0)) * COALESCE(a.a_dau, p.cost))::bigint AS gia_tri_ton_dau,
      (p.stock - COALESCE(v.sau, 0))::numeric AS ton_cuoi, round(COALESCE(a.a_cuoi, p.cost))::bigint AS don_gia_ton_cuoi, round((p.stock - COALESCE(v.sau, 0)) * COALESCE(a.a_cuoi, p.cost))::bigint AS gia_tri_ton_cuoi,
      COALESCE(v.nhap_kho, 0)::numeric AS nhap_kho, COALESCE(v.khach_tra, 0)::numeric AS khach_tra, COALESCE(v.hoan_kho_don, 0)::numeric AS hoan_kho_don, COALESCE(v.kiem_kho_tang, 0)::numeric AS kiem_kho_tang,
      COALESCE(v.ban_quay, 0)::numeric AS ban_quay, COALESCE(v.don_online, 0)::numeric AS don_online, COALESCE(v.huy_hang, 0)::numeric AS huy_hang, COALESCE(v.tra_ncc, 0)::numeric AS tra_ncc, COALESCE(v.kiem_kho_giam, 0)::numeric AS kiem_kho_giam
      FROM products p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN avgc a ON a.product_id = p.id LEFT JOIN mv v ON v.product_id = p.id) r
    WHERE r.dang_ban = 1 OR r.ton_dau <> 0 OR r.nhap <> 0 OR r.xuat <> 0 OR r.ton_cuoi <> 0`;
  return { text, args: [] };
}

export const SUM_KEYS = ['nhap', 'xuat', 'ton_dau', 'gia_tri_ton_dau', 'ton_cuoi', 'gia_tri_ton_cuoi', 'nhap_kho', 'khach_tra', 'hoan_kho_don', 'kiem_kho_tang', 'ban_quay', 'don_online', 'huy_hang', 'tra_ncc', 'kiem_kho_giam'];
const ORDER = 'r.c_ord NULLS LAST, r.phan_loai NULLS LAST, r.p_ord, r.ten';

export function registerStockReportRoutes(app, need) {
  const guard = need('admin', 'kho');
  app.get('/api/stock/report', guard, async (req, res) => {
    const r = stockRange(req.query), q = stockReportQuery(r);
    const where = [], extra = [];
    if (req.query.category === '0') where.push('r.phan_loai IS NULL');
    else if (req.query.category) { where.push('r.phan_loai = (SELECT name FROM categories WHERE id = ?)'); extra.push(int(req.query.category, 'Phân loại', 1)); }
    if (req.query.q) { const s = `%${String(req.query.q).slice(0, 100)}%`; where.push('(r.ten ILIKE ? OR r.sku ILIKE ?)'); extra.push(s, s); }
    const rows = await req.db.all(`SELECT r.* FROM (${q.text}) r ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${ORDER}`, ...q.args, ...extra);
    const totals = Object.fromEntries(SUM_KEYS.map(k => [k, rows.reduce((s, x) => s + Number(x[k] ?? 0), 0)]));
    res.json({ from: r.from, to: r.to, from_open: r.open, rows: rows.map(({ c_ord, p_ord, dang_ban, ...x }) => x), totals });
  });
}
