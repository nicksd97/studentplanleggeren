/**
 * First-party funnel tracking: pure helpers (no I/O), shared by /api/track and the checkout.
 * No cookies and no personal data: a visit is stitched with a hash of a secret daily salt,
 * IP, user agent and host. Only the hash is stored, and it changes every day.
 */
import { createHash } from "node:crypto";
import type { CampaignTags } from "./attribution";
import { isCurrency, type Currency } from "./currency";
import { isLocale, type Locale } from "./i18n/config";
import { FIVE_PACK_PRICE, KOMPLETT_PRICE, SINGLE_PRICE, THEME_PACK_PRICE } from "./products";
import { cartTier, type PriceTier } from "./track-events";

export const FUNNEL_EVENTS = [
  "page_view",
  "product_view",
  "buy_click",
  "checkout_started",
  "purchase_completed",
  "free_sample_download",
] as const;
export type FunnelEvent = (typeof FUNNEL_EVENTS)[number];

/** Events the public /api/track endpoint accepts. Checkout and purchase are server-only. */
export const CLIENT_FUNNEL_EVENTS = ["page_view", "product_view", "buy_click", "free_sample_download"] as const;
export type ClientFunnelEvent = (typeof CLIENT_FUNNEL_EVENTS)[number];

export const FUNNEL_SOURCES = ["page", "card", "server", "button"] as const;
export type FunnelSource = (typeof FUNNEL_SOURCES)[number];

export const FUNNEL_TIERS = [SINGLE_PRICE, FIVE_PACK_PRICE, THEME_PACK_PRICE, KOMPLETT_PRICE] as const;
export type FunnelTier = (typeof FUNNEL_TIERS)[number];

export const MAX_TRACK_BODY_BYTES = 2048;

export type FunnelRow = {
  event: FunnelEvent;
  source?: FunnelSource | null;
  visitor_hash?: string | null;
  locale?: Locale | null;
  path?: string | null;
  product_slug?: string | null;
  tier?: FunnelTier | null;
  currency?: Currency | null;
  amount_minor?: number | null;
  order_id?: string | null;
  provider?: string | null;
  referrer_host?: string | null;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  country?: string | null;
  is_bot?: boolean;
  bot_reason?: string | null;
  is_test?: boolean;
};

const TIER_PRICE: Record<PriceTier, FunnelTier> = {
  enkelt: SINGLE_PRICE as FunnelTier,
  "5-pakke": FIVE_PACK_PRICE as FunnelTier,
  tema: THEME_PACK_PRICE as FunnelTier,
  komplett: KOMPLETT_PRICE as FunnelTier,
};

/** The NOK list price of the tier: 39 single, 99 five-pack, 149 theme pack, 249 komplett. */
export function tierPrice(tier: PriceTier | null | undefined): FunnelTier | null {
  return tier ? TIER_PRICE[tier] : null;
}

/** Highest tier in a cart/order as its NOK price point (five singles count as a 99 five-pack). */
export function cartTierPrice(items: { id: string; type?: string; price?: number }[]): FunnelTier | null {
  return tierPrice(cartTier(items));
}

export function isFunnelTier(value: unknown): value is FunnelTier {
  return typeof value === "number" && (FUNNEL_TIERS as readonly number[]).includes(value);
}

// ── Bots ─────────────────────────────────────────────────────────────────────────────────────

const BOT_UA =
  /bot\b|bot\/|crawl|spider|slurp|scrap|headless|puppeteer|playwright|phantomjs|selenium|webdriver|lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|curl\/|wget\/|python-|python\/|aiohttp|httpx|go-http-client|axios\/|node-fetch|undici|got \(|java\/|okhttp|libwww|apache-httpclient|scrapy|ahrefs|semrush|mj12|dotbot|bingpreview|facebookexternalhit|meta-externalagent|gptbot|chatgpt-user|oai-searchbot|claudebot|claude-web|anthropic|perplexity|ccbot|bytespider|petalbot|yandex|baiduspider|seznam|applebot|amazonbot|duckduckbot|google-inspectiontool|googleother|vercel-screenshot|vercelbot|preview|feedfetcher|embedly|quora link|whatsapp|telegrambot|slackbot|discordbot|linkedinbot|twitterbot|skypeuripreview/i;

export type BotVerdict = { isBot: boolean; reason: string | null };

/**
 * Marks crawler, headless and scripted traffic. Rows are kept (is_bot = true) so the filter can
 * be audited in funnel_bots_daily, but every reporting view excludes them.
 */
export function detectBot(input: { userAgent: string | null | undefined; webdriver?: boolean }): BotVerdict {
  const ua = (input.userAgent ?? "").trim();
  if (!ua) return { isBot: true, reason: "no_ua" };
  if (ua.length < 20) return { isBot: true, reason: "short_ua" };
  if (BOT_UA.test(ua)) return { isBot: true, reason: "ua_pattern" };
  if (input.webdriver) return { isBot: true, reason: "webdriver" };
  if (!/mozilla\/|opera\//i.test(ua)) return { isBot: true, reason: "non_browser_ua" };
  return { isBot: false, reason: null };
}

// ── Visitor hash ─────────────────────────────────────────────────────────────────────────────

/** Calendar day in Oslo, YYYY-MM-DD. */
export function osloDay(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Oslo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Secret for the daily salt: FUNNEL_SALT_SECRET, else derived from the service role key (never
 * stored or sent anywhere), else a constant (local dev only; hashes are then guessable).
 */
export function saltSecret(env: Record<string, string | undefined> = process.env): string {
  const explicit = env.FUNNEL_SALT_SECRET?.trim();
  if (explicit) return explicit;
  const derived = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (derived) return sha256(`funnel-salt:${derived}`);
  return "studentplanlegger-funnel-dev-salt";
}

export function dailySalt(secret: string, day: string): string {
  return sha256(`${secret}:${day}`);
}

/**
 * IPv6 addresses are cut to their /64 network: devices rotate the last 64 bits (privacy
 * extensions) within a visit, and the network part is enough to tell visitors apart.
 */
export function ipForHash(ip: string): string {
  const value = ip.trim().toLowerCase();
  if (!value.includes(":")) return value;
  const [head, tail] = value.split("::");
  const left = head ? head.split(":") : [];
  const right = tail !== undefined && tail ? tail.split(":") : [];
  const missing = tail !== undefined ? Math.max(0, 8 - left.length - right.length) : 0;
  const groups = [...left, ...Array(missing).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** 32 hex chars of sha256(daily salt + IP (IPv6: /64) + UA + host). Null when there is nothing to hash. */
export function visitorHash(input: {
  ip: string | null | undefined;
  userAgent: string | null | undefined;
  host: string | null | undefined;
  day: string;
  secret: string;
}): string | null {
  const ip = ipForHash(input.ip ?? "");
  const ua = (input.userAgent ?? "").trim();
  if (!ip && !ua) return null;
  const host = (input.host ?? "").trim().toLowerCase().replace(/^www\./, "");
  return sha256(`${dailySalt(input.secret, input.day)}|${ip}|${ua}|${host}`).slice(0, 32);
}

/** First address in x-forwarded-for, else x-real-ip. */
export function clientIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return headers.get("x-real-ip")?.trim() || null;
}

export function countryFromHeaders(headers: Headers): string | null {
  const value = headers.get("x-vercel-ip-country")?.trim().toUpperCase() ?? "";
  return /^[A-Z]{2}$/.test(value) ? value : null;
}

// ── Payload validation ───────────────────────────────────────────────────────────────────────

const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const HOST = /^[a-z0-9.-]{1,120}$/;

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  if (!trimmed || trimmed.includes("@")) return null;
  return trimmed;
}

/** Path only (no query or hash), max 200 chars. */
export function cleanPath(value: unknown): string | null {
  const text = cleanText(value, 400);
  if (!text || !text.startsWith("/")) return null;
  const path = text.split(/[?#]/)[0]?.slice(0, 200) ?? "";
  return path || null;
}

/** Host of a referrer URL, null for same-site or invalid. */
export function referrerHost(referrer: unknown, siteHost: string | null): string | null {
  if (typeof referrer !== "string" || !referrer) return null;
  try {
    const host = new URL(referrer).hostname.toLowerCase().replace(/^www\./, "");
    if (!HOST.test(host)) return null;
    const site = (siteHost ?? "").toLowerCase().replace(/^www\./, "").split(":")[0];
    if (site && host === site) return null;
    return host;
  } catch {
    return null;
  }
}

export function localeFromPath(path: string | null): Locale {
  const first = (path ?? "").split("/")[1] ?? "";
  return isLocale(first) && first !== "nb" ? first : "nb";
}

export type ClientPayload = {
  event: ClientFunnelEvent;
  source: FunnelSource | null;
  path: string | null;
  locale: Locale;
  product_slug: string | null;
  tier: FunnelTier | null;
  currency: Currency | null;
  referrer: string | null;
  campaign: CampaignTags | null;
  webdriver: boolean;
};

export type ParseResult = { ok: true; payload: ClientPayload } | { ok: false; reason: string };

/** Validates a raw /api/track body (JSON string). Unknown or server-only events are rejected. */
export function parseClientPayload(raw: string): ParseResult {
  if (raw.length > MAX_TRACK_BODY_BYTES) return { ok: false, reason: "too_large" };
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "bad_json" };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, reason: "bad_body" };
  const b = body as Record<string, unknown>;
  const event = b.e ?? b.event;
  if (typeof event !== "string" || !(CLIENT_FUNNEL_EVENTS as readonly string[]).includes(event)) {
    return { ok: false, reason: "event" };
  }
  const rawSource = b.s ?? b.source;
  const source =
    typeof rawSource === "string" && (["page", "card", "button"] as string[]).includes(rawSource)
      ? (rawSource as FunnelSource)
      : null;
  if (event === "product_view" && source !== "page" && source !== "card") {
    return { ok: false, reason: "source" };
  }
  const path = cleanPath(b.p ?? b.path);
  const rawLocale = b.l ?? b.locale;
  const locale = isLocale(rawLocale) ? rawLocale : localeFromPath(path);
  const slugText = cleanText(b.pr ?? b.product, 80);
  const product_slug = slugText && SLUG.test(slugText) ? slugText : null;
  const rawTier = b.t ?? b.tier;
  const tier = isFunnelTier(rawTier) ? rawTier : null;
  const rawCurrency = b.c ?? b.currency;
  const currency = isCurrency(rawCurrency) ? rawCurrency : null;
  const referrer = cleanText(b.r ?? b.referrer, 300);
  const campaign: CampaignTags = {};
  for (const [short, key] of [["us", "utm_source"], ["um", "utm_medium"], ["uc", "utm_campaign"]] as const) {
    const value = cleanText(b[short] ?? b[key], 100);
    if (value) campaign[key] = value;
  }
  return {
    ok: true,
    payload: {
      event: event as ClientFunnelEvent,
      source: event === "page_view" ? "page" : source,
      path,
      locale,
      product_slug,
      tier,
      currency,
      referrer,
      campaign: Object.keys(campaign).length > 0 ? campaign : null,
      webdriver: b.wd === true || b.wd === 1,
    },
  };
}

/** Only our own pages may post events: the production host, Vercel previews and localhost. */
export function isAllowedOrigin(originOrReferer: string | null, requestHost: string | null): boolean {
  if (!originOrReferer) return false;
  let host: string;
  try {
    host = new URL(originOrReferer).hostname.toLowerCase();
  } catch {
    return false;
  }
  const own = (requestHost ?? "").toLowerCase().split(":")[0];
  return (
    host === own ||
    host === "studentplanlegger.no" ||
    host === "www.studentplanlegger.no" ||
    host.endsWith(".vercel.app") ||
    host === "localhost" ||
    host === "127.0.0.1"
  );
}

// ── Rate limit (per server instance) ─────────────────────────────────────────────────────────

export const RATE_LIMIT_PER_MINUTE = 40;
export const RATE_LIMIT_PER_DAY = 400;

export function createRateLimiter(perMinute = RATE_LIMIT_PER_MINUTE, perDay = RATE_LIMIT_PER_DAY) {
  const buckets = new Map<string, { minute: number; minuteCount: number; day: string; dayCount: number }>();
  return function allow(key: string, now: Date): boolean {
    const minute = Math.floor(now.getTime() / 60_000);
    const day = osloDay(now);
    if (buckets.size > 20_000) buckets.clear();
    const bucket = buckets.get(key) ?? { minute, minuteCount: 0, day, dayCount: 0 };
    if (bucket.minute !== minute) {
      bucket.minute = minute;
      bucket.minuteCount = 0;
    }
    if (bucket.day !== day) {
      bucket.day = day;
      bucket.dayCount = 0;
    }
    bucket.minuteCount += 1;
    bucket.dayCount += 1;
    buckets.set(key, bucket);
    return bucket.minuteCount <= perMinute && bucket.dayCount <= perDay;
  };
}

// ── Server-side rows ─────────────────────────────────────────────────────────────────────────

type OrderLike = {
  id: string;
  items: { id: string; type?: string; price?: number }[];
  currency?: Currency;
  amount_nok: number;
  amount_minor?: number;
  locale?: Locale;
  payment_provider?: string;
  email?: string;
} & CampaignTags;

/** Test orders: the deploy-test address and the reserved example/test domains. */
export function isTestEmail(email: string | null | undefined): boolean {
  const value = (email ?? "").toLowerCase();
  return /@(example\.(com|org|net)|resend\.dev|test\.invalid)$/.test(value) || value.startsWith("deploy-test@");
}

export function purchaseCompletedRow(order: OrderLike, visitor: string | null): FunnelRow {
  const currency = order.currency ?? "NOK";
  return {
    event: "purchase_completed",
    source: "server",
    visitor_hash: visitor,
    locale: order.locale ?? "nb",
    tier: cartTierPrice(order.items),
    currency,
    amount_minor: order.amount_minor ?? order.amount_nok * 100,
    order_id: order.id,
    provider: order.payment_provider ?? null,
    utm_source: order.utm_source ?? null,
    utm_medium: order.utm_medium ?? null,
    utm_campaign: order.utm_campaign ?? null,
    is_test: isTestEmail(order.email),
  };
}

export function checkoutStartedRow(input: {
  orderId: string;
  provider: string;
  items: { id: string; type?: string; price?: number }[];
  currency: Currency;
  amountMinor: number;
  locale: Locale;
  campaign: CampaignTags | null;
  email?: string;
  context: FunnelRequestContext | null;
}): FunnelRow {
  const ctx = input.context;
  return {
    event: "checkout_started",
    source: "server",
    visitor_hash: ctx?.visitorHash ?? null,
    locale: input.locale,
    tier: cartTierPrice(input.items),
    currency: input.currency,
    amount_minor: input.amountMinor,
    order_id: input.orderId,
    provider: input.provider,
    utm_source: input.campaign?.utm_source ?? null,
    utm_medium: input.campaign?.utm_medium ?? null,
    utm_campaign: input.campaign?.utm_campaign ?? null,
    country: ctx?.country ?? null,
    is_bot: ctx?.bot.isBot ?? false,
    bot_reason: ctx?.bot.reason ?? null,
    is_test: isTestEmail(input.email),
  };
}

/** What the server knows about the visitor of one request (no raw IP or UA leaves this). */
export type FunnelRequestContext = {
  visitorHash: string | null;
  country: string | null;
  bot: BotVerdict;
  day: string;
};

export function requestContext(headers: Headers, now: Date, secret = saltSecret()): FunnelRequestContext {
  const userAgent = headers.get("user-agent");
  const day = osloDay(now);
  return {
    visitorHash: visitorHash({
      ip: clientIp(headers),
      userAgent,
      host: headers.get("x-forwarded-host") || headers.get("host"),
      day,
      secret,
    }),
    country: countryFromHeaders(headers),
    bot: detectBot({ userAgent }),
    day,
  };
}

/** Stripe metadata values (max 500 chars each); empty keys are left out. */
export function funnelStripeMetadata(
  ctx: FunnelRequestContext | null,
  campaign: CampaignTags | null,
  locale: Locale,
): Record<string, string> {
  const out: Record<string, string> = { locale };
  if (ctx?.visitorHash) out.visitor_hash = ctx.visitorHash;
  for (const key of ["utm_source", "utm_medium", "utm_campaign"] as const) {
    const value = campaign?.[key];
    if (value) out[key] = value.slice(0, 100);
  }
  return out;
}
