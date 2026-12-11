// Đổi chu kỳ sao lưu tự động: node scripts/dat-lich-sao-luu.mjs 6h|12h|24h|48h|7d   (hoặc "xem" để xem mức hiện tại)
// Tác vụ Windows vẫn chạy mỗi giờ; scripts/sao-luu.mjs đọc chu kỳ này rồi quyết định có sao lưu hay không.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';

export const CONFIG = process.env.KENG_BACKUP_CONFIG || join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'KengBBQ', 'sao-luu-cau-hinh.json');
export const LEVELS = { '6h': 6, '12h': 12, '24h': 24, '48h': 48, '7d': 168 };
export const everyHours = () => { try { const h = Number(JSON.parse(readFileSync(CONFIG, 'utf8')).gio); return h >= 1 && h <= 720 ? h : 48; } catch { return 48; } };

if (process.argv[1]?.endsWith('dat-lich-sao-luu.mjs')) {
  const a = process.argv[2];
  if (!a || a === 'xem') console.log(`Chu kỳ sao lưu hiện tại: ${everyHours()} giờ${existsSync(CONFIG) ? '' : ' (mặc định)'}. Các mức: ${Object.keys(LEVELS).join(', ')}.`);
  else if (!LEVELS[a]) { console.error(`Mức không hợp lệ. Chọn một trong: ${Object.keys(LEVELS).join(', ')}`); process.exit(1); }
  else { mkdirSync(dirname(CONFIG), { recursive: true }); writeFileSync(CONFIG, JSON.stringify({ gio: LEVELS[a] }), 'utf8'); console.log(`Đã đặt: sao lưu mỗi ${LEVELS[a]} giờ (khi máy bật). Có hiệu lực ngay ở lần kiểm tra kế tiếp.`); }
}
