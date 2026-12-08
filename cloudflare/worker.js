// Worker trên Cloudflare: nhận khách ở địa chỉ *.workers.dev, chuyển qua đường hầm (Workers VPC) về app trên máy kho.
// Cùng 1 file cho 2 web; cổng và kết nối VPC khai báo trong wrangler.toml.
const OFFLINE = `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tạm thời không kết nối được</title>
<body style="font-family:system-ui,Segoe UI,sans-serif;background:#f5efe9;color:#2a1f17;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center">
<div><div style="font-size:3rem">🔌</div><h1 style="color:#47382b">Máy chủ ở kho đang tắt hoặc mất mạng</h1>
<p>Vui lòng thử lại sau ít phút. Nếu vẫn không được, báo cho tổng kho Kẻng BBQ.</p></div></body></html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    headers.set('X-Client-IP', request.headers.get('CF-Connecting-IP') || '');
    headers.set('X-Client-Proto', 'https');
    try {
      return await env.APP.fetch(new Request(`http://127.0.0.1:${env.PORT}${url.pathname}${url.search}`, {
        method: request.method, headers, body: request.body, redirect: 'manual',
      }));
    } catch {
      return new Response(OFFLINE, { status: 502, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
  },
};
