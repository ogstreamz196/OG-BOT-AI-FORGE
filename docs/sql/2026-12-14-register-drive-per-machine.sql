-- Applied to the Forge's database on 2026-12-14 (already live). One endpoint row per machine
-- ("intel", "pocket"); the 3-argument register_drive stays for older kits (row "primary").
create or replace function public.register_drive(p_key text, p_url text, p_hardware jsonb, p_machine text)
returns boolean language plpgsql security definer set search_path to 'public' as $$
declare v_id text := case when p_machine ~ '^[a-z0-9-]{1,32}$' then p_machine else 'primary' end;
begin
  if p_key is null or length(p_key) < 32 then return false; end if;
  if not exists (select 1 from public.drive_keys where key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex')) then
    return false;
  end if;
  if p_url !~ '^https://[a-z0-9.-]+$' then return false; end if;
  insert into public.drive_endpoints (id, url, hardware, updated_at) values (v_id, p_url, coalesce(p_hardware, '{}'::jsonb), now())
  on conflict (id) do update set url = excluded.url, hardware = excluded.hardware, updated_at = now();
  return true;
end $$;
grant execute on function public.register_drive(text, text, jsonb, text) to anon, authenticated;
