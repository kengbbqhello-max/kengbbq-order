// Chạy: npm test. Đường đọc chỉ-xem cho Dashboard Tổng của KẺNG BBQ TỔNG.
import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.ADMIN_PASSWORD = 'admin-test-pw';
process.env.SEED_DEMO = '0';
const { createApp } = await import('../server.js');
const { openDb, vnDate, tx } = await import('../db.js');

test('Kho Tổng /internal/summary: tắt khi chưa có khóa, sai khóa bị chặn, đúng khóa trả kpis/charts/tables', async () => {
  const db = openDb(':memory:'), server = createApp(db).listen(0), base = `http://localhost:${server.address().port}`;
  const get = (p, secret) => fetch(base + p, { headers: secret ? { 'X-Sync-Secret': secret } : {} });
  try {
    delete process.env.SYNC_SECRET; assert.equal((await get('/internal/summary', 'x')).status, 503);
    process.env.SYNC_SECRET = 'sec';
    assert.equal((await get('/internal/summary')).status, 403); assert.equal((await get('/internal/summary', 'sai')).status, 403);
    const d = await (await get('/internal/summary?days=7', 'sec')).json();
    assert.equal(d.site, 'kho'); assert.ok(d.kpis.length >= 8 && d.charts.length >= 2 && d.tables.length >= 2);
    assert.equal(d.charts[0].labels.length, 7); for (const c of d.charts) for (const s of c.series) assert.equal(s.data.length, c.labels.length);
    assert.equal((await get('/internal/summary?days=abc', 'sec')).status, 200);
  } finally { delete process.env.SYNC_SECRET; server.closeAllConnections?.(); server.close(); }
});
