-- Push notifications: new Muse alerts (inbox) and bills due today.
-- Run once in Supabase → SQL Editor, then deploy the "push" Edge Function (Verify JWT off).
--
-- To remove everything:
--   select cron.unschedule('push-tick'); select cron.unschedule('push-log-cleanup');
--   drop trigger if exists inbox_push on public.inbox;
--   drop schema if exists push cascade;
--   drop function if exists public.push_claim_due();
--   drop table if exists public.push_devices, public.push_config;

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- One row per device that turned notifications on. Each device has its own times.
create table if not exists public.push_devices (
  endpoint     text primary key check (endpoint like 'https://%'),
  p256dh       text not null,
  auth         text not null,
  user_id      text not null check (user_id in ('pv', 'gigi')),
  tz           text not null default 'America/New_York',
  scope        text not null default 'all' check (scope in ('all', 'mine')),   -- whose purchases and bills
  inbox_mode   text not null default 'now' check (inbox_mode in ('now', 'daily', 'off')),
  inbox_time   time not null default '20:00',                                  -- used when inbox_mode = 'daily'
  bills_on     boolean not null default true,
  bills_time   time not null default '09:00',
  inbox_last   date,     -- local day of the last daily review reminder
  bills_last   date,     -- local day of the last bills check
  created_at   timestamptz not null default now()
);
alter table public.push_devices enable row level security;
drop policy if exists "members only" on public.push_devices;   -- run supabase/auth.sql first
create policy "members only" on public.push_devices for all to authenticated
  using (exists (select 1 from public.members m where m.auth_id = (select auth.uid())))
  with check (exists (select 1 from public.members m where m.auth_id = (select auth.uid())));
grant select, insert, update, delete on public.push_devices to authenticated, service_role;

-- Keys. RLS on with no policy and no grants: only the Edge Function (service role) reads it.
-- The function creates the VAPID pair itself the first time it runs.
create table if not exists public.push_config (
  id            int primary key default 1 check (id = 1),
  secret        text not null default encode(extensions.gen_random_bytes(32), 'hex'),
  vapid_public  text,
  vapid_private text
);
alter table public.push_config enable row level security;
revoke all on public.push_config from anon, authenticated;
grant select, update on public.push_config to service_role;
insert into public.push_config (id) values (1) on conflict do nothing;

-- Which daily notifications are due right now, in each device's own time zone.
-- A notification can go out up to 30 minutes late (retries), never later than that.
create schema if not exists push;
revoke all on schema push from public;
grant usage on schema push to service_role;

create or replace view push.due with (security_invoker = true) as
select d.endpoint, k.kind, l.local::date as day
from public.push_devices d
cross join lateral (select now() at time zone d.tz as local) l
cross join lateral (values
  ('inbox', d.inbox_mode = 'daily', d.inbox_time, d.inbox_last),
  ('bills', d.bills_on,             d.bills_time, d.bills_last)
) as k(kind, enabled, at, last)
where k.enabled
  and k.last is distinct from l.local::date
  and l.local >= l.local::date + k.at
  and l.local <  l.local::date + k.at + interval '30 minutes';
grant select on push.due to service_role;

-- Marks what is due as sent and returns it, in one step, so nothing is sent twice.
create or replace function public.push_claim_due()
returns table (kind text, device jsonb)
language plpgsql security invoker set search_path = ''
as $$
declare r record;
begin
  for r in select * from push.due loop
    if r.kind = 'inbox' then
      update public.push_devices d set inbox_last = r.day
      where d.endpoint = r.endpoint and d.inbox_last is distinct from r.day returning to_jsonb(d) into device;
    else
      update public.push_devices d set bills_last = r.day
      where d.endpoint = r.endpoint and d.bills_last is distinct from r.day returning to_jsonb(d) into device;
    end if;
    if found then kind := r.kind; return next; end if;
  end loop;
end $$;
revoke execute on function public.push_claim_due() from public, anon, authenticated;
grant execute on function public.push_claim_due() to service_role;

-- Calls the Edge Function.
create or replace function push.call(body jsonb)
returns void language sql security definer set search_path = ''
as $$
  select net.http_post(
    url := 'https://aehbepjlyjydryqzeqih.supabase.co/functions/v1/push',
    body := body,
    headers := jsonb_build_object('content-type', 'application/json',
                                  'x-push-secret', (select secret from public.push_config)),
    timeout_milliseconds := 20000);
$$;
revoke execute on function push.call(jsonb) from public;

-- New alert from Muse → notify right away. A notification problem never blocks the alert.
create or replace function push.on_inbox()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.push_devices where inbox_mode = 'now') then
    perform push.call(jsonb_build_object('action', 'inbox', 'id', new.id));
  end if;
  return new;
exception when others then
  raise warning 'push.on_inbox: %', sqlerrm;
  return new;
end $$;
revoke execute on function push.on_inbox() from public;

drop trigger if exists inbox_push on public.inbox;
create trigger inbox_push after insert on public.inbox
  for each row when (new.status = 'pending') execute function push.on_inbox();

-- Every minute; it only calls the function when something is due.
select cron.schedule('push-tick', '* * * * *',
  $$ select push.call('{"action":"tick"}'::jsonb) where exists (select 1 from push.due) $$);

-- The minute job writes a log row each run: keep two days.
select cron.schedule('push-log-cleanup', '17 5 * * *',
  $$ delete from cron.job_run_details where end_time < now() - interval '2 days' $$);
