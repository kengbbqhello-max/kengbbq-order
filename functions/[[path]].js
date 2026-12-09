// Cloudflare Pages Functions: mọi yêu cầu /api/* và các trang cần đăng nhập đi qua đây (xem build.mjs → _routes.json).
// Biến môi trường (đặt trên Cloudflare, KHÔNG để trong code): APP_MODE = admin | shop, DATABASE_URL (bí mật), SHOP_URL, SHOP_NAME, STORE_PHONE.
import { handle } from '../src/cloud/handler.js';
import { connectPostgres } from '../src/cloud/pg.js';

export async function onRequest({ request, env, waitUntil }) {
  if (!env.DATABASE_URL) return Response.json({ error: 'Chưa cấu hình DATABASE_URL trên Cloudflare' }, { status: 500 });
  const { db, close } = connectPostgres(env.DATABASE_URL);
  try {
    return await handle(request, { env, db, assets: r => env.ASSETS.fetch(r) });
  } finally {
    waitUntil(close()); // đóng kết nối sau khi đã trả lời khách
  }
}
