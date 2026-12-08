// Mở database SQLite, tạo bảng, tạo tài khoản admin đầu tiên và các hàm dùng chung.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}

export function verifyPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  const a = Buffer.from(hash, 'hex');
  const b = crypto.scryptSync(pw, salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function openDb(file = process.env.DB_FILE || join(here, 'data', 'cuahang.db')) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  const schema = readFileSync(join(here, 'schema.sql'), 'utf8');
  const hasData = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  const ver = hasData ? db.prepare('PRAGMA user_version').get().user_version : SCHEMA_VERSION;
  if (ver < 1) rebuild(db, schema, ['users', 'orders', 'order_items', 'stock_moves']);
  else if (ver < 3) rebuild(db, schema, ['stock_moves']); // v3: thêm lý do tra_hang / tra_ncc vào ràng buộc
  if (ver < 5) addColumns(db);
  db.exec(schema);
  if (ver < 2) addLotRemaining(db);
  if (ver < SCHEMA_VERSION) console.log('Đã nâng cấp database lên phiên bản', SCHEMA_VERSION);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);

  if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
    const pw = process.env.ADMIN_PASSWORD || 'admin123';
    db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)')
      .run('admin', hashPassword(pw), 'Quản trị viên', 'admin');
    if (process.env.SEED_DEMO !== '0') seedDemo(db);
    if (!process.env.ADMIN_PASSWORD) console.log('Đã tạo tài khoản admin mặc định (xem README) — hãy đổi mật khẩu ngay.');
  }
  return db;
}

const SCHEMA_VERSION = 5;

// Nâng cấp database bản cũ: dựng lại các bảng có ràng buộc CHECK / cột mới, giữ nguyên dữ liệu.
function rebuild(db, schema, tables) {
  const createSql = name => schema.split(';').find(s => s.includes(`CREATE TABLE IF NOT EXISTS ${name} (`));
  db.exec('PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON;'); // không để SQLite sửa khóa ngoại sang bảng _old
  tx(db, () => {
    for (const t of tables) {
      db.exec(`ALTER TABLE ${t} RENAME TO ${t}_old`);
      db.exec(createSql(t));
      const keep = new Set(db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name));
      const cols = db.prepare(`PRAGMA table_info(${t}_old)`).all().map(c => c.name).filter(c => keep.has(c)).join(', ');
      db.exec(`INSERT INTO ${t} (${cols}) SELECT ${cols} FROM ${t}_old`);
      db.exec(`DROP TABLE ${t}_old`);
    }
  });
  db.exec('PRAGMA legacy_alter_table = OFF; PRAGMA foreign_keys = ON;');
}

// v3: cột mới cho phân loại sản phẩm và đơn nhập hàng (phí ship, thanh toán, NCC). v4: thứ tự sắp xếp.
function addColumns(db) {
  const add = (table, col, def) => {
    if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table)) return;
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  add('products', 'category_id', 'INTEGER REFERENCES categories(id) ON DELETE SET NULL');
  add('stock_ins', 'code', 'TEXT');
  add('stock_ins', 'supplier_id', 'INTEGER REFERENCES suppliers(id) ON DELETE SET NULL');
  for (const c of ['goods_total', 'ship_fee', 'total', 'paid']) add('stock_ins', c, 'INTEGER NOT NULL DEFAULT 0');
  add('categories', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
  add('products', 'sort_order', 'INTEGER NOT NULL DEFAULT 0');
  add('products', 'market_price', 'INTEGER NOT NULL DEFAULT 0 CHECK (market_price IN (0,1))'); // v5
}

// v2: mỗi lô có số lượng còn lại (qty_left) để xuất hàng theo lô, nhập trước xuất trước.
// Tồn hiện có được chia cho các lô mới nhất trước (giả định hàng cũ đã bán trước), phần dư là hàng chưa theo lô.
function addLotRemaining(db) {
  if (!db.prepare('PRAGMA table_info(product_lots)').all().some(c => c.name === 'qty_left'))
    db.exec('ALTER TABLE product_lots ADD COLUMN qty_left INTEGER NOT NULL DEFAULT 0 CHECK (qty_left >= 0)');
  tx(db, () => {
    const set = db.prepare('UPDATE product_lots SET qty_left = ? WHERE id = ?');
    for (const p of db.prepare('SELECT id, stock FROM products').all()) {
      let rest = p.stock;
      for (const l of db.prepare('SELECT id, qty_received FROM product_lots WHERE product_id = ? ORDER BY received_date DESC, id DESC').all(p.id)) {
        const n = Math.max(0, Math.min(l.qty_received, rest));
        set.run(n, l.id); rest -= n;
      }
    }
  });
}

// Ngày hôm nay theo giờ Việt Nam (UTC+7): YYYY-MM-DD.
export const vnDate = (d = new Date()) => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10);

// Lấy hoặc tạo lô nhập của sản phẩm cho ngày hôm nay, cộng dồn số lượng nhập. SKU lô = SKU-YYMMDD.
export function ensureLot(db, productId, qty, date = vnDate()) {
  const p = db.prepare('SELECT sku FROM products WHERE id = ?').get(productId);
  if (!p) throw new HttpError(400, 'Sản phẩm không tồn tại');
  const lotSku = `${p.sku}-${date.slice(2).replaceAll('-', '')}`;
  db.prepare(`INSERT INTO product_lots (product_id, lot_sku, received_date, qty_received, qty_left) VALUES (?,?,?,?,?)
              ON CONFLICT (product_id, received_date) DO UPDATE SET qty_received = qty_received + excluded.qty_received,
                                                                    qty_left = qty_left + excluded.qty_left`)
    .run(productId, lotSku, date, qty, qty);
  return db.prepare('SELECT * FROM product_lots WHERE product_id = ? AND received_date = ?').get(productId, date);
}

function seedDemo(db) {
  const add = db.prepare('INSERT INTO products (sku, barcode, name, unit, price, cost, low_stock) VALUES (?,?,?,?,?,?,?)');
  for (const [sku, barcode, name, unit, price, cost, min, qty] of [
    ['BO01', null, 'Ba chỉ bò Mỹ cắt lát', 'kg', 260000, 210000, 10, 25],
    ['HEO01', null, 'Ba chỉ heo tẩm ướp', 'kg', 180000, 135000, 10, 30],
    ['NAM01', null, 'Nấm kim châm', 'gói', 12000, 8000, 20, 60],
    ['LAU01', null, 'Nước lẩu Thái cô đặc', 'gói', 35000, 22000, 15, 8],
    ['NG01', '8934588012112', 'Nước ngọt lon 330ml', 'lon', 10000, 7000, 48, 120],
    ['XOT01', null, 'Sốt chấm BBQ', 'chai', 45000, 28000, 10, 0],
  ]) {
    const id = add.run(sku, barcode, name, unit, price, cost, min).lastInsertRowid;
    if (qty) {
      const lot = ensureLot(db, id, qty);
      moveStock(db, id, qty, 'nhap_kho', { lotId: lot.id, note: 'Dữ liệu mẫu' });
    }
  }
}

// Chạy fn trong 1 transaction ghi. Lỗi thì rollback toàn bộ.
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Đổi tồn kho 1 sản phẩm và ghi lịch sử. Phải gọi bên trong tx().
export function moveStock(db, productId, delta, reason, { orderId = null, stockInId = null, lotId = null, note = '', userId = null } = {}) {
  const p = db.prepare('SELECT stock, name, cost FROM products WHERE id = ?').get(productId);
  if (!p) throw new HttpError(400, 'Sản phẩm không tồn tại');
  const balance = p.stock + delta;
  if (balance < 0) throw new HttpError(409, `Không đủ hàng: ${p.name} (còn ${p.stock})`);
  if (delta < 0) lotId = takeFromLots(db, productId, p.stock, -delta, lotId) ?? lotId;
  db.prepare("UPDATE products SET stock = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(balance, productId);
  db.prepare(`INSERT INTO stock_moves (product_id, delta, balance_after, reason, order_id, stock_in_id, lot_id, unit_cost, note, user_id)
              VALUES (?,?,?,?,?,?,?,?,?,?)`).run(productId, delta, balance, reason, orderId, stockInId, lotId, p.cost, note, userId);
  return balance;
}

// Xuất kho theo lô: lô được quét (nếu có) trước, rồi hàng chưa theo lô, rồi các lô cũ nhất (FIFO).
// Trả về lô đầu tiên bị trừ để ghi vào lịch sử kho.
// shortcut: hàng hoàn kho (hủy đơn, kiểm kho tăng) vào nhóm "chưa theo lô", không trả về đúng lô cũ; đủ cho truy xuất theo ngày nhập.
function takeFromLots(db, productId, stock, need, preferLotId) {
  const lots = db.prepare('SELECT id, qty_left FROM product_lots WHERE product_id = ? AND qty_left > 0 ORDER BY received_date, id').all(productId);
  const unlotted = stock - lots.reduce((s, l) => s + l.qty_left, 0);
  const take = db.prepare('UPDATE product_lots SET qty_left = qty_left - ? WHERE id = ?');
  let first = null;
  const pick = l => { const n = Math.min(need, l.qty_left); if (n > 0) { take.run(n, l.id); l.qty_left -= n; need -= n; first ??= l.id; } };
  const preferred = preferLotId && lots.find(l => l.id === preferLotId);
  if (preferred) pick(preferred);
  need -= Math.min(need, Math.max(0, unlotted));
  for (const l of lots) { if (!need) break; pick(l); }
  return first;
}

// Trừ (sign = -1) hoặc hoàn (sign = +1) kho cho cả đơn theo số lượng giao thực tế.
export function applyOrderStock(db, orderId, sign, reason, userId) {
  const rows = db.prepare('SELECT product_id, SUM(qty) AS qty FROM order_items WHERE order_id = ? GROUP BY product_id HAVING SUM(qty) > 0').all(orderId);
  for (const r of rows) moveStock(db, r.product_id, sign * r.qty, reason, { orderId, userId });
}
