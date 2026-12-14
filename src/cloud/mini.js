// Bộ định tuyến rất nhỏ thay Express: giữ nguyên cách viết app.get('/duong-dan/:id', kiem_tra..., xu_ly).
// Các hàm kiểm tra (guard) đứng trước chỉ nhận (req) và ném HttpError nếu không hợp lệ; hàm cuối là xử lý chính (req, res).
import { HttpError } from './util.js';

function compile(path) {
  const keys = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  return { re, keys };
}

export function createRouter() {
  const exact = new Map(), layers = [], before = [];
  const add = method => (path, ...fns) => {
    for (const p of [].concat(path)) {
      if (!p.includes(':')) exact.set(method + ' ' + p.replace(/\/$/, ''), { fns });
      else layers.push({ method, ...compile(p), fns });
    }
  };
  return {
    get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE'),
    use: fn => before.push(fn), // chạy trước mọi route (nạp phiên đăng nhập)
    // Trả Response nếu có route khớp, null nếu không có (để phục vụ file tĩnh).
    async handle(req, res) {
      for (const fn of before) await fn(req, res);
      const hit = exact.get(req.method + ' ' + req.path.replace(/\/$/, ''));
      if (hit) {
        req.params = {};
        for (const fn of hit.fns.slice(0, -1)) await fn(req, res);
        await hit.fns.at(-1)(req, res);
        return true;
      }
      for (const l of layers) {
        if (l.method !== req.method) continue;
        const m = l.re.exec(req.path);
        if (!m) continue;
        req.params = Object.fromEntries(l.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        for (const fn of l.fns.slice(0, -1)) await fn(req, res);
        await l.fns.at(-1)(req, res);
        return true;
      }
      return false;
    },
  };
}

// req/res tối giản giống Express (chỉ phần code đang dùng).
export async function makeReq(request, db, waitUntil = null, assets = null) {
  const url = new URL(request.url);
  let body;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const text = await request.text();
    const maxLen = url.pathname === '/api/products/import' ? 2_000_000 : 100_000;
    if (text.length > maxLen) throw new HttpError(413, 'Dữ liệu gửi lên quá lớn');
    if (text) { try { body = JSON.parse(text); } catch { throw new HttpError(400, 'Dữ liệu gửi lên không hợp lệ'); } }
  }
  return {
    method: request.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, db, raw: request, waitUntil, assets, headers: { cookie: request.headers.get('cookie') || '', 'x-sync-secret': request.headers.get('x-sync-secret') || '' },
    ip: request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || '',
    secure: url.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https',
    params: {}, user: null, sid: null,
  };
}

export function makeRes() {
  const res = {
    statusCode: 200, headers: new Headers(), payload: null,
    status(n) { res.statusCode = n; return res; },
    set(k, v) { res.headers.set(k, v); return res; },
    setHeader(k, v) { res.headers.append(k, v); return res; },
    type(t) { res.headers.set('content-type', t); return res; },
    json(o) { res.headers.set('content-type', 'application/json; charset=utf-8'); res.payload = JSON.stringify(o); return res; },
    send(t) { res.payload = t; return res; },
    redirect(url) { res.statusCode = 302; res.headers.set('location', url); return res; },
    toResponse() { return new Response(res.payload, { status: res.statusCode, headers: res.headers }); },
  };
  return res;
}

// Lỗi của chương trình => JSON {error} giống bản cũ.
export function errorResponse(err) {
  if (err instanceof HttpError) return Response.json({ error: err.message }, { status: err.status });
  if (err?.code === '23514' && /stock/.test(err.constraint_name || err.constraint || err.message || '')) return Response.json({ error: 'Không đủ hàng trong kho' }, { status: 409 });
  console.error(err);
  return Response.json({ error: 'Lỗi hệ thống, vui lòng thử lại', code: String(err?.code ?? err?.name ?? '').slice(0, 40) }, { status: 500 }); // code: mã lỗi kỹ thuật, không lộ nội dung
}
