-- Lược đồ SQLite cho "Quản Lý Cửa Hàng" (1 cửa hàng).
-- Tiền: số nguyên VND (VND không có đơn vị lẻ). Thời gian: chuỗi ISO-8601 UTC.
-- Phân quyền: kiểm tra ở tầng API (SQLite không có RLS).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,                       -- scrypt: salt:hash
  full_name     TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','kho','nhan_vien')),
  active        INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,                       -- 32 byte ngẫu nhiên
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS products (
  id         INTEGER PRIMARY KEY,
  sku        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  barcode    TEXT UNIQUE,                            -- NULL = dùng SKU làm mã vạch
  name       TEXT NOT NULL,
  unit       TEXT NOT NULL DEFAULT 'cái',
  price      INTEGER NOT NULL CHECK (price >= 0),    -- giá bán VND
  cost       INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0),
  stock      INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),  -- chặn bán âm kho ở tầng DB
  low_stock  INTEGER NOT NULL DEFAULT 5 CHECK (low_stock >= 0),
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS products_name ON products(name);

CREATE TABLE IF NOT EXISTS stock_ins (
  id         INTEGER PRIMARY KEY,
  supplier   TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id            INTEGER PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,                -- DH000123, hiển thị
  channel       TEXT NOT NULL CHECK (channel IN ('quay','online')),
  status        TEXT NOT NULL CHECK (status IN
                  ('cho_xac_nhan','da_xac_nhan','dang_giao','da_giao','hoan_thanh','da_huy')),
  stock_taken   INTEGER NOT NULL DEFAULT 0 CHECK (stock_taken IN (0,1)), -- đã trừ kho chưa
  customer_name TEXT NOT NULL DEFAULT '',
  phone         TEXT NOT NULL DEFAULT '',
  address       TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  total         INTEGER NOT NULL CHECK (total >= 0),
  paid          INTEGER NOT NULL DEFAULT 0,          -- quầy: trả ngay; online: COD khi đã giao
  token         TEXT UNIQUE,                         -- link theo dõi của khách (online)
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status, created_at);
CREATE INDEX IF NOT EXISTS orders_channel ON orders(channel, created_at);

CREATE TABLE IF NOT EXISTS order_items (
  id         INTEGER PRIMARY KEY,
  order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  name       TEXT NOT NULL,                          -- chụp lại lúc bán
  sku        TEXT NOT NULL,
  price      INTEGER NOT NULL CHECK (price >= 0),
  cost       INTEGER NOT NULL DEFAULT 0,             -- giá vốn lúc bán, để tính lãi
  qty        INTEGER NOT NULL CHECK (qty > 0)
);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS order_items_product ON order_items(product_id);

-- Sổ tăng/giảm tồn kho: mọi thay đổi products.stock đều ghi 1 dòng ở đây, cùng transaction.
CREATE TABLE IF NOT EXISTS stock_moves (
  id            INTEGER PRIMARY KEY,
  product_id    INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  delta         INTEGER NOT NULL CHECK (delta <> 0),
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  reason        TEXT NOT NULL CHECK (reason IN ('nhap_kho','ban_quay','don_online','huy_don','dieu_chinh')),
  order_id      INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  stock_in_id   INTEGER REFERENCES stock_ins(id) ON DELETE SET NULL,
  note          TEXT NOT NULL DEFAULT '',
  user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS stock_moves_product ON stock_moves(product_id, created_at);
CREATE INDEX IF NOT EXISTS stock_moves_created ON stock_moves(created_at);
