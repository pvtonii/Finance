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

-- Signed-in members can read, update and delete (run supabase/auth.sql first). There is NO insert policy:
-- only the "capture" Edge Function, which uses the service role, can add rows.
alter table public.inbox enable row level security;

drop policy if exists "members read" on public.inbox;
drop policy if exists "members update" on public.inbox;
drop policy if exists "members delete" on public.inbox;

create policy "members read" on public.inbox for select to authenticated using (exists (select 1 from public.members m where m.auth_id = (select auth.uid())));
create policy "members update" on public.inbox for update to authenticated using (exists (select 1 from public.members m where m.auth_id = (select auth.uid()))) with check (exists (select 1 from public.members m where m.auth_id = (select auth.uid())));
create policy "members delete" on public.inbox for delete to authenticated using (exists (select 1 from public.members m where m.auth_id = (select auth.uid())));

-- Live updates in the app when a new alert arrives.
alter publication supabase_realtime add table public.inbox;
