import test from 'node:test';
import assert from 'node:assert/strict';
import { renderSVG } from 'uqr';
import { readBarcodes } from 'zxing-wasm/reader';
import { code128Svg } from '../src/cloud/code128.js';

// Rasterize SVG <rect> và <path d="M x,y h w v h ..."> thành RGBA ImageData cho zxing-wasm kiểm chứng thật.
function rasterizeSvg(svg) {
  const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(svg);
  assert.ok(vb, 'SVG phải có viewBox');
  const w = Number(vb[1]), h = Number(vb[2]);
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  const fillRect = (rx, ry, rw, rh) => {
    const x0 = Math.max(0, Math.floor(rx)), y0 = Math.max(0, Math.floor(ry));
    const x1 = Math.min(w, Math.ceil(rx + rw)), y1 = Math.min(h, Math.ceil(ry + rh));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * w + x) * 4;
        data[idx] = 0; data[idx + 1] = 0; data[idx + 2] = 0; data[idx + 3] = 255;
      }
    }
  };
  // Code128: <g transform="translate(0,4)"><path d="M20,0h4v42h-4z..."/>
  const gMatch = /translate\((\d+),(\d+)\)/.exec(svg);
  const ox = gMatch ? Number(gMatch[1]) : 0, oy = gMatch ? Number(gMatch[2]) : 0;
  for (const m of svg.matchAll(/M(\d+),(\d+)h(\d+)v(\d+)/g)) {
    fillRect(ox + Number(m[1]), oy + Number(m[2]), Number(m[3]), Number(m[4]));
  }
  // uqr: <rect x="..." y="..." width="..." height="..." fill="#000".../>
  for (const m of svg.matchAll(/<rect[^>]*>/g)) {
    const tag = m[0];
    if (/fill="#fff"|fill="white"|width="100%"/.test(tag)) continue;
    const gx = /x="([\d.]+)"/.exec(tag), gy = /y="([\d.]+)"/.exec(tag);
    const gw = /width="([\d.]+)"/.exec(tag), gh = /height="([\d.]+)"/.exec(tag);
    if (gx && gy && gw && gh) fillRect(Number(gx[1]), Number(gy[1]), Number(gw[1]), Number(gh[1]));
  }
  return { data, width: w, height: h };
}

test('code128Svg: zxing-wasm đọc lại chính xác mã SKU, mã lô và mã vạch số dài (Code B & Code C)', async () => {
  for (const sample of ['BC01', 'SKU-260401', '8934567890123', 'KENG_2026-001', '12345678']) {
    const svg = code128Svg(sample, { height: 48, barWidth: 2, includeText: true });
    const img = rasterizeSvg(svg);
    const res = await readBarcodes(img, { formats: ['Code128'], tryHarder: true });
    assert.equal(res.length, 1, `Không đọc được Code128 cho "${sample}"`);
    assert.equal(res[0].text, sample);
  }
});

test('uqr QR SVG: zxing-wasm đọc lại chính xác VietQR và bill QR ~2600 byte (ECC L)', async () => {
  const vietQr = '00020101021238570010A00000072701270006970436011301234567890120208QRIBFTTA530370454062500005802VN62140810KENG BBQ6304ABCD';
  const items = Array.from({ length: 56 }, (_, i) => ({ code: `SP${String(i + 1).padStart(3, '0')}`, qty: 12.5, price: 295000 }));
  const longBill = JSON.stringify({ code: 'DH000123', branch_id: 2, date: '2026-04-14', items, sig: 'a'.repeat(64) });
  assert.ok(longBill.length > 2000 && longBill.length < 2800);

  for (const [label, text, ecc] of [['VietQR', vietQr, 'M'], ['LongBill', longBill, 'L']]) {
    const svg = renderSVG(text, { ecc, border: 2, pixelSize: 3 });
    const img = rasterizeSvg(svg);
    const res = await readBarcodes(img, { formats: ['QRCode'], tryHarder: true });
    assert.equal(res.length, 1, `Không đọc được QR cho ${label}`);
    assert.equal(res[0].text, text);
  }
});
