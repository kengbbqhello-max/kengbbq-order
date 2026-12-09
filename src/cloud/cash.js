// Sổ thu chi (phiếu thu / phiếu chi lập tay) và báo cáo dòng tiền (gộp thêm tiền vào/ra tự động từ bán hàng, nhập hàng, công nợ, trả hàng).
import { HttpError, int, str } from './util.js';

const VN = 'Asia/Ho_Chi_Minh';
const vnDay = col => `to_char(${col} AT TIME ZONE '${VN}', 'YYYY-MM-DD')`;
const DAY_RE = /^\d{4}-\d\d-\d\d$/;
const todayVN = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const day = (v, name) => { const s = String(v ?? ''); if (!DAY_RE.test(s) || Number.isNaN(Date.parse(s))) throw new HttpError(400, `${name} không hợp lệ (dạng YYYY-MM-DD)`); return s; };

export const SOURCE_LABEL = { ban_quay: 'Bán hàng tại quầy', nhap_hang: 'Thanh toán nhập hàng', cong_no_thu: 'Thu nợ / thanh toán đơn của khách', cong_no_chi: 'Trả nợ nhà cung cấp',
  hoan_chi: 'Hoàn tiền trả hàng cho khách', hoan_thu: 'Nhà cung cấp hoàn tiền khi trả hàng' };

// Sổ tiền hợp nhất: tiền hệ thống tự ghi (payments) + phiếu thu chi lập tay (cash_entries). amount luôn dương, kind = thu | chi.
// Tiền từ bán hàng / công nợ hệ thống chưa phân biệt hình thức nên tính vào tiền mặt.
export const LEDGER = `(
  SELECT 'he_thong' AS nguon, p.kind, CASE WHEN p.source = 'ban_quay' THEN '${SOURCE_LABEL.ban_quay}' WHEN p.source = 'nhap_hang' THEN '${SOURCE_LABEL.nhap_hang}'
      WHEN p.source = 'hoan_tien' AND p.kind = 'chi' THEN '${SOURCE_LABEL.hoan_chi}' WHEN p.source = 'hoan_tien' THEN '${SOURCE_LABEL.hoan_thu}'
      WHEN p.kind = 'thu' THEN '${SOURCE_LABEL.cong_no_thu}' ELSE '${SOURCE_LABEL.cong_no_chi}' END AS danh_muc,
    'tien_mat' AS method, p.amount, p.created_at AS at, 'TT' || lpad(p.id::text, 6, '0') AS ma, p.note AS ghi_chu
  FROM payments p
  UNION ALL
  SELECT 'thu_cong', c.kind, c.category_name, c.method, c.amount, c.entry_at, c.code, c.note FROM cash_entries c
) l`;

const entryOf = (db, id) => db.get(`SELECT e.id, e.code, e.entry_at, e.kind, e.category_id, e.category_name, e.method, e.amount, e.counterparty, e.note, u.full_name AS user_name
                                    FROM cash_entries e LEFT JOIN users u ON u.id = e.user_id WHERE e.id = ?`, id);

async function entryInput(db, b, user, old) {
  const kind = b.kind ?? old?.kind;
  if (!['thu', 'chi'].includes(kind)) throw new HttpError(400, 'Chọn loại phiếu: thu hoặc chi');
  const amount = int(b.amount ?? old?.amount, 'Số tiền', 1, 1e12);
  const method = b.method ?? old?.method ?? 'tien_mat';
  if (!['tien_mat', 'chuyen_khoan'].includes(method)) throw new HttpError(400, 'Hình thức không hợp lệ');
  const cid = b.category_id ?? old?.category_id;
  const cat = cid && await db.get('SELECT id, kind, name FROM cash_categories WHERE id = ? AND active = 1', int(cid, 'Danh mục', 1));
  if (!cat) throw new HttpError(400, 'Chọn danh mục');
  if (cat.kind !== kind) throw new HttpError(400, `Danh mục "${cat.name}" không thuộc loại ${kind === 'thu' ? 'thu' : 'chi'}`);
  // Chỉ admin được chọn ngày khác hôm nay; nhân viên luôn lập phiếu vào thời điểm hiện tại.
  let at = null;
  if (user.role === 'admin' && b.entry_at) {
    if (!/^\d{4}-\d\d-\d\d(T\d\d:\d\d)?$/.test(String(b.entry_at)) || Number.isNaN(Date.parse(b.entry_at))) throw new HttpError(400, 'Ngày giờ không hợp lệ');
    at = String(b.entry_at).length === 10 ? b.entry_at + 'T12:00' : b.entry_at;
  }
  return { kind, amount, method, cat, at, counterparty: str(b.counterparty ?? old?.counterparty, 'đối tượng', { max: 200 }), note: str(b.note ?? old?.note, 'ghi chú', { max: 500 }) };
}

export function registerCashRoutes(app, need) {
  const staff = need('admin', 'nhan_vien'), admin = need('admin');

  // ---------- danh mục ----------
  app.get('/api/cash/categories', staff, async (req, res) =>
    res.json(await req.db.all('SELECT id, kind, name, sort_order, active FROM cash_categories ORDER BY kind DESC, sort_order, name')));
  app.post('/api/cash/categories', admin, async (req, res) => {
    const b = req.body ?? {}, name = str(b.name, 'tên danh mục', { required: true, max: 100 });
    if (!['thu', 'chi'].includes(b.kind)) throw new HttpError(400, 'Chọn loại danh mục: thu hoặc chi');
    if (await req.db.get('SELECT 1 AS x FROM cash_categories WHERE kind = ? AND lower(name) = lower(?)', b.kind, name)) throw new HttpError(409, `Danh mục "${name}" đã có`);
    const id = await req.db.insert('INSERT INTO cash_categories (kind, name, sort_order) VALUES (?,?,50)', b.kind, name);
    res.status(201).json(await req.db.get('SELECT id, kind, name, sort_order, active FROM cash_categories WHERE id = ?', id));
  });
  app.patch('/api/cash/categories/:id', admin, async (req, res) => {
    const id = int(req.params.id, 'id', 1), b = req.body ?? {};
    const c = await req.db.get('SELECT * FROM cash_categories WHERE id = ?', id); if (!c) throw new HttpError(404, 'Không tìm thấy danh mục');
    const name = b.name !== undefined ? str(b.name, 'tên danh mục', { required: true, max: 100 }) : c.name;
    if (await req.db.get('SELECT 1 AS x FROM cash_categories WHERE kind = ? AND lower(name) = lower(?) AND id <> ?', c.kind, name, id)) throw new HttpError(409, `Danh mục "${name}" đã có`);
    await req.db.run('UPDATE cash_categories SET name = ?, active = ? WHERE id = ?', name, b.active === undefined ? c.active : (b.active ? 1 : 0), id);
    res.json(await req.db.get('SELECT id, kind, name, sort_order, active FROM cash_categories WHERE id = ?', id));
  });

  // ---------- phiếu thu / chi ----------
  app.get('/api/cash/entries', staff, async (req, res) => {
    const where = [], args = [];
    if (req.query.from) { where.push(`${vnDay('e.entry_at')} >= ?`); args.push(day(req.query.from, 'Từ ngày')); }
    if (req.query.to) { where.push(`${vnDay('e.entry_at')} <= ?`); args.push(day(req.query.to, 'Đến ngày')); }
    if (['thu', 'chi'].includes(req.query.kind)) { where.push('e.kind = ?'); args.push(req.query.kind); }
    if (req.query.q) { const q = `%${str(req.query.q, 'từ khóa', { max: 100 })}%`; where.push('(e.category_name ILIKE ? OR e.counterparty ILIKE ? OR e.note ILIKE ? OR e.code ILIKE ?)'); args.push(q, q, q, q); }
    res.json(await req.db.all(`SELECT e.id, e.code, e.entry_at, e.kind, e.category_id, e.category_name, e.method, e.amount, e.counterparty, e.note, u.full_name AS user_name
                               FROM cash_entries e LEFT JOIN users u ON u.id = e.user_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                               ORDER BY e.entry_at DESC, e.id DESC LIMIT 500`, ...args));
  });
  app.post('/api/cash/entries', staff, async (req, res) => {
    const { db } = req, v = await entryInput(db, req.body ?? {}, req.user);
    const id = await db.tx(async t => {
      const id = v.at
        ? await t.insert(`INSERT INTO cash_entries (entry_at, kind, category_id, category_name, method, amount, counterparty, note, user_id) VALUES (?::timestamp AT TIME ZONE '${VN}', ?,?,?,?,?,?,?,?)`,
            v.at, v.kind, v.cat.id, v.cat.name, v.method, v.amount, v.counterparty, v.note, req.user.id)
        : await t.insert('INSERT INTO cash_entries (kind, category_id, category_name, method, amount, counterparty, note, user_id) VALUES (?,?,?,?,?,?,?,?)',
            v.kind, v.cat.id, v.cat.name, v.method, v.amount, v.counterparty, v.note, req.user.id);
      await t.run('UPDATE cash_entries SET code = ? WHERE id = ?', (v.kind === 'thu' ? 'PT' : 'PC') + String(id).padStart(6, '0'), id);
      return id;
    });
    res.status(201).json(await entryOf(db, id));
  });
  app.patch('/api/cash/entries/:id', admin, async (req, res) => {
    const { db } = req, id = int(req.params.id, 'id', 1), old = await db.get('SELECT * FROM cash_entries WHERE id = ?', id);
    if (!old) throw new HttpError(404, 'Không tìm thấy phiếu');
    const v = await entryInput(db, req.body ?? {}, req.user, old);
    await db.tx(async t => {
      await t.run('UPDATE cash_entries SET kind = ?, category_id = ?, category_name = ?, method = ?, amount = ?, counterparty = ?, note = ? WHERE id = ?',
        v.kind, v.cat.id, v.cat.name, v.method, v.amount, v.counterparty, v.note, id);
      if (v.at) await t.run(`UPDATE cash_entries SET entry_at = ?::timestamp AT TIME ZONE '${VN}' WHERE id = ?`, v.at, id);
      if (v.kind !== old.kind) await t.run('UPDATE cash_entries SET code = ? WHERE id = ?', (v.kind === 'thu' ? 'PT' : 'PC') + String(id).padStart(6, '0'), id);
    });
    res.json(await entryOf(db, id));
  });

  // ---------- số dư đầu kỳ ----------
  app.get('/api/cash/opening', admin, async (req, res) => res.json((await req.db.get("SELECT value FROM app_settings WHERE key = 'cash_opening'"))?.value ?? null));
  app.put('/api/cash/opening', admin, async (req, res) => {
    const b = req.body ?? {};
    const v = { as_of: day(b.as_of, 'Ngày chốt số dư'), tien_mat: int(b.tien_mat ?? 0, 'Tiền mặt', -1e12), chuyen_khoan: int(b.chuyen_khoan ?? 0, 'Ngân hàng', -1e12) };
    await req.db.run(`INSERT INTO app_settings (key, value, updated_at) VALUES ('cash_opening', ?::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`, JSON.stringify(v));
    res.json(v);
  });

  // ---------- báo cáo dòng tiền ----------
  app.get('/api/cash/report', admin, async (req, res) => {
    const { db } = req, today = todayVN();
    const from = req.query.from ? day(req.query.from, 'Từ ngày') : today.slice(0, 8) + '01', to = req.query.to ? day(req.query.to, 'Đến ngày') : today;
    if (from > to) throw new HttpError(400, 'Từ ngày phải trước đến ngày');
    const group = req.query.group === 'month' ? 'month' : 'day';
    const d = vnDay('l.at'), period = group === 'month' ? `substr(${d}, 1, 7)` : d;
    const byCategory = await db.all(`SELECT l.nguon, l.kind, l.danh_muc, l.method, SUM(l.amount) AS so_tien, COUNT(*) AS so_phieu FROM ${LEDGER}
                                     WHERE ${d} >= ? AND ${d} <= ? GROUP BY l.nguon, l.kind, l.danh_muc, l.method ORDER BY l.kind DESC, so_tien DESC`, from, to);
    const series = await db.all(`SELECT ${period} AS ky, SUM(CASE WHEN l.kind = 'thu' THEN l.amount ELSE 0 END) AS thu, SUM(CASE WHEN l.kind = 'chi' THEN l.amount ELSE 0 END) AS chi
                                 FROM ${LEDGER} WHERE ${d} >= ? AND ${d} <= ? GROUP BY ky ORDER BY ky`, from, to);
    const sum = k => byCategory.filter(r => r.kind === k).reduce((s, r) => s + r.so_tien, 0);
    const out = { from, to, group, totals: { thu: sum('thu'), chi: sum('chi'), net: sum('thu') - sum('chi') }, byCategory, series,
      he_thong: { thu: byCategory.filter(r => r.kind === 'thu' && r.nguon === 'he_thong').reduce((s, r) => s + r.so_tien, 0), chi: byCategory.filter(r => r.kind === 'chi' && r.nguon === 'he_thong').reduce((s, r) => s + r.so_tien, 0) },
      balances: null,
      note: 'Tiền từ bán hàng, nhập hàng, công nợ do hệ thống ghi tự động và được tính vào tiền mặt (chưa phân biệt hình thức). Muốn ghi nhận chuyển khoản, lập phiếu thu chi.' };
    const open = (await db.get("SELECT value FROM app_settings WHERE key = 'cash_opening'"))?.value;
    if (open?.as_of) {
      const net = async (a, b) => { const r = { tien_mat: 0, chuyen_khoan: 0 };
        for (const x of await db.all(`SELECT l.method, SUM(CASE WHEN l.kind = 'thu' THEN l.amount ELSE -l.amount END) AS n FROM ${LEDGER} WHERE ${d} >= ? AND ${d} <= ? GROUP BY l.method`, a, b)) r[x.method] = x.n;
        return r; };
      const add = (n, base) => ({ tien_mat: base.tien_mat + n.tien_mat, chuyen_khoan: base.chuyen_khoan + n.chuyen_khoan, tong: base.tien_mat + n.tien_mat + base.chuyen_khoan + n.chuyen_khoan });
      const prev = new Date(Date.parse(from) - 86400e3).toISOString().slice(0, 10);
      const base = { tien_mat: open.tien_mat, chuyen_khoan: open.chuyen_khoan };
      out.balances = { as_of: open.as_of, opening: add({ tien_mat: 0, chuyen_khoan: 0 }, base),
        start: from >= open.as_of ? add(from > open.as_of ? await net(open.as_of, prev) : { tien_mat: 0, chuyen_khoan: 0 }, base) : null,
        end: to >= open.as_of ? add(await net(open.as_of, to), base) : null };
    }
    res.json(out);
  });
}
