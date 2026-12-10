// Xuất dữ liệu phục vụ phân tích (Excel / Google Sheets / Power BI): mỗi hạng mục là một bảng phẳng, mỗi dòng một bản ghi.
// Quy ước chung: ngày giờ theo giờ Việt Nam; tiền là số nguyên VND (không dấu phân cách, không ký hiệu); có cột id để nối bảng.
// Máy chủ chỉ trả từng trang nhỏ (tối đa 1000 dòng) để gói miễn phí không quá tải; trình duyệt ghép thành file.
import { HttpError, int } from './util.js';
import { LEDGER } from './cash.js';
import { stockRange, stockReportQuery } from './stock-report.js';

const VN = 'Asia/Ho_Chi_Minh';
const D = c => `(${c} AT TIME ZONE '${VN}')`;
const DAY_RE = /^\d{4}-\d\d-\d\d$/;

// Các cột thời gian chuẩn, sinh từ 1 cột timestamp.
const T = c => `to_char(${D(c)}, 'YYYY-MM-DD HH24:MI') AS thoi_gian, to_char(${D(c)}, 'YYYY-MM-DD') AS ngay, EXTRACT(YEAR FROM ${D(c)})::int AS nam,
  EXTRACT(MONTH FROM ${D(c)})::int AS thang, EXTRACT(WEEK FROM ${D(c)})::int AS tuan_iso, EXTRACT(ISODOW FROM ${D(c)})::int AS thu_so,
  (ARRAY['Thứ hai','Thứ ba','Thứ tư','Thứ năm','Thứ sáu','Thứ bảy','Chủ nhật'])[EXTRACT(ISODOW FROM ${D(c)})::int] AS thu, EXTRACT(HOUR FROM ${D(c)})::int AS gio`;
const TC = [['thoi_gian', 'Thời gian', 'datetime', 'Ngày giờ phát sinh (giờ Việt Nam), dạng YYYY-MM-DD HH:mm'], ['ngay', 'Ngày', 'date', 'Ngày phát sinh, dạng YYYY-MM-DD, dùng để nhóm theo ngày'],
  ['nam', 'Năm', 'int', 'Năm của ngày phát sinh'], ['thang', 'Tháng', 'int', 'Tháng (1-12) của ngày phát sinh'], ['tuan_iso', 'Tuần ISO', 'int', 'Số tuần trong năm theo chuẩn ISO 8601 (tuần bắt đầu từ thứ hai)'],
  ['thu_so', 'Thứ (số)', 'int', '1 = thứ hai … 7 = chủ nhật'], ['thu', 'Thứ', 'text', 'Tên thứ trong tuần'], ['gio', 'Giờ', 'int', 'Giờ trong ngày (0-23)']];
const range = (col, r) => { const d = `to_char(${D(col)}, 'YYYY-MM-DD')`, w = [], a = []; if (r.from) { w.push(`${d} >= ?`); a.push(r.from); } if (r.to) { w.push(`${d} <= ?`); a.push(r.to); } return { w: w.length ? ' AND ' + w.join(' AND ') : '', a }; };
const ST = c => `CASE ${c} WHEN 'cho_xac_nhan' THEN 'Chờ xác nhận' WHEN 'da_xac_nhan' THEN 'Đã xác nhận' WHEN 'dang_giao' THEN 'Đang giao' WHEN 'da_giao' THEN 'Đã giao' WHEN 'hoan_thanh' THEN 'Hoàn thành' WHEN 'da_huy' THEN 'Đã hủy' END`;
const KENH = c => `CASE ${c} WHEN 'quay' THEN 'Bán tại quầy' ELSE 'Khách đặt online' END`;
const REV = "o.status IN ('hoan_thanh','da_giao')"; // đơn được tính doanh thu (giống Dashboard)
const DEBT = "o.status NOT IN ('cho_xac_nhan','da_huy')"; // đơn tính công nợ
const DONE = "CASE o.channel WHEN 'online' THEN o.updated_at ELSE o.created_at END"; // ngày ghi nhận doanh thu: đơn online tính ngày giao
const NGUON = c => `CASE ${c} WHEN 'cong_no' THEN 'Thu nợ / thanh toán đơn / trả nợ NCC' WHEN 'ban_quay' THEN 'Bán tại quầy' WHEN 'nhap_hang' THEN 'Thanh toán khi nhập hàng' WHEN 'hoan_tien' THEN 'Hoàn tiền khi trả hàng' END`;
const REASON = c => `CASE ${c} WHEN 'nhap_kho' THEN 'Nhập kho' WHEN 'ban_quay' THEN 'Bán tại quầy' WHEN 'don_online' THEN 'Xuất đơn online' WHEN 'huy_don' THEN 'Hoàn kho (hủy / xóa đơn)'
  WHEN 'dieu_chinh' THEN 'Điều chỉnh / kiểm kho' WHEN 'huy_hang' THEN 'Báo hủy hàng' WHEN 'tra_hang' THEN 'Khách trả hàng' WHEN 'tra_ncc' THEN 'Trả hàng nhà cung cấp' WHEN 'sua_don_nhap' THEN 'Sửa đơn nhập' WHEN 'sua_don_xuat' THEN 'Sửa đơn xuất' END`;

const c = (key, label, type, desc) => [key, label, type, desc];
const ID = (what) => c('id', 'ID', 'int', `Mã nội bộ của ${what}, duy nhất, dùng để nối với bảng khác`);

// Mỗi hạng mục: key, title (tên file / tab), group, desc, range (có lọc theo ngày không), cols, sql(r) → { text, args }, order.
export const DATASETS = [
  { key: 'san_pham', title: 'San_pham', group: 'goc', range: false, desc: 'Danh mục sản phẩm, giá, tồn kho hiện tại và giá trị tồn.', order: 'id',
    cols: [ID('sản phẩm'), c('sku', 'SKU', 'text', 'Mã sản phẩm do cửa hàng đặt'), c('ma_vach', 'Mã vạch', 'text', 'Mã vạch in trên sản phẩm (có thể trống)'), c('ten', 'Tên sản phẩm', 'text', ''), c('don_vi', 'Đơn vị', 'text', 'kg, chai, gói…'),
      c('phan_loai_id', 'ID phân loại', 'int', 'Nối với bảng phân loại (trống nếu chưa phân loại)'), c('phan_loai', 'Phân loại', 'text', 'Tên phân loại; trống = chưa phân loại'), c('gia_ban', 'Giá bán', 'money', 'Giá bán hiện tại (VND); sản phẩm thời giá là giá gần nhất'),
      c('gia_von', 'Giá vốn', 'money', 'Giá vốn / giá nhập gần nhất (VND)'), c('ton_kho', 'Tồn kho', 'qty', 'Số lượng còn trong kho hiện tại'), c('ton_toi_thieu', 'Tồn tối thiểu', 'qty', 'Dưới mức này thì cảnh báo hết hàng'),
      c('canh_bao_ton_thap', 'Cảnh báo tồn thấp', 'flag', '1 = đang bán và tồn ≤ tồn tối thiểu'), c('gia_tri_ton', 'Giá trị tồn', 'money', 'Tồn kho × giá vốn'), c('thoi_gia', 'Giá thời giá', 'flag', '1 = giá thay đổi theo thị trường, nhân viên nhập giá khi bán / nhập'),
      c('dang_ban', 'Đang bán', 'flag', '1 = đang bán, 0 = ngừng bán'), c('ngay_tao', 'Ngày tạo', 'datetime', ''), c('cap_nhat', 'Cập nhật lúc', 'datetime', 'Lần thay đổi giá / tồn gần nhất')],
    sql: () => ({ text: `SELECT p.id, p.sku, p.barcode AS ma_vach, p.name AS ten, p.unit AS don_vi, p.category_id AS phan_loai_id, c.name AS phan_loai, p.price AS gia_ban, p.cost AS gia_von, p.stock AS ton_kho, p.low_stock AS ton_toi_thieu,
        CASE WHEN p.active = 1 AND p.stock <= p.low_stock THEN 1 ELSE 0 END AS canh_bao_ton_thap, round(p.stock * p.cost) AS gia_tri_ton, p.market_price AS thoi_gia, p.active AS dang_ban,
        to_char(${D('p.created_at')}, 'YYYY-MM-DD HH24:MI') AS ngay_tao, to_char(${D('p.updated_at')}, 'YYYY-MM-DD HH24:MI') AS cap_nhat
        FROM products p LEFT JOIN categories c ON c.id = p.category_id`, args: [] }) },

  { key: 'khach_hang', title: 'Khach_hang', group: 'goc', range: false, desc: 'Khách hàng kèm tổng mua, đã thu và công nợ hiện tại.', order: 'id',
    cols: [ID('khách hàng'), c('ma_khach', 'Mã khách', 'text', 'Tên đăng nhập / mã khách (kh00001…)'), c('ten', 'Tên khách', 'text', ''), c('sdt', 'Số điện thoại', 'text', ''), c('dia_chi', 'Địa chỉ', 'text', ''),
      c('co_tai_khoan_dat_hang', 'Có tài khoản đặt hàng', 'flag', '1 = đã có mật khẩu đăng nhập web đặt hàng'), c('dang_hoat_dong', 'Đang hoạt động', 'flag', '0 = tài khoản bị khóa'), c('ngay_tao', 'Ngày tạo', 'datetime', ''),
      c('so_don', 'Số đơn', 'int', 'Số đơn không bị hủy'), c('tong_mua', 'Tổng mua', 'money', 'Tổng tiền các đơn đã giao / hoàn thành (VND)'), c('tong_da_thu', 'Tổng đã thu', 'money', 'Tiền đã thu trên các đơn tính công nợ'),
      c('cong_no', 'Công nợ', 'money', 'Còn phải thu = tổng − đã thu, trên các đơn đã xác nhận trở đi'), c('don_gan_nhat', 'Đơn gần nhất', 'date', 'Ngày đơn mới nhất')],
    sql: () => ({ text: `SELECT u.id, u.username AS ma_khach, u.full_name AS ten, u.phone AS sdt, u.address AS dia_chi, CASE WHEN u.password_hash LIKE '$2%' THEN 1 ELSE 0 END AS co_tai_khoan_dat_hang, u.active AS dang_hoat_dong,
        to_char(${D('u.created_at')}, 'YYYY-MM-DD HH24:MI') AS ngay_tao, COALESCE(o.so_don, 0)::int AS so_don, COALESCE(o.tong_mua, 0) AS tong_mua, COALESCE(o.da_thu, 0) AS tong_da_thu, COALESCE(o.cong_no, 0) AS cong_no, to_char(${D('o.gan_nhat')}, 'YYYY-MM-DD') AS don_gan_nhat
        FROM users u LEFT JOIN (SELECT customer_id, COUNT(*) FILTER (WHERE status <> 'da_huy') AS so_don, SUM(total) FILTER (WHERE status IN ('hoan_thanh','da_giao')) AS tong_mua,
          SUM(LEAST(paid, total)) FILTER (WHERE status NOT IN ('cho_xac_nhan','da_huy')) AS da_thu, SUM(GREATEST(total - paid, 0)) FILTER (WHERE status NOT IN ('cho_xac_nhan','da_huy')) AS cong_no, MAX(created_at) AS gan_nhat
          FROM orders GROUP BY customer_id) o ON o.customer_id = u.id WHERE u.role = 'khach'`, args: [] }) },

  { key: 'nha_cung_cap', title: 'Nha_cung_cap', group: 'goc', range: false, desc: 'Nhà cung cấp kèm tổng nhập, đã trả và công nợ phải trả.', order: 'id',
    cols: [ID('nhà cung cấp'), c('ten', 'Tên nhà cung cấp', 'text', ''), c('sdt', 'Số điện thoại', 'text', ''), c('dia_chi', 'Địa chỉ', 'text', ''), c('ghi_chu', 'Ghi chú', 'text', ''), c('dang_giao_dich', 'Đang giao dịch', 'flag', '0 = ngừng giao dịch'),
      c('ngay_tao', 'Ngày tạo', 'datetime', ''), c('so_don_nhap', 'Số đơn nhập', 'int', ''), c('tong_nhap', 'Tổng nhập', 'money', 'Tổng tiền các đơn nhập, gồm phí ship (VND)'), c('da_tra', 'Đã trả', 'money', ''), c('cong_no', 'Công nợ phải trả', 'money', 'Tổng nhập − đã trả')],
    sql: () => ({ text: `SELECT s.id, s.name AS ten, s.phone AS sdt, s.address AS dia_chi, s.note AS ghi_chu, s.active AS dang_giao_dich, to_char(${D('s.created_at')}, 'YYYY-MM-DD HH24:MI') AS ngay_tao,
        COALESCE(i.n, 0)::int AS so_don_nhap, COALESCE(i.tong, 0) AS tong_nhap, COALESCE(i.da_tra, 0) AS da_tra, COALESCE(i.no, 0) AS cong_no
        FROM suppliers s LEFT JOIN (SELECT supplier_id, COUNT(*) AS n, SUM(total) AS tong, SUM(paid) AS da_tra, SUM(GREATEST(total - paid, 0)) AS no FROM stock_ins GROUP BY supplier_id) i ON i.supplier_id = s.id`, args: [] }) },

  { key: 'don_hang', title: 'Don_hang', group: 'goc', range: true, desc: 'Mỗi dòng một đơn bán (quầy và online) kèm doanh thu, giá vốn, lợi nhuận, công nợ.', order: 'thoi_gian DESC, id DESC',
    cols: [ID('đơn hàng'), c('ma_don', 'Mã đơn', 'text', 'DH000001…'), ...TC, c('kenh', 'Kênh (mã)', 'text', 'quay = bán tại quầy, online = khách đặt'), c('kenh_nhan', 'Kênh', 'text', ''), c('trang_thai', 'Trạng thái (mã)', 'text', 'cho_xac_nhan, da_xac_nhan, dang_giao, da_giao, hoan_thanh, da_huy'),
      c('trang_thai_nhan', 'Trạng thái', 'text', ''), c('tinh_doanh_thu', 'Tính doanh thu', 'flag', '1 = đơn đã giao / hoàn thành, được tính vào doanh thu'), c('khach_id', 'ID khách', 'int', 'Nối với bảng khách hàng; trống = khách lẻ / khách đã xóa'),
      c('khach_ten', 'Tên khách', 'text', 'Tên khách lúc đặt'), c('sdt', 'Số điện thoại', 'text', ''), c('dia_chi', 'Địa chỉ giao', 'text', ''), c('so_dong_hang', 'Số dòng hàng', 'int', 'Số sản phẩm khác nhau trong đơn'), c('tong_so_luong', 'Tổng số lượng', 'qty', ''),
      c('tong_tien', 'Tổng tiền', 'money', 'Tổng giá trị đơn sau khi trả hàng (VND)'), c('da_thu', 'Đã thu', 'money', 'Tiền đã thu của đơn (không tính tiền thối)'), c('con_no', 'Còn nợ', 'money', 'Tổng − đã thu, chỉ với đơn đã xác nhận trở đi'),
      c('gia_von_tong', 'Giá vốn', 'money', 'Tổng giá vốn các dòng hàng'), c('loi_nhuan', 'Lợi nhuận', 'money', 'Tổng tiền − giá vốn: Σ (đơn giá − giá vốn) × số lượng'), c('ngay_ghi_nhan_doanh_thu', 'Ngày ghi nhận doanh thu', 'date', 'Đơn quầy: ngày bán; đơn online: ngày giao'),
      c('nguoi_lap', 'Người lập', 'text', 'Nhân viên tạo / cập nhật'), c('ghi_chu', 'Ghi chú', 'text', '')],
    sql: r => { const g = range('o.created_at', r); return { text: `SELECT o.id, o.code AS ma_don, ${T('o.created_at')}, o.channel AS kenh, ${KENH('o.channel')} AS kenh_nhan, o.status AS trang_thai, ${ST('o.status')} AS trang_thai_nhan,
        CASE WHEN ${REV} THEN 1 ELSE 0 END AS tinh_doanh_thu, o.customer_id AS khach_id, o.customer_name AS khach_ten, o.phone AS sdt, o.address AS dia_chi, COALESCE(i.dong, 0)::int AS so_dong_hang, COALESCE(i.sl, 0) AS tong_so_luong,
        o.total AS tong_tien, LEAST(o.paid, o.total) AS da_thu, CASE WHEN ${DEBT} THEN GREATEST(o.total - o.paid, 0) ELSE 0 END AS con_no, COALESCE(i.gv, 0) AS gia_von_tong, COALESCE(i.dt, 0) - COALESCE(i.gv, 0) AS loi_nhuan,
        CASE WHEN ${REV} THEN to_char(${D(DONE)}, 'YYYY-MM-DD') END AS ngay_ghi_nhan_doanh_thu, u.full_name AS nguoi_lap, o.note AS ghi_chu
        FROM orders o LEFT JOIN users u ON u.id = COALESCE(o.updated_by, o.created_by)
        LEFT JOIN (SELECT order_id, COUNT(*) AS dong, SUM(qty) AS sl, SUM(round(cost * qty)) AS gv, SUM(round(price * qty)) AS dt FROM order_items GROUP BY order_id) i ON i.order_id = o.id WHERE TRUE${g.w}`, args: g.a }; } },

  { key: 'chi_tiet_don_hang', title: 'Chi_tiet_don_hang', group: 'goc', range: true, desc: 'Mỗi dòng một sản phẩm trong đơn bán: số lượng, đơn giá, giá vốn, doanh thu, lợi nhuận. Nối với Don_hang bằng don_id.', order: 'thoi_gian DESC, id DESC',
    cols: [ID('dòng hàng'), c('don_id', 'ID đơn', 'int', 'Nối với Don_hang.id'), c('ma_don', 'Mã đơn', 'text', ''), ...TC, c('kenh', 'Kênh (mã)', 'text', ''), c('trang_thai', 'Trạng thái (mã)', 'text', ''), c('tinh_doanh_thu', 'Tính doanh thu', 'flag', '1 = thuộc đơn đã giao / hoàn thành'),
      c('khach_id', 'ID khách', 'int', ''), c('khach_ten', 'Tên khách', 'text', ''), c('san_pham_id', 'ID sản phẩm', 'int', 'Nối với San_pham.id'), c('sku', 'SKU', 'text', ''), c('ten_san_pham', 'Tên sản phẩm', 'text', 'Tên lúc bán'), c('phan_loai', 'Phân loại', 'text', ''),
      c('so_luong', 'Số lượng', 'qty', 'Số lượng giao thực tế'), c('so_luong_dat', 'Số lượng đặt', 'qty', 'Số lượng khách đặt ban đầu (khác số lượng nếu kho giao thiếu)'), c('don_gia', 'Đơn giá', 'money', 'Giá bán 1 đơn vị lúc bán (VND)'),
      c('gia_von', 'Giá vốn đơn vị', 'money', 'Giá vốn 1 đơn vị lúc bán'), c('doanh_thu', 'Doanh thu', 'money', 'Đơn giá × số lượng'), c('gia_von_tong', 'Giá vốn dòng', 'money', 'Giá vốn đơn vị × số lượng'), c('loi_nhuan', 'Lợi nhuận', 'money', 'Doanh thu − giá vốn dòng')],
    sql: r => { const g = range('o.created_at', r); return { text: `SELECT i.id, o.id AS don_id, o.code AS ma_don, ${T('o.created_at')}, o.channel AS kenh, o.status AS trang_thai, CASE WHEN ${REV} THEN 1 ELSE 0 END AS tinh_doanh_thu, o.customer_id AS khach_id, o.customer_name AS khach_ten,
        i.product_id AS san_pham_id, i.sku, i.name AS ten_san_pham, c.name AS phan_loai, i.qty AS so_luong, COALESCE(i.ordered_qty, i.qty) AS so_luong_dat, i.price AS don_gia, i.cost AS gia_von, round(i.price * i.qty) AS doanh_thu, round(i.cost * i.qty) AS gia_von_tong, (i.price - i.cost) * i.qty AS loi_nhuan
        FROM order_items i JOIN orders o ON o.id = i.order_id LEFT JOIN products p ON p.id = i.product_id LEFT JOIN categories c ON c.id = p.category_id WHERE TRUE${g.w}`, args: g.a }; } },

  { key: 'don_nhap', title: 'Don_nhap', group: 'goc', range: true, desc: 'Mỗi dòng một đơn nhập hàng: tiền hàng, phí ship, đã trả, công nợ nhà cung cấp.', order: 'thoi_gian DESC, id DESC',
    cols: [ID('đơn nhập'), c('ma_don_nhap', 'Mã đơn nhập', 'text', 'PN000001…'), ...TC, c('ncc_id', 'ID nhà cung cấp', 'int', ''), c('ncc_ten', 'Nhà cung cấp', 'text', ''), c('tien_hang', 'Tiền hàng', 'money', 'Σ giá nhập × số lượng'), c('phi_ship', 'Phí ship', 'money', ''),
      c('tong_tien', 'Tổng tiền', 'money', 'Tiền hàng + phí ship, sau khi trả hàng NCC'), c('da_tra', 'Đã trả', 'money', ''), c('con_no', 'Còn nợ NCC', 'money', 'Tổng − đã trả'), c('so_dong', 'Số dòng', 'int', ''), c('tong_so_luong', 'Tổng số lượng', 'qty', ''), c('nguoi_lap', 'Người lập', 'text', ''), c('ghi_chu', 'Ghi chú', 'text', '')],
    sql: r => { const g = range('s.created_at', r); return { text: `SELECT s.id, s.code AS ma_don_nhap, ${T('s.created_at')}, s.supplier_id AS ncc_id, COALESCE(sp.name, NULLIF(s.supplier, '')) AS ncc_ten, s.goods_total AS tien_hang, s.ship_fee AS phi_ship, s.total AS tong_tien, s.paid AS da_tra,
        GREATEST(s.total - s.paid, 0) AS con_no, COALESCE(i.dong, 0)::int AS so_dong, COALESCE(i.sl, 0)::int AS tong_so_luong, u.full_name AS nguoi_lap, s.note AS ghi_chu
        FROM stock_ins s LEFT JOIN suppliers sp ON sp.id = s.supplier_id LEFT JOIN users u ON u.id = s.user_id
        LEFT JOIN (SELECT stock_in_id, COUNT(*) AS dong, SUM(qty) AS sl FROM stock_in_items GROUP BY stock_in_id) i ON i.stock_in_id = s.id WHERE TRUE${g.w}`, args: g.a }; } },

  { key: 'chi_tiet_don_nhap', title: 'Chi_tiet_don_nhap', group: 'goc', range: true, desc: 'Mỗi dòng một sản phẩm trong đơn nhập: số lượng, giá nhập, thành tiền, lô.', order: 'thoi_gian DESC, id DESC',
    cols: [ID('dòng nhập'), c('don_nhap_id', 'ID đơn nhập', 'int', 'Nối với Don_nhap.id'), c('ma_don_nhap', 'Mã đơn nhập', 'text', ''), ...TC, c('ncc_id', 'ID nhà cung cấp', 'int', ''), c('ncc_ten', 'Nhà cung cấp', 'text', ''), c('san_pham_id', 'ID sản phẩm', 'int', ''),
      c('sku', 'SKU', 'text', ''), c('ten_san_pham', 'Tên sản phẩm', 'text', ''), c('phan_loai', 'Phân loại', 'text', ''), c('lo_sku', 'SKU lô', 'text', 'Mã lô theo ngày nhập (SKU-YYMMDD)'), c('so_luong', 'Số lượng', 'qty', 'Sau khi trừ phần đã trả nhà cung cấp'),
      c('gia_nhap', 'Giá nhập', 'money', 'Giá nhập 1 đơn vị (VND)'), c('thanh_tien', 'Thành tiền', 'money', 'Giá nhập × số lượng')],
    sql: r => { const g = range('s.created_at', r); return { text: `SELECT i.id, s.id AS don_nhap_id, s.code AS ma_don_nhap, ${T('s.created_at')}, s.supplier_id AS ncc_id, COALESCE(sp.name, NULLIF(s.supplier, '')) AS ncc_ten, i.product_id AS san_pham_id, p.sku, p.name AS ten_san_pham, c.name AS phan_loai,
        l.lot_sku AS lo_sku, i.qty AS so_luong, i.cost AS gia_nhap, round(i.cost * i.qty) AS thanh_tien
        FROM stock_in_items i JOIN stock_ins s ON s.id = i.stock_in_id JOIN products p ON p.id = i.product_id LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN suppliers sp ON sp.id = s.supplier_id LEFT JOIN product_lots l ON l.id = i.lot_id WHERE TRUE${g.w}`, args: g.a }; } },

  { key: 'lich_su_kho', title: 'Lich_su_kho', group: 'goc', range: true, desc: 'Sổ biến động tồn kho: mọi lần nhập, bán, hủy, kiểm kho, trả hàng.', order: 'thoi_gian DESC, id DESC',
    cols: [ID('biến động kho'), ...TC, c('san_pham_id', 'ID sản phẩm', 'int', ''), c('sku', 'SKU', 'text', ''), c('ten_san_pham', 'Tên sản phẩm', 'text', ''), c('phan_loai', 'Phân loại', 'text', ''), c('loai', 'Loại (mã)', 'text', 'nhap_kho, ban_quay, don_online, huy_don, dieu_chinh, huy_hang, tra_hang, tra_ncc'),
      c('loai_nhan', 'Loại', 'text', ''), c('so_luong_thay_doi', 'Số lượng thay đổi', 'qty', 'Dương = nhập vào kho, âm = xuất ra'), c('ton_sau', 'Tồn sau', 'qty', 'Tồn kho sau biến động này'), c('gia_von_don_vi', 'Giá vốn đơn vị', 'money', 'Giá vốn lúc phát sinh'),
      c('gia_tri_thay_doi', 'Giá trị thay đổi', 'money', 'Số lượng thay đổi × giá vốn (dương = tăng giá trị kho)'), c('ma_don', 'Mã đơn bán', 'text', ''), c('ma_don_nhap', 'Mã đơn nhập', 'text', ''), c('lo_sku', 'SKU lô', 'text', ''), c('nguoi', 'Người thực hiện', 'text', ''), c('ghi_chu', 'Ghi chú', 'text', 'Lý do hủy / kiểm kho…')],
    sql: r => { const g = range('m.created_at', r); return { text: `SELECT m.id, ${T('m.created_at')}, m.product_id AS san_pham_id, p.sku, p.name AS ten_san_pham, c.name AS phan_loai, m.reason AS loai, ${REASON('m.reason')} AS loai_nhan, m.delta AS so_luong_thay_doi, m.balance_after AS ton_sau,
        m.unit_cost AS gia_von_don_vi, m.delta * m.unit_cost AS gia_tri_thay_doi, o.code AS ma_don, s.code AS ma_don_nhap, l.lot_sku AS lo_sku, u.full_name AS nguoi, m.note AS ghi_chu
        FROM stock_moves m JOIN products p ON p.id = m.product_id LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN orders o ON o.id = m.order_id LEFT JOIN stock_ins s ON s.id = m.stock_in_id LEFT JOIN product_lots l ON l.id = m.lot_id LEFT JOIN users u ON u.id = m.user_id WHERE TRUE${g.w}`, args: g.a }; } },

  { key: 'thanh_toan', title: 'Thanh_toan', group: 'goc', range: true, desc: 'Sổ tiền vào / ra của hệ thống: thu khi bán quầy, thu nợ, thanh toán nhập hàng, trả nợ NCC, hoàn tiền.', order: 'thoi_gian DESC, id DESC',
    cols: [ID('khoản tiền'), ...TC, c('loai', 'Loại', 'text', 'thu = tiền vào, chi = tiền ra'), c('nguon', 'Nguồn (mã)', 'text', 'cong_no, ban_quay, nhap_hang, hoan_tien'), c('nguon_nhan', 'Nguồn', 'text', ''), c('so_tien', 'Số tiền', 'money', 'Luôn dương (VND)'),
      c('so_tien_co_dau', 'Số tiền có dấu', 'money', 'Thu = dương, chi = âm; cộng lại ra dòng tiền ròng'), c('khach_id', 'ID khách', 'int', ''), c('khach_ten', 'Khách', 'text', ''), c('ncc_id', 'ID nhà cung cấp', 'int', ''), c('ncc_ten', 'Nhà cung cấp', 'text', ''),
      c('ma_don', 'Mã đơn bán', 'text', ''), c('ma_don_nhap', 'Mã đơn nhập', 'text', ''), c('nguoi', 'Người thực hiện', 'text', ''), c('ghi_chu', 'Ghi chú', 'text', '')],
    sql: r => { const g = range('p.created_at', r); return { text: `SELECT p.id, ${T('p.created_at')}, p.kind AS loai, p.source AS nguon, ${NGUON('p.source')} AS nguon_nhan, p.amount AS so_tien, CASE WHEN p.kind = 'thu' THEN p.amount ELSE -p.amount END AS so_tien_co_dau,
        p.customer_id AS khach_id, cu.full_name AS khach_ten, p.supplier_id AS ncc_id, sp.name AS ncc_ten, o.code AS ma_don, s.code AS ma_don_nhap, u.full_name AS nguoi, p.note AS ghi_chu
        FROM payments p LEFT JOIN users cu ON cu.id = p.customer_id LEFT JOIN suppliers sp ON sp.id = p.supplier_id LEFT JOIN orders o ON o.id = p.order_id LEFT JOIN stock_ins s ON s.id = p.stock_in_id LEFT JOIN users u ON u.id = p.user_id WHERE TRUE${g.w}`, args: g.a }; } },

  { key: 'tra_hang', title: 'Tra_hang', group: 'goc', range: true, desc: 'Phiếu trả hàng: khách trả lại cửa hàng, hoặc cửa hàng trả nhà cung cấp.', order: 'thoi_gian DESC, id DESC',
    cols: [ID('phiếu trả hàng'), ...TC, c('loai', 'Loại (mã)', 'text', 'khach = khách trả hàng, ncc = trả nhà cung cấp'), c('loai_nhan', 'Loại', 'text', ''), c('ma_don', 'Mã đơn bán', 'text', ''), c('ma_don_nhap', 'Mã đơn nhập', 'text', ''), c('khach_id', 'ID khách', 'int', ''), c('khach_ten', 'Khách', 'text', ''),
      c('ncc_id', 'ID nhà cung cấp', 'int', ''), c('ncc_ten', 'Nhà cung cấp', 'text', ''), c('gia_tri', 'Giá trị hàng trả', 'money', 'Tiền hàng được trả lại (VND)'), c('hoan_tien', 'Tiền hoàn', 'money', 'Phần đã thanh toán vượt tổng mới, hoàn lại cho khách / nhận từ NCC'),
      c('san_pham_tra', 'Sản phẩm trả', 'text', 'Tên × số lượng, ngăn cách bằng dấu ;'), c('ly_do', 'Lý do', 'text', ''), c('nguoi', 'Người lập', 'text', '')],
    sql: r => { const g = range('r.created_at', r); return { text: `SELECT r.id, ${T('r.created_at')}, r.kind AS loai, CASE r.kind WHEN 'khach' THEN 'Khách trả hàng' ELSE 'Trả hàng nhà cung cấp' END AS loai_nhan, o.code AS ma_don, s.code AS ma_don_nhap, r.customer_id AS khach_id, cu.full_name AS khach_ten,
        r.supplier_id AS ncc_id, sp.name AS ncc_ten, r.value AS gia_tri, r.refund AS hoan_tien, (SELECT string_agg((x->>'name') || ' x' || (x->>'qty'), '; ') FROM jsonb_array_elements(r.items::jsonb) x) AS san_pham_tra, r.note AS ly_do, u.full_name AS nguoi
        FROM returns r LEFT JOIN orders o ON o.id = r.order_id LEFT JOIN stock_ins s ON s.id = r.stock_in_id LEFT JOIN users cu ON cu.id = r.customer_id LEFT JOIN suppliers sp ON sp.id = r.supplier_id LEFT JOIN users u ON u.id = r.user_id WHERE TRUE${g.w}`, args: g.a }; } },

  { key: 'thu_chi', title: 'Thu_chi', group: 'goc', range: true, desc: 'Phiếu thu / phiếu chi lập tay (lương, thuê mặt bằng, điện nước…).', order: 'thoi_gian DESC, id DESC',
    cols: [ID('phiếu'), c('ma_phieu', 'Mã phiếu', 'text', 'PT = thu, PC = chi'), ...TC, c('loai', 'Loại', 'text', 'thu hoặc chi'), c('loai_nhan', 'Thu / Chi', 'text', ''), c('danh_muc', 'Danh mục', 'text', ''), c('hinh_thuc', 'Hình thức (mã)', 'text', 'tien_mat hoặc chuyen_khoan'),
      c('hinh_thuc_nhan', 'Hình thức', 'text', ''), c('so_tien', 'Số tiền', 'money', 'Luôn dương (VND)'), c('so_tien_co_dau', 'Số tiền có dấu', 'money', 'Thu = dương, chi = âm'), c('doi_tuong', 'Đối tượng', 'text', 'Người / đơn vị nhận hoặc trả tiền'), c('ghi_chu', 'Ghi chú', 'text', ''), c('nguoi_lap', 'Người lập', 'text', '')],
    sql: r => { const g = range('e.entry_at', r); return { text: `SELECT e.id, e.code AS ma_phieu, ${T('e.entry_at')}, e.kind AS loai, CASE e.kind WHEN 'thu' THEN 'Thu' ELSE 'Chi' END AS loai_nhan, e.category_name AS danh_muc, e.method AS hinh_thuc,
        CASE e.method WHEN 'tien_mat' THEN 'Tiền mặt' ELSE 'Chuyển khoản' END AS hinh_thuc_nhan, e.amount AS so_tien, CASE WHEN e.kind = 'thu' THEN e.amount ELSE -e.amount END AS so_tien_co_dau, e.counterparty AS doi_tuong, e.note AS ghi_chu, u.full_name AS nguoi_lap
        FROM cash_entries e LEFT JOIN users u ON u.id = e.user_id WHERE TRUE${g.w}`, args: g.a }; } },

  { key: 'dong_tien', title: 'Dong_tien', group: 'goc', range: true, desc: 'Dòng tiền hợp nhất: tiền hệ thống tự ghi (bán hàng, công nợ…) + phiếu thu chi lập tay. Dùng để phân tích thu chi tổng thể.', order: 'thoi_gian DESC, stt DESC',
    cols: [c('stt', 'STT', 'int', 'Số thứ tự dòng trong kết quả xuất'), c('ma_chung_tu', 'Mã chứng từ', 'text', 'TT… = khoản tiền hệ thống, PT/PC… = phiếu thu chi'), ...TC, c('nguon', 'Nguồn (mã)', 'text', 'he_thong = hệ thống tự ghi, thu_cong = phiếu lập tay'), c('nguon_nhan', 'Nguồn', 'text', ''),
      c('loai', 'Loại', 'text', 'thu hoặc chi'), c('danh_muc', 'Danh mục', 'text', ''), c('hinh_thuc', 'Hình thức', 'text', 'tien_mat / chuyen_khoan (hệ thống mặc định tiền mặt)'), c('so_tien', 'Số tiền', 'money', 'Luôn dương (VND)'),
      c('so_tien_co_dau', 'Số tiền có dấu', 'money', 'Thu dương, chi âm: cộng lại = dòng tiền ròng'), c('ghi_chu', 'Ghi chú', 'text', '')],
    sql: r => { const g = range('l.at', r); return { text: `SELECT row_number() OVER (ORDER BY l.at, l.ma)::int AS stt, l.ma AS ma_chung_tu, ${T('l.at')}, l.nguon, CASE l.nguon WHEN 'he_thong' THEN 'Hệ thống tự ghi' ELSE 'Phiếu thu chi lập tay' END AS nguon_nhan, l.kind AS loai,
        l.danh_muc, l.method AS hinh_thuc, l.amount AS so_tien, CASE WHEN l.kind = 'thu' THEN l.amount ELSE -l.amount END AS so_tien_co_dau, l.ghi_chu FROM ${LEDGER} WHERE TRUE${g.w}`, args: g.a }; } },

  { key: 'nhat_ky_xoa', title: 'Nhat_ky_xoa', group: 'goc', range: true, desc: 'Nhật ký các lần xóa dữ liệu và dọn dữ liệu (không gồm nội dung chi tiết).', order: 'thoi_gian DESC, id DESC',
    cols: [ID('dòng nhật ký'), ...TC, c('nguoi', 'Người thực hiện', 'text', ''), c('hanh_dong', 'Hành động', 'text', 'xoa = xóa từng mục, don_du_lieu = dọn dữ liệu hàng loạt'), c('loai_doi_tuong', 'Loại dữ liệu', 'text', 'products, customers, orders…'), c('doi_tuong_id', 'ID đối tượng', 'int', ''), c('mo_ta', 'Mô tả', 'text', 'Tên / mã đã xóa')],
    sql: r => { const g = range('a.created_at', r); return { text: `SELECT a.id, ${T('a.created_at')}, u.full_name AS nguoi, a.action AS hanh_dong, a.entity AS loai_doi_tuong, a.entity_id AS doi_tuong_id, a.label AS mo_ta FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE TRUE${g.w}`, args: g.a }; } },

  // ---- bảng tổng hợp sẵn cho phân tích ----
  { key: 'ton_kho_tong', title: 'TH_Ton_kho_tong', group: 'tong_hop', range: true, order: 'stt',
    desc: 'BÁO CÁO TỔNG TỒN KHO theo sản phẩm: tồn đầu, nhập, xuất, tồn cuối (số lượng và giá trị) trong khoảng ngày, kèm chi tiết nhập / xuất theo từng loại. Không chọn ngày = từ đầu đến hôm nay (tồn đầu = 0).',
    cols: [c('stt', 'STT', 'int', 'Thứ tự theo phân loại và thứ tự sản phẩm trong cửa hàng'), c('san_pham_id', 'ID sản phẩm', 'int', ''), c('sku', 'Mã (SKU)', 'text', ''), c('ten', 'Tên sản phẩm', 'text', ''), c('don_vi', 'Đơn vị', 'text', ''), c('phan_loai', 'Phân loại', 'text', ''),
      c('tu_ngay', 'Từ ngày', 'date', 'Đầu kỳ báo cáo'), c('den_ngay', 'Đến ngày', 'date', 'Cuối kỳ báo cáo'),
      c('nhap', 'NHẬP', 'qty', 'Tổng số lượng tăng kho trong kỳ = nhập kho + khách trả hàng + hoàn kho đơn hủy / xóa + kiểm kho tăng'), c('xuat', 'XUẤT', 'qty', 'Tổng số lượng giảm kho trong kỳ = bán quầy + xuất đơn online + hủy hàng + trả nhà cung cấp + kiểm kho giảm'),
      c('ton_dau', 'TỒN ĐẦU', 'qty', 'Số lượng tồn tại đầu ngày "từ ngày" = tồn cuối − nhập + xuất'), c('don_gia_ton_dau', 'Đơn giá tồn đầu', 'money', 'Giá nhập bình quân gia quyền của mọi lần nhập kho đến trước đầu kỳ (chưa có lần nhập thì dùng giá vốn hiện tại)'),
      c('gia_tri_ton_dau', 'TỔNG TIỀN TỒN ĐẦU', 'money', 'Tồn đầu × đơn giá tồn đầu (VND)'), c('ton_cuoi', 'SL TỒN (Auto)', 'qty', 'Số lượng tồn tại cuối ngày "đến ngày" = tồn đầu + nhập − xuất'),
      c('don_gia_ton_cuoi', 'Đơn giá tồn cuối', 'money', 'Giá nhập bình quân gia quyền của mọi lần nhập kho đến hết cuối kỳ'), c('gia_tri_ton_cuoi', 'TỔNG TIỀN TỒN KHO', 'money', 'Tồn cuối × đơn giá tồn cuối (VND)'),
      c('nhap_kho', 'Nhập kho (từ NCC)', 'qty', 'Chi tiết của NHẬP'), c('khach_tra', 'Khách trả hàng', 'qty', 'Chi tiết của NHẬP'), c('hoan_kho_don', 'Hoàn kho (hủy / xóa đơn)', 'qty', 'Chi tiết của NHẬP'), c('kiem_kho_tang', 'Kiểm kho tăng', 'qty', 'Chi tiết của NHẬP: kiểm đếm thực tế nhiều hơn sổ sách'),
      c('ban_quay', 'Bán tại quầy', 'qty', 'Chi tiết của XUẤT'), c('don_online', 'Xuất đơn online', 'qty', 'Chi tiết của XUẤT'), c('huy_hang', 'Hủy hàng', 'qty', 'Chi tiết của XUẤT: hỏng, hết hạn, đổ vỡ'), c('tra_ncc', 'Trả nhà cung cấp', 'qty', 'Chi tiết của XUẤT'), c('kiem_kho_giam', 'Kiểm kho giảm', 'qty', 'Chi tiết của XUẤT: kiểm đếm thực tế ít hơn sổ sách')],
    sql: r => { const q = stockReportQuery(stockRange(r)); return { text: `SELECT row_number() OVER (ORDER BY x.c_ord NULLS LAST, x.phan_loai NULLS LAST, x.p_ord, x.ten)::int AS stt, x.san_pham_id, x.sku, x.ten, x.don_vi, x.phan_loai, x.tu_ngay, x.den_ngay, x.nhap, x.xuat, x.ton_dau, x.don_gia_ton_dau, x.gia_tri_ton_dau,
        x.ton_cuoi, x.don_gia_ton_cuoi, x.gia_tri_ton_cuoi, x.nhap_kho, x.khach_tra, x.hoan_kho_don, x.kiem_kho_tang, x.ban_quay, x.don_online, x.huy_hang, x.tra_ncc, x.kiem_kho_giam FROM (${q.text}) x`, args: [] }; } },

  { key: 'tong_hop_doanh_thu_ngay', title: 'TH_Doanh_thu_ngay', group: 'tong_hop', range: true, desc: 'Doanh thu, giá vốn, lợi nhuận theo từng ngày (đơn đã giao / hoàn thành), tách quầy và online.', order: 'ngay',
    cols: [c('ngay', 'Ngày', 'date', 'Ngày ghi nhận doanh thu (đơn online: ngày giao)'), c('nam', 'Năm', 'int', ''), c('thang', 'Tháng', 'int', ''), c('tuan_iso', 'Tuần ISO', 'int', ''), c('thu', 'Thứ', 'text', ''), c('so_don', 'Số đơn', 'int', ''),
      c('so_don_quay', 'Số đơn quầy', 'int', ''), c('so_don_online', 'Số đơn online', 'int', ''), c('doanh_thu_quay', 'Doanh thu quầy', 'money', ''), c('doanh_thu_online', 'Doanh thu online', 'money', ''), c('doanh_thu', 'Doanh thu', 'money', 'Σ đơn giá × số lượng'),
      c('gia_von', 'Giá vốn', 'money', ''), c('loi_nhuan', 'Lợi nhuận', 'money', 'Doanh thu − giá vốn'), c('bien_loi_nhuan_pct', 'Biên lợi nhuận %', 'percent', 'Lợi nhuận ÷ doanh thu × 100')],
    sql: r => { const g = range(DONE, r); return { text: `SELECT to_char(${D(DONE)}, 'YYYY-MM-DD') AS ngay, EXTRACT(YEAR FROM ${D(DONE)})::int AS nam, EXTRACT(MONTH FROM ${D(DONE)})::int AS thang, EXTRACT(WEEK FROM ${D(DONE)})::int AS tuan_iso,
        (ARRAY['Thứ hai','Thứ ba','Thứ tư','Thứ năm','Thứ sáu','Thứ bảy','Chủ nhật'])[EXTRACT(ISODOW FROM ${D(DONE)})::int] AS thu, COUNT(DISTINCT o.id)::int AS so_don, COUNT(DISTINCT o.id) FILTER (WHERE o.channel = 'quay')::int AS so_don_quay,
        COUNT(DISTINCT o.id) FILTER (WHERE o.channel = 'online')::int AS so_don_online, COALESCE(SUM(round(i.price * i.qty)) FILTER (WHERE o.channel = 'quay'), 0) AS doanh_thu_quay, COALESCE(SUM(round(i.price * i.qty)) FILTER (WHERE o.channel = 'online'), 0) AS doanh_thu_online,
        COALESCE(SUM(round(i.price * i.qty)), 0) AS doanh_thu, COALESCE(SUM(round(i.cost * i.qty)), 0) AS gia_von, COALESCE(SUM(round((i.price - i.cost) * i.qty)), 0) AS loi_nhuan,
        CASE WHEN SUM(round(i.price * i.qty)) > 0 THEN round(100.0 * SUM(round((i.price - i.cost) * i.qty)) / SUM(round(i.price * i.qty)), 2) ELSE 0 END AS bien_loi_nhuan_pct
        FROM orders o JOIN order_items i ON i.order_id = o.id WHERE ${REV}${g.w} GROUP BY 1, 2, 3, 4, 5`, args: g.a }; } },

  { key: 'tong_hop_san_pham', title: 'TH_San_pham', group: 'tong_hop', range: true, desc: 'Kết quả bán theo từng sản phẩm trong khoảng ngày (kể cả sản phẩm không bán được) kèm tồn kho hiện tại.', order: 'doanh_thu DESC, san_pham_id',
    cols: [c('san_pham_id', 'ID sản phẩm', 'int', ''), c('sku', 'SKU', 'text', ''), c('ten', 'Tên sản phẩm', 'text', ''), c('phan_loai', 'Phân loại', 'text', ''), c('so_luong_ban', 'Số lượng bán', 'qty', 'Đơn đã giao / hoàn thành trong khoảng ngày'), c('so_don', 'Số đơn', 'int', 'Số đơn có sản phẩm này'),
      c('doanh_thu', 'Doanh thu', 'money', ''), c('gia_von', 'Giá vốn', 'money', ''), c('loi_nhuan', 'Lợi nhuận', 'money', ''), c('bien_loi_nhuan_pct', 'Biên lợi nhuận %', 'percent', ''), c('ton_hien_tai', 'Tồn hiện tại', 'qty', 'Tồn kho tại thời điểm xuất file (không phụ thuộc khoảng ngày)'), c('gia_tri_ton', 'Giá trị tồn', 'money', 'Tồn × giá vốn hiện tại')],
    sql: r => { const g = range(DONE, r); return { text: `SELECT p.id AS san_pham_id, p.sku, p.name AS ten, c.name AS phan_loai, COALESCE(s.sl, 0) AS so_luong_ban, COALESCE(s.don, 0)::int AS so_don, COALESCE(s.dt, 0) AS doanh_thu, COALESCE(s.gv, 0) AS gia_von, COALESCE(s.dt, 0) - COALESCE(s.gv, 0) AS loi_nhuan,
        CASE WHEN COALESCE(s.dt, 0) > 0 THEN round(100.0 * (s.dt - s.gv) / s.dt, 2) ELSE 0 END AS bien_loi_nhuan_pct, p.stock AS ton_hien_tai, round(p.stock * p.cost) AS gia_tri_ton
        FROM products p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN (SELECT i.product_id, SUM(i.qty) AS sl, COUNT(DISTINCT o.id) AS don, SUM(round(i.price * i.qty)) AS dt, SUM(round(i.cost * i.qty)) AS gv
          FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${REV}${g.w} GROUP BY i.product_id) s ON s.product_id = p.id`, args: g.a }; } },

  { key: 'tong_hop_phan_loai', title: 'TH_Phan_loai', group: 'tong_hop', range: true, desc: 'Kết quả bán theo phân loại sản phẩm trong khoảng ngày, kèm giá trị tồn kho hiện tại.', order: 'doanh_thu DESC, phan_loai',
    cols: [c('phan_loai_id', 'ID phân loại', 'int', 'Trống = chưa phân loại'), c('phan_loai', 'Phân loại', 'text', ''), c('so_san_pham', 'Số sản phẩm', 'int', 'Số sản phẩm đang có trong phân loại'), c('so_luong_ban', 'Số lượng bán', 'qty', ''), c('doanh_thu', 'Doanh thu', 'money', ''),
      c('gia_von', 'Giá vốn', 'money', ''), c('loi_nhuan', 'Lợi nhuận', 'money', ''), c('bien_loi_nhuan_pct', 'Biên lợi nhuận %', 'percent', ''), c('gia_tri_ton', 'Giá trị tồn hiện tại', 'money', '')],
    sql: r => { const g = range(DONE, r); return { text: `SELECT c.id AS phan_loai_id, COALESCE(c.name, 'Chưa phân loại') AS phan_loai, COUNT(DISTINCT p.id)::int AS so_san_pham, COALESCE(SUM(s.sl), 0)::int AS so_luong_ban, COALESCE(SUM(s.dt), 0) AS doanh_thu, COALESCE(SUM(s.gv), 0) AS gia_von,
        COALESCE(SUM(s.dt), 0) - COALESCE(SUM(s.gv), 0) AS loi_nhuan, CASE WHEN COALESCE(SUM(s.dt), 0) > 0 THEN round(100.0 * (SUM(s.dt) - SUM(s.gv)) / SUM(s.dt), 2) ELSE 0 END AS bien_loi_nhuan_pct, COALESCE(SUM(round(p.stock * p.cost)), 0) AS gia_tri_ton
        FROM products p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN (SELECT i.product_id, SUM(i.qty) AS sl, SUM(round(i.price * i.qty)) AS dt, SUM(round(i.cost * i.qty)) AS gv FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${REV}${g.w} GROUP BY i.product_id) s ON s.product_id = p.id
        GROUP BY c.id, c.name`, args: g.a }; } },

  { key: 'ton_kho_theo_lo', title: 'TH_Ton_kho_theo_lo', group: 'tong_hop', range: false, desc: 'Các lô còn hàng: ngày nhập, tuổi lô, số lượng còn và giá trị (để theo dõi hàng tồn lâu, nhập trước xuất trước). Có thêm dòng CHUA_THEO_LO cho hàng chưa gắn lô để cộng lại khớp tồn kho.', order: 'ngay_nhap, lo_id',
    cols: [c('lo_id', 'ID lô', 'int', 'Trống ở dòng CHUA_THEO_LO'), c('lo_sku', 'SKU lô', 'text', 'SKU-YYMMDD; CHUA_THEO_LO = hàng hoàn kho / kiểm kho tăng chưa gắn lô (cộng các dòng của 1 sản phẩm = tồn kho)'), c('san_pham_id', 'ID sản phẩm', 'int', ''), c('sku', 'SKU', 'text', ''), c('ten', 'Tên sản phẩm', 'text', ''), c('phan_loai', 'Phân loại', 'text', ''), c('ngay_nhap', 'Ngày nhập', 'date', ''),
      c('so_luong_nhap', 'Số lượng nhập', 'qty', ''), c('so_luong_con', 'Số lượng còn', 'qty', ''), c('tuoi_lo_ngay', 'Tuổi lô (ngày)', 'int', 'Số ngày từ ngày nhập đến hôm nay'), c('gia_von', 'Giá vốn hiện tại', 'money', ''), c('gia_tri_con', 'Giá trị còn', 'money', 'Số lượng còn × giá vốn')],
    sql: () => ({ text: `SELECT l.id AS lo_id, l.lot_sku AS lo_sku, p.id AS san_pham_id, p.sku, p.name AS ten, c.name AS phan_loai, l.received_date AS ngay_nhap, l.qty_received AS so_luong_nhap, l.qty_left AS so_luong_con,
        ((now() AT TIME ZONE '${VN}')::date - l.received_date::date)::int AS tuoi_lo_ngay, p.cost AS gia_von, round(l.qty_left * p.cost) AS gia_tri_con
        FROM product_lots l JOIN products p ON p.id = l.product_id LEFT JOIN categories c ON c.id = p.category_id WHERE l.qty_left > 0
        UNION ALL
        SELECT NULL::int, 'CHUA_THEO_LO', p.id, p.sku, p.name, c.name, NULL::text, NULL::int, p.stock - COALESCE(x.sl, 0), NULL::int, p.cost, round((p.stock - COALESCE(x.sl, 0)) * p.cost)
        FROM products p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN (SELECT product_id, SUM(qty_left) AS sl FROM product_lots GROUP BY product_id) x ON x.product_id = p.id WHERE p.stock - COALESCE(x.sl, 0) > 0`, args: [] }) },

  { key: 'tuoi_no_khach', title: 'TH_Tuoi_no_khach', group: 'tong_hop', range: false, desc: 'Công nợ khách theo từng đơn còn nợ và số ngày nợ (phân nhóm tuổi nợ).', order: 'so_ngay_no DESC, don_id',
    cols: [c('don_id', 'ID đơn', 'int', ''), c('ma_don', 'Mã đơn', 'text', ''), c('ngay_don', 'Ngày đơn', 'date', ''), c('khach_id', 'ID khách', 'int', ''), c('khach_ten', 'Tên khách', 'text', ''), c('sdt', 'Số điện thoại', 'text', ''), c('tong_tien', 'Tổng tiền', 'money', ''),
      c('da_thu', 'Đã thu', 'money', ''), c('con_no', 'Còn nợ', 'money', ''), c('so_ngay_no', 'Số ngày nợ', 'int', 'Từ ngày đơn đến hôm nay'), c('nhom_tuoi', 'Nhóm tuổi nợ', 'text', '0-7 ngày, 8-30 ngày, 31-60 ngày, Trên 60 ngày')],
    sql: () => ({ text: `SELECT o.id AS don_id, o.code AS ma_don, to_char(${D('o.created_at')}, 'YYYY-MM-DD') AS ngay_don, o.customer_id AS khach_id, o.customer_name AS khach_ten, o.phone AS sdt, o.total AS tong_tien, LEAST(o.paid, o.total) AS da_thu, o.total - o.paid AS con_no,
        ((now() AT TIME ZONE '${VN}')::date - (${D('o.created_at')})::date)::int AS so_ngay_no,
        CASE WHEN ((now() AT TIME ZONE '${VN}')::date - (${D('o.created_at')})::date) <= 7 THEN '0-7 ngày' WHEN ((now() AT TIME ZONE '${VN}')::date - (${D('o.created_at')})::date) <= 30 THEN '8-30 ngày' WHEN ((now() AT TIME ZONE '${VN}')::date - (${D('o.created_at')})::date) <= 60 THEN '31-60 ngày' ELSE 'Trên 60 ngày' END AS nhom_tuoi
        FROM orders o WHERE ${DEBT} AND o.total > o.paid`, args: [] }) },

  { key: 'tuoi_no_ncc', title: 'TH_Tuoi_no_NCC', group: 'tong_hop', range: false, desc: 'Công nợ phải trả nhà cung cấp theo từng đơn nhập còn nợ và số ngày nợ.', order: 'so_ngay_no DESC, don_nhap_id',
    cols: [c('don_nhap_id', 'ID đơn nhập', 'int', ''), c('ma_don_nhap', 'Mã đơn nhập', 'text', ''), c('ngay_nhap', 'Ngày nhập', 'date', ''), c('ncc_id', 'ID nhà cung cấp', 'int', ''), c('ncc_ten', 'Nhà cung cấp', 'text', ''), c('tong_tien', 'Tổng tiền', 'money', ''),
      c('da_tra', 'Đã trả', 'money', ''), c('con_no', 'Còn nợ', 'money', ''), c('so_ngay_no', 'Số ngày nợ', 'int', ''), c('nhom_tuoi', 'Nhóm tuổi nợ', 'text', '')],
    sql: () => ({ text: `SELECT s.id AS don_nhap_id, s.code AS ma_don_nhap, to_char(${D('s.created_at')}, 'YYYY-MM-DD') AS ngay_nhap, s.supplier_id AS ncc_id, COALESCE(sp.name, NULLIF(s.supplier, '')) AS ncc_ten, s.total AS tong_tien, s.paid AS da_tra, s.total - s.paid AS con_no,
        ((now() AT TIME ZONE '${VN}')::date - (${D('s.created_at')})::date)::int AS so_ngay_no,
        CASE WHEN ((now() AT TIME ZONE '${VN}')::date - (${D('s.created_at')})::date) <= 7 THEN '0-7 ngày' WHEN ((now() AT TIME ZONE '${VN}')::date - (${D('s.created_at')})::date) <= 30 THEN '8-30 ngày' WHEN ((now() AT TIME ZONE '${VN}')::date - (${D('s.created_at')})::date) <= 60 THEN '31-60 ngày' ELSE 'Trên 60 ngày' END AS nhom_tuoi
        FROM stock_ins s LEFT JOIN suppliers sp ON sp.id = s.supplier_id WHERE s.total > s.paid`, args: [] }) },
];

const BY_KEY = new Map(DATASETS.map(d => [d.key, d]));
const meta = d => ({ key: d.key, title: d.title, group: d.group, range: d.range, desc: d.desc, columns: d.cols.map(([key, label, type, desc]) => ({ key, label, type, desc })) });

export function registerExportRoutes(app, need) {
  const admin = need('admin');
  // Danh sách hạng mục + mô tả từng cột (dùng làm Từ điển dữ liệu). Đặt TRƯỚC route :key.
  app.get('/api/export/catalog', admin, (req, res) => res.json({ datasets: DATASETS.map(meta) }));
  // Một trang dữ liệu của 1 hạng mục: ?from=YYYY-MM-DD&to=YYYY-MM-DD&offset=0&limit=1000
  app.get('/api/export/:key', admin, async (req, res) => {
    const d = BY_KEY.get(req.params.key); if (!d) throw new HttpError(404, 'Không có hạng mục này');
    const r = {};
    for (const k of ['from', 'to']) if (d.range && req.query[k]) { if (!DAY_RE.test(req.query[k]) || Number.isNaN(Date.parse(req.query[k]))) throw new HttpError(400, 'Ngày không hợp lệ (dạng YYYY-MM-DD)'); r[k] = req.query[k]; }
    const offset = int(req.query.offset ?? 0, 'offset', 0, 1e7), limit = int(req.query.limit ?? 1000, 'limit', 1, 1000);
    const q = d.sql(r);
    const rows = await req.db.all(`SELECT * FROM (${q.text}) q ORDER BY ${d.order} LIMIT ? OFFSET ?`, ...q.args, limit, offset);
    const out = { key: d.key, offset, rows, next: rows.length === limit ? offset + limit : null };
    if (offset === 0) out.total = (await req.db.get(`SELECT COUNT(*) AS n FROM (${q.text}) q`, ...q.args)).n;
    res.json(out);
  });
}
