// Kiểm tra bộ tạo .xlsx / CSV: đọc lại bằng SheetJS (thư viện độc lập, chỉ dùng trong test) rồi so từng ô.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { buildXlsx, buildCsv, zipStore } from '../public/xlsx-lite.js';
const XLSX = createRequire(import.meta.url)('xlsx');

const columns = [{ key: 'id', type: 'int' }, { key: 'ten', type: 'text' }, { key: 'gia', type: 'money' }, { key: 'ngay', type: 'date' }, { key: 'luc', type: 'datetime' }, { key: 'tl', type: 'percent' }, { key: 'co', type: 'flag' }];
const header = ['ID', 'Tên (có dấu)', 'Giá', 'Ngày', 'Lúc', 'Biên %', 'Cờ'];
const rows = [[1, 'Ba chỉ bò "Mỹ", loại 1', 1500000, '2026-12-09', '2026-12-09 15:30', 41.67, 1], [2, '=SUM(A1)', -250, '2026-01-31', '2026-01-31 00:05', 0, 0], [3, 'Dòng có <&> ký tự đặc biệt', null, null, null, null, null]];

test('xlsx: mở được bằng SheetJS, đúng tab, tiêu đề, kiểu ô và giá trị', () => {
  const bytes = buildXlsx([{ name: 'Don_hang', columns, header, rows }, { name: 'Tu_dien', columns: [{ key: 'a', type: 'text' }], header: ['Cột A'], rows: [['x'], ['y']] }]);
  const wb = XLSX.read(bytes, { type: 'array' });
  assert.deepEqual(wb.SheetNames, ['Don_hang', 'Tu_dien']);
  const ws = wb.Sheets.Don_hang;
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true });
  assert.deepEqual(aoa[0], header);
  assert.equal(aoa[1][1], 'Ba chỉ bò "Mỹ", loại 1'); assert.equal(aoa[1][2], 1500000); assert.equal(aoa[1][5], 41.67);
  assert.equal(aoa[2][2], -250); assert.equal(aoa[2][1], '=SUM(A1)', 'công thức chỉ là chữ trong ô, không chạy');
  assert.equal(aoa[3][1], 'Dòng có <&> ký tự đặc biệt'); assert.equal(aoa[3][2], undefined, 'ô trống để trống');
  assert.equal(ws.C2.t, 'n'); assert.equal(ws.B2.t, 's');
  assert.equal(ws.D2.t, 'n'); assert.equal(ws.D2.v, 46365, 'ngày 2026-12-09 = số ngày Excel 46365 (ô là ngày thật, lọc và nhóm theo ngày được)');
  assert.equal(ws.D2.w, '2026-12-09'); assert.equal(ws.E2.w, '2026-12-09 15:30'); assert.equal(ws.E3.w, '2026-01-31 00:05', 'ngày giờ giữ nguyên giờ ghi trong dữ liệu');
  assert.equal(ws['!ref'], 'A1:G4'); assert.ok(ws['!autofilter'], 'có bộ lọc ở hàng tiêu đề');
  assert.equal(XLSX.utils.sheet_to_json(wb.Sheets.Tu_dien, { header: 1 }).length, 3);
});

test('xlsx: tên tab hợp lệ và không trùng; nhiều dòng; ký tự điều khiển bị loại', () => {
  const big = Array.from({ length: 5000 }, (_, i) => [i, 'dòng ' + i]);
  const bytes = buildXlsx([{ name: 'A/B:C*?[x]', columns: columns.slice(0, 2), header: ['id', 'ten'], rows: big }, { name: 'A_B_C___x_', columns: columns.slice(0, 2), header: ['id', 'ten'], rows: [[1, 'a\u0001b']] }]);
  const wb = XLSX.read(bytes, { type: 'array' });
  assert.equal(new Set(wb.SheetNames.map(s => s.toLowerCase())).size, 2); assert.ok(wb.SheetNames.every(n => !'[]:*?/'.split('').some(ch => n.includes(ch)) && !n.includes(String.fromCharCode(92))));
  assert.equal(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }).length, 5001);
  assert.equal(wb.Sheets[wb.SheetNames[1]].B2.v, 'ab');
});

test('zip: gói hợp lệ (tiêu đề, số tệp, CRC)', () => {
  const z = zipStore([{ name: 'a.txt', data: new TextEncoder().encode('xin chào') }]);
  const dv = new DataView(z.buffer, z.byteOffset); assert.equal(dv.getUint32(0, true), 0x04034b50); assert.equal(dv.getUint32(z.length - 22, true), 0x06054b50); assert.equal(dv.getUint16(z.length - 22 + 10, true), 1);
});

test('csv: có BOM, dấu phẩy / ngoặc kép / xuống dòng được bọc, công thức bị vô hiệu, số giữ nguyên', () => {
  const csv = buildCsv(columns, header, rows);
  assert.equal(csv.charCodeAt(0), 0xFEFF);
  const wb = XLSX.read(csv.slice(1), { type: 'string', raw: true });
  const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false });
  assert.deepEqual(aoa[0], header); assert.equal(aoa[1][1], 'Ba chỉ bò "Mỹ", loại 1'); assert.equal(aoa[2][1], "'=SUM(A1)"); assert.equal(aoa[2][2], '-250'); assert.equal(aoa[1][2], '1500000');
  assert.ok(csv.includes('\r\n') && !csv.includes('undefined') && !csv.includes('null'));
});

test('báo cáo trình bày sẵn: tiêu đề gộp ô, màu, dòng tổng cộng, định dạng số, tab giải thích', async () => {
  const { buildReportXlsx } = await import('../public/xlsx-lite.js');
  const columns = [{ key: 'stt', label: 'STT', kind: 'stt', fill: 'FFF2CC', bold: true, width: 6 }, { key: 'sku', label: 'Mã', kind: 'text', fill: 'FFF2CC', bold: true }, { key: 'ten', label: 'Tên', kind: 'text', fill: 'FFF2CC', bold: true }, { key: 'dv', label: 'ĐVT', kind: 'text', fill: 'FFF2CC' },
    { key: 'nhap', label: 'NHẬP', kind: 'qty', fill: 'D9EAD3' }, { key: 'xuat', label: 'XUẤT', kind: 'qty', fill: 'F4CCCC' }, { key: 'tien', label: 'TỔNG TIỀN TỒN KHO', kind: 'money', fill: 'C9DAF8' }];
  const rows = [{ sku: 'BCH', ten: 'Ba chỉ heo', dv: 'kg', nhap: 153.7, xuat: 151.95, tien: 3377556 }, { sku: 'ND', ten: 'Nạc dăm', dv: 'kg', nhap: 31.8, xuat: 25.75, tien: 841443 }];
  const bytes = buildReportXlsx({ sheetName: 'Bao_cao_ton_kho', title: 'BÁO CÁO TỒN KHO', titleSpan: 4, columns, rows, totals: { nhap: 185.5, xuat: 177.7, tien: 4218999 }, notes: [['Kỳ báo cáo', '2026-12-01 đến 2026-12-09'], ['Cách tính', 'SL tồn = tồn đầu + nhập − xuất']] });
  const wb = XLSX.read(bytes, { type: 'array', cellStyles: true });
  assert.deepEqual(wb.SheetNames, ['Bao_cao_ton_kho', 'Giai_thich']);
  const ws = wb.Sheets.Bao_cao_ton_kho;
  assert.equal(ws.A1.v, 'BÁO CÁO TỒN KHO'); assert.equal(ws.E1.v, 'NHẬP'); assert.equal(ws.G1.v, 'TỔNG TIỀN TỒN KHO');
  assert.deepEqual(ws['!merges'].map(m => XLSX.utils.encode_range(m)).sort(), ['A1:D1', 'A4:D4']);
  assert.equal(ws.A2.v, 1); assert.equal(ws.A3.v, 2, 'STT tự đánh số'); assert.equal(ws.B2.v, 'BCH'); assert.equal(ws.E2.v, 153.7); assert.equal(ws.G2.v, 3377556);
  assert.equal(ws.A4.v, 'TỔNG CỘNG'); assert.equal(ws.E4.v, 185.5); assert.equal(ws.G4.v, 4218999);
  assert.ok(Buffer.from(bytes).toString('latin1').includes('#,##0.00#'), 'số lượng lẻ dùng định dạng 2-3 chữ số thập phân'); assert.match(ws.G2.w, /3,377,556\s?đ/, 'tiền có đơn vị đ');
  const n = XLSX.utils.sheet_to_json(wb.Sheets.Giai_thich, { header: 1 }); assert.equal(n[1][1], 'SL tồn = tồn đầu + nhập − xuất');
  // số nguyên thì không hiện thập phân
  const w2 = XLSX.read(buildReportXlsx({ sheetName: 'X', title: 'T', columns, rows: [{ sku: 'A', ten: 'a', dv: 'kg', nhap: 5, xuat: 2, tien: 10 }], totals: null }), { type: 'array' });
  assert.equal(w2.Sheets.X.E2.w, '5');
});
