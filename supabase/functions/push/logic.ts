// What goes in the notifications. No database or network here, so it can be tested alone.
// The "due" rules mirror Dashboard.calcRecurrencesPending and Invoice in index.html.

export type Row = Record<string, any>;
export type Bill = { name: string; amount: number; owner: string; note?: string };

export const money = (n: number) =>
  "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Does this device want things that belong to this owner? Unknown or shared goes to everyone. */
export const mine = (device: Row, owner?: string | null) =>
  device.scope !== "mine" || !owner || owner === "shared" || owner === device.user_id;

export function cardByLast4(item: Row, cards: Row[]): Row | null {
  const last4 = item.card_last4 ||
    (item.raw_text || "").match(/(?:ending(?: in)?|final|terminad[oa] em|[x*•.]{2,})\s*(\d{4})\b/i)?.[1];
  return (last4 && cards.find((c) => String(c.last_digits || "") === last4)) || null;
}

export function inboxText(item: Row, card: Row | null): string {
  const parts = [item.merchant, item.amount != null ? money(item.amount) : null, card?.name].filter(Boolean);
  if (item.merchant || item.amount != null) return parts.join(" · ");
  return String(item.raw_text || "New alert").slice(0, 120);
}

const DAY = 86400000;
const utc = (iso: string) => Date.parse(iso + "T00:00:00Z");

/** Unpaid bills whose day is `today` (YYYY-MM-DD): recurring expenses and card statements. */
export function billsDue(today: string, subs: Row[], cards: Row[], charged: Row[], paid: Row[]): Bill[] {
  const [y, m, d] = today.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const isToday = (day: unknown) => Math.min(Number(day) || 1, lastDay) === d;
  const ym = today.slice(0, 7);
  const out: Bill[] = [];

  for (const c of cards) {
    if (!isToday(c.due_day)) continue;
    const total = charged.filter((t) => t.card_id === c.id)
      .reduce((s, t) => s + (t.type === "income" ? -1 : 1) * Number(t.amount), 0);
    const left = total - paid.filter((t) => t.paid_card_id === c.id).reduce((s, t) => s + Number(t.amount), 0);
    if (left > 0.005) out.push({ name: c.name, amount: left, owner: c.owner, note: "card statement" });
  }

  for (const s of subs) {
    if (!s.is_active || s.type !== "expense") continue;
    if ((s.billing_frequency === "weekly" || s.billing_frequency === "quinzenal") && s.billing_start_date) {
      const days = Math.round((utc(today) - utc(s.billing_start_date)) / DAY);
      if (days < 0 || days % (s.billing_frequency === "weekly" ? 7 : 14)) continue;
      if (JSON.parse(s.confirmed_dates || "[]").includes(today)) continue;
    } else {
      if (!isToday(s.billing_day)) continue;
      if (s.billing_frequency === "yearly" && Number(s.billing_month) !== m) continue;
      if (s.payments_total && s.first_payment_on && s.billing_frequency !== "yearly") {
        const [fy, fm] = s.first_payment_on.split("-").map(Number);
        const n = (y - fy) * 12 + (m - fm) + 1;
        if (n < 1 || n > s.payments_total) continue;
      }
      if (s.last_confirmed_month && s.last_confirmed_month.slice(0, 7) >= ym) continue;
    }
    out.push({ name: s.name, amount: Number(s.amount) || 0, owner: s.owner, note: s.card_id ? "on card" : undefined });
  }
  return out;
}
