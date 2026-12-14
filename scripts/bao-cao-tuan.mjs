// Báo cáo kho + khách đặt hàng trong 7 ngày gần nhất kèm đề xuất quy trình: node scripts/bao-cao-tuan.mjs [--den YYYY-MM-DD]
// Đọc dữ liệu bằng tài khoản CHỈ-ĐỌC backup_ro (như sao lưu), ghi file HTML vào Documents\KengBBQ-BaoCao\ rồi in đường dẫn.
// Việc gửi Gmail do tác vụ tự động của Claude làm (kết nối Gmail), script này không gửi thư.
import pg from 'pg';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const CRED = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'KengBBQ', 'backup-credentials.json');
const OUT = process.env.KENG_REPORT_DIR || join(homedir(), 'Documents', 'KengBBQ-BaoCao');
const vnDay = t => new Date(new Date(t).getTime() + 7 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const denArg = process.argv.indexOf('--den');
const to = denArg > 0 ? process.argv[denArg + 1] : addDays(vnDay(Date.now()), -1); // mặc định đến hết hôm qua (chạy sáng thứ 2 = tuần thứ 2 → chủ nhật)
const from = addDays(to, -6), pFrom = addDays(to, -13), pTo = addDays(to, -7);
const inR = (t, a, b) => { const d = vnDay(t); return d >= a && d <= b; };

const fileArg = process.argv.indexOf('--file'); // đọc từ file sao lưu / dữ liệu mẫu thay vì database (dùng để thử)
let T = {};
if (fileArg > 0) { const j = JSON.parse(readFileSync(process.argv[fileArg + 1], 'utf8')); T = j.tables ?? j; } else {
const c = JSON.parse(readFileSync(CRED, 'utf8'));
const client = new pg.Client({ host: c.host, port: c.port, database: c.database, user: c.user, password: c.password, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 20000 });
await client.connect();
const dump = async t => { const rows = []; let after = 0; for (;;) { const { rows: [{ r }] } = await client.query('select public.backup_dump($1, $2, $3) as r', [t, after, 2000]); rows.push(...r); if (r.length < 2000) break; after = r.at(-1).id; } return rows; };
try { for (const t of ['products', 'categories', 'orders', 'order_items', 'stock_ins', 'stock_in_items', 'stock_moves', 'product_lots', 'suppliers', 'payments', 'cash_entries', 'app_settings']) T[t] = await dump(t); } finally { await client.end().catch(() => {}); }
}
for (const k of ['products', 'categories', 'orders', 'order_items', 'stock_ins', 'stock_in_items', 'stock_moves', 'product_lots', 'suppliers', 'payments', 'cash_entries', 'app_settings']) T[k] ??= [];

const prod = new Map(T.products.map(p => [p.id, p])), cat = new Map(T.categories.map(x => [x.id, x.name]));
const ord = new Map(T.orders.map(o => [o.id, o]));
const REV = o => o && ['hoan_thanh', 'da_giao'].includes(o.status);
const doneAt = o => (o.channel === 'online' ? o.updated_at : o.created_at); // đơn online tính ngày giao (giống Dashboard)
const money = n => Math.round(n).toLocaleString('vi-VN') + ' ₫';
const q = n => Number(Math.round(n * 1000) / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 3 });
const pct = (a, b) => (b ? `${a >= b ? '▲' : '▼'} ${Math.abs(Math.round((a - b) / b * 100))}% so với tuần trước` : 'tuần trước chưa có số liệu');
const esc = s => String(s ?? '').replace(/[&<>]/g, x => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[x]));

// ---- bán hàng
const lines = T.order_items.map(i => ({ ...i, o: ord.get(i.order_id) })).filter(i => REV(i.o));
const sales = (a, b) => lines.filter(i => inR(doneAt(i.o), a, b));
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
const rev = arr => sum(arr, i => Math.round(i.price * i.qty)), prof = arr => sum(arr, i => Math.round((i.price - i.cost) * i.qty));
const wk = sales(from, to), pw = sales(pFrom, pTo);
const nOrders = (a, b) => new Set(sales(a, b).map(i => i.order_id));
const byProduct = (arr) => { const m = new Map(); for (const i of arr) { const r = m.get(i.product_id) ?? { id: i.product_id, name: i.name, qty: 0, rev: 0, orders: new Set() }; r.qty += i.qty; r.rev += Math.round(i.price * i.qty); r.orders.add(i.order_id); m.set(i.product_id, r); } return [...m.values()].sort((a, b) => b.rev - a.rev); };
const topAll = byProduct(wk).slice(0, 10);
const onlineOrders = T.orders.filter(o => o.channel === 'online' && o.status !== 'da_huy' && inR(o.created_at, from, to));
const onlineIds = new Set(onlineOrders.map(o => o.id));
const topOnline = byProduct(T.order_items.filter(i => onlineIds.has(i.order_id)).map(i => ({ ...i, qty: i.ordered_qty ?? i.qty }))).sort((a, b) => b.qty - a.qty).slice(0, 10);
const short = T.order_items.filter(i => onlineIds.has(i.order_id) && i.ordered_qty != null && i.ordered_qty > i.qty);
const cancelled = T.orders.filter(o => o.status === 'da_huy' && inR(o.updated_at, from, to));

// ---- kho
const mv = T.stock_moves.filter(m => inR(m.created_at, from, to));
const sumR = (r, f = m => m.delta) => sum(mv.filter(m => r.includes(m.reason)), f);
const inboundItems = T.stock_in_items.map(i => ({ ...i, s: T.stock_ins.find(s => s.id === i.stock_in_id) })).filter(i => i.s && inR(i.s.created_at, from, to));
const imp = new Map(); for (const i of inboundItems) { const r = imp.get(i.product_id) ?? { name: prod.get(i.product_id)?.name ?? '?', unit: prod.get(i.product_id)?.unit ?? '', qty: 0, val: 0 }; r.qty += i.qty; r.val += Math.round(i.qty * i.cost); imp.set(i.product_id, r); }
const impList = [...imp.values()].sort((a, b) => b.val - a.val);
const written = mv.filter(m => m.reason === 'huy_hang'), writtenVal = sum(written, m => Math.round(-m.delta * (m.unit_cost ?? 0)));
const adj = mv.filter(m => m.reason === 'dieu_chinh');
const active = T.products.filter(p => p.active === 1);
const stockVal = sum(T.products, p => Math.round(p.stock * p.cost));
const low = active.filter(p => p.stock <= p.low_stock).sort((a, b) => a.stock - b.stock);
const lastSold = new Map(); for (const i of lines) { const d = vnDay(doneAt(i.o)); if (d > (lastSold.get(i.product_id) ?? '')) lastSold.set(i.product_id, d); }
const dead = active.filter(p => p.stock > 0 && (lastSold.get(p.id) ?? '0000') < addDays(to, -29)).sort((a, b) => b.stock * b.cost - a.stock * a.cost);
const oldLots = T.product_lots.filter(l => l.qty_left > 0 && l.received_date < addDays(to, -13)).sort((a, b) => a.received_date.localeCompare(b.received_date));
const custDebt = sum(T.orders.filter(o => o.status !== 'da_huy' && o.status !== 'cho_xac_nhan'), o => Math.max(0, o.total - o.paid)), supDebt = sum(T.stock_ins, s => Math.max(0, (s.total ?? 0) - (s.paid ?? 0)));

// ---- thu chi: sổ tiền hợp nhất = tiền hệ thống tự ghi (payments) + phiếu thu chi lập tay (cash_entries), giống trang Thu chi
const LABEL = { ban_quay: 'Bán hàng tại quầy', nhap_hang: 'Thanh toán nhập hàng', cong_no_thu: 'Thu nợ / thanh toán đơn của khách', cong_no_chi: 'Trả nợ nhà cung cấp', hoan_chi: 'Hoàn tiền trả hàng cho khách', hoan_thu: 'Nhà cung cấp hoàn tiền khi trả hàng' };
const ledger = [
  ...T.payments.map(p => ({ kind: p.kind, cat: p.source === 'ban_quay' ? LABEL.ban_quay : p.source === 'nhap_hang' ? LABEL.nhap_hang : p.source === 'hoan_tien' ? (p.kind === 'chi' ? LABEL.hoan_chi : LABEL.hoan_thu) : p.kind === 'thu' ? LABEL.cong_no_thu : LABEL.cong_no_chi, amount: p.amount, at: p.created_at, method: 'tien_mat' })),
  ...T.cash_entries.map(e => ({ kind: e.kind, cat: e.category_name || (e.kind === 'thu' ? 'Thu khác' : 'Chi khác'), amount: e.amount, at: e.entry_at, method: e.method }))];
const cf = (a, b) => ledger.filter(x => inR(x.at, a, b));
const cfSum = (arr, k) => sum(arr.filter(x => x.kind === k), x => x.amount);
const cfWk = cf(from, to), cfPw = cf(pFrom, pTo);
const thu = cfSum(cfWk, 'thu'), chi = cfSum(cfWk, 'chi'), pThu = cfSum(cfPw, 'thu'), pChi = cfSum(cfPw, 'chi');
const byCat = k => { const m = new Map(); for (const x of cfWk.filter(x => x.kind === k)) m.set(x.cat, (m.get(x.cat) ?? 0) + x.amount); return [...m].sort((a, b) => b[1] - a[1]); };
const opening = T.app_settings.find(s => s.key === 'cash_opening')?.value;
const balance = opening?.as_of && to >= opening.as_of ? (opening.tien_mat ?? 0) + (opening.chuyen_khoan ?? 0) + sum(cf(opening.as_of, to), x => (x.kind === 'thu' ? x.amount : -x.amount)) : null;

// ---- theo từng chi nhánh (= từng tài khoản khách hàng): số đơn, SL khách nhập, tiền bán, công nợ, top 10 mặt hàng
const custName = new Map(); for (const o of T.orders) if (o.customer_id) custName.set(o.customer_id, o.customer_name || `Khách #${o.customer_id}`);
const debtOf = new Map(); for (const o of T.orders) if (o.customer_id && o.status !== 'da_huy' && o.status !== 'cho_xac_nhan') debtOf.set(o.customer_id, (debtOf.get(o.customer_id) ?? 0) + Math.max(0, o.total - o.paid));
const custLines = (id, a, b) => sales(a, b).filter(i => i.o.customer_id === id);
const branches = [...custName.keys()].map(id => { const w = custLines(id, from, to), p = custLines(id, pFrom, pTo);
  return { id, name: custName.get(id), orders: new Set(w.map(i => i.order_id)).size, qty: sum(w, i => i.qty), rev: rev(w), pRev: rev(p), debt: debtOf.get(id) ?? 0, top: byProduct(w).slice(0, 10) }; })
  .filter(b => b.orders || b.debt > 0 || b.pRev > 0).sort((a, b) => b.rev - a.rev || b.debt - a.debt);

// ---- đề xuất
const tips = [];
const soldQty = new Map(byProduct(wk).map(r => [r.id, r.qty]));
for (const p of active) { const s = soldQty.get(p.id) ?? 0; if (!s) continue; const perDay = s / 7, days = p.stock / perDay;
  if (days < 3) tips.push(`<b>Nhập thêm ${esc(p.name)}</b>: tuần qua bán ${q(s)} ${esc(p.unit)} (~${(Math.round(perDay * 10) / 10).toLocaleString('vi-VN')}/ngày), tồn ${q(p.stock)} chỉ đủ ~${(Math.round(days * 10) / 10).toLocaleString('vi-VN')} ngày. Gợi ý nhập khoảng ${q(Math.max(0, perDay * 7 - p.stock))} ${esc(p.unit)} cho tuần tới.`); }
if (dead.length) tips.push(`<b>Giảm nhập / đẩy bán ${dead.slice(0, 3).map(p => esc(p.name)).join(', ')}</b>: có tồn nhưng không bán được trong 30 ngày (đang chôn ${money(sum(dead, p => Math.round(p.stock * p.cost)))} vốn). Cân nhắc khuyến mãi hoặc ngừng nhập.`);
if (oldLots.length) tips.push(`<b>Bán lô cũ trước (FIFO)</b>: ${oldLots.length} lô nhập hơn 2 tuần vẫn còn hàng (cũ nhất ${esc(oldLots[0].lot_sku)}). Với hàng tươi, kiểm hạn dùng và xếp ra bán ngay.`);
if (writtenVal > 0) tips.push(`<b>Hao hụt do hủy hàng ${money(writtenVal)}</b>${rev(wk) ? ` (${(writtenVal / rev(wk) * 100).toFixed(1)}% doanh thu)` : ''}: nhập ít hơn nhưng nhiều lần hơn với hàng tươi, và ghi rõ lý do hủy để tìm nguyên nhân.`);
if (adj.length) tips.push(`<b>Có ${adj.length} lần kiểm kho điều chỉnh</b> (chênh ${q(sum(adj, m => Math.abs(m.delta)))} đơn vị): kiểm kho cuối mỗi tuần cho nhóm hàng chênh nhiều để phát hiện thất thoát sớm.`);
if (short.length) tips.push(`<b>${short.length} dòng khách đặt bị giao thiếu</b> (đặt nhiều hơn tồn lúc xác nhận): ưu tiên nhập đủ các món khách hay đặt online (xem bảng bên dưới).`);
if (cancelled.length) tips.push(`<b>${cancelled.length} đơn bị hủy</b>: xem lại lý do (hết hàng, giao chậm?) để giảm.`);
if (custDebt > 0) tips.push(`<b>Khách còn nợ ${money(custDebt)}</b>${supDebt ? `, bạn còn nợ nhà cung cấp ${money(supDebt)}` : ''}: đặt lịch nhắc thu nợ mỗi tuần.`);
if (chi > thu && chi > 0) tips.push(`<b>Tuần này chi nhiều hơn thu ${money(chi - thu)}</b>${byCat('chi')[0] ? `; khoản chi lớn nhất là "${esc(byCat('chi')[0][0])}" (${money(byCat('chi')[0][1])})` : ''}: xem lại khoản chi và thời điểm nhập hàng.`);
const bigDebt = branches.filter(b => b.debt > 0).sort((a, b) => b.debt - a.debt)[0];
if (bigDebt) tips.push(`<b>Chi nhánh nợ nhiều nhất: ${esc(bigDebt.name)} ${money(bigDebt.debt)}</b>: nhắc thanh toán trước khi giao đơn tiếp theo.`);
const quiet = branches.filter(b => !b.orders && b.pRev > 0);
if (quiet.length) tips.push(`<b>${quiet.map(b => esc(b.name)).join(', ')} tuần này không đặt hàng</b> (tuần trước có đặt): liên hệ hỏi nhu cầu.`);
if (!tips.length) tips.push('Tuần này chưa có điểm bất thường cần xử lý.');

// ---- HTML
const th = 'style="text-align:left;padding:6px 8px;background:#5b3a29;color:#fff;font-size:13px"', td = 'style="padding:6px 8px;border-bottom:1px solid #eadfd2;font-size:13px"', tdr = 'style="padding:6px 8px;border-bottom:1px solid #eadfd2;font-size:13px;text-align:right"';
const table = (head, rows) => rows.length ? `<table style="border-collapse:collapse;width:100%;margin:6px 0 16px"><tr>${head.map(h => `<th ${th}>${h}</th>`).join('')}</tr>${rows.map(r => `<tr>${r.map((v, i) => `<td ${i ? tdr : td}>${v}</td>`).join('')}</tr>`).join('')}</table>` : '<p style="color:#888;font-size:13px">Không có.</p>';
const h2 = t => `<h2 style="color:#5b3a29;font-size:16px;margin:18px 0 4px;border-bottom:2px solid #c9ad8f;padding-bottom:3px">${t}</h2>`;
const card = (l, v, s) => `<td style="padding:10px 12px;background:#fbf6ef;border:1px solid #eadfd2;border-radius:8px"><div style="font-size:12px;color:#777">${l}</div><div style="font-size:18px;font-weight:700;color:#5b3a29">${v}</div><div style="font-size:11px;color:#999">${s}</div></td>`;
const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:720px;margin:auto;color:#2a1f17">
<h1 style="color:#5b3a29;font-size:20px;margin-bottom:2px">Báo cáo tuần Kẻng BBQ</h1><div style="color:#777;font-size:13px">${from} → ${to} (so sánh với ${pFrom} → ${pTo})</div>
<table style="width:100%;border-spacing:6px;margin-top:8px"><tr>${card('Doanh thu', money(rev(wk)), pct(rev(wk), rev(pw)))}${card('Lợi nhuận gộp', money(prof(wk)), pct(prof(wk), prof(pw)))}${card('Số đơn', nOrders(from, to).size, `${onlineOrders.length} đơn khách đặt online`)}${card('Giá trị tồn kho', money(stockVal), `${active.length} sản phẩm đang bán`)}</tr></table>
${h2('Đề xuất cho tuần tới')}<ol style="font-size:13.5px;line-height:1.55;padding-left:20px">${tips.map(t => `<li style="margin-bottom:5px">${t}</li>`).join('')}</ol>
${h2('Số lượng nhập hàng trong tuần')}<p style="font-size:13px;margin:2px 0">${T.stock_ins.filter(s => inR(s.created_at, from, to)).length} phiếu nhập · tổng ${money(sum(impList, r => r.val))}</p>
${table(['Sản phẩm', 'Số lượng nhập', 'Giá trị nhập'], impList.slice(0, 12).map(r => [esc(r.name), `${q(r.qty)} ${esc(r.unit)}`, money(r.val)]))}
${h2('Sản phẩm khách đặt nhiều nhất (đặt online)')}
${table(['Sản phẩm', 'Số lượng đặt', 'Số đơn'], topOnline.map(r => [esc(r.name), q(r.qty), r.orders.size]))}
${h2('Bán chạy nhất tuần (cả quầy và online)')}
${table(['Sản phẩm', 'Số lượng', 'Doanh thu'], topAll.map(r => [esc(r.name), q(r.qty), money(r.rev)]))}
${h2('Phân tích từng chi nhánh / khách hàng')}
${table(['Chi nhánh', 'Số đơn', 'SL khách nhập', 'Tiền bán', 'so tuần trước', 'Công nợ'], branches.map(b => [esc(b.name), b.orders, q(b.qty), money(b.rev), b.pRev ? (b.rev >= b.pRev ? '▲ ' : '▼ ') + Math.abs(Math.round((b.rev - b.pRev) / b.pRev * 100)) + '%' : '—', b.debt ? `<b style="color:#b5391f">${money(b.debt)}</b>` : '0']))}
${branches.filter(b => b.top.length).slice(0, 12).map(b => `<div style="font-size:13px;font-weight:700;color:#5b3a29;margin-top:8px">${esc(b.name)} · top ${b.top.length} mặt hàng bán chạy</div>` + table(['Mặt hàng', 'Số lượng', 'Tiền bán'], b.top.map(r => [esc(r.name), q(r.qty), money(r.rev)]))).join('')}
${h2('Kho')}
<p style="font-size:13px;line-height:1.6;margin:2px 0">Nhập kho <b>${q(sumR(['nhap_kho']))}</b> · Xuất bán <b>${q(-sumR(['ban_quay', 'don_online']))}</b> · Khách trả hàng <b>${q(sumR(['tra_hang']))}</b> · Hủy hàng <b>${q(-sumR(['huy_hang']))}</b> (${money(writtenVal)}) · Kiểm kho chênh <b>${adj.length}</b> lần</p>
${h2('Thu chi trong tuần')}
<table style="width:100%;border-spacing:6px"><tr>${card('Tổng thu', money(thu), pct(thu, pThu))}${card('Tổng chi', money(chi), pct(chi, pChi))}${card('Thu − chi', money(thu - chi), thu >= chi ? 'dòng tiền dương' : 'dòng tiền âm')}${card('Số dư cuối tuần', balance === null ? 'chưa có' : money(balance), balance === null ? 'nhập số dư đầu kỳ ở trang Thu chi' : 'tiền mặt + chuyển khoản')}</tr></table>
${table(['Khoản thu', 'Số tiền'], byCat('thu').map(([k, v]) => [esc(k), money(v)]))}
${table(['Khoản chi', 'Số tiền'], byCat('chi').map(([k, v]) => [esc(k), money(v)]))}
<p style="color:#999;font-size:11px;margin:0">Tiền bán hàng, nhập hàng và công nợ do hệ thống tự ghi được tính vào tiền mặt; muốn ghi chuyển khoản hãy lập phiếu ở trang Thu chi.</p>
${h2('Cần chú ý')}
${table(['Hàng dưới mức tồn tối thiểu', 'Tồn', 'Tối thiểu'], low.slice(0, 15).map(p => [esc(p.name), q(p.stock), q(p.low_stock)]))}
${dead.length ? table(['Tồn nhưng 30 ngày chưa bán', 'Tồn', 'Vốn đang chôn'], dead.slice(0, 8).map(p => [esc(p.name), q(p.stock), money(p.stock * p.cost)])) : ''}
<p style="color:#999;font-size:11px;margin-top:18px">Báo cáo tự tạo từ dữ liệu TỔNG KHO. Doanh thu tính đơn Hoàn thành / Đã giao (đơn online theo ngày giao). Đề xuất dựa trên quy tắc đơn giản từ số liệu 7 ngày, hãy cân nhắc thêm tình hình thực tế.</p></div>`;
mkdirSync(OUT, { recursive: true });
const file = join(OUT, `bao-cao-tuan-${to}.html`);
writeFileSync(file, `<!DOCTYPE html><meta charset="utf-8"><title>Báo cáo tuần ${to}</title>` + html, 'utf8');
console.log(JSON.stringify({ file, subject: `Báo cáo tuần Kẻng BBQ ${from} → ${to}`, doanh_thu: rev(wk), don: nOrders(from, to).size, de_xuat: tips.length, thu, chi, so_du: balance }));
