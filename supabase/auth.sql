-- Sign-in: only the accounts listed in public.members can read or change anything.
-- Accounts are created by hand in Supabase → Authentication → Users (public sign-ups off).
-- To link one (never commit real emails):
--   insert into public.members (auth_id, app_user)
--   select id, 'pv' from auth.users where email = '...';
-- To remove someone's access: delete their row here. It takes effect right away.

create table if not exists public.members (
  auth_id   uuid primary key references auth.users(id) on delete cascade,
  app_user  text not null unique check (app_user in ('pv', 'gigi'))
);
alter table public.members enable row level security;
revoke all on public.members from anon, authenticated;
grant select on public.members to authenticated;
grant select on public.members to service_role;
drop policy if exists "own membership" on public.members;
create policy "own membership" on public.members for select to authenticated
  using (auth_id = (select auth.uid()));

-- Shared data: both members see and change everything.
-- inbox has no insert: only the "capture" Edge Function (service role) adds rows.
do $$
declare
  t text;
  is_member constant text := 'exists (select 1 from public.members m where m.auth_id = (select auth.uid()))';
begin
  foreach t in array array['users','categories','accounts','cards','transactions','subscriptions',
                           'activity_log','budgets','jars','push_devices'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "members only" on public.%I', t);
    execute format('create policy "members only" on public.%I for all to authenticated using (%s) with check (%s)',
                   t, is_member, is_member);
  end loop;
  execute 'alter table public.inbox enable row level security';
  execute 'drop policy if exists "members read" on public.inbox';
  execute 'drop policy if exists "members update" on public.inbox';
  execute 'drop policy if exists "members delete" on public.inbox';
  execute format('create policy "members read" on public.inbox for select to authenticated using (%s)', is_member);
  execute format('create policy "members update" on public.inbox for update to authenticated using (%s) with check (%s)', is_member, is_member);
  execute format('create policy "members delete" on public.inbox for delete to authenticated using (%s)', is_member);
end $$;
