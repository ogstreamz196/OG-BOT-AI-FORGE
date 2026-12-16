-- Applied to the Forge's database on 2026-12-16. One pairing key per machine ("intel", "pocket"),
-- so pairing one computer no longer cancels the other's key. The old no-argument
-- create_drive_key() (row "primary") stays for older studios; register_drive already accepts any stored key.
create or replace function public.create_drive_key(p_machine text)
returns text language plpgsql security definer set search_path to 'public' as $$
declare k text;
declare v_id text := case when p_machine ~ '^[a-z0-9-]{1,32}$' then p_machine else 'primary' end;
begin
  if not public.is_dev() then raise exception 'D.EV only'; end if;
  k := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.drive_keys (id, key_hash) values (v_id, encode(sha256(convert_to(k, 'UTF8')), 'hex'))
  on conflict (id) do update set key_hash = excluded.key_hash, created_at = now();
  return k;
end $$;
revoke execute on function public.create_drive_key(text) from public, anon;
grant execute on function public.create_drive_key(text) to authenticated;
