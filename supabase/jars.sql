-- Jars: savings goals funded by transfers (see the Jars block in index.html).
-- Easy to remove: drop the two transaction columns and the table (after "Give up" on open jars).
--   alter table transactions drop column jar_ref_id, drop column jar_id;
--   drop table jars;

create table if not exists public.jars (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  icon         text not null default 'target',
  target       numeric(12,2) not null check (target > 0),
  created_by   text not null,
  status       text not null default 'open' check (status in ('open', 'bought', 'gave_up')),
  started_on   date not null default current_date,
  closed_on    date,
  final_amount numeric(12,2),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- Deposits (expense from an account) and returns (income back to an account) are
-- is_transfer rows with jar_id set. A "Send back" row points at its deposit via jar_ref_id.
-- The purchase made with "Bought it!" is a normal expense that also carries jar_id.
alter table public.transactions
  add column if not exists jar_id     uuid references public.jars(id) on delete set null,
  add column if not exists jar_ref_id uuid references public.transactions(id) on delete set null;

create index if not exists transactions_jar_id_idx on public.transactions (jar_id) where jar_id is not null;

-- Same open access as the other app tables (Supabase Auth is deferred).
alter table public.jars enable row level security;
drop policy if exists "allow anon full access" on public.jars;
create policy "allow anon full access" on public.jars for all to anon using (true) with check (true);
grant select, insert, update, delete on public.jars to anon;
