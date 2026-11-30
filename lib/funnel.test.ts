import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  cartTierPrice,
  checkoutStartedRow,
  clientIp,
  createRateLimiter,
  detectBot,
  funnelStripeMetadata,
  isAllowedOrigin,
  isTestEmail,
  ipForHash,
  osloDay,
  parseClientPayload,
  purchaseCompletedRow,
  referrerHost,
  requestContext,
  saltSecret,
  visitorHash,
} from "./funnel";

const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

describe("funnel bot detection", () => {
  it("passes normal browsers", () => {
    assert.deepEqual(detectBot({ userAgent: CHROME }), { isBot: false, reason: null });
    assert.equal(
      detectBot({
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      }).isBot,
      false,
    );
  });

  it("flags crawlers, headless browsers, scripts and missing user agents", () => {
    for (const ua of [
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
      "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)",
      "Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)",
      "curl/8.5.0",
      "python-requests/2.32.3",
      "Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)",
    ]) {
      assert.equal(detectBot({ userAgent: ua }).isBot, true, ua);
    }
    assert.deepEqual(detectBot({ userAgent: "" }), { isBot: true, reason: "no_ua" });
    assert.deepEqual(detectBot({ userAgent: null }), { isBot: true, reason: "no_ua" });
    assert.deepEqual(detectBot({ userAgent: CHROME, webdriver: true }), { isBot: true, reason: "webdriver" });
  });
});

describe("funnel visitor hash", () => {
  const base = { ip: "203.0.113.7", userAgent: CHROME, host: "www.studentplanlegger.no", secret: "s3cret" };

  it("is stable within a day and changes across days", () => {
    const a = visitorHash({ ...base, day: "2026-11-30" });
    const b = visitorHash({ ...base, day: "2026-11-30" });
    const c = visitorHash({ ...base, day: "2026-12-01" });
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.match(a ?? "", /^[0-9a-f]{32}$/);
  });

  it("never contains the IP or user agent and depends on the secret", () => {
    const hash = visitorHash({ ...base, day: "2026-11-30" }) ?? "";
    assert.equal(hash.includes("203.0.113.7"), false);
    assert.notEqual(hash, visitorHash({ ...base, secret: "other", day: "2026-11-30" }));
    assert.equal(visitorHash({ ip: "", userAgent: "", host: "x", day: "2026-11-30", secret: "s" }), null);
  });

  it("hashes IPv6 by /64 so privacy-extension addresses stay one visitor", () => {
    assert.equal(ipForHash("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), "2001:db8:1:2::/64");
    assert.equal(ipForHash("2001:db8::1"), "2001:db8:0:0::/64");
    assert.equal(ipForHash("203.0.113.7"), "203.0.113.7");
    const a = visitorHash({ ...base, ip: "2001:db8:1:2::5", day: "2026-11-30" });
    const b = visitorHash({ ...base, ip: "2001:db8:1:2:9:9:9:9", day: "2026-11-30" });
    assert.equal(a, b);
  });

  it("uses the Oslo calendar day", () => {
    assert.equal(osloDay(new Date("2026-11-30T23:30:00Z")), "2026-12-01");
    assert.equal(osloDay(new Date("2026-11-30T10:00:00Z")), "2026-11-30");
  });

  it("reads the salt secret from env, deriving it when unset", () => {
    assert.equal(saltSecret({ FUNNEL_SALT_SECRET: "abc" }), "abc");
    const derived = saltSecret({ SUPABASE_SERVICE_ROLE_KEY: "service-key" });
    assert.notEqual(derived, "service-key");
    assert.match(derived, /^[0-9a-f]{64}$/);
  });

  it("builds a request context without keeping the raw IP", () => {
    const headers = new Headers({
      "x-forwarded-for": "198.51.100.9, 10.0.0.1",
      "user-agent": CHROME,
      host: "www.studentplanlegger.no",
      "x-vercel-ip-country": "us",
    });
    assert.equal(clientIp(headers), "198.51.100.9");
    const ctx = requestContext(headers, new Date("2026-11-30T10:00:00Z"), "s");
    assert.equal(ctx.country, "US");
    assert.equal(ctx.bot.isBot, false);
    assert.equal(JSON.stringify(ctx).includes("198.51.100.9"), false);
  });
});

describe("funnel /api/track payload", () => {
  it("accepts the whitelisted client events", () => {
    const result = parseClientPayload(
      JSON.stringify({ e: "product_view", s: "card", p: "/en/produkter?utm_source=x", pr: "ukentlig-plan", t: 39, us: "tiktok" }),
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.payload.path, "/en/produkter");
    assert.equal(result.payload.locale, "en");
    assert.equal(result.payload.tier, 39);
    assert.deepEqual(result.payload.campaign, { utm_source: "tiktok" });
  });

  it("rejects server-only, unknown, malformed and oversized events", () => {
    assert.equal(parseClientPayload(JSON.stringify({ e: "purchase_completed" })).ok, false);
    assert.equal(parseClientPayload(JSON.stringify({ e: "checkout_started" })).ok, false);
    assert.equal(parseClientPayload(JSON.stringify({ e: "drop_table" })).ok, false);
    assert.equal(parseClientPayload(JSON.stringify({ e: "product_view" })).ok, false);
    assert.equal(parseClientPayload("not json").ok, false);
    assert.equal(parseClientPayload("[]").ok, false);
    assert.equal(parseClientPayload(JSON.stringify({ e: "page_view", x: "a".repeat(3000) })).ok, false);
  });

  it("drops bad values and anything that looks like an email", () => {
    const result = parseClientPayload(
      JSON.stringify({ e: "buy_click", pr: "../etc", t: 50, c: "XYZ", us: "ola@example.com", l: "xx", p: "/de/x" }),
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.payload.product_slug, null);
    assert.equal(result.payload.tier, null);
    assert.equal(result.payload.currency, null);
    assert.equal(result.payload.campaign, null);
    assert.equal(result.payload.locale, "de");
  });

  it("only accepts posts from our own pages", () => {
    assert.equal(isAllowedOrigin("https://www.studentplanlegger.no", "www.studentplanlegger.no"), true);
    assert.equal(isAllowedOrigin("https://studentplanleggeren-git-x.vercel.app", "x"), true);
    assert.equal(isAllowedOrigin("https://evil.example", "www.studentplanlegger.no"), false);
    assert.equal(isAllowedOrigin(null, "www.studentplanlegger.no"), false);
  });

  it("keeps only the referrer host and drops same-site referrers", () => {
    assert.equal(referrerHost("https://www.google.com/search?q=x", "www.studentplanlegger.no"), "google.com");
    assert.equal(referrerHost("https://www.studentplanlegger.no/gratis", "www.studentplanlegger.no"), null);
    assert.equal(referrerHost("nonsense", "x"), null);
  });

  it("rate-limits one visitor", () => {
    const allow = createRateLimiter(3, 5);
    const now = new Date("2026-11-30T10:00:00Z");
    assert.deepEqual([1, 2, 3, 4].map(() => allow("v", now)), [true, true, true, false]);
    assert.equal(allow("other", now), true);
  });
});

describe("funnel tiers and server rows", () => {
  it("maps carts to the 39/99/149/249 price tiers", () => {
    const single = (id: string) => ({ id, type: "product", price: 39 });
    assert.equal(cartTierPrice([single("a")]), 39);
    assert.equal(cartTierPrice(["a", "b", "c", "d", "e"].map(single)), 99);
    assert.equal(cartTierPrice([{ id: "ukentlig-pakke", type: "bundle", price: 149 }]), 149);
    assert.equal(cartTierPrice([{ id: "komplett", type: "bundle", price: 249 }, single("a")]), 249);
    assert.equal(cartTierPrice([]), null);
  });

  it("builds purchase_completed from a completed order (Stripe webhook path)", () => {
    const row = purchaseCompletedRow(
      {
        id: "8f0c1d2e-0000-4000-8000-000000000001",
        items: [{ id: "komplett", type: "bundle", price: 249 }],
        currency: "EUR",
        amount_nok: 249,
        amount_minor: 2199,
        locale: "de",
        payment_provider: "stripe",
        email: "kunde@gmail.com",
        utm_source: "tiktok",
        utm_campaign: "jul",
      },
      "abc123",
    );
    assert.deepEqual(row, {
      event: "purchase_completed",
      source: "server",
      visitor_hash: "abc123",
      locale: "de",
      tier: 249,
      currency: "EUR",
      amount_minor: 2199,
      order_id: "8f0c1d2e-0000-4000-8000-000000000001",
      provider: "stripe",
      utm_source: "tiktok",
      utm_medium: null,
      utm_campaign: "jul",
      is_test: false,
    });
    // Dedupe key: (event, order_id) has a unique index in the migration.
    const sql = readFileSync(new URL("../supabase/migrations/2026-11-30-funnel-events.sql", import.meta.url), "utf8");
    assert.match(sql, /UNIQUE INDEX IF NOT EXISTS uq_funnel_events_order_event\s+ON funnel_events \(event, order_id\)/);
  });

  it("falls back to NOK øre for old orders and marks test addresses", () => {
    const row = purchaseCompletedRow(
      { id: "o1", items: [{ id: "a", type: "product", price: 39 }], amount_nok: 39, email: "deploy-test@example.com" },
      null,
    );
    assert.equal(row.currency, "NOK");
    assert.equal(row.amount_minor, 3900);
    assert.equal(row.is_test, true);
    assert.equal(isTestEmail("ola@gmail.com"), false);
  });

  it("builds checkout_started with the visitor context and Stripe metadata without personal data", () => {
    const ctx = { visitorHash: "v1", country: "NO", bot: { isBot: false, reason: null }, day: "2026-11-30" };
    const row = checkoutStartedRow({
      orderId: "o2",
      provider: "vipps",
      items: [{ id: "komplett", type: "bundle", price: 249 }],
      currency: "NOK",
      amountMinor: 24900,
      locale: "nb",
      campaign: { utm_source: "instagram" },
      email: "kari@gmail.com",
      context: ctx,
    });
    assert.equal(row.visitor_hash, "v1");
    assert.equal(row.tier, 249);
    assert.equal(row.utm_source, "instagram");
    assert.equal(JSON.stringify(row).includes("kari@gmail.com"), false);
    assert.deepEqual(funnelStripeMetadata(ctx, { utm_source: "instagram" }, "nb"), {
      locale: "nb",
      visitor_hash: "v1",
      utm_source: "instagram",
    });
  });
});

describe("funnel wiring", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

  it("sends no cookies or storage identifiers from the client", () => {
    const client = read("./funnel-client.ts");
    assert.equal(/document\.cookie|localStorage\.|sessionStorage\./.test(client), false);
    assert.match(read("./track.ts"), /forwardToFunnel\(name, props\)/);
  });

  it("records purchases from the shared completion path and checkouts from /api/orders", () => {
    assert.match(read("./checkout-server.ts"), /recordFunnelPurchase/);
    assert.match(read("../app/api/orders/route.ts"), /requestContext\(request\.headers/);
  });
});
