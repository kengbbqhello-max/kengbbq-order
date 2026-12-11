import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { restore, encryptBackup, readBackup } from '../scripts/khoi-phuc.mjs';
import { everyHours } from '../scripts/dat-lich-sao-luu.mjs';

const SCHEMA = `create table parents (id serial primary key, name text not null);
  create table kids (id integer generated always as identity primary key, parent_id integer not null references parents(id), note text, extra text default 'x');
  create table combo (a text, b text, primary key (a, b));`;
const BACKUP = { xuat_luc: '2026-12-11T00:00:00Z', tables: {
  kids: [{ id: 7, parent_id: 3, note: 'con', created: 'bỏ qua cột lạ' }], // cố ý đứng trước parents: phải nạp parents trước
  parents: [{ id: 3, name: 'cha' }, { id: 5, name: 'mẹ' }], combo: [{ a: '1', b: '2' }], sessions_bo_qua: [] } };
const mk = async () => { const pg = new PGlite(); await pg.exec(SCHEMA); return { pg, q: async (s, p) => (await pg.query(s, p)).rows }; };

test('khôi phục: đúng thứ tự khóa ngoại, giữ nguyên id, đặt lại bộ đếm, cột lạ bị bỏ', async () => {
  const { pg, q } = await mk();
  const dry = await restore({ q, backup: BACKUP }); assert.deepEqual(Object.keys(dry.restored).sort(), ['combo', 'kids', 'parents']);
  assert.equal((await q('select count(*)::int n from parents'))[0].n, 0, 'xem trước không ghi gì');
  await pg.transaction(async tx => restore({ q: async (s, p) => (await tx.query(s, p)).rows, backup: BACKUP, apply: true }));
  assert.deepEqual(await q('select id, name from parents order by id'), [{ id: 3, name: 'cha' }, { id: 5, name: 'mẹ' }]);
  assert.deepEqual(await q('select id, parent_id, note, extra from kids'), [{ id: 7, parent_id: 3, note: 'con', extra: 'x' }]);
  assert.equal((await q("insert into parents (name) values ('mới') returning id"))[0].id, 6, 'bộ đếm tiếp sau id lớn nhất');
  assert.equal((await q("insert into kids (parent_id) values (3) returning id"))[0].id, 8);
});

test('bảng đích đã có dữ liệu thì bỏ qua, không ghi đè; thiếu bảng thì dừng và không ghi gì', async () => {
  const { pg, q } = await mk(); await pg.exec("insert into parents values (3, 'có sẵn')");
  const r = await restore({ q, backup: BACKUP, apply: true }); assert.deepEqual(r.skipped, { parents: 2 });
  assert.deepEqual(await q('select name from parents'), [{ name: 'có sẵn' }]);
  const m = await mk(); await assert.rejects(restore({ q: m.q, backup: { tables: { ...BACKUP.tables, ghost: [{ id: 1 }] } }, apply: true }), /thiếu bảng: ghost/);
  assert.equal((await m.q('select count(*)::int n from parents'))[0].n, 0);
});

test('file mã hóa: đúng mật khẩu mở được, sai mật khẩu hoặc file sửa bị từ chối', async () => {
  const enc = await encryptBackup(BACKUP, 'matkhau-dai', 1000);
  assert.deepEqual((await readBackup(enc, 'matkhau-dai')).tables.parents, BACKUP.tables.parents);
  await assert.rejects(readBackup(enc, 'sai'), /Sai mật khẩu/);
  await assert.rejects(readBackup(enc), /cần mật khẩu/);
  const j = JSON.parse(enc); j.data = Buffer.from(Buffer.from(j.data, 'base64').map((b, i) => i === 3 ? b ^ 1 : b)).toString('base64');
  await assert.rejects(readBackup(JSON.stringify(j), 'matkhau-dai'), /Sai mật khẩu hoặc file bị hỏng/);
  assert.equal((await readBackup(JSON.stringify(BACKUP))).tables.combo.length, 1, 'file thường (từ sao-luu.mjs) mở thẳng');
});

test('chu kỳ sao lưu mặc định 48 giờ', () => assert.equal(everyHours(), 48));
