// Khung chung của CHI NHÁNH ORDER: logo + menu trên máy tính, thanh tab dưới trên điện thoại.
import { $, api, ic, gi } from '/app.js';

export const SHOP_NAME = 'CHI NHÁNH ORDER';
export const cartCount = () => JSON.parse(localStorage.getItem('cart') || '[]').reduce((s, [, q]) => s + q, 0);
const fmtN = n => qtyf(Math.round(n * 1000) / 1000);

const ITEMS = [ // [đường dẫn, biểu tượng, tên, mã màn hình]
  ['/', 'home', 'Đặt hàng', 'shop'],
  ['/#cart', 'cart', 'Giỏ hàng', 'cart'],
  ['/don', 'clipboard', 'Đơn của tôi', 'orders'],
  ['/#profile', 'user', 'Tài khoản', 'profile'],
];

// Vẽ thanh trên (vào #sbar) và thanh tab dưới; gọi lại khi đổi màn hình hoặc giỏ hàng thay đổi.
export function renderNav(active) {
  const n = cartCount(), badge = n ? `<span class="count">${n > 999 ? '999+' : fmtN(n)}</span>` : '';
  $('#sbar').innerHTML = `<a class="brand" href="/"><img src="/logo.png" alt="Logo Kẻng BBQ"><span><b>${SHOP_NAME}</b><small>Kẻng BBQ · đặt hàng từ tổng kho</small></span></a>
    <nav class="s-nav" aria-label="Menu">
      ${ITEMS.filter(i => i[3] !== 'cart').map(([href, , label, key]) => `<a href="${href}" class="${key === active ? 'on' : ''}">${label}</a>`).join('')}
      <a href="/#cart" class="cart-link">${ic('cart')} Giỏ hàng ${badge}</a>
      <button type="button" data-logout>Thoát</button>
    </nav>`;
  let bar = $('#tabbar');
  if (!bar) { bar = document.createElement('nav'); bar.id = 'tabbar'; bar.className = 'tabbar'; bar.setAttribute('aria-label', 'Menu nhanh'); document.body.append(bar); }
  bar.innerHTML = ITEMS.map(([href, ic, label, key]) => `<a href="${href}" class="${key === active ? 'on' : ''}" ${key === active ? 'aria-current="page"' : ''}>
    <span class="ic">${gi(ic)}${key === 'cart' ? badge : ''}</span><span class="lbl">${label}</span></a>`).join('');
}

export function updateNavBadge(n = cartCount()) {
  const txt = n > 999 ? '999+' : fmtN(n);
  for (const host of [$('#sbar .cart-link'), $('#tabbar a[href="/#cart"] .ic')]) {
    if (!host) continue;
    let b = host.querySelector('.count');
    if (n) {
      if (!b) { b = document.createElement('span'); b.className = 'count'; host.append(b); }
      b.textContent = txt;
    } else if (b) b.remove();
  }
}

export async function logout() {
  try { localStorage.removeItem('shop:in'); sessionStorage.removeItem('shop:401'); } catch {}
  await api('/api/auth/logout', { method: 'POST' });
  location.href = '/dang-nhap';
}
document.addEventListener('click', e => { if (e.target.closest('[data-logout]')) logout(); });
