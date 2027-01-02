# Finance — CLAUDE.md

Context for Claude Code on this project.

## What this project is

A personal finance tracker PWA for two users: **PV** and **Gigi**. The entire app lives in a single `index.html` file — no build tools, no frameworks, no npm. The Supabase JS client is loaded via CDN.

## Architecture

- **Single file app**: all HTML, CSS, and JS is in `index.html` (~7000+ lines). When editing, use offset/limit to read specific sections rather than loading the whole file.
- **Supabase backend**: all data lives in Supabase. The URL and publishable key are constants in `index.html` (`SUPABASE_URL`, `SUPABASE_KEY`), public by design: the data is protected by the sign-in plus RLS.
- **PWA**: `manifest.json` + `icons/` folder. `sw.js` is a self-destruct service worker that removes the previous SW — it is not a caching SW.
- **No build step**: edits to `index.html` are live immediately.

## Key JS objects (in index.html)

| Object | Role |
|---|---|
| `State` | In-memory store for all loaded data (categories, accounts, cards, transactions, subscriptions) |
| `Data` | All Supabase CRUD operations |
| `Auth` | Email + password sign-in (Supabase Auth, session in `localStorage` `finance_auth`); which user it is lives in `finance_app_session` |
| `App` | UI rendering, navigation, formatters |
| `Status` | Updates the connection status dot in the header |
| `ActivityLog` | Records and renders the last 15 actions |

## Navigation structure

- Bottom nav: Dashboard · Transactions · Cards · Calendar · More (→ Settings / Insights)
- Pages use `id="page-*"` and toggle `.active` class
- Settings page has tabs: Categories, Accounts, Cards, Recurring, History, Notifications, Account (internal id `connection`)

## Users

Two users: `pv` and `gigi` (`USERS` in `index.html`). User avatars use CSS classes `.pv` and `.gigi`.

Sign-in and access (`supabase/auth.sql`, then `supabase/auth-close.sql`):
- Each has a Supabase Auth account, created by hand in the dashboard. `members` links the account to `pv` or `gigi`. Never commit their emails.
- Every table's policies are `to authenticated` and require a row in `members`; `anon` has no access at all. A new table needs the same "members only" policy. Never add an `anon` policy: the key is in a public repo.
- Change password (Settings → Account) asks for the current one. Forgot password emails a code typed in the app (`verifyOtp`, not a link: a link would open Safari instead of the installed app), so the "Reset password" email template in the dashboard must contain `{{ .Token }}`. Supabase's built-in email only delivers to members of the project's team; other addresses need custom SMTP.
- The "Forgot password?" button (`#forgot-btn`) is hidden on purpose: PV resets a forgotten password by hand in the SQL Editor. To turn it on: edit the email template, set up custom SMTP, remove the `hidden` class.
- The sign-in screen reuses the icon's coins as inline SVG (`.login-coins`): if the icon changes, change both.
- There is no PIN any more. `users.pin` is an unused leftover.

## Transactions

- Types: `income`, `expense`
- Flags: `is_transfer`, `is_payment`, `external_to`
- Installments: `installments_total`, `installment_number` — batch-inserted via `createTransactionsBatch`
- Transfers: creates two linked rows with a shared `transfer_group_id`

- Supabase returns at most 1000 rows per request, silently. Read all transactions with `Data.fetchAllTransactions()`, never a plain `select`.

## Recurring (`subscriptions`)

- `amount_varies`: Confirm asks for the real amount (`askAmountDialog`), which goes in the transaction only; the item keeps its own amount as the estimate.
- `payments_total` + `first_payment_on` (monthly only, `supabase/recurring.sql`): a fixed number of payments. `billingMonthMatches(s, month1, year)` stops it after the last one, so always pass the year.
- Long payment plans (over 24, or that may change midway) go here, not in installments: editing an installment group deletes and recreates every row.

## Until next income (Dashboard card)

- `NextIncome` object: what has to be paid before the next income (`date` strictly before it) against checking/cash today, for PV and Gigi together; tap shows the split per person. It warns when one of them is short even if the total is fine.
- The next income is the earliest unconfirmed recurring income, or an income already entered with a later date. An income from a past day that isn't confirmed is not counted, and the card says so.
- It reads pending items from `calcRecurrencesPending()` and adds the next months itself; savings accounts stay out. Shared items are split in half, as in `calcByOwner`.

## Supabase tables

`users`, `members`, `categories`, `accounts`, `cards`, `transactions`, `subscriptions`, `activity_log`, `budgets`, `inbox`, `jars`, `push_devices`, `push_config`, `tax_sources`, `tax_entries`, `tax_miles`, `tax_docs`

## Inbox (purchase alerts from Muse)

- Muse (Meta's AI assistant) watches email/SMS purchase alerts and calls the Supabase Edge Function `capture` (`supabase/functions/capture/index.ts`) with a secret. The function inserts into `inbox` — it is the only thing allowed to insert there (RLS has no insert policy; the function uses the service role).
- Table setup: `supabase/inbox.sql`. Function secret: `CAPTURE_SECRET` (never commit it). Deploy the function with Verify JWT off.
- In the app, the `Inbox` object loads pending rows, shows a banner at the top of the Dashboard and a "To review" page under More. Review opens `openTransactionForm` prefilled with `_inboxId`; saving marks the row `confirmed`.

## Jars (savings goals)

- Self-contained `Jars` object + a `JARS` CSS block in `index.html`; other touch points are marked `Jars hook`. Table and columns: `supabase/jars.sql` (also lists the SQL to drop them).
- Money goes in via + Transfer → To: Jar. A deposit is one `is_transfer` expense row with `jar_id`; "Send back" / "Give up" add `is_transfer` income rows back to the source account with `jar_ref_id` pointing at the deposit. Jar balance = deposits − returns.
- "Bought it!" returns the jar money to its accounts, records a normal expense (with `jar_id`, counts as spending) and archives the jar (`status` bought, `closed_on`, `final_amount`). Jars are shared; `created_by` drives the PV/Gigi color.
- Every "Bought it!" purchase carries `jar_name`, written and locked by the `stamp_jar_purchase` trigger. The gold "Jar: name" chip (lists, card statement) and the note in the edit form read it, so the mark survives edits and deleting the jar.
- Recurring deposit: a `subscriptions` row with `jar_id` (Recurring → "To jar"). Confirm calls `Jars.deposit`, so it is a transfer, not spending. Closing the jar turns it off (`Jars.stopRecurring`); deleting the jar deletes it (cascade).
- A jar can be deleted only when its deposits and returns cancel out in every account (`Jars.isSettled`). Deleting removes those `is_transfer` rows too; a "Bought it!" purchase stays as a normal expense.
- Effects (Web Audio sounds, canvas fireworks) live in the same block. More → "Show Jars" (`finance_jars_enabled` in localStorage) hides the whole feature.

## Taxes (yearly organizer for the accountant)

- Self-contained `Taxes` object + a `TAXES` CSS block in `index.html`; other touch points are marked `Taxes hook`. Tables: `supabase/taxes.sql`. More → Taxes.
- Manual first: an entry can be one amount or the total of a period (Finance only has part of 2026, and the shops live in other apps). "Add from Finance" copies transactions (`transaction_id`) and never changes them.
- `GUIDE` / `GUIDE_BOTH`: what must, can and must not be filled in for each kind. "Done" is worked out from the data, nothing extra is stored. Rules checked on irs.gov in Jan 2027: review them every January.
- `tax_sources` = a W-2 job or a business, each with one owner. Deductions and estimated taxes belong to both, so `source_id` is null. Never put employer names in the code: the repo is public.
- `tax_year` is stored because the 4th estimated payment is paid in the next January. Trips use the year of their date.
- Mileage: `RATES` has the IRS rate by start date (2026 changed on July 1). Every January add the new one and raise `RATES_UNTIL`.
- Shop stock (`inventory`, `stock`) is never subtracted: the accountant decides. The app does not calculate the tax.
- The PDF is written by hand in `Taxes.pdf()` (no library); text must stay Latin-1 (`clean()`).
- Never store SSNs or pictures of tax forms.

## Report (read-only data for Muse's monthly analysis)

- Edge Function `report` (`supabase/functions/report/index.ts`): GET only, runs SELECTs only, never returns `users`. Muse opens `.../functions/v1/report?s=SECRET&mes=YYYY-MM` and gets a plain-text dump (monthly totals, category and card breakdowns, every transaction of the month, installments, recurring items, budgets, cards).
- Secret: `REPORT_SECRET`, separate from `CAPTURE_SECRET` (never commit it). Deploy with Verify JWT off.

## Push notifications

- `Push` object in `index.html` (Settings → Notifications), `push-sw.js`, Edge Function `push` (`supabase/functions/push/`, Verify JWT off) and `supabase/push.sql`.
- Three notifications: a new Muse alert (`inbox` insert trigger → function, right away or as a daily reminder) and payments due today (unpaid card statements, recurring bills, subscriptions), and a new entry by the other person (`supabase/push-added.sql`). Choices and times are per device, in `push_devices`.
- pg_cron job `push-tick` runs every minute and calls the function only when `push.due` has something, in the device's time zone. If it can't deliver, it retries for 30 minutes.
- New entries: the `transactions_push` trigger fires once per insert statement and skips rows where `created_at` ≠ `updated_at`. An edit that deletes and recreates rows must pass the original `created_at`, or it notifies as new. `addedText` in `logic.ts` writes the text. The "Whose" choice doesn't apply to it.
- `push_config` holds the VAPID keys and the trigger/cron secret, readable only by the service role. Changing the VAPID keys breaks every registered device.
- The "due today" rules in `logic.ts` mirror `calcRecurrencesPending` and `Invoice`: change them together.
- iPhone: only works in the installed app (Add to Home Screen).
- Reinstalling the app wipes `finance_push`, while the server keeps sending to the old install. `Push.findPrevious()` detects it (the user has a `push_devices` row, this install is off) and the Dashboard shows a "Turn on" banner that restores the choices and deletes the old rows. Dismissing it or turning off in Settings sets `finance_push_dismissed`.

## Icons

Source: `icons/icon-source.svg` (PV + Gigi coins), rendered to `icons/icon-source.png` (1024×1024, no alpha, full-bleed: iOS rounds the corners). All icons in `icons/` are resized from the PNG using `sips`. If icons need to be regenerated:

```bash
sips -z 192 192 icons/icon-source.png --out icons/icon-192.png
sips -z 512 512 icons/icon-source.png --out icons/icon-512.png
sips -z 180 180 icons/icon-source.png --out icons/icon-180.png
sips -z 192 192 icons/icon-source.png --out icons/icon-192-maskable.png
sips -z 512 512 icons/icon-source.png --out icons/icon-512-maskable.png
```

After changing them, bump `?v=` on the icon and manifest links in `index.html`, `manifest.json` and `push-sw.js`. Installed iPhone apps keep the old icon until removed and added again.

## Things to be careful about

- `index.html` is large — always read only the relevant section (use offset + limit).
- Only the publishable key may be in the code. Never the `service_role`/secret key, function secrets, passwords or emails.
- Do not add a real service worker with caching; the current `sw.js` intentionally removes any SW. `push-sw.js` only shows notifications: never add a fetch handler or cache to it.
- Currency formatting is handled by `App.formatCurrency()` — don't format amounts manually.
- Hide amounts (eye in the header, `Privacy` object, `finance_hide_amounts`, per device): `formatCurrency()` returns `$••••` while on. Text that gets saved (activity log) must use `App.formatCurrencyReal()`, or the dots go to the database. Saved text shown on screen goes through `Privacy.text()`. A new amount field without the `.amount-input` class must be added to the `HIDE AMOUNTS` CSS.
