// Supabase Edge Function "report"
// READ-ONLY view of the Finance data for an outside assistant (Muse) to analyze.
// It only runs SELECTs: it cannot add, change or delete anything.
// It never returns the users table (it holds the PINs).
//
// Open it as a link (GET only):
//   https://<project>.supabase.co/functions/v1/report?s=SECRET&mes=2026-11
//
// Parameters:
//   s        secret (required) — must match the REPORT_SECRET function secret (not the capture one)
//   mes      month to analyze, YYYY-MM (optional; default: last month)
//   meses    how many earlier months to include for comparison, 1–12 (optional; default 6)
//   detalhe  1 = also list every transaction of the earlier months (optional; default: totals only)
//
// Deploy with "Verify JWT" turned OFF (the secret is the protection).

import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

type Row = Record<string, any>;

function reply(status: number, body: string) {
  return new Response(body + "\n", {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

const money = (n: number) =>
  (n < 0 ? "-" : "") + "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthLabel = (ym: string) => `${MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;

function shiftMonth(ym: string, delta: number): string {
  const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function lastDay(ym: string): string {
  const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0));
  return `${ym}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** Read every row of a query, past the 1000-row page limit. */
async function all(build: () => any): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}

/** Real spending: expenses that are not transfers between own accounts, card bill payments or balance fixes. */
const isSpending = (t: Row) => t.type === "expense" && !t.is_transfer && !t.is_payment && !t.is_adjustment;
const isIncome = (t: Row) => t.type === "income" && !t.is_transfer && !t.is_adjustment && !t.is_refund;
const isRefund = (t: Row) => t.type === "income" && t.is_refund;
const leaf = (name: string) => name.split(" > ").pop()!.trim().toLowerCase();
const tagsOf = (t: Row): string[] => (Array.isArray(t.tags) ? t.tags : []).map((x: string) => String(x).toLowerCase());

Deno.serve(async (req) => {
  if (req.method !== "GET") return reply(405, "ERROR: read-only, use GET");
  const p = Object.fromEntries(new URL(req.url).searchParams);

  const secret = Deno.env.get("REPORT_SECRET");
  if (!secret || p.s !== secret) return reply(401, "ERROR: invalid key");

  const now = new Date();
  const thisMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const mes = /^\d{4}-\d{2}$/.test(p.mes || "") ? p.mes : shiftMonth(thisMonth, -1);
  const meses = Math.min(12, Math.max(1, parseInt(p.meses || "6") || 6));
  const detalhe = p.detalhe === "1";

  const first = shiftMonth(mes, -meses);
  const futureEnd = lastDay(shiftMonth(mes, 6));

  try {
    const [cats, accounts, cards, subs, budgets, jars, txs] = await Promise.all([
      all(() => db.from("categories").select("id,name,type,parent_id").order("name")),
      all(() => db.from("accounts").select("id,name,type,owner").order("name")),
      all(() => db.from("cards").select("id,name,last_digits,credit_limit,closing_day,due_day,owner").order("name")),
      all(() => db.from("subscriptions").select("name,amount,billing_day,billing_frequency,category_id,card_id,account_id,owner,type,is_active,amount_varies,payments_total,first_payment_on,jar_id").eq("is_active", true).order("name")),
      all(() => db.from("budgets").select("category_id,amount,week_start_day")),
      all(() => db.from("jars").select("id,name").order("name")),
      all(() => db.from("transactions")
        .select("date,type,amount,description,category_id,account_id,card_id,owner,installments_total,installment_number,is_transfer,is_payment,is_refund,is_adjustment,external_to,tags,jar_id")
        .gte("date", `${first}-01`).lte("date", futureEnd).order("date")),
    ]);

    const catById = new Map(cats.map((c) => [c.id, c]));
    const catName = (id: string | null) => {
      const c = id ? catById.get(id) : null;
      if (!c) return "(no category)";
      const parent = c.parent_id ? catById.get(c.parent_id) : null;
      return parent ? `${parent.name} > ${c.name}` : c.name;
    };
    const cardById = new Map(cards.map((c) => [c.id, c]));
    const accById = new Map(accounts.map((a) => [a.id, a]));
    const jarById = new Map(jars.map((j) => [j.id, j]));
    const jarName = (id: string) => jarById.get(id)?.name || "?";
    const source = (t: Row) =>
      t.card_id ? `card ${cardById.get(t.card_id)?.name || "?"}`
      : t.account_id ? `account ${accById.get(t.account_id)?.name || "?"}` : "-";
    const flags = (t: Row) => [
      t.is_transfer && (t.jar_id
        ? `${t.type === "expense" ? "deposit into" : "money back from"} savings jar "${jarName(t.jar_id)}"`
        : "transfer between own accounts"),
      t.is_payment && "card bill payment",
      t.is_refund && "refund",
      isReimb(t) && "friend reimbursement",
      t.is_adjustment && "balance adjustment",
      t.external_to && `sent to ${t.external_to}`,
      t.installments_total > 1 && `installment ${t.installment_number}/${t.installments_total}`,
      ...(Array.isArray(t.tags) ? t.tags.map((x: string) => `#${x}`) : []),
    ].filter(Boolean).join(", ");
    const line = (t: Row) =>
      `${t.date} | ${t.type} | ${money(Number(t.amount))} | ${t.description || ""} | ${catName(t.category_id)} | ${source(t)} | ${t.owner || "-"}` +
      (flags(t) ? ` | ${flags(t)}` : "");

    // Friend reimbursements: money friends send back for their share of a split expense.
    // They sit in income categories named "Transfer", or named like an expense category (e.g. "Verizon Group").
    const expenseLeaves = new Set(cats.filter((c) => c.type === "expense").map((c) => leaf(catName(c.id))));
    const isReimb = (t: Row) => {
      if (!isIncome(t)) return false;
      const name = leaf(catName(t.category_id));
      return name === "transfer" || expenseLeaves.has(name);
    };
    const isOwnIncome = (t: Row) => isIncome(t) && !isReimb(t);

    const ym = (t: Row) => String(t.date).slice(0, 7);
    const monthList: string[] = [];
    for (let i = meses; i >= 0; i--) monthList.push(shiftMonth(mes, -i));
    const past = txs.filter((t) => ym(t) <= mes);
    const sum = (rows: Row[]) => rows.reduce((s, t) => s + Number(t.amount || 0), 0);

    const out: string[] = [];
    out.push(`# Finance (PV & Gigi): data for analysis, ${monthLabel(mes)}`);
    out.push(`Generated ${now.toISOString().slice(0, 16).replace("T", " ")} UTC. Read-only. Amounts in USD.`);
    out.push("");
    out.push("## How to read this data");
    out.push("- Two people share this tracker: pv and gigi. 'owner' says whose transaction it is.");
    out.push("- Real spending = expenses that are NOT 'transfer between own accounts', 'deposit into savings jar', 'card bill payment' or 'balance adjustment'.");
    out.push("- A 'card bill payment' moves money from a bank account to pay a card; the purchases were already counted on the card. Do not count it twice.");
    out.push("- Card purchases are listed on the purchase date, not the bill date.");
    out.push("- 'refund' is money back from a purchase; it reduces spending rather than being income.");
    out.push("- Savings jars: money set aside for a goal. Deposits are not spending and money back is not income. The purchase itself, when it happens, is a normal expense.");
    out.push("- Installments: each installment is its own row on its own month.");
    out.push("- 'Friend reimbursements' are friends paying back their share of a split expense (shared phone plan, trip, dinner). They are NOT real income: the matching expense was paid in full and then partly returned. Judge a bill, trip or category by its NET cost (spent minus reimbursed) and base percentages on OWN income.");
    out.push("- Tags (#name) group a trip or event; see the 'Trips and events' section for their net cost.");
    out.push("");

    out.push("## Month by month");
    out.push("month | own income | friend reimbursements | spending (gross) | refunds | net spending (spending - reimbursements - refunds) | balance (all money in - spending) | own income pv | own income gigi | spending pv | spending gigi");
    for (const m of monthList) {
      const rows = past.filter((t) => ym(t) === m);
      const own = sum(rows.filter(isOwnIncome)), rb = sum(rows.filter(isReimb));
      const sp = sum(rows.filter(isSpending)), rf = sum(rows.filter(isRefund));
      const ipv = sum(rows.filter((t) => isOwnIncome(t) && t.owner === "pv"));
      const igg = sum(rows.filter((t) => isOwnIncome(t) && t.owner === "gigi"));
      const pv = sum(rows.filter((t) => isSpending(t) && t.owner === "pv"));
      const gg = sum(rows.filter((t) => isSpending(t) && t.owner === "gigi"));
      out.push(`${monthLabel(m)}${m === mes ? " (this report)" : ""} | ${money(own)} | ${money(rb)} | ${money(sp)} | ${money(rf)} | ${money(sp - rb - rf)} | ${money(own + rb + rf - sp)} | ${money(ipv)} | ${money(igg)} | ${money(pv)} | ${money(gg)}`);
    }
    out.push("");

    out.push(`## Friend reimbursements in ${monthLabel(mes)}, and what they cover`);
    const monthRows = past.filter((t) => ym(t) === mes);
    const reimbs = monthRows.filter(isReimb);
    if (!reimbs.length) out.push("(none)");
    for (const r of reimbs) {
      const name = leaf(catName(r.category_id));
      let covers = "";
      if (name !== "transfer") {
        const spent = sum(monthRows.filter((t) => isSpending(t) && leaf(catName(t.category_id)) === name));
        covers = ` -> covers ${catName(r.category_id)}: spent ${money(spent)} this month`;
      } else if (tagsOf(r).length) {
        covers = ` -> part of ${tagsOf(r).map((x) => "#" + x).join(", ")} (see Trips and events)`;
      }
      out.push(`${r.date} | ${money(Number(r.amount))} | ${r.description || ""}${covers}`);
    }
    // Net cost of shared bills (an expense category that has a matching reimbursement category).
    const shared = [...new Set(reimbs.map((r) => leaf(catName(r.category_id))).filter((n) => n !== "transfer"))];
    for (const n of shared) {
      const spent = sum(monthRows.filter((t) => isSpending(t) && leaf(catName(t.category_id)) === n));
      const back = sum(reimbs.filter((r) => leaf(catName(r.category_id)) === n));
      out.push(`Net cost of "${n}" for PV & Gigi: ${money(spent)} - ${money(back)} = ${money(spent - back)}`);
    }
    out.push("");

    out.push("## Spending by category, month by month");
    const catTotals = new Map<string, Map<string, number>>();
    for (const t of past.filter(isSpending)) {
      const name = catName(t.category_id);
      if (!catTotals.has(name)) catTotals.set(name, new Map());
      const mm = catTotals.get(name)!;
      mm.set(ym(t), (mm.get(ym(t)) || 0) + Number(t.amount));
    }
    out.push("category | " + monthList.map(monthLabel).join(" | "));
    [...catTotals.entries()]
      .sort((a, b) => (b[1].get(mes) || 0) - (a[1].get(mes) || 0))
      .forEach(([name, mm]) => out.push(`${name} | ${monthList.map((m) => money(mm.get(m) || 0)).join(" | ")}`));
    out.push("");

    out.push("## Spending by card / account, month by month");
    const srcTotals = new Map<string, Map<string, number>>();
    for (const t of past.filter(isSpending)) {
      const name = source(t) + (t.card_id ? ` (${cardById.get(t.card_id)?.owner || "?"})` : "");
      if (!srcTotals.has(name)) srcTotals.set(name, new Map());
      const mm = srcTotals.get(name)!;
      mm.set(ym(t), (mm.get(ym(t)) || 0) + Number(t.amount));
    }
    out.push("card / account | " + monthList.map(monthLabel).join(" | "));
    [...srcTotals.entries()]
      .sort((a, b) => (b[1].get(mes) || 0) - (a[1].get(mes) || 0))
      .forEach(([name, mm]) => out.push(`${name} | ${monthList.map((m) => money(mm.get(m) || 0)).join(" | ")}`));
    out.push("");

    out.push(`## Trips and events (tags) in ${monthLabel(mes)}: net cost`);
    const tags = [...new Set(monthRows.flatMap(tagsOf))];
    if (!tags.length) out.push("(none)");
    out.push("tag | spent (all months) | reimbursed by friends | refunds | net cost | spending by category");
    for (const tag of tags) {
      const rows = txs.filter((t) => tagsOf(t).includes(tag));
      const spent = sum(rows.filter(isSpending)), back = sum(rows.filter(isReimb)), rf = sum(rows.filter(isRefund));
      const byCat = new Map<string, number>();
      rows.filter(isSpending).forEach((t) => byCat.set(catName(t.category_id), (byCat.get(catName(t.category_id)) || 0) + Number(t.amount)));
      const cats = [...byCat.entries()].sort((a, b) => b[1] - a[1]).map(([c, v]) => `${c} ${money(v)}`).join("; ");
      out.push(`#${tag} | ${money(spent)} | ${money(back)} | ${money(rf)} | ${money(spent - back - rf)} | ${cats}`);
    }
    out.push("");

    out.push(`## Every transaction in ${monthLabel(mes)}`);
    out.push("date | type | amount | description | category | card/account | owner | notes");
    past.filter((t) => ym(t) === mes).forEach((t) => out.push(line(t)));
    out.push("");

    if (detalhe) {
      out.push("## Every transaction in the earlier months");
      out.push("date | type | amount | description | category | card/account | owner | notes");
      past.filter((t) => ym(t) < mes).forEach((t) => out.push(line(t)));
      out.push("");
    }

    const future = txs.filter((t) => ym(t) > mes && t.type === "expense" && t.installments_total > 1);
    out.push("## Installments already committed for the next 6 months");
    if (!future.length) out.push("(none)");
    for (let i = 1; i <= 6; i++) {
      const m = shiftMonth(mes, i);
      const rows = future.filter((t) => ym(t) === m);
      if (!rows.length) continue;
      out.push(`${monthLabel(m)}: ${money(sum(rows))} (${rows.map((t) => `${t.description} ${money(Number(t.amount))} ${t.installment_number}/${t.installments_total}`).join("; ")})`);
    }
    out.push("");

    out.push("## Active recurring items (subscriptions, bills, and recurring income like paychecks)");
    out.push("name | income/expense/savings (savings = deposit into a jar, not spending) | amount (~ = estimate, varies) | how often | billing day | category | account/card | owner | payments");
    subs.forEach((s) => out.push(
      `${s.name} | ${s.jar_id ? "savings" : s.type || "expense"} | ${s.amount_varies ? "~" : ""}${money(Number(s.amount))} | ${s.billing_frequency || "monthly"} | ${s.billing_day ?? "-"} | ${s.jar_id ? "-" : catName(s.category_id)} | ${source(s)}${s.jar_id ? ` -> jar ${jarName(s.jar_id)}` : ""} | ${s.owner || "-"} | ${s.payments_total ? `${s.payments_total} monthly payments, first ${String(s.first_payment_on).slice(0, 7)}` : "no end"}`,
    ));
    out.push("");

    out.push("## Budgets (weekly limits per category)");
    if (!budgets.length) out.push("(none)");
    budgets.forEach((b) => out.push(`${catName(b.category_id)}: ${money(Number(b.amount))} per week`));
    out.push("");

    out.push("## Cards");
    out.push("name | owner | credit limit | closing day | due day");
    cards.forEach((c) => out.push(
      `${c.name} | ${c.owner || "-"} | ${c.credit_limit != null ? money(Number(c.credit_limit)) : "-"} | ${c.closing_day ?? "-"} | ${c.due_day ?? "-"}`,
    ));
    out.push("");

    out.push("## Bank accounts");
    accounts.forEach((a) => out.push(`${a.name} (${a.type || "account"}) | ${a.owner || "-"}`));

    return reply(200, out.join("\n"));
  } catch (e) {
    return reply(500, "ERROR: " + ((e as Error).message || String(e)));
  }
});
