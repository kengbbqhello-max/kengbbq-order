// Sao lưu tự động dữ liệu Supabase về máy tính: node scripts/sao-luu.mjs [--force]
// - Chạy mỗi lần đăng nhập Windows và mỗi giờ (Task Scheduler); chỉ sao lưu khi bản gần nhất đã quá 48 giờ (--force: bỏ qua kiểm tra).
// - Lưu vào Documents\\KengBBQ-SaoLuu\\sao-luu-NGÀY_GIỜ.json (giờ Việt Nam). KHÔNG BAO GIỜ tự xóa bản nào; chỉ xóa khi người dùng yêu cầu.
// - Dùng tài khoản database CHỈ-ĐỌC (backup_ro, xem supabase/05-sao-luu-chi-doc.sql). Mật khẩu ở %APPDATA%\\KengBBQ\\backup-credentials.json.
import pg from 'pg';
import { readFileSync, writeFileSync, renameSync, readdirSync, statSync, mkdirSync, appendFileSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const FORCE = process.argv.includes('--force');
import { everyHours } from './dat-lich-sao-luu.mjs'; // chu kỳ do người dùng đặt (mặc định 48 giờ)
const EVERY_MS = everyHours() * 3600e3;
const PAGE = 2000;
const DIR = process.env.KENG_BACKUP_DIR || join(homedir(), 'Documents', 'KengBBQ-SaoLuu');
const CRED = process.env.KENG_BACKUP_CRED || join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'KengBBQ', 'backup-credentials.json');
const LOG = join(DIR, 'nhat-ky-sao-luu.txt');

mkdirSync(DIR, { recursive: true });
const vnNow = (d = new Date()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(d); // 2026-12-09 15:04:05
const log = msg => { const line = `${vnNow()}  ${msg}`; console.log(line); try { appendFileSync(LOG, line + '\n', 'utf8'); } catch { /* không ghi được nhật ký thì thôi */ } };

// Bản sao lưu gần nhất (theo thời điểm sửa file), bỏ qua file đang ghi dở (.tmp).
const backups = () => readdirSync(DIR).filter(f => /^sao-luu-\d{4}-\d\d-\d\d_\d\d-\d\d(-\d\d)?\.json$/.test(f)).map(f => ({ f, t: statSync(join(DIR, f)).mtimeMs })).sort((a, b) => b.t - a.t);
const last = backups()[0];
if (!FORCE && last && Date.now() - last.t < EVERY_MS) {
  console.log(`Chưa tới hạn: bản gần nhất ${last.f} (${Math.round((Date.now() - last.t) / 3600e3)} giờ trước), sao lưu lại sau ${everyHours()} giờ.`);
  process.exit(0);
}

if (!existsSync(CRED)) { log(`LỖI: không thấy file mật khẩu sao lưu ${CRED}`); process.exit(2); }
const c = JSON.parse(readFileSync(CRED, 'utf8'));
const client = new pg.Client({ host: c.host, port: c.port, database: c.database, user: c.user, password: c.password, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 20000 });
await client.connect();

try {
  const { rows: [{ t: tables }] } = await client.query('select public.backup_tables() as t');
  if (!tables?.length) throw new Error('Không lấy được danh sách bảng');
  const out = { xuat_luc: new Date().toISOString(), xuat_luc_gio_vn: vnNow(), nguon: 'supabase:nwkbmbifwomwrmbdpazg', ghi_chu: 'Sao lưu đầy đủ mọi bảng (không gồm phiên đăng nhập). Chứa mã băm mật khẩu: giữ kín.', tables: {}, so_dong: {} };
  for (const t of tables) {
    const rows = []; let after = 0;
    for (;;) {
      const { rows: [{ r: page }] } = await client.query('select public.backup_dump($1, $2, $3) as r', [t, after, PAGE]);
      rows.push(...page);
      if (page.length < PAGE || page.at(-1).id === undefined) break; // bảng khóa ghép không có id: đã lấy hết một lần
      after = page.at(-1).id;
    }
    out.tables[t] = rows; out.so_dong[t] = rows.length;
  }
  const stamp = vnNow().replace(' ', '_').replaceAll(':', '-');
  let name = `sao-luu-${stamp.slice(0, 16)}.json`;
  if (existsSync(join(DIR, name))) name = `sao-luu-${stamp}.json`; // không bao giờ ghi đè bản đã có
  const tmp = join(DIR, name + '.tmp'), file = join(DIR, name);
  writeFileSync(tmp, JSON.stringify(out, null, 1), 'utf8');
  const check = JSON.parse(readFileSync(tmp, 'utf8')); // đọc lại để chắc file hợp lệ trước khi nhận
  if (Object.keys(check.tables).length !== tables.length) { unlinkSync(tmp); throw new Error('File sao lưu thiếu bảng'); }
  renameSync(tmp, file);
  const total = Object.values(out.so_dong).reduce((s, n) => s + n, 0);
  log(`OK  ${name}  (${tables.length} bảng, ${total} dòng, ${(statSync(file).size / 1024).toFixed(0)} KB)  tổng ${backups().length} bản trong thư mục`);
} catch (e) {
  log(`LỖI sao lưu: ${e.message}  (sẽ tự thử lại ở lần chạy kế tiếp)`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
