-- Lược đồ SQLite cho Tổng Kho Kẻng BBQ (1 kho).
-- Tiền: số nguyên VND. Thời gian: chuỗi ISO-8601 UTC.
-- Phân quyền: kiểm tra ở tầng API (SQLite không có RLS).
-- Không dùng dấu chấm phẩy trong chú thích: db.js tách file này theo dấu chấm phẩy khi nâng cấp.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,                       -- scrypt salt:hash
  full_name     TEXT NOT NULL,                       -- khách: tên khách / tên cửa hàng nhận hàng
  role          TEXT NOT NULL CHECK (role IN ('admin','kho','nhan_vien','khach')),
  phone         TEXT NOT NULL DEFAULT '',            -- khách: SĐT nhận hàng, nhập 1 lần
  address       TEXT NOT NULL DEFAULT '',            -- khách: địa chỉ giao, nhập 1 lần
  active        INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

-- Phân loại sản phẩm (VD: Thịt bò, Rau nấm, Nước chấm).
CREATE TABLE IF NOT EXISTS categories (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sort_order INTEGER NOT NULL DEFAULT 0              -- thứ tự hiển thị, nhỏ đứng trước
);

CREATE TABLE IF NOT EXISTS products (
  id         INTEGER PRIMARY KEY,
  sku        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  barcode    TEXT UNIQUE,                            -- NULL = dùng SKU làm mã vạch
  name       TEXT NOT NULL,
  unit       TEXT NOT NULL DEFAULT 'cái',
  price      INTEGER NOT NULL CHECK (price >= 0),
  cost       INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0),
  stock      INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  low_stock  INTEGER NOT NULL DEFAULT 5 CHECK (low_stock >= 0),   -- tồn tối thiểu (min), dưới mức này thì cảnh báo
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,             -- thứ tự trong phân loại, nhỏ đứng trước
  market_price INTEGER NOT NULL DEFAULT 0 CHECK (market_price IN (0,1))  -- 1 = giá theo thời giá: nhân viên nhập giá khi bán / nhập
);
CREATE INDEX IF NOT EXISTS products_name ON products(name);

CREATE TABLE IF NOT EXISTS suppliers (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  phone      TEXT NOT NULL DEFAULT '',
  address    TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Lô nhập: mỗi ngày nhập của 1 sản phẩm có 1 SKU lô riêng (SKU-YYMMDD) để in tem kèm ngày nhập.
CREATE TABLE IF NOT EXISTS product_lots (
  id            INTEGER PRIMARY KEY,
  product_id    INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  lot_sku       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  received_date TEXT NOT NULL,                       -- YYYY-MM-DD theo giờ Việt Nam
  qty_received  INTEGER NOT NULL DEFAULT 0,
  qty_left      INTEGER NOT NULL DEFAULT 0 CHECK (qty_left >= 0), -- còn lại trong kho của lô này (xuất FIFO)
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (product_id, received_date)
);
CREATE INDEX IF NOT EXISTS product_lots_product ON product_lots(product_id, received_date);

-- Đơn nhập hàng. total = tiền hàng + phí ship. Còn nợ nhà cung cấp = total - paid.
CREATE TABLE IF NOT EXISTS stock_ins (
  id          INTEGER PRIMARY KEY,
  supplier    TEXT NOT NULL DEFAULT '',            -- tên NCC (bản cũ / nhập tự do)
  note        TEXT NOT NULL DEFAULT '',
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  code        TEXT,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  goods_total INTEGER NOT NULL DEFAULT 0,
  ship_fee    INTEGER NOT NULL DEFAULT 0 CHECK (ship_fee >= 0),
  total       INTEGER NOT NULL DEFAULT 0,
  paid        INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS stock_in_items (
  id          INTEGER PRIMARY KEY,
  stock_in_id INTEGER NOT NULL REFERENCES stock_ins(id) ON DELETE CASCADE,
  product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  lot_id      INTEGER REFERENCES product_lots(id) ON DELETE SET NULL,
  qty         INTEGER NOT NULL CHECK (qty >= 0),     -- giảm khi trả hàng cho NCC
  cost        INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0)  -- giá nhập 1 đơn vị
);
CREATE INDEX IF NOT EXISTS stock_in_items_in ON stock_in_items(stock_in_id);

CREATE TABLE IF NOT EXISTS orders (
  id            INTEGER PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,
  channel       TEXT NOT NULL CHECK (channel IN ('quay','online')),
  status        TEXT NOT NULL CHECK (status IN
                  ('cho_xac_nhan','da_xac_nhan','dang_giao','da_giao','hoan_thanh','da_huy')),
  stock_taken   INTEGER NOT NULL DEFAULT 0 CHECK (stock_taken IN (0,1)),
  customer_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,   -- tài khoản khách đặt đơn online
  customer_name TEXT NOT NULL DEFAULT '',
  phone         TEXT NOT NULL DEFAULT '',
  address       TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  total         INTEGER NOT NULL CHECK (total >= 0),
  paid          INTEGER NOT NULL DEFAULT 0,
  token         TEXT UNIQUE,                         -- không còn dùng (bản cũ), giữ để tương thích
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status, created_at);
CREATE INDEX IF NOT EXISTS orders_channel ON orders(channel, created_at);
CREATE INDEX IF NOT EXISTS orders_customer ON orders(customer_id, created_at);

CREATE TABLE IF NOT EXISTS order_items (
  id          INTEGER PRIMARY KEY,
  order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  name        TEXT NOT NULL,
  sku         TEXT NOT NULL,
  price       INTEGER NOT NULL CHECK (price >= 0),
  cost        INTEGER NOT NULL DEFAULT 0,
  qty         INTEGER NOT NULL CHECK (qty >= 0),     -- số lượng giao thực tế (sau khi nhân viên xác nhận)
  ordered_qty INTEGER                                -- số lượng khách đặt ban đầu, NULL = bằng qty
);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS order_items_product ON order_items(product_id);

-- Sổ tăng/giảm tồn kho: mọi thay đổi products.stock đều ghi 1 dòng ở đây, cùng transaction.
-- dieu_chinh = lệch kiểm kê (thực tế khác lý thuyết), huy_hang = báo hủy (hỏng, hết hạn).
CREATE TABLE IF NOT EXISTS stock_moves (
  id            INTEGER PRIMARY KEY,
  product_id    INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  delta         INTEGER NOT NULL CHECK (delta <> 0),
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  reason        TEXT NOT NULL CHECK (reason IN ('nhap_kho','ban_quay','don_online','huy_don','dieu_chinh','huy_hang','tra_hang','tra_ncc')),
  order_id      INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  stock_in_id   INTEGER REFERENCES stock_ins(id) ON DELETE SET NULL,
  lot_id        INTEGER REFERENCES product_lots(id) ON DELETE SET NULL,
  unit_cost     INTEGER NOT NULL DEFAULT 0,          -- giá vốn lúc phát sinh, để tính giá trị hủy / lệch
  note          TEXT NOT NULL DEFAULT '',
  user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS stock_moves_product ON stock_moves(product_id, created_at);
CREATE INDEX IF NOT EXISTS stock_moves_created ON stock_moves(created_at);
CREATE INDEX IF NOT EXISTS stock_moves_reason ON stock_moves(reason, created_at);

-- Trả hàng: khách trả lại (kind khach, cộng kho) hoặc trả hàng cho NCC (kind ncc, trừ kho).
-- value = tiền hàng trả, refund = tiền hoàn lại (phần đã thanh toán vượt tổng mới), items = JSON các dòng trả.
CREATE TABLE IF NOT EXISTS returns (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('khach','ncc')),
  order_id    INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  stock_in_id INTEGER REFERENCES stock_ins(id) ON DELETE SET NULL,
  customer_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  value       INTEGER NOT NULL CHECK (value >= 0),
  refund      INTEGER NOT NULL DEFAULT 0 CHECK (refund >= 0),
  items       TEXT NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Thanh toán công nợ: thu = khách trả tiền, chi = trả tiền NCC. Số tiền đã cộng vào orders.paid / stock_ins.paid.
CREATE TABLE IF NOT EXISTS payments (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('thu','chi')),
  customer_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  order_id    INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  stock_in_id INTEGER REFERENCES stock_ins(id) ON DELETE SET NULL,
  amount      INTEGER NOT NULL CHECK (amount > 0),
  note        TEXT NOT NULL DEFAULT '',
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
