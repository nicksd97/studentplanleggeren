"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { sendFunnelPageView } from "@/lib/funnel-client";

/** First-party page view for the funnel (no cookies, no identifiers). */
export default function FunnelPageView() {
  const pathname = usePathname();
  useEffect(() => {
    if (pathname) sendFunnelPageView(pathname);
  }, [pathname]);
  return null;
}
