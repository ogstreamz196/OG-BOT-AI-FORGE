-- Private job inbox (kit 1.9.51; the owner, 2026-12-25: "Make this possible so I can communicate with you to send stuff
-- to forge"). A cloud Claude adds a row with the project's own admin access; the docked Pocket claims it with its pairing
-- key, makes it, and writes back how it went. Photos stay here, never on public GitHub, and are wiped when a job ends.
create table if not exists public.forge_inbox (
  id text primary key check (id ~ '^\d{8}-\d{6}-[0-9a-f]{6}$'),
  kind text not null check (kind in ('print', 'video')),
  title text not null default '',
  body jsonb,
  state text not null default 'waiting' check (state in ('waiting', 'working', 'done', 'failed', 'cancelled')),
  note text not null default '',
  goes integer not null default 0,
  machine text,
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.forge_inbox enable row level security;   -- nobody reads or writes it directly...
revoke all on public.forge_inbox from anon, authenticated;
grant select on public.forge_inbox to authenticated;
drop policy if exists forge_inbox_dev_read on public.forge_inbox;
create policy forge_inbox_dev_read on public.forge_inbox for select to authenticated using (public.is_dev());  -- ...except the owner, to look

-- The key belongs to a paired computer. Its name comes from the key, never from what the caller says.
create or replace function public.forge_inbox_machine(p_key text)
returns text language sql stable security definer set search_path to 'public' as $$
  select id from public.drive_keys
  where length(coalesce(p_key, '')) >= 32 and key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex') limit 1
$$;
revoke execute on function public.forge_inbox_machine(text) from public, anon, authenticated;

-- The oldest waiting job, or one whose computer went quiet for 15 minutes (three goes at most).
create or replace function public.claim_forge_job(p_key text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare m text := public.forge_inbox_machine(p_key);
declare j public.forge_inbox;
begin
  if m is null then return null; end if;
  update public.forge_inbox set state = 'failed', body = null, updated_at = now(), note = 'The computer went quiet three times while making it.'
  where state = 'working' and goes >= 3 and updated_at < now() - interval '15 minutes';
  update public.forge_inbox set state = 'working', machine = m, goes = goes + 1, note = 'Taken', updated_at = now()
  where id = (select id from public.forge_inbox
              where body is not null and (state = 'waiting' or (state = 'working' and goes < 3 and updated_at < now() - interval '15 minutes'))
              order by created_at limit 1 for update skip locked)
  returning * into j;
  if j.id is null then return null; end if;
  return jsonb_build_object('id', j.id, 'kind', j.kind, 'title', j.title, 'body', j.body);
end $$;

-- How it's going. Answers the job's state, so a cancelled one can be stopped.
create or replace function public.report_forge_job(p_key text, p_id text, p_state text, p_note text, p_result jsonb default null)
returns text language plpgsql security definer set search_path to 'public' as $$
declare m text := public.forge_inbox_machine(p_key);
declare s text;
begin
  if m is null or p_state not in ('waiting', 'working', 'done', 'failed') or length(coalesce(p_result, '{}')::text) > 400000 then return null; end if;
  update public.forge_inbox set state = p_state, note = left(coalesce(p_note, ''), 300), result = coalesce(p_result, result), updated_at = now(),
    goes = case when p_state = 'waiting' then greatest(goes - 1, 0) else goes end,
    body = case when p_state in ('done', 'failed') then null else body end
  where id = p_id and machine = m and state = 'working' returning state into s;
  if s is null then select state into s from public.forge_inbox where id = p_id and machine = m; end if;
  return s;
end $$;
revoke execute on function public.claim_forge_job(text), public.report_forge_job(text, text, text, text, jsonb) from public;
grant execute on function public.claim_forge_job(text), public.report_forge_job(text, text, text, text, jsonb) to anon, authenticated;
