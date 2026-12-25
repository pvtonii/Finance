-- Recurring items: amount that changes every month, and a fixed number of monthly payments.
--   amount_varies     Confirm asks for the real amount, which becomes the next estimate
--   payments_total    how many monthly payments in all (null = no end)
--   first_payment_on  day of payment 1; only its month matters
alter table public.subscriptions
  add column if not exists amount_varies boolean not null default false,
  add column if not exists payments_total integer check (payments_total between 1 and 600),
  add column if not exists first_payment_on date;
notify pgrst, 'reload schema';
