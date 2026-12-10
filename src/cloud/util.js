// Phần dùng chung cho bản chạy trên Cloudflare (Pages Functions) + Supabase Postgres.
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ---------- kiểm tra input ----------
export function int(v, name, min = 0, max = 1e12) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${name} không hợp lệ`);
  return n;
}
// Số lượng hàng: cho phép lẻ tối đa 1 chữ số sau dấu phẩy (1,5 kg). Cột database vẫn rộng 3 chữ số; r3 làm tròn để không dính sai số số thực.
export const r3 = n => Math.round(n * 1000) / 1000;
export function dec(v, name, min = 0.1, max = 1e9) {
  const n = Number(v);
  if (v === '' || v === null || v === undefined || !Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${name} không hợp lệ`);
  if (Math.abs(n * 10 - Math.round(n * 10)) > 1e-6) throw new HttpError(400, `${name} chỉ được tối đa 1 chữ số sau dấu phẩy (ví dụ 1,5)`);
  return r3(n);
}
export function str(v, name, { max = 200, required = false } = {}) {
  const s = (v ?? '').toString().trim();
  if (required && !s) throw new HttpError(400, `Vui lòng nhập ${name}`);
  if (s.length > max) throw new HttpError(400, `${name} quá dài (tối đa ${max} ký tự)`);
  return s;
}

// Bỏ dấu tiếng Việt + chữ thường để tìm "ba chi" ra "Ba chỉ bò", "MÌ" ra "mì".
export const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();

// Ngày hôm nay theo giờ Việt Nam (UTC+7): YYYY-MM-DD.
export const vnDate = (d = new Date()) => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10);

// Mã hóa mật khẩu NGAY TRONG Postgres (bcrypt, pgcrypto): Worker miễn phí chỉ có 10ms CPU, băm mật khẩu ở Worker sẽ quá giới hạn.
export const HASH_SQL = "extensions.crypt(?, extensions.gen_salt('bf', 10))";
export const isBcrypt = h => /^\$2[aby]\$\d\d\$/.test(h ?? '');

// Giới hạn số lần theo IP, lưu trong RAM của từng máy chủ Cloudflare.
// shortcut: mỗi isolate Cloudflare đếm riêng và mất khi bị thu hồi, chỉ chặn được dò mật khẩu thô sơ; muốn chặt hơn thì bật Rate limiting rule của Cloudflare.
export function rateLimit(max, windowMs, message) {
  const hits = new Map();
  return req => {
    const now = Date.now();
    const list = (hits.get(req.ip) || []).filter(t => now - t < windowMs);
    if (list.length >= max) throw new HttpError(429, message);
    list.push(now); hits.set(req.ip, list);
    if (hits.size > 5000) hits.clear(); // chặn phình RAM
  };
}
