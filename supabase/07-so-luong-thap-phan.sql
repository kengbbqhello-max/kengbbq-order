-- v12: số lượng thập phân (kg lẻ, tối đa 3 chữ số sau dấu phẩy = 1 gram). Chạy SAU 01-06, chỉ một lần.
-- Đổi kiểu cột từ số nguyên sang numeric(14,3). Số liệu cũ giữ nguyên giá trị (5 thành 5,000). Tiền vẫn là số nguyên VND.
alter table products       alter column stock type numeric(14,3), alter column low_stock type numeric(14,3);
alter table product_lots   alter column qty_received type numeric(14,3), alter column qty_left type numeric(14,3);
alter table stock_in_items alter column qty type numeric(14,3);
alter table order_items    alter column qty type numeric(14,3), alter column ordered_qty type numeric(14,3);
alter table stock_moves    alter column delta type numeric(14,3), alter column balance_after type numeric(14,3);
