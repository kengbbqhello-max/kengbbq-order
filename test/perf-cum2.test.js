import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newEnv, ADMIN_PASSWORD } from './cloud-harness.js';
import { ensureLot } from '../src/cloud/core.js';

let env;
before(async () => { env = await newEnv(); });
after(() => env.close());

test('Cụm 2 Kho Tổng: remember=false không gắn Max-Age trên cả sid & sc_sid; sc_sid giảm 1 DB query & CTE dashboard/lookup khớp', async () => {
  // 1. remember: false -> không có Max-Age trên bất kỳ Set-Cookie nào
  const noRem = await env.fetch(env.base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD, remember: false }),
  });
  assert.equal(noRem.status, 200);
  const noRemCookies = noRem.headers.getSetCookie();
  assert.ok(noRemCookies.some(c => c.startsWith('sid=')), 'phải có sid');
  assert.ok(noRemCookies.some(c => c.startsWith('sc_sid=')), 'phải có sc_sid');
  for (const c of noRemCookies) assert.doesNotMatch(c, /Max-Age/i, `remember=false không được có Max-Age: ${c}`);

  // 2. remember: true -> sc_sid có Max-Age=180
  const rem = await env.fetch(env.base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD, remember: true }),
  });
  assert.equal(rem.status, 200);
  const remCookies = rem.headers.getSetCookie();
  const sidC = remCookies.find(c => c.startsWith('sid=')).split(';')[0];
  const scLine = remCookies.find(c => c.startsWith('sc_sid='));
  assert.match(scLine, /Max-Age=180/);
  const scC = scLine.split(';')[0];

  // Seed 1 sản phẩm + 1 lô để test CTE /api/products/lookup/:code và /api/dashboard
  const pRes = await env.fetch(env.base + '/api/products', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `${sidC}; ${scC}` },
    body: JSON.stringify({ sku: 'PERF1', name: 'Ba chỉ bò', unit: 'kg', price: 150000, cost: 100000, low_stock: 5 }),
  });
  assert.equal(pRes.status, 201);
  const prod = await pRes.json();
  const lot = await ensureLot(env.db, prod.id, 4, '2026-12-18');

  // 3. Đếm DB query bằng cách wrap env.db tạm thời
  let qCount = 0;
  const origAll = env.db.all.bind(env.db), origGet = env.db.get.bind(env.db);
  env.db.all = (...a) => { qCount++; return origAll(...a); };
  env.db.get = (...a) => { qCount++; return origGet(...a); };
  try {
    qCount = 0;
    const d1 = await env.fetch(env.base + '/api/dashboard', { headers: { Cookie: sidC } });
    assert.equal(d1.status, 200);
    const qWithout = qCount;

    qCount = 0;
    const d2 = await env.fetch(env.base + '/api/dashboard', { headers: { Cookie: `${sidC}; ${scC}` } });
    assert.equal(d2.status, 200);
    const qWith = qCount;
    assert.equal(qWith, qWithout - 1, `có sc_sid phải giảm đúng 1 DB query (${qWithout} -> ${qWith})`);
    const dash = await d2.json();
    assert.ok(Array.isArray(dash.daily) && Array.isArray(dash.low_stock) && Array.isArray(dash.top));

    // CTE lookup sản phẩm & mã lô: chỉ 1 DB query khi có sc_sid!
    qCount = 0;
    const lkLot = await env.fetch(env.base + '/api/products/lookup/' + encodeURIComponent(lot.lot_sku), { headers: { Cookie: `${sidC}; ${scC}` } });
    assert.equal(lkLot.status, 200);
    assert.equal(qCount, 1, `lookup với sc_sid phải đúng 1 DB query, thực tế ${qCount}`);
    const lkData = await lkLot.json();
    assert.equal(lkData.id, prod.id);
    assert.equal(lkData.lot.lot_sku, lot.lot_sku);
  } finally {
    env.db.all = origAll;
    env.db.get = origGet;
  }
});
