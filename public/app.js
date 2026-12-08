// Hàm dùng chung cho mọi trang.
export const $ = s => document.querySelector(s);
export const vnd = n => Number(n || 0).toLocaleString('vi-VN') + ' ₫';
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const time = iso => iso ? new Date(iso).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' }) : '';

export const STATUS = {
  cho_xac_nhan: 'Chờ xác nhận', da_xac_nhan: 'Đã xác nhận', dang_giao: 'Đang giao',
  da_giao: 'Đã giao', hoan_thanh: 'Hoàn thành', da_huy: 'Đã hủy',
};
export const badge = s => `<span class="badge ${esc(s)}">${esc(STATUS[s] || s)}</span>`;
// Trạng thái thanh toán của đơn bán / đơn nhập.
export const payBadge = (total, paid) => paid >= total ? '<span class="badge ok">Đã thanh toán</span>'
  : paid > 0 ? `<span class="badge warn">Còn nợ ${vnd(total - paid)}</span>` : `<span class="badge bad">Chưa thanh toán</span>`;
export const ROLE = { admin: 'Admin', kho: 'Quản lý kho', nhan_vien: 'Nhân viên', khach: 'Khách hàng' };

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !path.startsWith('/api/public') && !path.startsWith('/api/auth/login')) { location.href = '/dang-nhap.html'; throw new Error('Vui lòng đăng nhập'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Có lỗi xảy ra');
  return data;
}

export function toast(msg, isError = false) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.textContent = msg; t.className = isError ? 'err' : ''; t.style.display = 'block';
  clearTimeout(t._h); t._h = setTimeout(() => (t.style.display = 'none'), isError ? 5000 : 2500);
}

// Chạy fn, báo lỗi bằng toast thay vì để lỗi im lặng.
export const safe = fn => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, true); } };

const MENU = [
  ['/dashboard.html', '📊', 'Dashboard', ['admin']],
  ['/ban-hang.html', '🧾', 'Bán tại quầy', ['admin', 'nhan_vien']],
  ['/don-hang.html', '📦', 'Đơn hàng', ['admin', 'nhan_vien']],
  ['/san-pham.html', '🥩', 'Sản phẩm', ['admin', 'kho', 'nhan_vien']],
  ['/nhap-hang.html', '📥', 'Nhập hàng', ['admin', 'kho']],
  ['/kho.html', '🏬', 'Kho', ['admin', 'kho']],
  ['/khach-hang.html', '🤝', 'Khách hàng', ['admin', 'nhan_vien']],
  ['/nha-cung-cap.html', '🚚', 'Nhà cung cấp', ['admin', 'kho']],
  ['/in-tem.html', '🏷️', 'In tem', ['admin', 'kho']],
  ['/qr-cua-hang.html', '📱', 'QR đặt hàng', ['admin', 'kho', 'nhan_vien']],
  ['/nguoi-dung.html', '👥', 'Tài khoản', ['admin']],
];
export const BRAND = 'TỔNG KHO';
const brandHtml = `<a class="brand" href="/"><img src="/logo.png" alt="Logo Kẻng BBQ"><span><b>${BRAND}</b><small>Kẻng BBQ · Hệ thống lẩu nướng</small></span></a>`;
const initials = n => String(n || '?').trim().split(/s+/).slice(-1)[0][0]?.toUpperCase() || '?';

// Vẽ khung trang theo quyền: máy tính = thanh bên; điện thoại = thanh trên + 4 tab dưới + nút "Thêm" mở toàn bộ menu.
export async function initPage() {
  const { user } = await api('/api/auth/me');
  const items = MENU.filter(m => m[3].includes(user.role));
  const link = ([href, ic, label]) => `<a href="${href}" class="${location.pathname === href ? 'on' : ''}"><span class="ic" aria-hidden="true">${ic}</span><span class="lbl">${label}</span></a>`;
  const tabs = items.slice(0, 4), inTabs = tabs.some(m => m[0] === location.pathname);

  const side = document.createElement('aside');
  side.className = 'side';
  side.innerHTML = `${brandHtml}
    <nav aria-label="Menu chính">${items.map(link).join('')}</nav>
    <a class="alert" id="stockAlert" href="/san-pham.html?low=1" hidden></a>
    <div class="me"><span class="av" aria-hidden="true">${esc(initials(user.full_name))}</span><div><b>${esc(user.full_name)}</b>${ROLE[user.role]}</div>
      <div class="btns"><button class="sm" data-pw>Đổi mật khẩu</button><button class="sm" data-logout>Đăng xuất</button></div></div>`;

  const top = document.createElement('header');
  top.className = 'topbar';
  top.innerHTML = `${brandHtml}<a class="icon-btn" href="/san-pham.html?low=1" style="margin-left:auto" aria-label="Cảnh báo hết hàng">🔔<span class="dot" id="bellCount" hidden></span></a>`;

  const bar = document.createElement('nav');
  bar.className = 'tabbar'; bar.setAttribute('aria-label', 'Menu nhanh');
  bar.innerHTML = tabs.map(link).join('') + `<button type="button" data-more class="${inTabs ? '' : 'on'}"><span class="ic" aria-hidden="true">☰</span><span class="lbl">Thêm</span></button>`;

  const sheet = document.createElement('dialog');
  sheet.className = 'sheet';
  sheet.innerHTML = `<div style="display:flex;gap:12px;align-items:center"><span class="av" aria-hidden="true">${esc(initials(user.full_name))}</span>
      <div><b>${esc(user.full_name)}</b><div class="muted">${ROLE[user.role]}</div></div></div>
    <nav aria-label="Toàn bộ menu">${items.map(link).join('')}</nav>
    <div class="row"><button data-pw>🔑 Đổi mật khẩu</button><button data-logout class="danger">Đăng xuất</button></div>
    <p style="margin-bottom:0"><button data-close style="width:100%">Đóng</button></p>`;

  document.body.prepend(side, top);
  document.body.append(bar, sheet);
  document.body.classList.add('has-side');
  document.addEventListener('click', safe(async e => {
    const t = e.target.closest('[data-pw],[data-logout],[data-more],[data-close]'); if (!t) return;
    if (t.hasAttribute('data-more')) return sheet.showModal();
    if (t.hasAttribute('data-close')) return sheet.close();
    if (t.hasAttribute('data-logout')) { await api('/api/auth/logout', { method: 'POST' }); location.href = '/dang-nhap.html'; return; }
    const old_password = prompt('Mật khẩu hiện tại:'); if (!old_password) return;
    const new_password = prompt('Mật khẩu mới (tối thiểu 6 ký tự):'); if (!new_password) return;
    await api('/api/auth/password', { method: 'POST', body: { old_password, new_password } });
    toast('Đã đổi mật khẩu');
  }));
  refreshAlerts(); setInterval(refreshAlerts, 60000);
  return user;
}

// Cảnh báo hết hàng: số mặt hàng có tồn ≤ tồn tối thiểu.
export async function refreshAlerts() {
  const el = $('#stockAlert'); if (!el) return;
  const list = await api('/api/stock-alerts').catch(() => []);
  el.hidden = !list.length;
  const bell = $('#bellCount'); if (bell) { bell.hidden = !list.length; bell.textContent = list.length; }
  const out = list.filter(p => p.stock === 0).length;
  el.innerHTML = `⚠️ <b>${list.length} mặt hàng</b> dưới tồn min${out ? ` · <b>${out}</b> đã hết` : ''}`;
}

// ---------- tìm sản phẩm theo chữ gõ / mã quét ----------
// Nhận "SKU — tên", SKU, mã vạch, SKU lô in trên tem (SKU-YYMMDD), hoặc một phần tên nếu chỉ khớp đúng 1 sản phẩm.
export async function findProduct(products, value) {
  const v = String(value ?? '').trim(), lc = v.toLowerCase();
  if (!v) return null;
  const exact = products.find(p => `${p.sku} — ${p.name}` === v || p.sku.toLowerCase() === lc || p.barcode === v);
  if (exact) return exact;
  try { return await api('/api/products/lookup/' + encodeURIComponent(v)); } catch {} // giữ thông tin lô khi quét tem lô
  const hits = matchProducts(products, v);
  const byName = hits.find(p => norm(p.name) === norm(v));
  if (byName || hits.length === 1) return byName || hits[0];
  if (hits.length) return null; // nhiều sản phẩm khớp: để người dùng chọn
  // Danh sách trên trang có thể đã cũ (sản phẩm vừa tạo ở tab khác) → hỏi lại server.
  const fresh = await api('/api/products?q=' + encodeURIComponent(v)).catch(() => []);
  return fresh.find(p => norm(p.name) === norm(v)) || (fresh.length === 1 ? fresh[0] : null);
}

// Ô tìm sản phẩm có danh sách gợi ý lấy trực tiếp từ server (luôn thấy sản phẩm mới tạo).
// Enter / máy quét / camera: tìm theo mã vạch, SKU, SKU lô hoặc tên; khớp nhiều thì hiện danh sách để bấm chọn.
// keep = true: sau khi chọn, ô giữ "SKU — tên" (ô chọn 1 sản phẩm cho form); false: xóa ô để quét tiếp.
export function productSearch(input, onPick, { keep = false } = {}) {
  const label = p => `${p.sku} — ${p.name}`;
  let picked = null;
  const list = document.createElement('div');
  list.className = 'pick-list'; list.hidden = true;
  input.after(list);
  let found = [], timer;
  const show = async () => {
    const q = input.value.trim();
    if (!q) { list.hidden = true; return; }
    found = await api('/api/products?q=' + encodeURIComponent(q)).catch(() => []);
    if (input.value.trim() !== q) return; // đã gõ tiếp
    list.hidden = !found.length;
    list.innerHTML = found.slice(0, 12).map(p => `<button type="button" data-pick="${p.id}"><span>${esc(p.name)} <span class="muted">${esc(p.sku)}</span></span><span class="muted" style="white-space:nowrap">${vnd(p.price)} · tồn ${p.stock} ${esc(p.unit)}</span></button>`).join('');
  };
  const pick = p => { clearTimeout(timer); picked = p; input.value = keep ? label(p) : ''; list.hidden = true; onPick(p); input.focus(); };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(show, 200); });
  list.onclick = e => { const p = found.find(x => x.id === Number(e.target.closest('[data-pick]')?.dataset.pick)); if (p) pick(p); };
  // Phím mũi tên ↓ ↑ để đi qua gợi ý, Enter để chọn, Esc để đóng.
  const btns = () => [...list.querySelectorAll('button')];
  list.addEventListener('keydown', e => {
    const b = btns(), i = b.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); b[Math.min(i + 1, b.length - 1)]?.focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); i > 0 ? b[i - 1].focus() : input.focus(); }
    if (e.key === 'Escape') { list.hidden = true; input.focus(); }
  });
  input.addEventListener('keydown', safe(async e => {
    if (e.key === 'ArrowDown' && !list.hidden) { e.preventDefault(); btns()[0]?.focus(); return; }
    if (e.key === 'Escape') { list.hidden = true; return; }
    if (e.key !== 'Enter') return;
    e.preventDefault(); clearTimeout(timer);
    const v = input.value.trim(); if (!v) return;
    if (keep && picked && v === label(picked)) return; // đã chọn rồi
    await show(); // danh sách gợi ý đúng với chữ đang gõ, không dùng kết quả của lần gõ trước
    const p = await findProduct(found, v);
    if (p) return pick(p);
    toast(found.length ? 'Có nhiều sản phẩm khớp, hãy bấm chọn trong danh sách' : `Không tìm thấy sản phẩm "${v}"`, true);
  }));
}
// Bỏ dấu tiếng Việt + chữ thường: gõ "ba chi" vẫn ra "Ba chỉ bò".
export const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();
export const matchProducts = (products, value) => {
  const q = norm(value);
  return q ? products.filter(p => norm(`${p.name} ${p.sku} ${p.barcode ?? ''}`).includes(q)) : [];
};

// ---------- quét mã vạch bằng camera điện thoại ----------
let zxing;
const loadZxing = () => zxing ??= new Promise((ok, fail) => {
  const s = document.createElement('script');
  s.src = '/vendor/zxing.min.js';
  s.onload = () => ok(window.ZXing);
  s.onerror = () => { zxing = null; fail(new Error('Không tải được bộ quét mã')); };
  document.head.append(s);
});

// Mở camera, trả về chuỗi mã đọc được (hoặc null nếu đóng).
// Trình duyệt chỉ cho mở camera trực tiếp trên HTTPS hoặc localhost; qua http://IP-LAN thì chuyển sang chụp ảnh mã.
export async function scanCode() {
  const Z = await loadZxing();
  const F = Z.BarcodeFormat;
  const reader = new Z.BrowserMultiFormatReader(new Map([[Z.DecodeHintType.POSSIBLE_FORMATS,
    [F.CODE_128, F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_39, F.QR_CODE]]]), 250);
  const live = window.isSecureContext && navigator.mediaDevices?.getUserMedia;
  const dlg = document.createElement('dialog');
  dlg.className = 'scan-dlg';
  dlg.innerHTML = `<h2>Quét mã vạch</h2>${live
    ? '<div class="scan-view"><video playsinline muted></video><i></i></div><p class="muted">Đưa mã vạch vào giữa khung, giữ yên 1–2 giây.</p>'
    : `<p class="muted">Camera trực tiếp chỉ chạy khi mở web bằng địa chỉ <b>https://</b> (xem màn hình chạy server). Tạm thời chụp ảnh mã vạch:</p>
       <label class="btn primary" style="width:100%">📷 Chụp ảnh mã vạch<input type="file" accept="image/*" capture="environment" hidden></label>`}
    <p style="margin-bottom:0"><button type="button" data-close style="width:100%">Đóng</button></p>`;
  document.body.append(dlg);
  dlg.showModal();
  return new Promise(resolve => {
    let ended = false;
    const done = code => {
      if (ended) return; ended = true;
      reader.reset(); dlg.close(); dlg.remove(); resolve(code);
    };
    dlg.querySelector('[data-close]').onclick = () => done(null);
    dlg.addEventListener('close', () => done(null));
    if (live) {
      reader.decodeFromConstraints({ video: { facingMode: 'environment' } }, dlg.querySelector('video'), r => {
        if (r) { navigator.vibrate?.(80); done(r.getText()); }
      }).catch(e => { toast('Không mở được camera: ' + (e.message || e.name), true); done(null); });
    } else {
      dlg.querySelector('input').onchange = async e => {
        const f = e.target.files[0]; if (!f) return;
        const url = URL.createObjectURL(f);
        try { done((await reader.decodeFromImageUrl(url)).getText()); }
        catch { toast('Không đọc được mã, hãy chụp gần, đủ sáng và thẳng mã vạch', true); }
        finally { URL.revokeObjectURL(url); }
      };
    }
  });
}

// Gắn nút "📷 Quét" cạnh ô nhập. Mặc định: điền mã vào ô rồi giả lập Enter (như máy quét cầm tay).
export function addScanButton(input, onCode) {
  const wrap = document.createElement('div');
  wrap.className = 'scan-wrap';
  input.replaceWith(wrap);
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'scan-btn'; b.textContent = '📷 Quét';
  b.setAttribute('aria-label', 'Quét mã vạch bằng camera');
  wrap.append(input, b);
  b.onclick = safe(async () => {
    const code = await scanCode(); if (!code) return;
    if (onCode) return onCode(code);
    input.value = code;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
}
