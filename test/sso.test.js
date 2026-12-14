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
    assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/dashboard');
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const me = await env.fetch(env.base + '/api/auth/me', { headers: { Cookie: cookie } });
    assert.equal(me.status, 200); assert.equal((await me.json()).user.role, 'admin');
    assert.equal((await go(code)).status, 403);
    assert.equal((await go(signSso('sai-khoa', 'kho'))).status, 403);
  } finally { env.close(); }
});

test('Đợt 2B: /sso trả 200 HTML trực tiếp khi trình duyệt gửi Accept: text/html (bỏ 302, chèn replaceState + me:v1, Referrer-Policy)', async () => {
  const { newEnv } = await import('./cloud-harness.js');
  const { handle } = await import('../src/cloud/handler.js');
  const env = await newEnv();
  try {
    await env.db.run("UPDATE users SET full_name = 'Admin </script><b>Test</b>' WHERE username = 'admin'");
    const code = signSso('test-secret', 'kho');
    const htmlAssets = async req => new Response('<!DOCTYPE html><html><head><title>Dash</title></head><body>ok</body></html>', {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
    const r = await handle(new Request('https://admin.test/sso?code=' + encodeURIComponent(code), {
      headers: { Accept: 'text/html,application/xhtml+xml' },
    }), { env: { APP_MODE: 'admin', SHOP_URL: 'https://shop.test', SYNC_SECRET: 'test-secret' }, db: env.db, assets: htmlAssets, cache: new Map() });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const setCookie = r.headers.get('set-cookie') || '';
    assert.match(setCookie, /^sid=[0-9a-f]{64}; HttpOnly; SameSite=Lax; Path=\//);
    const token = setCookie.split(';')[0].split('=')[1];
    const html = await r.text();
    assert.ok(html.includes('history.replaceState(null,"","/dashboard")'));
    assert.ok(html.includes('sessionStorage.setItem("me:v1"'));
    assert.ok(html.includes('{_ssoAt:Date.now()}'), 'phải đóng dấu _ssoAt theo đồng hồ trình duyệt để tránh lệch giờ');
    assert.ok(!html.includes(token), 'không được lộ session token ra HTML');
    assert.ok(!html.includes('</script><b>Test</b>'), 'phải escape ký tự < > tránh XSS');
    assert.ok(html.includes('\\u003c/script\\u003e'));
    // Phiên tạo từ CTE phải hợp lệ với /api/auth/me
    const me = await env.fetch(env.base + '/api/auth/me', { headers: { Cookie: 'sid=' + token } });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.role, 'admin');
  } finally { env.close(); }
});
