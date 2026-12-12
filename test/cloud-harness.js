// Dựng bản Cloudflare + Postgres thật (PGlite) trong bộ nhớ để kiểm thử: gọi thẳng handle(), không cần mạng.
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'node:fs';
import { wrapPglite, pgliteParsers } from '../src/cloud/pg.js';
import { handle } from '../src/cloud/handler.js';

export const ADMIN_PASSWORD = 'admin-test-pw';
const schema = readFileSync(new URL('../supabase/01-tao-bang.sql', import.meta.url), 'utf8') + readFileSync(new URL('../supabase/04-nhat-ky-xoa.sql', import.meta.url), 'utf8') + readFileSync(new URL('../supabase/11-bao-lech.sql', import.meta.url), 'utf8') + readFileSync(new URL('../supabase/06-thu-chi.sql', import.meta.url), 'utf8') + readFileSync(new URL('../supabase/07-so-luong-thap-phan.sql', import.meta.url), 'utf8') + readFileSync(new URL('../supabase/09-sua-don.sql', import.meta.url), 'utf8') + readFileSync(new URL('../supabase/10-qr-chi-nhanh.sql', import.meta.url), 'utf8');

// 2 web (quản trị, đặt hàng) dùng chung 1 database, giống khi chạy thật.
export async function newEnv() {
  const pg = new PGlite({ extensions: { citext, pgcrypto }, parsers: pgliteParsers });
  await pg.exec('create schema extensions; set search_path = public, extensions;');
  await pg.exec(schema);
  await pg.query(`insert into users (username, password_hash, full_name, role) values ('admin', extensions.crypt($1, extensions.gen_salt('bf', 4)), 'Quản trị viên', 'admin')`, [ADMIN_PASSWORD]);
  const db = wrapPglite(pg), cache = new Map();
  const assets = async req => new Response('tep-tinh:' + new URL(req.url).pathname, { status: 200 });
  const envs = { admin: { APP_MODE: 'admin', SHOP_URL: 'https://shop.test', SYNC_SECRET: 'test-secret', KIEMKHO_URL: 'https://kk.test' }, shop: { APP_MODE: 'shop' } };
  // fetch giống fetch thật: địa chỉ bắt đầu bằng http://shop.test là web khách, còn lại là web quản trị.
  const fetch = (url, init) => {
    const mode = String(url).startsWith('http://shop.test') ? 'shop' : 'admin';
    return handle(new Request(url, init), { env: envs[mode], db, assets, cache });
  };
  return { pg, db, fetch, base: 'http://admin.test', shopBase: 'http://shop.test', close: () => pg.close() };
}
