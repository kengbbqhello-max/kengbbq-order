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
  cpSync('node_modules/@zxing/library/umd/index.min.js', 'dist/vendor/zxing.min.js'); // bộ đọc mã vạch bằng camera
  const pages = Object.keys(PAGES);
  include = ['/', '/api/*', ...pages, ...pages.map(p => p.replace('.html', ''))];
} else {
  cpSync('public-shop', 'dist', { recursive: true });
  for (const f of ['style.css', 'app.js', 'logo.png']) cpSync('public/' + f, 'dist/' + f); // dùng chung với web quản trị
  include = ['/', '/index.html', '/index', '/don.html', '/don', '/dang-nhap.html', '/dang-nhap', '/api/*'];
}
// Chỉ những đường dẫn này chạy code (Functions); file tĩnh còn lại (css, js, ảnh) Cloudflare phục vụ thẳng, không tốn lượt chạy.
writeFileSync('dist/_routes.json', JSON.stringify({ version: 1, include, exclude: [] }, null, 1));
console.log('Đã dựng dist cho', mode);
