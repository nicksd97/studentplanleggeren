import { NextRequest, NextResponse } from "next/server";
import {
  CAMPAIGN_COOKIE,
  mergeCampaignTags,
  parseCampaignCookie,
  parseCampaignTags,
} from "@/lib/attribution";
import { checkoutOrigin, startProductionCheckout } from "@/lib/checkout-server";
import { requestContext } from "@/lib/funnel";
import { firstTouchCampaign } from "@/lib/funnel-server";
import { DISCOUNT_COOKIE, normalizeDiscountCode, parseDiscountCookie } from "@/lib/discount";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const campaign = mergeCampaignTags(
      parseCampaignTags(body.campaign ?? body),
      parseCampaignCookie(request.cookies.get(CAMPAIGN_COOKIE)?.value),
    );
    // Funnel: visitor hash for today (no cookie) and that visitor's first-touch UTM, if any.
    const funnel = requestContext(request.headers, new Date());
    const firstTouch = await firstTouchCampaign(funnel, null, { referrerHost: null, landingPath: null });
    const attributed = campaign ?? firstTouch.campaign;
    const bodyCode =
      typeof body.discountCode === "string" ? body.discountCode : undefined;
    const discountCode =
      bodyCode !== undefined
        ? normalizeDiscountCode(bodyCode) ?? bodyCode
        : parseDiscountCookie(request.cookies.get(DISCOUNT_COOKIE)?.value) ?? undefined;
    const result = await startProductionCheckout({
      email: body.email,
      firstName: body.firstName,
      lastName: body.lastName,
      items: body.items,
      amountNok: body.amountNok,
      paymentProvider: body.paymentProvider,
      currency: body.currency,
      locale: body.locale,
      campaign: attributed,
      discountCode,
      returnOrigin: checkoutOrigin(request.headers),
    }, funnel);

    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.error,
          ...(result.code ? { code: result.code } : {}),
          ...(result.details ? { details: result.details } : {}),
        },
        { status: result.status },
      );
    }

    return NextResponse.json({ redirectUrl: result.redirectUrl });
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown";
    console.error("Order API error:", message);
    return NextResponse.json({ error: "Serverfeil" }, { status: 500 });
  }
}
