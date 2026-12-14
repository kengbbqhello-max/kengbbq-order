// Cửa vào chung: nhận Request, chọn web (quản trị hay đặt hàng) theo env.APP_MODE, trả Response.
// Không khớp route nào thì phục vụ file tĩnh qua `assets` (Cloudflare Pages: env.ASSETS.fetch).
import { createAdminApp } from './admin.js';
import { createShopApp } from './shop.js';
import { makeReq, makeRes, errorResponse } from './mini.js';

const apps = new Map(); // dựng 1 lần cho mỗi mode trong mỗi isolate

export async function handle(request, { env, db, assets, cache = apps, waitUntil = null }) {
  const mode = env.APP_MODE === 'shop' ? 'shop' : 'admin';
  let a = cache.get(mode);
  if (!a) cache.set(mode, a = (mode === 'shop' ? createShopApp : createAdminApp)(env));
  try {
    const req = await makeReq(request, db, waitUntil, assets), res = makeRes();
    if (!req.path.startsWith('/api/') && !req.path.startsWith('/internal/lech') && request.method !== 'GET' && request.method !== 'HEAD') return new Response('Not found', { status: 404 });
    if (await a.app.handle(req, res)) return res.toResponse();
    if (req.path.startsWith('/api/')) return Response.json({ error: 'Không tìm thấy' }, { status: 404 });
    const to = a.gate(req);
    if (to) return new Response(null, { status: 302, headers: { location: to } });
    // Pages tự chuyển /x.html thành /x (đổi địa chỉ trên thanh trình duyệt làm hỏng nút menu đang chọn), nên xin file không có đuôi .html.
    const file = req.path === '/index.html' ? '/' : req.path.replace(/\.html$/, '');
    return assets(new Request(new URL(file, request.url), request));
  } catch (err) {
    return errorResponse(err);
  }
}
