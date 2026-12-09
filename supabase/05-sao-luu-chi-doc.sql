-- Tài khoản database CHỈ-ĐỌC cho sao lưu tự động trên máy tính (scripts/sao-luu.mjs).
-- Thay MAT_KHAU_SAO_LUU bằng mật khẩu ngẫu nhiên (lưu trong %APPDATA%\KengBBQ\backup-credentials.json, KHÔNG đưa lên GitHub).
-- Tài khoản này không có quyền đọc bảng trực tiếp, không sửa, không xóa: chỉ gọi được 2 hàm bên dưới.
-- Hàm chạy bằng quyền chủ (security definer) nên đọc được dù RLS đang khóa mọi bảng; bảng mới thêm sau này tự được sao lưu.

create or replace function public.backup_tables() returns text[]
language sql security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(tablename order by tablename), '{}') from pg_tables where schemaname = 'public' and tablename <> 'sessions';
$$;

-- Đọc 1 bảng theo trang (id > after_id, tối đa lim dòng). Chỉ nhận tên bảng có thật trong schema public.
create or replace function public.backup_dump(t text, after_id bigint default 0, lim int default 5000) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r jsonb;
begin
  if t = 'sessions' or not exists (select 1 from pg_tables where schemaname = 'public' and tablename = t) then
    raise exception 'Bảng không hợp lệ: %', t;
  end if;
  execute format('select coalesce(jsonb_agg(to_jsonb(x) order by x.id), ''[]''::jsonb) from (select * from public.%I where id > $1 order by id limit $2) x', t)
    into r using after_id, lim;
  return r;
end $$;

revoke all on function public.backup_tables() from public, anon, authenticated;
revoke all on function public.backup_dump(text, bigint, int) from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'backup_ro') then
    create role backup_ro login password 'MAT_KHAU_SAO_LUU' nosuperuser nocreatedb nocreaterole noinherit;
  end if;
end $$;
grant usage on schema public to backup_ro;
grant execute on function public.backup_tables() to backup_ro;
grant execute on function public.backup_dump(text, bigint, int) to backup_ro;
