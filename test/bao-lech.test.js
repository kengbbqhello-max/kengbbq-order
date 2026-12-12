// Phiếu giao cho chi nhánh + báo lệch: kho duyệt thì đơn tính lại tiền, hàng thiếu về kho.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { newEnv, ADMIN_PASSWORD } from './cloud-harness.js';

let env, admin;
before(async () => { env = await newEnv(); admin = (await call('/api/auth/login', { method: 'POST', body: { username: 'admin', password: ADMIN_PASSWORD }, cookie: '' })).cookie; });
after(() => env.close());
async function call(path, { method = 'GET', body, cookie = admin, secret } = {}) {
  const res = await env.fetch(env.base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(secret ? { 'X-Sync-Secret': secret } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: res.status, data: j, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const S = { cookie: '', secret: 'test-secret' };

test('phiếu giao và báo lệch: chỉ chi nhánh đúng, gửi lại không nhân đôi, duyệt thì tính lại bill và cộng kho', async () => {
  const p = (await call('/api/products', { method: 'POST', body: { sku: 'BL1', name: 'Ba chỉ', unit: 'kg', price: 300, cost: 100, low_stock: 1 } })).data;
  await call('/api/stock-ins', { method: 'POST', body: { items: [{ product_id: p.id, qty: 20, cost: 100 }] } });
  const c = (await call('/api/customers', { method: 'POST', body: { full_name: 'CN Lệch', phone: '0900000009' } })).data;
  await call(`/api/customers/${c.id}`, { method: 'PATCH', body: { full_name: 'CN Lệch', kk_branch_id: 5 } });
  const sale = (await call('/api/pos/checkout', { method: 'POST', body: { customer_id: c.id, items: [{ product_id: p.id, qty: 4 }] } })).data;
  assert.equal((await call('/internal/bills?branch=5', { cookie: '' })).status, 403, 'thiếu khóa');
  assert.deepEqual((await call('/internal/bills?branch=6', S)).data.bills, []);
  const bill = (await call('/internal/bills?branch=5', S)).data.bills[0];
  assert.deepEqual([bill.code, bill.items[0].code, bill.items[0].qty, bill.diff], [sale.code, 'BL1', 4, null]);

  const send = (items, branch = 5) => call('/internal/lech', { ...S, method: 'POST', body: { code: sale.code, branch_id: branch, items, by: 'NV A' } });
  assert.equal((await send([{ code: 'BL1', actual: 3 }], 6)).status, 404, 'chi nhánh khác');
  const r4 = await send([{ code: 'BL1', actual: 4 }]); assert.equal(r4.status, 400, 'không lệch ' + JSON.stringify(r4.data));
  assert.equal((await send([{ code: 'BL1', actual: 2.5 }])).status, 200);
  assert.equal((await send([{ code: 'BL1', actual: 1 }])).data.duplicate, true);
  const list = (await call('/api/order-diffs')).data; assert.equal(list.length, 1); assert.deepEqual([list[0].items[0].ordered, list[0].items[0].actual], [4, 2.5]);
  const stockBefore = (await call('/api/products')).data.find(x => x.id === p.id).stock;
  assert.equal((await call(`/api/order-diffs/${list[0].id}/decide`, { method: 'POST', body: { approve: true } })).status, 200);
  const o = (await call(`/api/orders/${sale.id}`)).data;
  assert.deepEqual([o.total, o.paid, o.items[0].qty], [750, 750, 2.5], 'bill tính lại, hoàn tiền phần thiếu');
  assert.equal((await call('/api/products')).data.find(x => x.id === p.id).stock, stockBefore + 1.5);
  assert.equal((await call(`/api/order-diffs/${list[0].id}/decide`, { method: 'POST', body: { approve: true } })).status, 409, 'không duyệt hai lần');
  assert.equal((await call('/internal/bills?branch=5', S)).data.bills[0].diff.status, 'da_duyet');

  await send([{ code: 'BL1', actual: 2 }]); const d2 = (await call('/api/order-diffs')).data[0];
  assert.equal((await call(`/api/order-diffs/${d2.id}/decide`, { method: 'POST', body: { approve: false } })).status, 400, 'từ chối cần lý do');
  assert.equal((await call(`/api/order-diffs/${d2.id}/decide`, { method: 'POST', body: { approve: false, reason: 'cân lại đủ' } })).status, 200);
  assert.equal((await call(`/api/orders/${sale.id}`)).data.total, 750);
  const rej = (await call('/internal/bills?branch=5', S)).data.bills[0].diff; assert.deepEqual([rej.status, rej.reason, rej.items[0].actual], ['tu_choi', 'cân lại đủ', 2]);
  assert.equal((await call('/internal/lech-dong-y', { ...S, method: 'POST', body: { code: sale.code, branch_id: 6 } })).status, 409, 'chi nhánh khác');
  assert.equal((await call('/internal/lech-dong-y', { ...S, method: 'POST', body: { code: sale.code, branch_id: 5 } })).status, 200);
  assert.equal((await call('/internal/bills?branch=5', S)).data.bills[0].diff.status, 'cn_dong_y');
});
