-- Inbox: raw purchase alerts captured by an outside agent (Muse), waiting for review in the app.
-- Run once in Supabase → SQL Editor.

create table if not exists public.inbox (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  source         text,                 -- 'email' | 'sms' | 'push' | free text
  amount         numeric(12,2),
  merchant       text,
  card_last4     text,
  occurred_on    date,
  raw_text       text,
  status         text not null default 'pending'
                 check (status in ('pending', 'confirmed', 'dismissed')),
  transaction_id text,                 -- id of the transaction created on confirm
  reviewed_by    text,
  reviewed_at    timestamptz
);

create index if not exists inbox_status_created_idx on public.inbox (status, created_at desc);

-- The app (anon key) can read, update and delete. There is NO insert policy:
-- only the "capture" Edge Function, which uses the service role, can add rows.
alter table public.inbox enable row level security;

drop policy if exists "inbox app read"   on public.inbox;
drop policy if exists "inbox app update" on public.inbox;
drop policy if exists "inbox app delete" on public.inbox;

create policy "inbox app read"   on public.inbox for select to anon, authenticated using (true);
create policy "inbox app update" on public.inbox for update to anon, authenticated using (true) with check (true);
create policy "inbox app delete" on public.inbox for delete to anon, authenticated using (true);

-- Live updates in the app when a new alert arrives.
alter publication supabase_realtime add table public.inbox;
