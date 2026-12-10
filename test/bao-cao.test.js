// Chạy: npm run test:cloud. Báo cáo tuần: số liệu đúng trên dữ liệu mẫu cố định (không cần database).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('báo cáo tuần: doanh thu, so sánh tuần trước, nhập hàng, khách đặt nhiều, đề xuất', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bc-'));
  const out = JSON.parse(execFileSync('node', ['scripts/bao-cao-tuan.mjs', '--file', 'test/fixtures/bao-cao-mau.json', '--den', '2026-12-13'], { env: { ...process.env, KENG_REPORT_DIR: dir }, encoding: 'utf8' }));
  assert.equal(out.doanh_thu, 4400, 'tuần: quầy 10×300 + online 3×300 + 50×10');
  assert.equal(out.don, 2);
  const html = readFileSync(out.file, 'utf8');
  assert.match(html, /▼ 3% so với tuần trước|▲ \d+% so với tuần trước/, 'có so sánh tuần trước');
  assert.match(html, /12,5 kg/, 'số lượng nhập hàng lẻ');
  assert.match(html, /Sản phẩm khách đặt nhiều nhất[\s\S]*?Rau muống[\s\S]*?Ba chỉ bò/);
  assert.match(html, /Nhập thêm Ba chỉ bò|Nhập thêm <\/b>|<b>Nhập thêm Ba chỉ bò<\/b>/, 'món bán nhanh sắp hết được đề xuất nhập');
  assert.match(html, /Hàng ế/, 'hàng tồn không bán 30 ngày bị nêu');
  assert.match(html, /giao thiếu/, 'dòng khách đặt 5 giao 3 được nêu');
  assert.match(html, /1 đơn bị hủy/);
  assert.equal(out.thu, 3500); assert.equal(out.chi, 6000, 'chi = nhập hàng 1.000 + lương 5.000');
  assert.equal(out.so_du, 10000 + 2000 + (900 + 3000 + 500) - (1000 + 5000), 'số dư = đầu kỳ + thu − chi từ ngày chốt');
  // theo chi nhánh: Quận 1 mua 10 kg = 3.000; Thủ Đức nhận 3 kg + 50 bó = 1.400 nợ 1.500; Bình Thạnh chỉ có đơn tuần trước
  assert.match(html, /CN Quận 1<\/td>[^]*?>1<\/td>[^]*?>10<\/td>[^]*?3\.000 ₫/);
  assert.match(html, /CN Thủ Đức<\/td>[^]*?>53<\/td>[^]*?1\.400 ₫[^]*?1\.500 ₫/);
  assert.match(html, /CN Quận 1 · top 1 mặt hàng bán chạy/); assert.match(html, /CN Thủ Đức · top 2 mặt hàng bán chạy/);
  assert.match(html, /Chi nhánh nợ nhiều nhất: CN Thủ Đức 1\.500/); assert.match(html, /CN Bình Thạnh tuần này không đặt hàng/);
  assert.match(html, /Lương nhân viên/); assert.match(html, /Tuần này chi nhiều hơn thu 2.500/);
});
