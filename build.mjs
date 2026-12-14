// Dựng thư mục dist cho Cloudflare Pages: node build.mjs admin (TỔNG KHO) hoặc node build.mjs shop (CHI NHÁNH ORDER).
// Đóng gói asset .js/.css có content-hash (/assets/<name>.<hash>.<ext>), phục vụ trang HTML tĩnh thẳng từ Edge CDN (không qua Worker).
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, basename, join } from 'node:path';

const mode = process.argv[2];
if (!['admin', 'shop'].includes(mode)) { console.error('Dùng: node build.mjs admin | shop'); process.exit(1); }
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/assets', { recursive: true });

let include;
if (mode === 'admin') {
  cpSync('public', 'dist', { recursive: true });
  cpSync('node_modules/zxing-wasm/dist/iife/reader/index.js', 'dist/vendor/zxing-wasm-reader.js');
  cpSync('node_modules/zxing-wasm/dist/reader/zxing_reader.wasm', 'dist/vendor/zxing_reader.wasm');
  // Trang chủ tĩnh: kiểm tra sessionStorage('me:v1') hoặc /api/auth/me rồi chuyển hướng (không tốn Worker + DB RTT khi tải HTML).
  writeFileSync('dist/index.html', `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TỔNG KHO · Kẻng BBQ</title><link rel="icon" href="/logo.png"><meta name="theme-color" content="#47382b"></head><body style="margin:0;background:#f5efe9"><script>
(async()=>{try{const c=JSON.parse(sessionStorage.getItem('me:v1')||'null');if(c?.home)return location.replace(c.home.replace(/\\.html$/,''));}catch{}
try{const r=await fetch('/api/auth/me');if(r.ok){const d=await r.json();try{sessionStorage.setItem('me:v1',JSON.stringify(d));}catch{}return location.replace((d.home||'/dashboard').replace(/\\.html$/,''));}}catch{}
location.replace('/dang-nhap');})();
</script></body></html>`);
  include = ['/api/*', '/internal/*', '/sso'];
} else {
  cpSync('public-shop', 'dist', { recursive: true });
  for (const f of ['style.css', 'app.js', 'icons.js', 'scanner.js', 'anh-pl.js', 'logo.png']) cpSync('public/' + f, 'dist/' + f);
  cpSync('public/fonts', 'dist/fonts', { recursive: true });
  cpSync('public/img', 'dist/img', { recursive: true });
  include = ['/api/*'];
}

// Content-hash các asset .js / .css ở thư mục gốc dist -> /assets/<name>.<hash>.<ext> (2 lượt để ổn định import chéo).
const hash8 = buf => createHash('sha256').update(buf).digest('hex').slice(0, 8);
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rootFiles = readdirSync('dist', { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name);
const assetFiles = rootFiles.filter(f => /\.(js|css)$/.test(f));

const contents = new Map(assetFiles.map(f => [f, readFileSync(join('dist', f), 'utf8')]));
const urlMap = new Map();
for (const f of assetFiles) {
  const ext = extname(f), base = basename(f, ext);
  urlMap.set('/' + f, `/assets/${base}.${hash8(contents.get(f))}${ext}`);
}
const rewriteRefs = (text, map) => {
  let out = text;
  for (const [oldUrl, newUrl] of map) {
    out = out.replace(new RegExp(`(['"\\(])${escRe(oldUrl)}(['"\\)])`, 'g'), `$1${newUrl}$2`);
  }
  return out;
};
const finalMap = new Map();
const finalContents = new Map();
for (const f of assetFiles) {
  const rewritten = rewriteRefs(contents.get(f), urlMap);
  const ext = extname(f), base = basename(f, ext);
  finalMap.set('/' + f, `/assets/${base}.${hash8(rewritten)}${ext}`);
  finalContents.set(f, rewritten);
}
for (const f of assetFiles) {
  const finalBody = rewriteRefs(finalContents.get(f), finalMap);
  writeFileSync(join('dist', finalMap.get('/' + f).slice(1)), finalBody);
  unlinkSync(join('dist', f));
}
for (const f of rootFiles.filter(f => f.endsWith('.html'))) {
  const htmlPath = join('dist', f);
  const updated = rewriteRefs(readFileSync(htmlPath, 'utf8'), finalMap);
  writeFileSync(htmlPath, updated);
  for (const oldUrl of finalMap.keys()) {
    if (new RegExp(`["']${escRe(oldUrl)}["']`).test(updated)) {
      throw new Error(`Chưa đổi hết đường dẫn ${oldUrl} trong ${f}`);
    }
  }
}

writeFileSync('dist/_routes.json', JSON.stringify({ version: 1, include, exclude: [] }, null, 1));
const project = { admin: 'kengbbq-tongkho', shop: 'kengbbq-order' }[mode];
writeFileSync('wrangler.toml', `# Tạo tự động bởi build.mjs (không sửa tay, không đưa lên GitHub)
name = "${project}"
pages_build_output_dir = "dist"
compatibility_date = "2026-04-01"
compatibility_flags = ["nodejs_compat"]

[observability.logs]
enabled = true
invocation_logs = false

# Cho code chạy gần database (Supabase Tokyo), đỡ mỗi truy vấn một vòng xa
[placement]
mode = "smart"

[vars]
APP_MODE = "${mode}"
SHOP_URL = "https://kengbbq-order.pages.dev"
KIEMKHO_URL = "https://kengbbq-kiemkho.pages.dev"

# Hyperdrive nối tới Supabase (mã cấu hình, không phải bí mật)
[[hyperdrive]]
binding = "HYPERDRIVE"
id = "070088671a13463d8c348a61fa56b50b"
`);
writeFileSync('dist/_headers', [
  '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n',
  '/fonts/*\n  Cache-Control: public, max-age=31536000, immutable\n',
  '/vendor/*\n  Cache-Control: public, max-age=2592000\n',
  '/img/*\n  Cache-Control: public, max-age=604800\n',
  '/logo.png\n  Cache-Control: public, max-age=604800\n',
  '/*.html\n  Cache-Control: no-cache\n',
  '/\n  Cache-Control: no-cache\n',
].join(''));
console.log(`Đã dựng dist cho ${mode} (${finalMap.size} assets đã hash)`);
