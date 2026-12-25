-- Pictures by the photo editor in the private inbox (kit 1.9.53). Safe to run twice.
alter table public.forge_inbox drop constraint if exists forge_inbox_kind_check;
alter table public.forge_inbox add constraint forge_inbox_kind_check check (kind in ('print', 'video', 'picture'));
