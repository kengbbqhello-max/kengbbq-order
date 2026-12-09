-- Đặt lại mật khẩu cho các tài khoản đã chuyển từ bản cũ (mật khẩu cũ dùng cách mã hóa khác nên không dùng được nữa).
-- Chạy SAU 01 và 02. TRƯỚC KHI BẤM RUN: sửa MAT_KHAU_ADMIN_MOI thành mật khẩu admin bạn muốn (tối thiểu 6 ký tự, giữ nguyên dấu nháy đơn).
-- Các tài khoản khác bị khóa tạm: vào web TỔNG KHO > Tài khoản, đặt lại mật khẩu cho từng người.
create extension if not exists pgcrypto with schema extensions;

update users set password_hash = extensions.crypt('MAT_KHAU_ADMIN_MOI', extensions.gen_salt('bf', 10)) where username = 'admin';
update users set password_hash = extensions.crypt(gen_random_uuid()::text, extensions.gen_salt('bf', 10)) where username <> 'admin';

-- Kiểm tra: cột kieu_ma_hoa phải là $2a$ hoặc $2b$ ở mọi dòng.
select username, role, left(password_hash, 4) as kieu_ma_hoa from users order by id;
