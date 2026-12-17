// Supabase Edge Function "capture"
// Receives a purchase alert from an outside agent (Muse) and stores it in public.inbox
// for review in the app. It can only insert into inbox — nothing else.
//
// Call it by opening a link (GET) or with a POST (JSON or form):
//   https://<project>.supabase.co/functions/v1/capture?s=SECRET&valor=45.20&loja=TARGET&cartao=1234&fonte=email&texto=...
//
// Parameters (Portuguese or English names):
//   s                 secret (required) — must match the CAPTURE_SECRET function secret
//   valor | amount    purchase amount, e.g. 45.20, $1,234.56, 45,20
//   loja  | merchant  store name
//   cartao | card     card number or last digits (only the last 4 are kept)
//   data  | date      purchase date, YYYY-MM-DD (optional)
//   fonte | source    email | sms | push (optional)
//   texto | text      the original alert text (optional, recommended)
// At least valor or texto is required.
//
// Deploy with "Verify JWT" turned OFF (the secret is the protection).

import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

function reply(status: number, message: string) {
  return new Response(message + "\n", {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

function pick(p: Record<string, string>, ...keys: string[]): string {
  for (const k of keys) {
    const v = p[k];
    if (v != null && String(v).trim() !== "") return String(v).trim();
  }
  return "";
}

function parseAmount(raw: string): number | null {
  if (!raw) return null;
  let s = raw.replace(/[^\d.,-]/g, "");
  if (s.includes(",") && s.includes(".")) {
    // Whichever separator comes last is the decimal one.
    s = s.lastIndexOf(",") > s.lastIndexOf(".")
      ? s.replace(/\./g, "").replace(",", ".")
      : s.replace(/,/g, "");
  } else if (/,\d{1,2}$/.test(s)) {
    s = s.replace(",", ".");
  } else {
    s = s.replace(/,/g, "");
  }
  const n = Math.abs(parseFloat(s));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function parseDate(raw: string): string | null {
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const p: Record<string, string> = Object.fromEntries(url.searchParams);

  if (req.method === "POST") {
    try {
      const ct = req.headers.get("content-type") || "";
      if (ct.includes("json")) Object.assign(p, await req.json());
      else Object.assign(p, Object.fromEntries(new URLSearchParams(await req.text())));
    } catch { /* ignore a bad body; validation below will reject */ }
  }

  const secret = Deno.env.get("CAPTURE_SECRET");
  if (!secret || pick(p, "s", "secret") !== secret) return reply(401, "ERROR: invalid key");

  const amount = parseAmount(pick(p, "valor", "amount"));
  const merchant = pick(p, "loja", "merchant").slice(0, 120) || null;
  const digits = pick(p, "cartao", "card").replace(/\D/g, "");
  const card_last4 = digits ? digits.slice(-4) : null;
  const occurred_on = parseDate(pick(p, "data", "date"));
  const source = pick(p, "fonte", "source").toLowerCase().slice(0, 20) || null;
  const raw_text = pick(p, "texto", "text").slice(0, 2000) || null;

  if (amount == null && !raw_text) return reply(400, "ERROR: send at least valor or texto");

  // The same link opened twice within 15 minutes is stored only once.
  const since = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  let dup = db.from("inbox").select("id").gte("created_at", since).limit(1);
  dup = amount == null ? dup.is("amount", null) : dup.eq("amount", amount);
  dup = merchant == null ? dup.is("merchant", null) : dup.eq("merchant", merchant);
  dup = card_last4 == null ? dup.is("card_last4", null) : dup.eq("card_last4", card_last4);
  dup = raw_text == null ? dup.is("raw_text", null) : dup.eq("raw_text", raw_text);
  const { data: existing } = await dup;
  if (existing && existing.length) return reply(200, "OK: already received");

  const { error } = await db.from("inbox").insert({
    amount, merchant, card_last4, occurred_on, source, raw_text,
  });
  if (error) return reply(500, "ERROR: " + error.message);

  const label = [amount != null ? `$${amount.toFixed(2)}` : null, merchant].filter(Boolean).join(" ");
  return reply(200, `OK: received ${label}`.trim());
});
