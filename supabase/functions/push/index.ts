// Supabase Edge Function "push"
// Sends the app's push notifications. Setup: supabase/push.sql.
//
//   {action:"key"}             → the public key a device needs to subscribe (anyone)
//   {action:"test", endpoint}  → a test notification to one registered device
//   {action:"inbox", id}       → new alert from Muse (database trigger, needs x-push-secret)
//   {action:"added", ids}      → rows someone just added, for the other person (same; supabase/push-added.sql)
//   {action:"tick"}            → daily notifications that are due now (cron, needs x-push-secret)
//
// Deploy with "Verify JWT" turned OFF (the checks are below).

import { createClient } from "jsr:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";
import { addedText, type Bill, billsDue, cardByLast4, inboxText, money, mine, type Row } from "./logic.ts";

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const APP_URL = "https://pvtonii.github.io/Finance/";
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });

async function q(query: any): Promise<any> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

/** Keys from the database; the VAPID pair is created on first use. */
async function config(): Promise<Row> {
  const read = () => q(db.from("push_config").select("*").eq("id", 1).single());
  let c = await read();
  if (!c.vapid_public) {
    const k = webpush.generateVAPIDKeys();
    await q(db.from("push_config").update({ vapid_public: k.publicKey, vapid_private: k.privateKey })
      .eq("id", 1).is("vapid_public", null));
    c = await read();
  }
  return c;
}

type Message = { title: string; body: string; page: string; tag: string };

/** true = delivered to the push service, or the device is gone (its row is removed). */
async function send(c: Row, device: Row, msg: Message): Promise<boolean> {
  try {
    const r = webpush.generateRequestDetails(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      JSON.stringify(msg),
      {
        vapidDetails: { subject: APP_URL, publicKey: c.vapid_public, privateKey: c.vapid_private },
        TTL: 12 * 3600, urgency: "high",
      },
    );
    const headers = Object.fromEntries(
      Object.entries(r.headers).filter(([k]) => k.toLowerCase() !== "content-length").map(([k, v]) => [k, String(v)]),
    );
    const res = await fetch(r.endpoint, { method: "POST", headers, body: new Uint8Array(r.body as any) });
    const text = await res.text();
    if (res.ok) return true;
    console.error("push refused", res.status, new URL(device.endpoint).host, text.slice(0, 200));
    if (res.status === 404 || res.status === 410) {
      await db.from("push_devices").delete().eq("endpoint", device.endpoint);
      return true;
    }
  } catch (e) {
    console.error("push failed", (e as Error).message);
  }
  return false;
}

async function onInbox(c: Row, id: string) {
  const item = await q(db.from("inbox").select("*").eq("id", id).eq("status", "pending").maybeSingle());
  if (!item) return 0;
  const [devices, cards] = await Promise.all([
    q(db.from("push_devices").select("*").eq("inbox_mode", "now")),
    q(db.from("cards").select("name,owner,last_digits")),
  ]);
  const card = cardByLast4(item, cards);
  const to = devices.filter((d: Row) => mine(d, card?.owner));
  const done = await Promise.all(to.map((d: Row) => send(c, d, {
    title: "New from Muse: to review", body: inboxText(item, card), page: "inbox", tag: `inbox-${item.id}`,
  })));
  return done.filter(Boolean).length;
}

async function onAdded(c: Row, ids: string[]) {
  const rows = await q(db.from("transactions").select("*").in("id", ids));
  if (!rows.length) return 0;
  const [devices, ...lists] = await Promise.all([
    q(db.from("push_devices").select("*").eq("added_on", true).neq("user_id", rows[0].created_by)),
    ...["accounts", "cards", "categories", "jars"].map((t) => q(db.from(t).select("id,name"))),
  ]);
  const text = addedText(rows, Object.fromEntries(lists.flat().map((x: Row) => [x.id, x.name])));
  if (!text) return 0;
  const done = await Promise.all(devices.map((d: Row) =>
    send(c, d, { ...text, page: "transactions", tag: `added-${rows[0].id}` })
  ));
  return done.filter(Boolean).length;
}

async function dailyInbox(device: Row): Promise<Message | null> {
  const [items, cards] = await Promise.all([
    q(db.from("inbox").select("*").eq("status", "pending").order("created_at", { ascending: false })),
    q(db.from("cards").select("name,owner,last_digits")),
  ]);
  const list = items.map((i: Row) => ({ i, card: cardByLast4(i, cards) }))
    .filter((x: Row) => mine(device, x.card?.owner));
  if (!list.length) return null;
  const lines = list.slice(0, 4).map((x: Row) => inboxText(x.i, x.card));
  if (list.length > 4) lines.push(`and ${list.length - 4} more`);
  return { title: `${list.length} to review`, body: lines.join("\n"), page: "inbox", tag: "inbox-daily" };
}

async function dailyBills(device: Row, today: string): Promise<Message | null> {
  const month = `${today.slice(0, 7)}-01`;
  const [subs, cards, charged, paid] = await Promise.all([
    q(db.from("subscriptions").select("*").eq("is_active", true).eq("type", "expense")),
    q(db.from("cards").select("id,name,owner,due_day")),
    q(db.from("transactions").select("card_id,type,amount").eq("invoice_month", month).not("card_id", "is", null)),
    q(db.from("transactions").select("paid_card_id,amount").eq("is_payment", true).eq("paid_invoice_month", month)),
  ]);
  const bills: Bill[] = billsDue(today, subs, cards, charged, paid).filter((b) => mine(device, b.owner));
  if (!bills.length) return null;
  const total = bills.reduce((s, b) => s + b.amount, 0);
  const lines = bills.slice(0, 5).map((b) => `${b.name} ${money(b.amount)}${b.note ? ` (${b.note})` : ""}`);
  if (bills.length > 5) lines.push(`and ${bills.length - 5} more`);
  return {
    title: bills.length === 1 ? "1 payment due today" : `${bills.length} payments due today: ${money(total)}`,
    body: lines.join("\n"), page: "dashboard", tag: "bills",
  };
}

async function tick(c: Row) {
  const due = await q(db.rpc("push_claim_due"));
  let sent = 0;
  for (const { kind, device } of due) {
    let ok = false;
    try {
      const msg = kind === "inbox" ? await dailyInbox(device) : await dailyBills(device, device.bills_last);
      ok = msg ? await send(c, device, msg) : true;
      if (msg && ok) sent++;
    } catch (e) {
      console.error("daily", kind, (e as Error).message);
    }
    // Not delivered: release it so the next minute tries again.
    if (!ok) await db.from("push_devices").update({ [`${kind}_last`]: null }).eq("endpoint", device.endpoint);
  }
  return { due: due.length, sent };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "use POST" });
  try {
    const body = await req.json().catch(() => ({}));
    const c = await config();
    if (body.action === "key") return json(200, { key: c.vapid_public });
    if (body.action === "test") {
      const d = await q(db.from("push_devices").select("*").eq("endpoint", String(body.endpoint || "")).maybeSingle());
      if (!d) return json(404, { error: "device not registered" });
      const ok = await send(c, d, { title: "Finance", body: "Notifications are working.", page: "dashboard", tag: "test" });
      return json(ok ? 200 : 502, { ok });
    }
    if (req.headers.get("x-push-secret") !== c.secret) return json(401, { error: "invalid key" });
    if (body.action === "inbox") return json(200, { sent: await onInbox(c, String(body.id)) });
    if (body.action === "added") return json(200, { sent: await onAdded(c, (body.ids || []).map(String)) });
    if (body.action === "tick") return json(200, await tick(c));
    return json(400, { error: "unknown action" });
  } catch (e) {
    console.error((e as Error).message);
    return json(500, { error: "failed" });
  }
});
