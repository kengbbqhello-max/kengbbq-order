// QR nhập kho chi nhánh: chữ ký phải khớp signBill của KIỂM KHO CN, chỉ khách đã nối chi nhánh mới có QR.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { newEnv, ADMIN_PASSWORD } from './cloud-harness.js';

let env, admin;
before(async () => { env = await newEnv(); const r = await call('/api/auth/login', { method: 'POST', body: { username: 'admin', password: ADMIN_PASSWORD }, cookie: '' }); admin = r.cookie; });
after(() => env.close());
async function call(path, { method = 'GET', body, cookie = admin } = {}) {
  const res = await env.fetch(env.base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: res.status, data: j, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

test('QR đơn hàng: chỉ khi khách nối chi nhánh; đúng chữ ký của KIỂM KHO CN', async () => {
  const p = (await call('/api/products', { method: 'POST', body: { sku: 'BCH', name: 'Ba chỉ', unit: 'kg', price: 300, cost: 100, low_stock: 1 } })).data;
  await call('/api/stock-ins', { method: 'POST', body: { items: [{ product_id: p.id, qty: 20, cost: 100 }] } });
  const c = (await call('/api/customers', { method: 'POST', body: { full_name: 'CN Quận 1', phone: '0900000001' } })).data;
  const sale = (await call('/api/pos/checkout', { method: 'POST', body: { customer_id: c.id, items: [{ product_id: p.id, qty: 2.5 }] } })).data;
  assert.deepEqual((await call(`/api/orders/${sale.id}/qr`)).data, { none: true }, 'chưa nối chi nhánh thì không có QR');
  const up = await call(`/api/customers/${c.id}`, { method: 'PATCH', body: { full_name: 'CN Quận 1', kk_branch_id: 3 } });
  assert.equal(up.data.kk_branch_id, 3);
  const r = (await call(`/api/orders/${sale.id}/qr`)).data;
  assert.match(r.svg, /^<svg/); assert.equal(r.branch_id, 3);
  // dựng lại chữ ký đúng công thức signBill của keng-kiemkho/server.js để chắc chắn hai bên khớp
  const bill = JSON.parse(r.text), want = crypto.createHmac('sha256', 'test-secret').update([bill.code, bill.branch_id, bill.date, ...bill.items.map(i => `${i.code}:${i.qty}:${i.price}`)].join('|')).digest('hex');
  assert.equal(bill.sig, want); assert.equal(bill.branch_id, 3); assert.deepEqual(bill.items.map(i => [i.code, i.qty, i.price]), [['BCH', 2.5, 300]]);
  assert.equal((await call('/api/orders/99999/qr')).status, 404);
});
