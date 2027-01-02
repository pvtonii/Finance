-- Taxes: yearly tax organizer, mostly typed by hand (see the Taxes block in index.html).
-- Run once in the SQL Editor, after supabase/auth.sql. Safe to run again.
-- To remove: drop table tax_docs, tax_miles, tax_entries, tax_sources;

-- Where money comes from: a W-2 job or a business, each with one owner.
create table if not exists public.tax_sources (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  kind       text not null check (kind in ('w2', 'delivery', 'shop', 'content', 'other')),
  owner      text not null check (owner in ('pv', 'gigi')),
  is_active  boolean not null default true,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One amount, or a total for a period. tax_year is stored because the 4th estimated payment
-- of a year is paid in January of the next one.
--   inventory  stock bought for a shop; kept apart from expenses
--   stock      cost of what was not sold by Dec 31
--   deduction, estimated  belong to the household, so they have no source
-- transaction_id links a Finance transaction. "set null" on purpose: editing installments deletes
-- and recreates transactions, and that must never delete a tax entry.
create table if not exists public.tax_entries (
  id             uuid primary key default gen_random_uuid(),
  tax_year       integer not null check (tax_year between 2020 and 2100),
  source_id      uuid references public.tax_sources(id) on delete restrict,
  type           text not null check (type in ('income', 'expense', 'inventory', 'stock', 'deduction', 'estimated')),
  category       text,
  description    text,
  amount         numeric(12,2) not null check (amount > 0),
  business_pct   numeric(5,2) not null default 100 check (business_pct > 0 and business_pct <= 100),
  date           date not null,
  transaction_id uuid references public.transactions(id) on delete set null,
  created_by     text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint tax_entries_source check ((type in ('deduction', 'estimated')) = (source_id is null))
);
create index if not exists tax_entries_source_idx on public.tax_entries (source_id);
create unique index if not exists tax_entries_transaction_idx on public.tax_entries (transaction_id) where transaction_id is not null;

-- Business miles. The value per mile comes from the date (RATES in index.html).
create table if not exists public.tax_miles (
  id         uuid primary key default gen_random_uuid(),
  source_id  uuid not null references public.tax_sources(id) on delete restrict,
  date       date not null,
  miles      numeric(9,1) not null check (miles > 0),
  purpose    text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tax_miles_source_idx on public.tax_miles (source_id);

-- Checklist of forms. Only status and amounts: never SSNs or pictures of the forms.
create table if not exists public.tax_docs (
  id         uuid primary key default gen_random_uuid(),
  tax_year   integer not null check (tax_year between 2020 and 2100),
  source_id  uuid references public.tax_sources(id) on delete restrict,
  form       text not null,
  name       text,
  status     text not null default 'waiting' check (status in ('waiting', 'received', 'not_coming')),
  amount     numeric(12,2) check (amount >= 0),
  withheld   numeric(12,2) check (withheld >= 0),
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tax_docs_source_idx on public.tax_docs (source_id);

-- Only signed-in members.
do $$
declare
  t text;
  is_member constant text := 'exists (select 1 from public.members m where m.auth_id = (select auth.uid()))';
begin
  foreach t in array array['tax_sources', 'tax_entries', 'tax_miles', 'tax_docs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "members only" on public.%I', t);
    execute format('create policy "members only" on public.%I for all to authenticated using (%s) with check (%s)',
                   t, is_member, is_member);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;
notify pgrst, 'reload schema';
