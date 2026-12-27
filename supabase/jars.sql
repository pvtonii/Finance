-- Jars: savings goals funded by transfers (see the Jars block in index.html).
-- Easy to remove: drop the two transaction columns and the table (after "Give up" on open jars).
--   drop trigger transactions_stamp_jar_purchase on transactions; drop function stamp_jar_purchase();
--   alter table transactions drop column jar_name, drop column jar_ref_id, drop column jar_id;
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

-- Only signed-in members (run supabase/auth.sql first).
alter table public.jars enable row level security;
drop policy if exists "members only" on public.jars;
create policy "members only" on public.jars for all to authenticated
  using (exists (select 1 from public.members m where m.auth_id = (select auth.uid())))
  with check (exists (select 1 from public.members m where m.auth_id = (select auth.uid())));
grant select, insert, update, delete on public.jars to authenticated;

-- Permanent mark on "Bought it!" purchases: the jar's name is copied on insert and can never be
-- changed afterwards, not even by an edit or by deleting the jar (which clears jar_id).
alter table public.transactions add column if not exists jar_name text;

create or replace function public.stamp_jar_purchase() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    new.jar_name := old.jar_name;
  elsif new.jar_id is not null and not coalesce(new.is_transfer, false) then
    new.jar_name := (select j.name from public.jars j where j.id = new.jar_id);
  else
    new.jar_name := null;
  end if;
  return new;
end $$;

drop trigger if exists transactions_stamp_jar_purchase on public.transactions;
create trigger transactions_stamp_jar_purchase
  before insert or update on public.transactions
  for each row execute function public.stamp_jar_purchase();

-- Recurring deposits: a recurring expense with jar_id is a planned deposit, not spending. Confirm moves
-- the money into the jar. Deleting the jar deletes the plan (as a plain expense it would count as spending).
-- To remove: delete from subscriptions where jar_id is not null; alter table subscriptions drop column jar_id;
alter table public.subscriptions
  add column if not exists jar_id uuid references public.jars(id) on delete cascade;
alter table public.subscriptions drop constraint if exists subscriptions_jar_from_account;
alter table public.subscriptions add constraint subscriptions_jar_from_account
  check (jar_id is null or (type = 'expense' and card_id is null));
create index if not exists subscriptions_jar_id_idx on public.subscriptions (jar_id) where jar_id is not null;
notify pgrst, 'reload schema';
