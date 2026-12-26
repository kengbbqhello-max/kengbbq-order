// v11: cập nhật / thêm sản phẩm hàng loạt từ file Excel hoặc Google Sheet (trình duyệt đọc file, gửi các dòng lên đây).
// Khóa so khớp là Mã (SKU): có rồi thì sửa, chưa có thì thêm. Ô để trống = giữ nguyên. Luôn xem trước rồi mới áp dụng.
import { HttpError, str, dec, r3 } from './util.js';
import { moveStock } from './core.js';

const MAX_ROWS = 1000;
const LABELS = { name: 'Tên', unit: 'Đơn vị', category: 'Phân loại', price: 'Giá bán', cost: 'Giá vốn', low_stock: 'Tồn tối thiểu', active: 'Đang bán', barcode: 'Mã vạch', stock: 'Tồn kho' };
const blank = v => v === undefined || v === null || String(v).trim() === '';
const money = v => (typeof v === 'number' ? v : String(v).replace(/[\s.,₫đ]/gi, '')); // "1.250.000 đ" → 1250000
// Số lượng (kg lẻ): nhận 12.5 hoặc 12,5 hoặc "1.250,5" (dấu chấm ngăn nghìn, dấu phẩy thập phân kiểu Việt Nam).
const qtyVal = v => { if (typeof v === 'number') return v; const s = String(v).replace(/\s/g, ''); return s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s; };
const yesNo = v => { const s = String(v).trim().toLowerCase(); if (['1', 'x', 'có', 'co', 'yes', 'y', 'true', 'đang bán', 'dang ban'].includes(s)) return 1; if (['0', 'không', 'khong', 'no', 'n', 'false', 'ngừng', 'ngung', 'ngừng bán', 'ngung ban'].includes(s)) return 0; throw new HttpError(400, `"Đang bán" chỉ nhận Có / Không (đang là "${v}")`); };

export function registerProductImportRoutes(app, need, productInput) {
  app.post('/api/products/import', need('admin', 'kho'), async (req, res) => {
    const rows = req.body?.rows, apply = req.body?.apply === true;
    if (!Array.isArray(rows) || !rows.length) throw new HttpError(400, 'File không có dòng sản phẩm nào');
    if (rows.length > MAX_ROWS) throw new HttpError(400, `Mỗi lần nhập tối đa ${MAX_ROWS} dòng (file có ${rows.length}). Hãy chia nhỏ file.`);
    const out = [], seen = new Set();
    const processRows = async t => {
      if (apply) {
        const skus = [...new Set(rows.map(r => (r?.sku == null ? '' : String(r.sku).trim())).filter(Boolean))];
        if (skus.length) await t.all('SELECT id FROM products WHERE sku = ANY(?::text[]) ORDER BY id FOR UPDATE', skus);
      }
      // Nạp trước 3 bảng: preview không mở transaction/FOR UPDATE lock, apply đã khóa dòng sản phẩm ở trên nên tồn kho luôn mới nhất.
      const [catList, prodList, lotList] = await Promise.all([
        t.all('SELECT id, name FROM categories'),
        t.all('SELECT * FROM products'),
        t.all('SELECT lot_sku FROM product_lots'),
      ]);
      const cats = new Map(catList.map(c => [c.name.toLowerCase(), c.id]));
      const prodBySku = new Map(prodList.map(p => [p.sku, p]));
      const ctx = { catIds: new Set(catList.map(c => c.id)), prodKeys: new Map(), lotSkus: new Set(lotList.map(l => l.lot_sku)) };
      for (const p of prodList) { ctx.prodKeys.set(p.sku, p.id); if (p.barcode) ctx.prodKeys.set(p.barcode, p.id); }
      for (const [i, r] of rows.entries()) {
        const line = { row: r._row ?? i + 2, sku: '', action: 'loi', changes: [], error: '' };
        out.push(line);
        try {
          line.sku = str(r.sku, 'Mã (SKU)', { required: true, max: 64 });
          if (seen.has(line.sku.toLowerCase())) throw new HttpError(400, `Mã "${line.sku}" xuất hiện nhiều lần trong file`);
          seen.add(line.sku.toLowerCase());
          const old = prodBySku.get(line.sku) || null;
          const b = { sku: line.sku };
          for (const k of ['name', 'unit', 'barcode']) if (!blank(r[k])) b[k] = String(r[k]).trim();
          for (const k of ['price', 'cost']) if (!blank(r[k])) b[k] = money(r[k]);
          if (!blank(r.low_stock)) b.low_stock = qtyVal(r.low_stock);
          if (!blank(r.active)) b.active = yesNo(r.active);
          let newCat = null;
          if (!blank(r.category)) {
            const nm = String(r.category).trim().slice(0, 100);
            const id = cats.get(nm.toLowerCase());
            if (id) b.category_id = id; else newCat = nm;
          }
          if (!old) { b.low_stock ??= 0; b.price ??= undefined; }
          if (newCat) b.category_id = null; // chỉ tạo phân loại mới khi áp dụng
          const p = await productInput(t, b, old ?? {}, ctx);
          let target = null;
          if (!blank(r.stock)) target = dec(qtyVal(r.stock), 'Tồn kho', 0, 1e9);
          if (!old) {
            line.action = 'them'; line.changes = ['Thêm sản phẩm mới'];
            if (newCat) line.changes.push(`Tạo phân loại "${newCat}"`);
            if (target) line.changes.push(`Tồn kho ${target}`);
            if (apply) {
              if (newCat) { p.category_id = cats.get(newCat.toLowerCase()) ?? (await t.insert('INSERT INTO categories (name) VALUES (?)', newCat)); cats.set(newCat.toLowerCase(), p.category_id); ctx.catIds.add(p.category_id); }
              const id = await t.insert('INSERT INTO products (sku, barcode, name, unit, price, cost, low_stock, active, category_id, market_price) VALUES (?,?,?,?,?,?,?,?,?,?)',
                p.sku, p.barcode, p.name, p.unit, p.price, p.cost, p.low_stock, p.active, p.category_id, p.market_price);
              ctx.prodKeys.set(p.sku, id); if (p.barcode) ctx.prodKeys.set(p.barcode, id);
              if (target) await moveStock(t, id, target, 'dieu_chinh', { note: 'Nhập từ file: tồn ban đầu', userId: req.user.id });
            } else {
              const fakeId = -(i + 1);
              ctx.prodKeys.set(p.sku, fakeId); if (p.barcode) ctx.prodKeys.set(p.barcode, fakeId);
            }
          } else {
            for (const k of Object.keys(LABELS)) {
              if (k === 'stock' || k === 'category') continue;
              if (b[k] !== undefined && String(p[k]) !== String(old[k] ?? '')) line.changes.push(`${LABELS[k]}: ${old[k] ?? '—'} → ${p[k]}`);
            }
            if (newCat) line.changes.push(`Phân loại → "${newCat}" (tạo mới)`);
            else if (b.category_id !== undefined && p.category_id !== old.category_id) line.changes.push('Phân loại: đổi');
            if (target !== null && target !== old.stock) line.changes.push(`Tồn kho: ${old.stock} → ${target}`);
            line.action = line.changes.length ? 'sua' : 'khong_doi';
            if (old.barcode && old.barcode !== p.barcode && old.barcode !== old.sku && ctx.prodKeys.get(old.barcode) === old.id) ctx.prodKeys.delete(old.barcode);
            if (p.barcode) ctx.prodKeys.set(p.barcode, old.id);
            if (apply && line.changes.length) {
              if (newCat) { p.category_id = cats.get(newCat.toLowerCase()) ?? (await t.insert('INSERT INTO categories (name) VALUES (?)', newCat)); cats.set(newCat.toLowerCase(), p.category_id); ctx.catIds.add(p.category_id); }
              await t.run('UPDATE products SET barcode=?, name=?, unit=?, price=?, cost=?, low_stock=?, active=?, category_id=?, market_price=?, updated_at=now() WHERE id=?',
                p.barcode, p.name, p.unit, p.price, p.cost, p.low_stock, p.active, p.category_id, p.market_price, old.id);
              if (target !== null && target !== old.stock) await moveStock(t, old.id, r3(target - old.stock), 'dieu_chinh', { note: 'Cập nhật từ file Excel / Google Sheet', userId: req.user.id });
            }
          }
        } catch (e) {
          if (!(e instanceof HttpError)) throw e;
          line.action = 'loi'; line.error = e.message; line.changes = [];
        }
      }
    };
    if (apply) await req.db.tx(processRows);
    else await processRows(req.db);
    const count = a => out.filter(x => x.action === a).length;
    res.json({ applied: apply, rows: out, summary: { them: count('them'), sua: count('sua'), khong_doi: count('khong_doi'), loi: count('loi') } });
  });
}
