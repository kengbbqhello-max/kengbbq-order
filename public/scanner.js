// Bộ quét mã bằng camera: giữ camera mở, đọc liên tục (không đóng/mở lại sau mỗi mã).
// Bộ đọc: BarcodeDetector có sẵn của máy (Android/Chrome, ~0,05s/khung) hoặc WASM zxing-cpp (iPhone, ~0,03–0,15s/khung).
// scan({ onCode, continuous, debug }):
//   continuous = false → trả về mã đầu tiên rồi đóng (hoặc null nếu bấm Đóng).
//   continuous = true  → mỗi mã gọi onCode(code); onCode trả về { ok, text } hoặc chuỗi để hiện lên màn hình; bấm Xong để đóng.
const FORMATS = ['EAN-13', 'EAN-8', 'UPC-A', 'UPC-E', 'Code128', 'QRCode'];
const NATIVE = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'qr_code'];
const SAME_CODE_GAP = 800; // cùng 1 mã: phải rời khỏi khung ≥0,8 giây mới tính là lần quét mới

const loadScript = src => new Promise((ok, fail) => {
  const s = document.createElement('script');
  s.src = src; s.onload = ok; s.onerror = () => fail(new Error('Không tải được bộ quét mã'));
  document.head.append(s);
});

let enginePromise;
export const loadEngine = () => enginePromise ??= makeEngine().catch(e => { enginePromise = null; throw e; });

async function makeEngine() {
  if ('BarcodeDetector' in window) {
    try {
      const supported = await BarcodeDetector.getSupportedFormats();
      const formats = NATIVE.filter(f => supported.includes(f));
      if (formats.includes('ean_13') && formats.includes('code_128')) {
        const d = new BarcodeDetector({ formats });
        return { name: 'native', detect: async src => (await d.detect(src))[0]?.rawValue ?? null };
      }
    } catch { /* thử bộ đọc WASM */ }
  }
  await loadScript('/vendor/zxing-wasm-reader.js');
  await window.ZXingWASM.prepareZXingModule({
    overrides: { locateFile: (p, prefix) => (p.endsWith('.wasm') ? '/vendor/zxing_reader.wasm' : prefix + p) },
    fireImmediately: true,
  });
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
  return {
    name: 'wasm',
    async detect(src) {
      const w = src.videoWidth || src.width, h = src.videoHeight || src.height;
      if (!w || !h) return null;
      // Chỉ đọc vùng giữa khung (mã vạch nằm giữa), thu nhỏ còn tối đa 800px rộng cho nhanh.
      const crop = src instanceof HTMLVideoElement ? { x: w * 0.1, y: h * 0.2, w: w * 0.8, h: h * 0.6 } : { x: 0, y: 0, w, h };
      const k = Math.min(1, 800 / crop.w);
      canvas.width = Math.round(crop.w * k); canvas.height = Math.round(crop.h * k);
      ctx.drawImage(src, crop.x, crop.y, crop.w, crop.h, 0, 0, canvas.width, canvas.height);
      const r = await window.ZXingWASM.readBarcodes(ctx.getImageData(0, 0, canvas.width, canvas.height), { formats: FORMATS, maxNumberOfSymbols: 1, tryHarder: false });
      return r.find(x => x.isValid)?.text ?? null;
    },
  };
}

let audio;
const beep = () => {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 1100; g.gain.value = 0.15; o.connect(g); g.connect(audio.destination);
    o.start(); o.stop(audio.currentTime + 0.08);
  } catch { /* không có âm thanh thì thôi */ }
};

// Mở camera (độ phân giải 1280x720, lấy nét liên tục).
async function openCamera(video) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
  const track = stream.getVideoTracks()[0], caps = track.getCapabilities?.() ?? {};
  if (caps.focusMode?.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  video.srcObject = stream;
  await video.play();
  return { stream, track, hasTorch: !!caps.torch };
}

export async function scan({ onCode, continuous = false, debug = false } = {}) {
  const dlg = document.createElement('dialog');
  dlg.className = 'scan-dlg';
  const live = window.isSecureContext && navigator.mediaDevices?.getUserMedia;
  dlg.innerHTML = `<h2>${continuous ? 'Quét liên tục' : 'Quét mã vạch'}</h2>${live
    ? `<div class="scan-view"><video playsinline muted></video><i></i><span class="scan-state">Đang mở camera…</span></div>
       <ul class="scan-log" aria-live="polite"></ul><p class="muted scan-tip">${continuous ? 'Đưa lần lượt từng mã vào khung, máy tự thêm và kêu bíp. Xong thì bấm Xong.' : 'Đưa mã vạch vào giữa khung.'}</p>`
    : `<p class="muted">Camera trực tiếp chỉ chạy khi mở web bằng địa chỉ <b>https://</b>. Tạm thời chụp ảnh mã vạch:</p>
       <label class="btn primary" style="width:100%">📷 Chụp ảnh mã vạch<input type="file" accept="image/*" capture="environment" hidden></label><ul class="scan-log"></ul>`}
    ${debug ? '<p class="muted scan-debug" style="font-family:monospace;font-size:.8rem"></p>' : ''}
    <p class="scan-actions" style="margin-bottom:0"><button type="button" data-torch hidden>🔦 Đèn</button><button type="button" data-close class="primary">${continuous ? 'Xong' : 'Đóng'}</button></p>`;
  document.body.append(dlg);
  dlg.showModal();
  const log = dlg.querySelector('.scan-log'), state = dlg.querySelector('.scan-state'), dbg = dlg.querySelector('.scan-debug');
  const say = (text, ok = true) => {
    const li = document.createElement('li'); li.className = ok ? 'ok' : 'err'; li.textContent = (ok ? '✓ ' : '⚠ ') + text;
    log.prepend(li); while (log.children.length > 4) log.lastChild.remove();
    if (!ok) navigator.vibrate?.([120, 60, 120]);
  };
  scan.say = say; // để toast() của trang hiện lên trên màn quét (hộp thoại che mất toast thường)

  return new Promise(resolve => {
    let ended = false, cam, count = 0;
    const finish = result => {
      if (ended) return; ended = true; scan.say = null; scan.collect = null;
      cam?.stream.getTracks().forEach(t => t.stop());
      dlg.close(); dlg.remove(); resolve(result);
    };
    dlg.querySelector('[data-close]').onclick = () => finish(continuous ? count : null);
    dlg.addEventListener('close', () => finish(continuous ? count : null));

    // Xử lý 1 mã đọc được. Trả về true nếu cần đóng.
    const handle = async (code, tDetect) => {
      beep(); navigator.vibrate?.(60);
      if (!continuous) { finish(code); return true; }
      const t1 = performance.now();
      let res;
      scan.collect = []; // gom thông báo (toast) của trang trong lúc xử lý mã này, để hiện đúng 1 dòng
      try { res = await onCode(code); } catch (e) { res = { ok: false, text: e.message || String(e) }; }
      const notes = scan.collect; scan.collect = null;
      const r = typeof res === 'string' ? { ok: true, text: res } : res || { ok: true, text: code };
      count += r.ok ? 1 : 0;
      if (!r.ok && notes.some(n => !n[1])) notes.filter(n => !n[1]).forEach(n => say(n[0], false)); // lỗi cụ thể (hết hàng, chỉ còn…) thay cho câu chung
      else say(r.text, r.ok);
      if (dbg) dbg.textContent = `${scan.engineName} · đọc ${Math.round(tDetect)}ms · tra/thêm ${Math.round(performance.now() - t1)}ms · tổng ${Math.round(tDetect + performance.now() - t1)}ms`;
      return false;
    };

    const run = async () => {
      let engine;
      try { engine = await loadEngine(); } catch (e) { say('Không tải được bộ quét: ' + e.message, false); return; }
      scan.engineName = engine.name;
      if (!live) { // chụp ảnh thay vì camera trực tiếp
        dlg.querySelector('input').onchange = async e => {
          const f = e.target.files[0]; if (!f) return;
          const bmp = await createImageBitmap(f);
          const code = await engine.detect(bmp).catch(() => null);
          if (!code) return say('Không đọc được mã, hãy chụp gần, đủ sáng và thẳng mã vạch', false);
          await handle(code, 0);
        };
        return;
      }
      const video = dlg.querySelector('video');
      try { cam = await openCamera(video); } catch (e) { say('Không mở được camera: ' + (e.message || e.name), false); return; }
      if (ended) { cam.stream.getTracks().forEach(t => t.stop()); return; }
      state.textContent = '';
      const torch = dlg.querySelector('[data-torch]');
      if (cam.hasTorch) { torch.hidden = false; let on = false; torch.onclick = () => cam.track.applyConstraints({ advanced: [{ torch: on = !on }] }).catch(() => {}); }

      let last = { code: null, seenAt: 0 };
      const nextFrame = cb => (video.requestVideoFrameCallback ? video.requestVideoFrameCallback(cb) : requestAnimationFrame(cb));
      const tick = async () => {
        if (ended) return;
        const t0 = performance.now();
        let code = null;
        try { code = await engine.detect(video); } catch { /* khung lỗi thì bỏ qua */ }
        const tDetect = performance.now() - t0;
        if (code) {
          const now = performance.now();
          const same = code === last.code && now - last.seenAt < SAME_CODE_GAP;
          last = { code, seenAt: now };
          if (!same && (await handle(code, tDetect))) return;
          last.seenAt = performance.now();
        }
        nextFrame(tick);
      };
      nextFrame(tick);
    };
    run();
  });
}
