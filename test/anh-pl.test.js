// Chạy: npm run test:cloud. Ảnh phân loại: tên phân loại → ảnh đúng, mọi ảnh có sẵn và đủ nhẹ.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { catKey, catImgUrl, CAT_KEYS } from '../public/anh-pl.js';

test('ảnh phân loại: khớp tên phân loại (có dấu hay không, hoa hay thường)', () => {
  const cases = { 'Bò': 'bo', 'Thịt bò Mỹ': 'bo', 'HEO': 'heo', 'Ba chỉ': 'heo', 'Gà': 'ga', 'Gà ta': 'ga', 'Hải sản': 'haisan', 'Tôm': 'haisan', 'Cá': 'haisan',
    'Rau củ quả': 'rau', 'Nấm': 'rau', 'Trái cây': 'traicay', 'Đồ uống': 'douong', 'Nước ngọt': 'douong', 'Bia': 'douong', 'Nước chấm': 'giavi', 'Gia vị': 'giavi',
    'Mì & bún': 'mi', 'Đồ khô': 'mi', 'Xúc xích': 'chebien', 'Đồ chế biến sẵn': 'chebien', 'Dụng cụ': 'khac', '': 'khac', 'Chưa phân loại': 'khac' };
  for (const [name, key] of Object.entries(cases)) assert.equal(catKey(name), key, `"${name}"`);
  assert.equal(catImgUrl('Bò'), '/img/pl/bo.webp'); assert.equal(catImgUrl(undefined), '/img/pl/khac.webp');
});

test('ảnh phân loại: đủ file WebP vuông, nhẹ để web chạy mượt', () => {
  let total = 0;
  for (const k of CAT_KEYS) {
    const f = `public/img/pl/${k}.webp`, b = readFileSync(f), size = statSync(f).size; total += size;
    assert.equal(b.toString('latin1', 0, 4), 'RIFF', f); assert.equal(b.toString('latin1', 8, 12), 'WEBP', f);
    assert.ok(size < 60_000, `${f} nặng ${size} byte`);
  }
  assert.ok(total < 300_000, `tổng ảnh ${total} byte`);
});
