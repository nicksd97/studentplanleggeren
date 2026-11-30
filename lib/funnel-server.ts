import type { CampaignTags } from "./attribution";
import type { OrderRecord } from "./checkout";
import {
  checkoutStartedRow,
  purchaseCompletedRow,
  type FunnelRequestContext,
  type FunnelRow,
} from "./funnel";
import { supabaseAdmin } from "./supabase";

const INSERT_TIMEOUT_MS = 1500;

function withTimeout<T>(promise: PromiseLike<T>, ms = INSERT_TIMEOUT_MS): Promise<T | null> {
  return Promise.race([
    Promise.resolve(promise),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

/** Inserts one event. Never throws: tracking must not break a page, checkout or webhook. */
export async function insertFunnelEvent(row: FunnelRow): Promise<void> {
  try {
    const result = await withTimeout(supabaseAdmin.from("funnel_events").insert(row));
    const error = result && "error" in result ? result.error : null;
    // 23505: duplicate checkout_started/purchase_completed for the same order (retries) — expected.
    if (error && error.code !== "23505") {
      console.warn("funnel insert failed:", error.code ?? "unknown");
    }
  } catch {
    // Table missing or Supabase down: drop the event.
  }
}

/** First-touch UTM for this visitor today; stores it when `incoming` is the first one seen. */
export async function firstTouchCampaign(
  ctx: FunnelRequestContext,
  incoming: CampaignTags | null,
  extra: { referrerHost: string | null; landingPath: string | null },
): Promise<{ campaign: CampaignTags | null; referrerHost: string | null }> {
  if (!ctx.visitorHash) return { campaign: incoming, referrerHost: extra.referrerHost };
  try {
    if (incoming || extra.referrerHost) {
      await withTimeout(
        supabaseAdmin.from("funnel_visitor_utm").upsert(
          {
            day: ctx.day,
            visitor_hash: ctx.visitorHash,
            utm_source: incoming?.utm_source ?? null,
            utm_medium: incoming?.utm_medium ?? null,
            utm_campaign: incoming?.utm_campaign ?? null,
            referrer_host: extra.referrerHost,
            landing_path: extra.landingPath,
          },
          { onConflict: "day,visitor_hash", ignoreDuplicates: true },
        ),
      );
    }
    const result = await withTimeout(
      supabaseAdmin
        .from("funnel_visitor_utm")
        .select("utm_source, utm_medium, utm_campaign, referrer_host")
        .eq("day", ctx.day)
        .eq("visitor_hash", ctx.visitorHash)
        .maybeSingle(),
    );
    const stored = result?.data as
      | { utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; referrer_host: string | null }
      | null
      | undefined;
    if (!stored) return { campaign: incoming, referrerHost: extra.referrerHost };
    const campaign: CampaignTags = {};
    if (stored.utm_source) campaign.utm_source = stored.utm_source;
    if (stored.utm_medium) campaign.utm_medium = stored.utm_medium;
    if (stored.utm_campaign) campaign.utm_campaign = stored.utm_campaign;
    return {
      campaign: Object.keys(campaign).length > 0 ? campaign : incoming,
      referrerHost: stored.referrer_host ?? extra.referrerHost,
    };
  } catch {
    return { campaign: incoming, referrerHost: extra.referrerHost };
  }
}

export async function recordCheckoutStarted(input: Parameters<typeof checkoutStartedRow>[0]): Promise<void> {
  await insertFunnelEvent(checkoutStartedRow(input));
}

/**
 * purchase_completed for a freshly completed order. The visitor hash comes from the order's
 * checkout_started row (works for Stripe and Vipps; the webhook request is not the visitor).
 */
export async function recordFunnelPurchase(order: OrderRecord): Promise<void> {
  let visitor: string | null = null;
  try {
    const result = await withTimeout(
      supabaseAdmin
        .from("funnel_events")
        .select("visitor_hash")
        .eq("event", "checkout_started")
        .eq("order_id", order.id)
        .maybeSingle(),
    );
    visitor = (result?.data as { visitor_hash: string | null } | null | undefined)?.visitor_hash ?? null;
  } catch {
    visitor = null;
  }
  await insertFunnelEvent(purchaseCompletedRow(order, visitor));
}
