import { NextRequest } from "next/server";
import { currencyFromCookieHeader } from "@/lib/currency";
import {
  MAX_TRACK_BODY_BYTES,
  createRateLimiter,
  detectBot,
  isAllowedOrigin,
  parseClientPayload,
  referrerHost,
  requestContext,
} from "@/lib/funnel";
import { firstTouchCampaign, insertFunnelEvent } from "@/lib/funnel-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const allow = createRateLimiter();

function done(): Response {
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

/**
 * First-party funnel events from the browser (navigator.sendBeacon / fetch keepalive).
 * No cookies are set or read for identity; the visitor hash is computed here and rotates daily.
 * Always answers 204 so a bad request can't learn anything and the page never waits.
 */
export async function POST(request: NextRequest) {
  try {
    const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
    if (!isAllowedOrigin(request.headers.get("origin") || request.headers.get("referer"), host)) return done();

    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > MAX_TRACK_BODY_BYTES) return done();
    const raw = await request.text();
    const parsed = parseClientPayload(raw);
    if (!parsed.ok) return done();
    const payload = parsed.payload;

    const now = new Date();
    const ctx = requestContext(request.headers, now);
    if (!allow(ctx.visitorHash ?? "anon", now)) return done();

    const bot = payload.webdriver
      ? detectBot({ userAgent: request.headers.get("user-agent"), webdriver: true })
      : ctx.bot;
    const ref = referrerHost(payload.referrer, host);
    // Bots don't get a first-touch row, so they can't pollute a real visitor's attribution.
    const touch = bot.isBot
      ? { campaign: payload.campaign, referrerHost: ref }
      : await firstTouchCampaign(ctx, payload.campaign, { referrerHost: ref, landingPath: payload.path });

    await insertFunnelEvent({
      event: payload.event,
      source: payload.source,
      visitor_hash: ctx.visitorHash,
      locale: payload.locale,
      path: payload.path,
      product_slug: payload.product_slug,
      tier: payload.tier,
      currency: payload.currency ?? currencyFromCookieHeader(request.headers.get("cookie")),
      referrer_host: touch.referrerHost,
      utm_source: touch.campaign?.utm_source ?? null,
      utm_medium: touch.campaign?.utm_medium ?? null,
      utm_campaign: touch.campaign?.utm_campaign ?? null,
      country: ctx.country,
      is_bot: bot.isBot,
      bot_reason: bot.reason,
      is_test: request.headers.get("x-funnel-test") === "1",
    });
  } catch {
    // Never fail.
  }
  return done();
}
