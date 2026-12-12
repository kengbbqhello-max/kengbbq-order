// Cloudflare Pages Functions: mọi yêu cầu /api/* và các trang cần đăng nhập đi qua đây (xem build.mjs → _routes.json).
// Biến môi trường (đặt trên Cloudflare, KHÔNG để trong code): APP_MODE = admin | shop, DATABASE_URL (bí mật), SHOP_URL, SHOP_NAME, STORE_PHONE.
import { handle } from '../src/cloud/handler.js';
import { connectPostgres, readCache } from '../src/cloud/pg.js';

export async function onRequest({ request, env, waitUntil }) {
  // Ưu tiên Hyperdrive (kết nối ổn định, có mã hóa tới Supabase); không có thì dùng DATABASE_URL trực tiếp.
  const url = env.HYPERDRIVE?.connectionString || env.DATABASE_URL;
  if (!url) return Response.json({ error: 'Chưa cấu hình kết nối database (Hyperdrive hoặc DATABASE_URL)' }, { status: 500 });
  const { db: raw, close } = connectPostgres(url, { ssl: !env.HYPERDRIVE }), db = request.method === 'GET' ? readCache(raw) : raw;
  try {
    return await handle(request, { env, db, assets: r => env.ASSETS.fetch(r) });
  } finally {
    waitUntil(close()); // đóng kết nối sau khi đã trả lời khách
  }
}
