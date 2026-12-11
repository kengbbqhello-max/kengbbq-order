-- Nối khách hàng (chi nhánh) của Kho Tổng với chi nhánh số mấy trong KIỂM KHO CN, để in QR nhập kho trên phiếu giao hàng.
alter table users add column if not exists kk_branch_id integer check (kk_branch_id is null or kk_branch_id > 0);
