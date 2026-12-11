import test from 'node:test';
import assert from 'node:assert/strict';
import { signSso } from '../sso.js';
import { verifySsoWeb } from '../src/cloud/sso.js';

// Bản cloud của Kho Tổng phải đọc được mã do KẺNG BBQ TỔNG ký (cùng định dạng với sso.js).
test('Kho Tổng (cloud): nhận mã hub ký, từ chối mã sai trang / sai khóa / hết hạn / dùng lại', async () => {
  const code = signSso('sec', 'kho', 'admin');
  assert.equal((await verifySsoWeb(code, 'sec', 'kho')).a, 'admin');
  await assert.rejects(verifySsoWeb(code, 'sec', 'kho'), /đã được dùng/);
  await assert.rejects(verifySsoWeb(signSso('sec', 'nhansu'), 'sec', 'kho'), /không dành cho trang này/);
  await assert.rejects(verifySsoWeb(signSso('khac', 'kho'), 'sec', 'kho'), /không hợp lệ/);
  await assert.rejects(verifySsoWeb(signSso('sec', 'kho', '', Date.now() - 60_000), 'sec', 'kho'), /hết hạn/);
  await assert.rejects(verifySsoWeb('rac', 'sec', 'kho'), /không hợp lệ/);
});

// Chạy thật route /sso của bản cloud (Postgres PGlite): mã hub ký -> cookie phiên -> vào trang chủ admin; mã dùng lại bị chặn.
test('Kho Tổng (cloud): /sso tạo phiên admin và chuyển vào dashboard', async () => {
  const { newEnv } = await import('./cloud-harness.js'); const env = await newEnv();
  try {
    const go = code => env.fetch(env.base + '/sso?code=' + encodeURIComponent(code), { redirect: 'manual' });
    const code = signSso('test-secret', 'kho'), r = await go(code);
    assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/dashboard.html');
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const me = await env.fetch(env.base + '/api/auth/me', { headers: { Cookie: cookie } });
    assert.equal(me.status, 200); assert.equal((await me.json()).user.role, 'admin');
    assert.equal((await go(code)).status, 403);
    assert.equal((await go(signSso('sai-khoa', 'kho'))).status, 403);
  } finally { env.close(); }
});
