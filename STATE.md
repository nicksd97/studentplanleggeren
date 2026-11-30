# Funnel tracking (first-party, no cookies) — branch `feat/funnel-tracking`, not merged

Date: 2026-11-30

## Status

- Free, first-party funnel in Supabase. No paid tools, no new cookies, no browser storage, no personal data. Vercel Web Analytics and GA4 keep working as before.
- Visitor stitching: the server computes `sha256(daily salt + IP + user agent + host)` (32 hex chars). The salt rotates every Oslo day and is derived from `FUNNEL_SALT_SECRET` (optional env; falls back to a hash of the service role key). Raw IP and user agent are never stored.
- Events (`funnel_events.event`):
  - `page_view` — every page load (`components/analytics/FunnelPageView.tsx` in both layouts). Gives the visitor count and the landing UTM.
  - `product_view` — `source='page'` on /produkter (catalog_view), `source='card'` when a product card is ≥60 % visible for 1.5 s (once per card per session, existing logic in `ProductCard`).
  - `buy_click` — Kjøp on a product card / bundle (add_to_cart), and the direct «Kjøp med Vipps» Komplett button.
  - `checkout_started` — server-side in `startCheckoutPayment` once the Stripe session / Vipps payment exists (order id, provider, tier, currency, amount). Stripe sessions also get `metadata` {locale, visitor_hash, utm_*}.
  - `purchase_completed` — server-side from the shared completion path (`finalizePaidOrder` → `analytics.recordPurchase`), so the Stripe webhook, Stripe return, Vipps webhook/return and status poll all count once. Unique index on (event, order_id) dedupes. The visitor hash is copied from the order's checkout_started row.
  - `free_sample_download` — successful /gratis or home signup (all languages).
- Tier = NOK list price of the highest tier in the cart: 39 single, 99 five-pack (5+ singles), 149 theme pack, 249 Komplett.
- UTM: the client sends the utm_* of the current URL; `/api/track` stores the first touch per (day, visitor hash) in `funnel_visitor_utm` and attaches it to later events and to `/api/orders` (only when the order has no UTM from the body or the existing `sp_campaign` cookie).
- `/api/track`: POST, ≤2 KB, whitelisted client events only (checkout/purchase are rejected), field whitelists/length caps, own-origin only (studentplanlegger.no, *.vercel.app, localhost), in-memory rate limit 40/min and 400/day per visitor hash per instance. Always 204.
- Bots: `is_bot` + `bot_reason` (no/short UA, crawler/headless/script UA regex, `navigator.webdriver`, non-browser UA). Rows are kept; `funnel_events_human` and `funnel_daily` exclude them; `funnel_bots_daily` shows what was caught. Crawlers that don't run JavaScript never send events at all.
- Test rows: `is_test` is set for `x-funnel-test: 1` requests and for orders from example.com / resend.dev / deploy-test@ addresses.
- Personvern (all 7 languages): one paragraph describing the statistics and the daily hash; date 30 November 2026.
- Migration `supabase/migrations/2026-11-30-funnel-events.sql` (additive: 2 tables, 3 views, `funnel_cleanup()`), **already applied to prod** on 2026-11-30 so previews work. RLS on, no policies, no anon/authenticated access.

## Reading the numbers (Supabase SQL / connector `execute_sql`)

```sql
-- Last 14 days, all languages/tiers/sources summed
select day,
       sum(visitors) visitors, sum(product_viewers) product_viewers, sum(buy_clickers) buy_clickers,
       sum(checkouts) checkouts, sum(purchases) purchases, sum(free_samples) free_samples,
       round(100.0 * sum(purchases) / nullif(sum(checkouts), 0), 1) checkout_to_purchase_pct
from funnel_daily
where day >= current_date - 14
group by day order by day desc;
```

Breakdowns: add `locale`, `tier` or `utm_source` to the select and group by. Note that summing distinct-visitor counts across groups can double-count a visitor who appears in several groups.

## Nick, after merge

1. Optional: set `FUNNEL_SALT_SECRET` (any long random string) in Vercel for Production and Preview. Without it the salt is derived from the service role key, which also works.
2. Optional: schedule `select funnel_cleanup();` (e.g. pg_cron weekly) to drop UTM rows older than 2 days and events older than 13 months.

---

# Emails in the subscriber's language — rolled out 2026-11-19

Date: 2026-11-19

## Status

- All subscriber emails are built from one source: `lib/emails/` (copy per language in `lib/emails/copy/<lang>.ts`, builders `lead-magnet.ts` and `welcome.ts`). `lib/lead-magnet-email.ts` re-exports for the old import path. The Bokmål lead-magnet email is byte-identical to before. The Bokmål welcome templates rendered from code match the live Resend HTML exactly.
- `/api/newsletter` sends the free sample in the form's `locale` (validated, Bokmål fallback). Prices use the `sp_currency` cookie, then `x-vercel-ip-country`, then the language default. All links go to `/<lang>/…` pages, and the UTM tags are unchanged.
- Welcome event (`lib/leads.ts`): Bokmål keeps `studentplanlegger.gratis_signup`. Another language uses `studentplanlegger.gratis_signup.<lang>` only if it is listed in env `RESEND_WELCOME_LOCALES` (e.g. `en,de,sv,da,es,fr`). Otherwise it falls back to the Bokmål event, which is today's behaviour. The payload is always `{ locale, currency, bundlePrice }`.
- `leads` gets `locale` and `currency`. Until the migration runs, the write is retried without them (Postgres 42703 / PostgREST PGRST204), so signups are still stored.
- `npm run setup-resend-welcome-i18n` is a dry-run by default and makes no API calls. With `-- --apply` it creates and publishes 3 templates per language (alias `studentplanlegger-gratis-e-post-<n>-dag-<d>-<lang>`) and the custom event. It also creates one **disabled** automation per language, copying the delays, from address and reply-to of the Bokmål automation. Email 3 uses `{{{BUNDLE_PRICE}}}` <- `event.bundlePrice`. Anything that already exists is skipped. The Bokmål automation is not touched.
- `npm run render-emails -- --screenshots` writes HTML and PNG previews of every email in every language to `/workspace/sp-email-previews` (not in git). No emails were sent.

## Nick, after merge (in this order)

1. Run `supabase/migrations/2026-11-19-lead-locale.sql` in the Supabase SQL Editor.
2. With the full-access `RESEND_API_KEY`, run `npm run setup-resend-welcome-i18n` (dry-run). Check the output, then run `npm run setup-resend-welcome-i18n -- --apply`.
3. In Resend, review the 6 new automations «Studentplanlegger gratis – velkomstserie – EN/DE/…» and their templates (send yourself a test), then enable them.
4. In Vercel, set `RESEND_WELCOME_LOCALES=en,de,sv,da,es,fr` (only the languages you enabled).
5. Redeploy.
6. Done: the «(the emails are in Norwegian)» note was removed from `newsletter.consentBefore` in all translated languages.

# Brand favicon — replace stock Next.js icon

Date: 2026-10-28
Branch: `cursor/favicon-3e8d`
Plan: `plans/2026-10-28-favicon.md`

## Status

- Live `/favicon.ico` was still the default Next.js 25931-byte icon. `app/favicon.ico` is now a 16×16 + 32×32 Studentplanlegger ICO.
- `public/favicon.png` already was the brand logo; left unchanged. Added 32×32 `app/icon.png` and 180×180 apple icons. Layout `icons` metadata lists the `.ico`, the PNG, and the apple touch icon.
- No product or feature changes.

## Nick, after merge

Hard-refresh or open `/favicon.ico` on the production host. It must not be 25931 bytes or the Next.js “N” mark.

---

# Seven languages, local currency for card checkout — branch `feat/geo-language` (PR #24), not merged

Date: 2026-11-18

## Status

- Languages: Bokmål (unprefixed, text unchanged) plus `/en`, `/de`, `/sv`, `/da`, `/es`, `/fr` from one route tree `app/(intl)/[lang]` (static, `dynamicParams = false`). UI copy is in `lib/i18n/messages/<lang>.ts` (passed to client components via `I18nProvider`, one language per page), page content in `lib/i18n/content/<lang>.ts`, legal pages in `components/legal/<lang>.tsx` (the Norwegian pages stay legally binding).
- `proxy.ts`: `NEXT_LOCALE` cookie wins, bots are never redirected, then country (`lib/i18n/detect.ts`), then Accept-Language. It also sets the functional `sp_currency` cookie (1 year) from `x-vercel-ip-country`.
- Prices: fixed table in `lib/currency.ts` (NOK, SEK, DKK, EUR, GBP, USD). Card checkout (Stripe) charges the visitor's currency, and the server computes every amount itself. Vipps is NOK-only: it is hidden for other currencies and the server rejects it.
- PDFs: `PDF_LANGUAGES_AVAILABLE` in `lib/i18n/config.ts`. Downloads try `planners/<lang>/<slug>.pdf` and `leads/<lang>/gratis-ukentlig-plan-smakebit.pdf`, and fall back to the Bokmål file.
- Personvern in every language has a section on the language and currency cookies.

## Nick, after merge

1. Run `supabase/migrations/2026-11-18-order-currency-locale.sql` in the Supabase SQL Editor. Until then, orders are stored as before, and currency, amount and language for non-NOK or non-Bokmål orders go in `items[0].order_meta` (the migration moves them into the new columns).
2. Upload the translated PDFs to the `products` bucket under `planners/<lang>/` and `leads/<lang>/`. Missing files fall back to Bokmål. If a language has no PDFs yet, remove it from `PDF_LANGUAGES_AVAILABLE` so the copy says the planners are in Norwegian.
3. The binding Norwegian `/vilkar` still says that all prices are in NOK. Update it to cover the other currencies (the translations already describe local-currency card payment).

---

# Lead-lagring og velkomstserie — PR open, not merged

Date: 2026-10-12
Branch: `cursor/lead-lagring-340d`
Plan: `plans/2026-10-12-lead-lagring.md`

## Status

- `/api/newsletter` still sends the smakebit from `hei@studentplanlegger.no` and upserts the Resend segment `lead-gratis-ukeplan`. After that, **new** contacts get `resend.events.send({ event: "studentplanlegger.gratis_signup", email })` so the Resend automation «Studentplanlegger gratis – velkomstserie» can start. Event failure is swallowed.
- New Supabase tables `leads` and `lead_campaigns` (RLS on, service role only). Signup upserts the email with source `gratis-ukeplan`, first-touch UTM from `sp_campaign` / POST `campaign`, consent, and campaigns `gratis-sample` plus `velkomstserie` when the event was accepted.
- Manual backfill: `npm run backfill-leads` (dry-run) or `npm run backfill-leads -- --apply`. Imports the Resend segment into `leads` with the sample campaign only. Does **not** fire the welcome event.
- Personvern (Bokmål, 12. oktober 2026) describes lead storage in Resend + Supabase, the welcome series, and the first-party `sp_campaign` cookie.

## Nick, after merge

1. Run `supabase/migrations/2026-10-12-leads.sql` in the Supabase SQL Editor **before** or with the deploy. Until the tables exist, signup still sends the sample mail; lead rows just fail silently.
2. Deploy. No new env vars. `RESEND_API_KEY` must stay full-access (Contacts + Events), and `RESEND_LEAD_SEGMENT_ID` must stay the UUID of `lead-gratis-ukeplan`.
3. Confirm the Resend automation «Studentplanlegger gratis – velkomstserie» is enabled and triggered by `studentplanlegger.gratis_signup`.
4. Import existing segment contacts once, after the migration: `npm run backfill-leads -- --apply` with the same server env. Dry-run first. Existing contacts are **not** enrolled in the welcome series.
5. Submit `/gratis` once with a new inbox you control and check Resend: sample mail, segment, automation run, and a `leads` row with both campaigns.

---

# Klikksporing (Vercel Web Analytics) — PR open, not merged

Date: 2026-10-07
Branch: `cursor/klikksporing-6edf`
Event list and where each fires: `plans/2026-10-07-klikksporing.md`

## Status

- `@vercel/analytics` is installed. `<Analytics />` is mounted in `app/layout.tsx` (via `components/analytics/VercelAnalytics.tsx`) with `beforeSend` that strips every query parameter except `utm_*` and `kategori`, so `/takk?token=` never reaches Vercel.
- Events: `cta_click`, `catalog_view`, `product_view`, `product_click`, `add_to_cart`, `checkout_start`, `purchase`, `download_click`, `lead_signup`, `lead_signup_error`, `discount_applied`, `outbound_click`. They're sent through `trackEvent()` in `lib/track.ts`. No names, emails or form fields are sent.
- Front-page CTAs use `data-cta="..."` plus one delegated listener (`ClickTracker`), so server components stay server components.
- Personvern mentions anonymous, cookie-free statistics (updated 7 October 2026).
- UTM attribution (`lib/attribution.ts`) is unchanged.

## Nick, after merge

1. Vercel → project → Analytics → **Enable** Web Analytics, if it isn't already.
2. Custom events need **Pro**; Hobby only gets page views. Pro records 2 properties per event. With Web Analytics Plus, set `NEXT_PUBLIC_VA_EVENT_PROPS=8` and redeploy to also get path and UTM on every event.
3. Check whether `NEXT_PUBLIC_GA_MEASUREMENT_ID` is set in production. Google Analytics sets cookies, which conflicts with personvern.

---

# Selvhostede fonter (fix for failed deploy of #15) — merged (#16)

Date: 2026-10-06
Branch: `cursor/selvhostede-fonter-6edf`

- `app/layout.tsx` loaded Playfair Display and DM Sans with `next/font/google`, which downloads from Google Fonts during `next build`. If that download fails, the build fails. They are now self-hosted with `next/font/local` from `app/fonts/` (latin woff2 + OFL licences).
- Nick, after merge: check that the production deploy is READY. Then the #15 email image is live too.

---

# Ny /gratis-e-post — merged (#15), production deploy failed (see above)

Date: 2026-10-06
Branch: `cursor/gratis-epost-6edf`
Plan and research: `plans/2026-10-06-gratis-epost.md`

## Status

- The lead-magnet email is rebuilt in `lib/lead-magnet-email.ts`. It uses table layout with inline CSS, a VML button for Outlook, dark mode support, a plain-text part and a `List-Unsubscribe` header. `lib/email.ts` only wires it in; the route and download/token logic are unchanged.
- Subject: «Smakebiten av Ukentlig Plan er klar». Preheader: «Mandag–onsdag som fyllbar PDF. Last ned nå – lenken virker i 7 dager.»
- Image: `public/images/email/smakebit.png` (rebuild with `python3 scripts/build-email-images.py`). The email links to it as `https://www.studentplanlegger.no/images/email/smakebit.png`.
- Upsell: Ukentlig Plan 39 kr and Komplett 249 kr, as plain links with UTM tags. No urgency, reviews or before-prices.
- No emails were sent. Previews are browser renders; there are no real Litmus or Email on Acid screenshots.

## Nick, after merge

1. Deploy before the next `/gratis` signup, so the image URL is live.
2. Optional: send yourself a test via `/gratis` and check it in Gmail, Outlook and the iPhone Mail app.

---

# PDF-skrivefeil og produktbilder — merged (#14)

Date: 2026-10-06
Branch: `cursor/pdf-skrivefeil-6edf`
Plan: `plans/2026-10-06-pdf-skrivefeil.md`

## Status

- Typos fixed in 8 paid PDFs: `ukentlig-plan`, `30-dagers-utfordring`, `ukentlig-gjoremaal`, `vane-tracker`, `ukentlig-matplan`, `daglig-gjennomgang`, `daglig-helseplan`, `daglig-planlegger`. Details: `assets/planners-updated/README.md`. The fixed PDFs are **not** in git; rebuild with `python3 scripts/fix-planner-typos.py` (sources in `assets/source/`, output in `assets/source/fixed/`).
- Product thumbnails: 6 showed the wrong planner and were rebuilt; 5 more rebuilt to show fixed text. `python3 scripts/build-product-thumbnails.py --audit` checks all 25 against `lib/products.ts` (needs poppler `pdftoppm`).
- Free sample and site images rebuilt from the fixed `ukentlig-plan.pdf` / `daglig-planlegger.pdf`.
- Known, not fixed: the hero photo's banner says «ÅRLIG PLANLEGER» and «DAGELIG PLANLEGGER» (baked into the photo).

## Nick, after merge

1. Upload the 8 fixed PDFs to Supabase `products/planners/<slug>.pdf` (overwrite, same filenames).
2. Upload `assets/lead-magnet/gratis-ukentlig-plan-smakebit.pdf` to `products/leads/gratis-ukentlig-plan-smakebit.pdf` (overwrite).

---

# Ekte smakebit og datoer — merged (#13)

Date: 2026-10-06
Branch: `cursor/ekte-smakebit-og-datoer-6edf`
Plan: `plans/2026-10-06-ekte-smakebit-og-datoer.md`

## Status

- New free sample: `assets/lead-magnet/gratis-ukentlig-plan-smakebit.pdf`. It is page 1 of the real `ukentlig-plan.pdf` (mandag–onsdag, 177 fillable fields) plus a «Gratis smakebit» badge and bottom bar. Rebuild with `python3 scripts/build-lead-magnet.py assets/source/ukentlig-plan.pdf`.
- Planner PDFs: none of the 25 have visible outdated dates, so none were changed. Audit and non-date typos: `assets/planners-updated/README.md`.
- Site: the hero image and the front-page «Årlig, månedlig, ukentlig og daglig» card showed 2023/2024 year calendars. Both now show real undated planner pages (`scripts/build-site-images.py`). Three unused images that showed 2023 were deleted.

## Nick, after merge

Upload `assets/lead-magnet/gratis-ukentlig-plan-smakebit.pdf` to Supabase bucket `products` at `leads/gratis-ukentlig-plan-smakebit.pdf` (overwrite the old hand-built sample). Until then, `/gratis` emails still link the old sample.

## Rules for later work

The GitHub repo is public. Never commit paid planner PDFs. Keep source copies in `assets/source/` (git-ignored) and upload fixed PDFs straight to Supabase `products/planners/`.

---

# Linjeforening rabattkoder — merged (#12)

SQL Nick must run in the Supabase SQL Editor before the discount codes work: `supabase/migrations/2026-10-06-discount-codes.sql` (creates `discount_codes`, adds order columns, seeds the 15 linjeforening codes at 20 %, expiring 2026-12-31 23:59 Europe/Oslo). If the table is missing, a submitted code is treated as invalid; checkout without a code uses catalog prices.

Komplett copy matches delivery: 25 planner PDFs only (no papirmaler).
