// Chạy thử (demo) bản cloud ngay trên máy: npm run demo
// Dùng ĐÚNG code của web thật (src/cloud) nhưng database là bản sao trong bộ nhớ (PGlite), tắt là mất, không đụng Supabase.
//   TỔNG KHO:     http://localhost:3100  hoặc https://<IP máy>:3440 (điện thoại)   admin / demo1234
//   ĐẶT HÀNG:     http://localhost:3101  hoặc https://<IP máy>:3441               khachthu / demo1234
// Dữ liệu mẫu lấy từ bản sao lưu mới nhất trong data/sao-luu-cloud/ (nếu có), không thì chỉ có tài khoản admin.
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import selfsigned from 'selfsigned';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { wrapPglite, pgliteParsers } from './src/cloud/pg.js';
import { handle } from './src/cloud/handler.js';

const PW = 'demo1234';
const pg = new PGlite({ extensions: { citext, pgcrypto }, parsers: pgliteParsers });
await pg.exec('create schema extensions; set search_path = public, extensions;');
await pg.exec(readFileSync('supabase/01-tao-bang.sql', 'utf8'));
const dir = existsSync('data/sao-luu-cloud') ? readdirSync('data/sao-luu-cloud').sort().at(-1) : null;
const dataSql = dir && join('data/sao-luu-cloud', dir, '02-du-lieu-thu.sql');
if (dataSql && existsSync(dataSql)) await pg.exec(readFileSync(dataSql, 'utf8'));
else await pg.query(`insert into users (username, password_hash, full_name, role) values ('admin', 'x', 'Quản trị viên', 'admin')`);
await pg.exec(readFileSync('supabase/04-nhat-ky-xoa.sql', 'utf8')); // nhật ký xóa (+ đánh dấu khách chưa có mật khẩu)
await pg.exec(readFileSync('supabase/06-thu-chi.sql', 'utf8')); // sổ thu chi + sổ tiền
await pg.exec(readFileSync('supabase/07-so-luong-thap-phan.sql', 'utf8')); // số lượng thập phân (kg lẻ)
await pg.exec(readFileSync('supabase/09-sua-don.sql', 'utf8')); // nhật ký sửa đơn
await pg.exec(readFileSync('supabase/10-qr-chi-nhanh.sql', 'utf8')); // nối khách với chi nhánh KIỂM KHO CN
// Vài phiếu thu chi mẫu để xem trang Thu chi / Dòng tiền / Xuất dữ liệu
for (const [kind, cat, amount, method, party, note, daysAgo] of [['thu', 'Vốn góp / đầu tư', 20000000, 'chuyen_khoan', 'Chủ quán', 'Vốn ban đầu', 6], ['chi', 'Thuê mặt bằng', 8000000, 'chuyen_khoan', 'Chủ nhà', 'Tiền thuê tháng 12', 5], ['chi', 'Điện nước', 1350000, 'tien_mat', 'EVN', 'Tiền điện tháng 11', 3], ['chi', 'Vận chuyển', 120000, 'tien_mat', 'Bác xe ôm', 'Giao hàng gấp', 1]])
  await pg.query(`insert into cash_entries (code, entry_at, kind, category_id, category_name, method, amount, counterparty, note, user_id) select 'DEMO' || (select coalesce(max(id), 0) + 1 from cash_entries), now() - ($7 || ' days')::interval, $1, id, name, $3, $4, $5, $6, 1 from cash_categories where name = $2`, [kind, cat, method, amount, party, note, String(daysAgo)]);
await pg.query(`update cash_entries set code = (case kind when 'thu' then 'PT' else 'PC' end) || lpad(id::text, 6, '0')`);
await pg.query(`insert into app_settings (key, value) values ('cash_opening', $1::jsonb)`, [JSON.stringify({ as_of: new Date(Date.now() - 7 * 86400e3 + 7 * 3600e3).toISOString().slice(0, 10), tien_mat: 5000000, chuyen_khoan: 0 })]);
// Doanh thu mẫu 28 ngày qua (quầy + đơn khách đã giao) để biểu đồ dashboard có hình dạng khi xem demo; chỉ nằm trong bộ nhớ.
for (let d = 27; d >= 1; d--) for (const ch of ['quay', 'online']) {
  const n = ch === 'quay' ? 1 + (d * 7) % 3 : (d % 3 === 0 ? 1 : 0);
  for (let k = 0; k < n; k++) {
    const qty = 2 + ((d * 5 + k * 3) % 9), { rows: [pr] } = await pg.query('select id, name, sku, price, cost from products where active = 1 order by id offset $1 limit 1', [(d + k) % 4]);
    if (!pr) continue;
    const price = Number(pr.price) || 120000, cost = Number(pr.cost) || Math.round(price * 0.7), code = 'DM' + ch[0] + d + k;
    const { rows: [o] } = await pg.query(`insert into orders (code, channel, status, total, paid, customer_name, created_at, updated_at) values ($1, $2, 'hoan_thanh', $3, $3, 'Mẫu demo', now() - ($4 || ' days')::interval, now() - ($4 || ' days')::interval) returning id`, [code, ch, price * qty, String(d)]);
    await pg.query('insert into order_items (order_id, product_id, name, sku, price, cost, qty, ordered_qty) values ($1, $2, $3, $4, $5, $6, $7, $7)', [o.id, pr.id, pr.name, pr.sku, price, cost, qty]);
  }
}
await pg.query(`update users set password_hash = extensions.crypt($1, extensions.gen_salt('bf', 4)) where username <> 'kengquan10'`, [PW]); // mọi tài khoản demo cùng 1 mật khẩu (trừ kengquan10)
await pg.query(`update users set password_hash = '!' where username = 'kengquan10'`); // để thấy trạng thái "chưa có mật khẩu" khi thử
const db = wrapPglite(pg), cache = new Map();

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2' };
const serveFile = candidates => {
  const f = candidates.find(c => existsSync(c) && !readdirSafe(c));
  return f ? new Response(readFileSync(f), { headers: { 'content-type': TYPES[extname(f)] || 'application/octet-stream' } }) : new Response('Not found', { status: 404 });
};
const readdirSafe = p => { try { return readdirSync(p).length >= 0; } catch { return false; } }; // true nếu là thư mục

const OFF = Number(process.env.DEMO_OFFSET || 0); // dịch cổng khi cổng mặc định đang bận (vd DEMO_OFFSET=30 → 3130/3131)
const sites = {
  admin: { port: 3100 + OFF, env: { APP_MODE: 'admin', SHOP_URL: 'http://localhost:' + (3101 + OFF), SYNC_SECRET: 'demo-sync-secret', KIEMKHO_URL: 'http://localhost:3531' }, assets: p =>
    p === '/vendor/zxing-wasm-reader.js' ? serveFile(['node_modules/zxing-wasm/dist/iife/reader/index.js'])
    : p === '/vendor/zxing_reader.wasm' ? serveFile(['node_modules/zxing-wasm/dist/reader/zxing_reader.wasm'])
    : serveFile([`public${p}`, `public${p}.html`]) },
  shop: { port: 3101 + OFF, env: { APP_MODE: 'shop' }, assets: p =>
    serveFile(p === '/' ? ['public-shop/index.html'] : [`public-shop${p}`, `public-shop${p}.html`, `public${p}`]) },
};

// HTTPS tự ký: điện thoại chỉ cho mở camera trên https (hoặc localhost). Lần đầu mở bấm "Nâng cao → Tiếp tục".
const notAfterDate = new Date(); notAfterDate.setFullYear(notAfterDate.getFullYear() + 1);
const pems = await selfsigned.generate([{ name: 'commonName', value: 'Demo Keng BBQ' }], { notAfterDate, keySize: 2048 });
const lan = Object.values(os.networkInterfaces()).flat().find(a => a && a.family === 'IPv4' && !a.internal)?.address || 'localhost';

const makeHandler = (s, scheme) => async (req, res) => {
  try {
    const chunks = []; for await (const c of req) chunks.push(c);
    const request = new Request(`${scheme}://${req.headers.host || 'localhost'}${req.url}`, { method: req.method, headers: req.headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
    const r = await handle(request, { env: s.env, db, cache, assets: q => s.assets(new URL(q.url).pathname) });
    const headers = {}; r.headers.forEach((v, k) => { if (k !== 'set-cookie') headers[k] = v; });
    const cookies = r.headers.getSetCookie(); if (cookies.length) headers['set-cookie'] = cookies;
    res.writeHead(r.status, headers).end(Buffer.from(await r.arrayBuffer()));
  } catch (e) { console.error(e); res.writeHead(500).end('Lỗi demo'); }
};

for (const [name, s] of Object.entries(sites)) {
  const label = name === 'admin' ? 'TỔNG KHO' : 'ĐẶT HÀNG';
  http.createServer(makeHandler(s, 'http')).listen(s.port, '0.0.0.0', () => console.log(`${label}  → http://localhost:${s.port}`));
  https.createServer({ key: pems.private, cert: pems.cert }, makeHandler(s, 'https')).listen(s.port + 340, '0.0.0.0',
    () => console.log(`${label}  → https://${lan}:${s.port + 340}   (điện thoại cùng Wi-Fi, thử camera)`));
}
console.log(`Demo đang chạy (dữ liệu trong bộ nhớ, tắt là mất). Mật khẩu mọi tài khoản demo: ${PW}`);
console.log('Tài khoản:', (await pg.query('select username, role from users order by id')).rows.map(u => `${u.username} (${u.role})`).join(', '));
