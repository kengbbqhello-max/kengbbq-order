// Khôi phục dữ liệu từ file sao lưu vào một database Postgres (Supabase).
//   Xem trước file:        node scripts/khoi-phuc.mjs <file.json|file.kbbak>
//   So với database đích:  node scripts/khoi-phuc.mjs <file> --db "postgresql://..."
//   Khôi phục thật:        node scripts/khoi-phuc.mjs <file> --db "postgresql://..." --thuc-hien
// - File .kbbak (tải từ hub, tab Sao lưu) cần mật khẩu: --mat-khau "..." hoặc biến KENG_BACKUP_PASSWORD, không có thì hỏi.
// - Mặc định CHỈ XEM TRƯỚC, không ghi gì. Chỉ ghi khi có --thuc-hien, trong MỘT giao dịch: lỗi ở đâu thì không ghi gì cả.
// - Bảng đích phải có sẵn (chạy lại các file SQL tạo bảng trước). Bảng đã có dữ liệu thì BỎ QUA, không bao giờ ghi đè hay xóa.
import { readFileSync } from 'node:fs';
import { webcrypto as wc } from 'node:crypto';

const b64 = s => Uint8Array.from(Buffer.from(s, 'base64'));
// Định dạng .kbbak khớp với trình duyệt (public/index.html của hub): PBKDF2-SHA256 → AES-GCM-256.
export async function encryptBackup(obj, password, iter = 200000) {
  const enc = new TextEncoder(), salt = wc.getRandomValues(new Uint8Array(16)), iv = wc.getRandomValues(new Uint8Array(12));
  const key = await wc.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, await wc.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const data = Buffer.from(await wc.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
  return JSON.stringify({ kengbbq_backup: 1, kdf: 'PBKDF2-SHA256', iter, salt: Buffer.from(salt).toString('base64'), iv: Buffer.from(iv).toString('base64'), data: data.toString('base64') });
}
export async function readBackup(text, password) {
  const j = JSON.parse(text); if (!j.kengbbq_backup) { if (!j.tables) throw new Error('Không phải file sao lưu Kẻng BBQ'); return j; }
  if (!password) throw new Error('File đã mã hóa: cần mật khẩu');
  const key = await wc.subtle.deriveKey({ name: 'PBKDF2', salt: b64(j.salt), iterations: j.iter, hash: 'SHA-256' }, await wc.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  let plain; try { plain = await wc.subtle.decrypt({ name: 'AES-GCM', iv: b64(j.iv) }, key, b64(j.data)); } catch { throw new Error('Sai mật khẩu hoặc file bị hỏng'); }
  return JSON.parse(new TextDecoder().decode(plain));
}

const Q = t => '"' + t.replaceAll('"', '""') + '"';
// q(sql, params) → mảng dòng. Gọi trong một giao dịch do người gọi mở. apply=false: chỉ báo cáo.
export async function restore({ q, backup, apply = false, log = () => {} }) {
  const names = Object.keys(backup.tables), report = { restored: {}, skipped: {}, missing: [] };
  const have = new Set((await q("select tablename from pg_tables where schemaname = 'public'")).map(r => r.tablename));
  report.missing = names.filter(t => !have.has(t) && backup.tables[t].length);
  const deps = await q("select c.relname as child, p.relname as parent from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_class p on p.oid = k.confrelid where k.contype = 'f' and c.relnamespace = 'public'::regnamespace and c.oid <> p.oid");
  const order = [], seen = new Set(), visit = t => { if (seen.has(t)) return; seen.add(t); for (const d of deps) if (d.child === t && names.includes(d.parent)) visit(d.parent); order.push(t); };
  names.forEach(visit);
  const todo = [];
  for (const t of order) {
    const rows = backup.tables[t]; if (!rows.length) continue;
    if (!have.has(t)) continue; // đã đưa vào report.missing
    if ((await q(`select exists (select 1 from ${Q(t)}) as e`))[0].e) { report.skipped[t] = rows.length; log(`Bỏ qua ${t}: bảng đích đã có dữ liệu (${rows.length} dòng trong file)`); continue; }
    todo.push(t);
  }
  if (!apply) { for (const t of todo) report.restored[t] = backup.tables[t].length; return report; }
  if (report.missing.length) throw new Error('Database đích thiếu bảng: ' + report.missing.join(', ') + '. Chạy lại các file SQL tạo bảng trước.');
  for (const t of todo) {
    const rows = backup.tables[t], tcols = (await q('select column_name from information_schema.columns where table_schema = \'public\' and table_name = $1', [t])).map(r => r.column_name);
    const cols = tcols.filter(c => rows.some(r => c in r)); if (!cols.length) continue;
    const list = cols.map(Q).join(', ');
    for (let i = 0; i < rows.length; i += 500) await q(`insert into ${Q(t)} (${list}) overriding system value select ${list} from jsonb_populate_recordset(null::${Q(t)}, $1::jsonb)`, [JSON.stringify(rows.slice(i, i + 500))]);
    const seq = tcols.includes('id') && (await q('select pg_get_serial_sequence($1, \'id\') as s', [Q(t)]))[0]?.s; // đặt lại bộ đếm id để dòng mới không trùng id đã khôi phục
    if (seq) await q(`select setval($1, (select max(id) from ${Q(t)}))`, [seq]);
    report.restored[t] = rows.length; log(`Đã khôi phục ${t}: ${rows.length} dòng`);
  }
  return report;
}

// ---- dòng lệnh
if (process.argv[1]?.endsWith('khoi-phuc.mjs')) {
  const args = process.argv.slice(2), opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; }, file = args.find(a => !a.startsWith('--') && a !== opt('--db') && a !== opt('--mat-khau'));
  if (!file) { console.log('Cách dùng: node scripts/khoi-phuc.mjs <file> [--db "postgresql://..."] [--thuc-hien] [--mat-khau "..."]'); process.exit(1); }
  let password = opt('--mat-khau') || process.env.KENG_BACKUP_PASSWORD;
  const text = readFileSync(file, 'utf8');
  if (!password && JSON.parse(text).kengbbq_backup) { const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout }); password = await rl.question('Mật khẩu của file: '); rl.close(); }
  const backup = await readBackup(text, password).catch(e => { console.error('LỖI: ' + e.message); process.exit(1); }), total = Object.values(backup.tables).reduce((s, r) => s + r.length, 0);
  console.log(`File sao lưu lúc ${backup.xuat_luc_gio_vn || backup.xuat_luc}: ${Object.keys(backup.tables).length} bảng, ${total} dòng.`);
  const db = opt('--db') || process.env.KENG_RESTORE_DB, apply = args.includes('--thuc-hien');
  if (!db) { for (const [t, r] of Object.entries(backup.tables)) if (r.length) console.log(`  ${t}: ${r.length} dòng`); console.log('\nChưa có --db nên chỉ xem file. Thêm --db "địa chỉ database" để so với database đích.'); process.exit(0); }
  const postgres = (await import('postgres')).default, sql = postgres(db, { ssl: 'require', max: 1, prepare: false, connect_timeout: 20 });
  try {
    const run = async tx => restore({ q: (s, p) => tx.unsafe(s, p || []), backup, apply, log: console.log });
    const rep = apply ? await sql.begin(run) : await run(sql);
    console.log(`\n${apply ? 'ĐÃ KHÔI PHỤC' : 'XEM TRƯỚC (chưa ghi gì)'}:`);
    for (const [t, n] of Object.entries(rep.restored)) console.log(`  ${apply ? 'đã nạp' : 'sẽ nạp'} ${t}: ${n} dòng`);
    for (const [t, n] of Object.entries(rep.skipped)) console.log(`  bỏ qua ${t}: đích đã có dữ liệu (${n} dòng trong file)`);
    if (rep.missing.length) console.log(`  THIẾU BẢNG ở đích: ${rep.missing.join(', ')} (chạy lại các file SQL tạo bảng)`);
    if (!apply && !rep.missing.length) console.log('\nĐúng ý thì chạy lại, thêm --thuc-hien.');
  } catch (e) { console.error('LỖI: ' + e.message + (apply ? ' (không ghi gì cả)' : '')); process.exitCode = 1; } finally { await sql.end({ timeout: 3 }).catch(() => {}); }
}
