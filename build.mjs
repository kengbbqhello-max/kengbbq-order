// Dựng thư mục dist cho Cloudflare Pages: node build.mjs admin   (TỔNG KHO)  hoặc   node build.mjs shop   (CHI NHÁNH ORDER)
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { PAGES } from './src/cloud/admin.js';

const mode = process.argv[2];
if (!['admin', 'shop'].includes(mode)) { console.error('Dùng: node build.mjs admin | shop'); process.exit(1); }
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
let include;
if (mode === 'admin') {
  cpSync('public', 'dist', { recursive: true });
  cpSync('node_modules/zxing-wasm/dist/iife/reader/index.js', 'dist/vendor/zxing-wasm-reader.js'); // bộ đọc mã vạch WASM (iPhone, trình duyệt không có BarcodeDetector)
  cpSync('node_modules/zxing-wasm/dist/reader/zxing_reader.wasm', 'dist/vendor/zxing_reader.wasm');
  const pages = Object.keys(PAGES);
  include = ['/', '/api/*', '/internal/*', '/sso', ...pages, ...pages.map(p => p.replace('.html', ''))];
} else {
  cpSync('public-shop', 'dist', { recursive: true });
  for (const f of ['style.css', 'app.js', 'icons.js', 'scanner.js', 'anh-pl.js', 'logo.png']) cpSync('public/' + f, 'dist/' + f); // dùng chung với web quản trị
  cpSync('public/fonts', 'dist/fonts', { recursive: true }); // font Plus Jakarta Sans (V10)
  cpSync('public/img', 'dist/img', { recursive: true }); // ảnh phân loại (dùng chung với web quản trị)
  include = ['/', '/index.html', '/index', '/don.html', '/don', '/dang-nhap.html', '/dang-nhap', '/api/*'];
}
// Chỉ những đường dẫn này chạy code (Functions); file tĩnh còn lại (css, js, ảnh) Cloudflare phục vụ thẳng, không tốn lượt chạy.
writeFileSync('dist/_routes.json', JSON.stringify({ version: 1, include, exclude: [] }, null, 1));
// Cấu hình Cloudflare nằm trong code (dashboard hay lỗi khi lưu cờ nodejs_compat). Tên project và địa chỉ web khách khác nhau theo web.
const project = { admin: 'kengbbq-tongkho', shop: 'kengbbq-order' }[mode];
writeFileSync('wrangler.toml', `# Tạo tự động bởi build.mjs (không sửa tay, không đưa lên GitHub)
name = "${project}"
pages_build_output_dir = "dist"
compatibility_date = "2025-12-01"
compatibility_flags = ["nodejs_compat"]

# Cho code chạy gần database (Supabase Tokyo), đỡ mỗi truy vấn một vòng xa
[placement]
region = "aws:ap-northeast-1"

[vars]
APP_MODE = "${mode}"
SHOP_URL = "https://kengbbq-order.pages.dev"
KIEMKHO_URL = "https://kengbbq-kiemkho.pages.dev"

# Hyperdrive nối tới Supabase (mã cấu hình, không phải bí mật)
[[hyperdrive]]
binding = "HYPERDRIVE"
id = "070088671a13463d8c348a61fa56b50b"
`);
console.log('Đã dựng dist cho', mode);
// Font và ảnh ít đổi: điện thoại giữ 7 ngày, khỏi hỏi lại mỗi lần mở (đổi ảnh thì đặt tên mới)
writeFileSync('dist/_headers', ['/fonts/*', '/img/*', '/logo.png'].map(p => p + '\n  Cache-Control: public, max-age=604800\n').join(''));
