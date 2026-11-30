import { randomBytes } from "crypto";
import { recordPaidPurchase } from "./analytics";
import {
  confirmStripePayment,
  confirmVippsPayment,
  startCheckoutPayment,
  type CheckoutDependencies,
} from "./checkout";
import { createSupabaseDiscountStore } from "./discount";
import { sendOrderConfirmation } from "./email";
import { createSupabaseOrderStore } from "./order-store";
import { funnelStripeMetadata, type FunnelRequestContext } from "./funnel";
import { recordCheckoutStarted, recordFunnelPurchase } from "./funnel-server";
import { SITE_ORIGIN } from "./site";
import { createStripeGateway } from "./stripe";
import { generateDownloadToken } from "./tokens";
import { createVippsGateway } from "./vipps";

async function recordPurchaseEverywhere(order: Parameters<typeof recordPaidPurchase>[0]): Promise<void> {
  await Promise.allSettled([recordPaidPurchase(order), recordFunnelPurchase(order)]);
}

export function createProductionCheckoutDeps(funnel?: FunnelRequestContext | null): CheckoutDependencies {
  return {
    orders: createSupabaseOrderStore(),
    vipps: createVippsGateway(),
    stripe: createStripeGateway(),
    mailer: {
      sendOrderConfirmation,
    },
    discounts: createSupabaseDiscountStore(),
    analytics: {
      recordPurchase: recordPurchaseEverywhere,
    },
    funnel: {
      checkoutStarted: (input) => recordCheckoutStarted({ ...input, context: funnel ?? null }),
      stripeMetadata: (campaign, locale) => funnelStripeMetadata(funnel ?? null, campaign, locale),
    },
    now: () => new Date(),
    createReference: () => `ord${randomBytes(16).toString("hex")}`,
    createDownloadToken: generateDownloadToken,
  };
}

export function checkoutOrigin(headers: Headers): string {
  if (process.env.VERCEL_ENV === "production") {
    return SITE_ORIGIN;
  }

  const host = headers.get("x-forwarded-host") || headers.get("host");
  const proto = headers.get("x-forwarded-proto") || "https";
  if (host) {
    return `${proto}://${host}`;
  }

  return SITE_ORIGIN;
}

export async function startProductionCheckout(
  input: Parameters<typeof startCheckoutPayment>[0],
  funnel?: FunnelRequestContext | null,
) {
  return startCheckoutPayment(input, createProductionCheckoutDeps(funnel));
}

export async function confirmProductionVippsPayment(reference: string) {
  return confirmVippsPayment({ reference }, createProductionCheckoutDeps());
}

export async function confirmProductionStripePayment(sessionId: string) {
  return confirmStripePayment({ sessionId }, createProductionCheckoutDeps());
}
