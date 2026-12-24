-- Second half of auth.sql: removes the old open access. Run it only after both accounts are
-- linked in public.members. From here on, the public key without a sign-in reads nothing.
do $$
declare p record;
begin
  for p in select tablename, policyname from pg_policies
           where schemaname = 'public' and 'anon' = any (roles) loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

revoke all on all tables    in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke insert on public.inbox from authenticated;
-- Tables created later start closed too.
alter default privileges in schema public revoke all on tables from anon;
