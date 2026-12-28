-- Notification when the other person adds something (transaction, transfer, card payment, jar deposit).
-- Run once in Supabase → SQL Editor, after push.sql. Needs the "push" Edge Function with the "added" action.
--
-- To remove:
--   drop trigger if exists transactions_push on public.transactions;
--   drop function if exists push.on_added();
--   alter table public.push_devices drop column if exists added_on;

alter table public.push_devices add column if not exists added_on boolean not null default true;

-- Once per insert, not per row: 12 installments or the two sides of a transfer are one notification.
-- Only new entries: the app stamps created_at = updated_at on them. An edit that deletes and recreates
-- rows keeps the original created_at. A notification problem never blocks saving.
create or replace function push.on_added()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  ids jsonb;
  who text;
begin
  select jsonb_agg(a.id), min(a.created_by) into ids, who
  from added a
  where a.created_by is not null and a.created_at = a.updated_at;

  if ids is not null and exists (
    select 1 from public.push_devices d where d.added_on and d.user_id <> who
  ) then
    perform push.call(jsonb_build_object('action', 'added', 'ids', ids));
  end if;
  return null;
exception when others then
  raise warning 'push.on_added: %', sqlerrm;
  return null;
end $$;
revoke execute on function push.on_added() from public;

drop trigger if exists transactions_push on public.transactions;
create trigger transactions_push after insert on public.transactions
  referencing new table as added
  for each statement execute function push.on_added();

notify pgrst, 'reload schema';
