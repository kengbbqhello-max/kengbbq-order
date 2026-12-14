// Pure-JS ISO/IEC 15417 Code 128 (auto B/C) SVG barcode generator (< 3 KB, zero native/WASM dependencies).
// Thay thế bwip-js (2.3 MB) để giảm cold start Cloudflare Workers từ ~1.35s xuống < 40ms.

const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const CODE_C = 99, CODE_B = 100, START_B = 104, START_C = 105, STOP = 106;
const escXml = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function encodeCode128(text) {
  if (!text) throw new Error('Mã trống');
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 32 || c > 126) throw new Error('Mã vạch chỉ hỗ trợ ký tự ASCII in được');
  }
  const codes = [];
  let i = 0;
  const digitRun = idx => { let j = idx; while (j < text.length && text.charCodeAt(j) >= 48 && text.charCodeAt(j) <= 57) j++; return j - idx; };
  let mode = (digitRun(0) >= 4 && (digitRun(0) % 2 === 0 || digitRun(0) >= 6)) ? 'C' : 'B';
  codes.push(mode === 'C' ? START_C : START_B);

  while (i < text.length) {
    if (mode === 'C') {
      const run = digitRun(i);
      if (run >= 2) {
        codes.push(Number(text.slice(i, i + 2)));
        i += 2;
      } else {
        codes.push(CODE_B);
        mode = 'B';
      }
    } else {
      const run = digitRun(i);
      if (run >= 4 && (run % 2 === 0 || i + run < text.length)) {
        if (run % 2 === 1) {
          codes.push(text.charCodeAt(i) - 32);
          i++;
        }
        codes.push(CODE_C);
        mode = 'C';
      } else {
        codes.push(text.charCodeAt(i) - 32);
        i++;
      }
    }
  }
  let check = codes[0];
  for (let k = 1; k < codes.length; k++) check += codes[k] * k;
  codes.push(check % 103, STOP);
  return codes;
}

export function code128Svg(text, { height = 44, barWidth = 2, quiet = 10, includeText = true } = {}) {
  const s = String(text ?? '');
  const codes = encodeCode128(s);
  let modules = 0;
  const parts = [];
  let x = quiet * barWidth;
  for (const code of codes) {
    const pat = PATTERNS[code];
    for (let j = 0; j < pat.length; j++) {
      const w = Number(pat[j]);
      if (j % 2 === 0) parts.push(`M${x},0h${w * barWidth}v${height}h-${w * barWidth}z`);
      x += w * barWidth;
      modules += w;
    }
  }
  const totalW = (modules + quiet * 2) * barWidth;
  const padTop = 4;
  const textH = includeText ? 16 : 0;
  const totalH = padTop + height + textH + 2;
  const label = includeText
    ? `<text x="${totalW / 2}" y="${padTop + height + 13}" text-anchor="middle" font-family="ui-monospace,Consolas,monospace" font-size="12" fill="#000">${escXml(s)}</text>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="${totalW}" height="${totalH}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><g transform="translate(0,${padTop})"><path d="${parts.join('')}" fill="#000"/></g>${label}</svg>`;
}
