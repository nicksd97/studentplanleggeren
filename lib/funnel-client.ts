"use client";

import { FIVE_PACK_PRICE, KOMPLETT_PRICE, SINGLE_PRICE, THEME_PACK_PRICE } from "./products";
import type { TrackEventName, TrackProps } from "./track-events";

/**
 * Browser side of the first-party funnel (POST /api/track). Sends no identifier: no cookie or browser storage
 * of any kind. UTM tags are read from the current URL only; the server
 * keeps the first touch per (daily-rotating) visitor hash.
 */

type FunnelClientEvent = "page_view" | "product_view" | "buy_click" | "free_sample_download";

const TIER_PRICE: Record<string, number> = {
  enkelt: SINGLE_PRICE,
  "5-pakke": FIVE_PACK_PRICE,
  tema: THEME_PACK_PRICE,
  komplett: KOMPLETT_PRICE,
};

let lastPageView = "";

export function sendFunnel(
  event: FunnelClientEvent,
  data: { source?: "page" | "card" | "button"; product?: string; tier?: number | null } = {},
): void {
  try {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const body: Record<string, unknown> = {
      e: event,
      p: url.pathname,
      r: document.referrer || undefined,
      us: url.searchParams.get("utm_source") || undefined,
      um: url.searchParams.get("utm_medium") || undefined,
      uc: url.searchParams.get("utm_campaign") || undefined,
      wd: navigator.webdriver ? 1 : undefined,
    };
    if (data.source) body.s = data.source;
    if (data.product) body.pr = data.product;
    if (data.tier) body.t = data.tier;
    const json = JSON.stringify(body);
    const blob = new Blob([json], { type: "text/plain;charset=UTF-8" });
    if (navigator.sendBeacon?.("/api/track", blob)) return;
    void fetch("/api/track", { method: "POST", body: json, keepalive: true, headers: { "Content-Type": "text/plain" } }).catch(
      () => undefined,
    );
  } catch {
    // Tracking must never break the page.
  }
}

/** One page_view per path per page load (guards against React effect double-runs). */
export function sendFunnelPageView(path: string): void {
  if (path === lastPageView) return;
  lastPageView = path;
  sendFunnel("page_view");
}

function tierOf(props: TrackProps): number | null {
  const tier = props.tier;
  return typeof tier === "string" ? TIER_PRICE[tier] ?? null : null;
}

function productOf(props: TrackProps): string | undefined {
  return typeof props.product === "string" ? props.product : undefined;
}

/** Maps the existing analytics events onto the funnel; everything else is ignored. */
export function forwardToFunnel(name: TrackEventName, props: TrackProps): void {
  switch (name) {
    case "catalog_view":
      sendFunnel("product_view", { source: "page" });
      return;
    case "product_view":
      sendFunnel("product_view", { source: "card", product: productOf(props), tier: tierOf(props) });
      return;
    case "add_to_cart":
      sendFunnel("buy_click", { source: "card", product: productOf(props), tier: tierOf(props) });
      return;
    case "checkout_start":
      // The direct «Kjøp med Vipps» button for Komplett is a buy click; the /kasse pay button is
      // recorded server-side as checkout_started.
      if (props.source !== "kasse") {
        sendFunnel("buy_click", { source: "button", product: "komplett", tier: tierOf(props) ?? KOMPLETT_PRICE });
      }
      return;
    case "lead_signup":
      sendFunnel("free_sample_download", { source: "page" });
      return;
    default:
      return;
  }
}
