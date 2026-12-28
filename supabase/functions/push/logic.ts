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

const WHO: Row = { pv: "PV", gigi: "Gigi" };

/** What to say about the rows of one insert. `names` maps account, card, category and jar ids to names. */
export function addedText(rows: Row[], names: Row): { title: string; body: string } | null {
  const t = rows.find((r) => r.type === "expense") || rows[0];
  // "Bought it!" first returns the jar money, then records the purchase: only the purchase is news.
  if (!t || (t.jar_ref_id && String(t.description || "").startsWith("Used for purchase:"))) return null;

  const total = rows.reduce((s, r) => s + Number(r.amount), 0);
  const from = names[t.account_id] || names[t.card_id];
  let what = t.type === "income" ? "added income" : "added an expense";
  let parts: unknown[] = [t.description, money(total), names[t.category_id], from];

  if (t.is_transfer && t.jar_id) {
    what = t.type === "income" ? "took money out of a jar" : "put money in a jar";
    parts = [names[t.jar_id], money(total), from];
  } else if (t.is_transfer) {
    const to = rows.find((r) => r.type === "income");
    what = "made a transfer";
    parts = [money(Number(t.amount)), [from, names[to?.account_id]].filter(Boolean).join(" → ")];
  } else if (t.is_payment) {
    what = "paid a card";
    parts = [names[t.paid_card_id] || t.description, money(total), from];
  } else if (t.external_to) {
    what = "sent money";
    parts = [t.external_to, money(total), from];
  } else if (t.is_adjustment) {
    what = "adjusted a card statement";
    parts = [from, (t.type === "income" ? "-" : "+") + money(total)];
  } else if (t.is_refund) {
    what = "added a refund";
  } else if (rows.length > 1) {
    parts[1] = `${money(total)} in ${rows.length}x`;
  }
  return { title: `${WHO[t.created_by] || "Someone"} ${what}`, body: parts.filter(Boolean).join(" · ") };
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
