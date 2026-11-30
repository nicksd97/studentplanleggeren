-- First-party, privacy-friendly funnel tracking (no cookies, no personal data).
-- Additive and idempotent: creates new tables, views and a cleanup function only.
-- Existing tables are not touched.
--
-- funnel_events        One row per event. The app writes with the service role key only.
--                      visitor_hash = sha256(daily salt + IP + user agent + host), rotated every
--                      day (Europe/Oslo). Raw IP and user agent are never stored.
-- funnel_visitor_utm   First-touch UTM + referrer per visitor hash per day, so later events in
--                      the same visit (and the checkout) get the campaign without cookies.
-- funnel_events_human  View: real visitors only (is_bot = false, is_test = false).
-- funnel_daily         View: daily funnel by locale, price tier and utm_source.
-- funnel_bots_daily    View: what the bot filter caught, by day, reason, country and path.

CREATE TABLE IF NOT EXISTS funnel_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at    timestamptz NOT NULL DEFAULT now(),
  event         text NOT NULL,
  source        text,
  visitor_hash  text,
  locale        text,
  path          text,
  product_slug  text,
  tier          smallint,
  currency      text,
  amount_minor  integer,
  order_id      text,
  provider      text,
  referrer_host text,
  utm_source    text,
  utm_medium    text,
  utm_campaign  text,
  country       text,
  is_bot        boolean NOT NULL DEFAULT false,
  bot_reason    text,
  is_test       boolean NOT NULL DEFAULT false,
  CONSTRAINT funnel_events_event_check CHECK (event IN (
    'page_view', 'product_view', 'buy_click', 'checkout_started', 'purchase_completed', 'free_sample_download'
  )),
  CONSTRAINT funnel_events_source_check CHECK (source IS NULL OR source IN ('page', 'card', 'server', 'button')),
  CONSTRAINT funnel_events_tier_check CHECK (tier IS NULL OR tier IN (39, 99, 149, 249)),
  CONSTRAINT funnel_events_locale_check CHECK (locale IS NULL OR locale IN ('nb', 'en', 'de', 'sv', 'da', 'es', 'fr')),
  CONSTRAINT funnel_events_currency_check CHECK (currency IS NULL OR currency IN ('NOK', 'SEK', 'DKK', 'EUR', 'GBP', 'USD')),
  CONSTRAINT funnel_events_len_check CHECK (
    coalesce(length(path), 0) <= 200 AND coalesce(length(product_slug), 0) <= 80
    AND coalesce(length(referrer_host), 0) <= 120 AND coalesce(length(utm_source), 0) <= 100
    AND coalesce(length(utm_medium), 0) <= 100 AND coalesce(length(utm_campaign), 0) <= 100
    AND coalesce(length(visitor_hash), 0) <= 64 AND coalesce(length(order_id), 0) <= 80
  )
);

CREATE INDEX IF NOT EXISTS idx_funnel_events_created_at ON funnel_events (created_at);
CREATE INDEX IF NOT EXISTS idx_funnel_events_event_created ON funnel_events (event, created_at);
CREATE INDEX IF NOT EXISTS idx_funnel_events_visitor ON funnel_events (visitor_hash, created_at);
-- One checkout_started and one purchase_completed per order (webhook retries, return page, status poll).
CREATE UNIQUE INDEX IF NOT EXISTS uq_funnel_events_order_event
  ON funnel_events (event, order_id)
  WHERE order_id IS NOT NULL AND event IN ('checkout_started', 'purchase_completed');

CREATE TABLE IF NOT EXISTS funnel_visitor_utm (
  day           date NOT NULL,
  visitor_hash  text NOT NULL,
  utm_source    text,
  utm_medium    text,
  utm_campaign  text,
  referrer_host text,
  landing_path  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (day, visitor_hash)
);

ALTER TABLE funnel_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE funnel_visitor_utm ENABLE ROW LEVEL SECURITY;
-- No policies: anon and authenticated get nothing. The service role bypasses RLS.
REVOKE ALL ON funnel_events FROM anon, authenticated;
REVOKE ALL ON funnel_visitor_utm FROM anon, authenticated;
REVOKE ALL ON SEQUENCE funnel_events_id_seq FROM anon, authenticated;
GRANT SELECT, INSERT ON funnel_events, funnel_visitor_utm TO service_role;

CREATE OR REPLACE VIEW funnel_events_human WITH (security_invoker = true) AS
SELECT * FROM funnel_events WHERE NOT is_bot AND NOT is_test;

-- Daily funnel (Oslo days). Counts are distinct visitors except purchases/checkouts (distinct orders).
-- Purchases and checkouts carry the visitor's tier/locale/utm from the server; views and clicks are
-- per product tier, so tier = NULL rows hold page views without a product.
CREATE OR REPLACE VIEW funnel_daily WITH (security_invoker = true) AS
WITH e AS (
  SELECT (created_at AT TIME ZONE 'Europe/Oslo')::date AS day,
         coalesce(locale, 'nb') AS locale,
         tier,
         coalesce(utm_source, '(direct/none)') AS utm_source,
         event, source, visitor_hash, order_id, currency, amount_minor
  FROM funnel_events_human
)
SELECT day, locale, tier, utm_source,
  count(DISTINCT visitor_hash) FILTER (WHERE event = 'page_view')                        AS visitors,
  count(DISTINCT visitor_hash) FILTER (WHERE event = 'product_view' AND source = 'page')  AS product_page_viewers,
  count(DISTINCT visitor_hash) FILTER (WHERE event = 'product_view' AND source = 'card')  AS product_card_viewers,
  count(DISTINCT visitor_hash) FILTER (WHERE event = 'product_view')                     AS product_viewers,
  count(DISTINCT visitor_hash) FILTER (WHERE event = 'buy_click')                        AS buy_clickers,
  count(DISTINCT order_id)     FILTER (WHERE event = 'checkout_started')                 AS checkouts,
  count(DISTINCT order_id)     FILTER (WHERE event = 'purchase_completed')               AS purchases,
  count(DISTINCT visitor_hash) FILTER (WHERE event = 'free_sample_download')             AS free_samples,
  coalesce(sum(amount_minor) FILTER (WHERE event = 'purchase_completed' AND currency = 'NOK'), 0) AS revenue_nok_minor,
  coalesce(sum(amount_minor) FILTER (WHERE event = 'purchase_completed' AND currency <> 'NOK'), 0) AS revenue_other_minor,
  string_agg(DISTINCT currency, ',') FILTER (WHERE event = 'purchase_completed')        AS purchase_currencies,
  round(100.0 * count(DISTINCT visitor_hash) FILTER (WHERE event = 'buy_click')
        / nullif(count(DISTINCT visitor_hash) FILTER (WHERE event = 'product_view'), 0), 1) AS view_to_click_pct,
  round(100.0 * count(DISTINCT order_id) FILTER (WHERE event = 'checkout_started')
        / nullif(count(DISTINCT visitor_hash) FILTER (WHERE event = 'buy_click'), 0), 1)    AS click_to_checkout_pct,
  round(100.0 * count(DISTINCT order_id) FILTER (WHERE event = 'purchase_completed')
        / nullif(count(DISTINCT order_id) FILTER (WHERE event = 'checkout_started'), 0), 1) AS checkout_to_purchase_pct,
  round(100.0 * count(DISTINCT order_id) FILTER (WHERE event = 'purchase_completed')
        / nullif(count(DISTINCT visitor_hash) FILTER (WHERE event = 'product_view'), 0), 1) AS view_to_purchase_pct
FROM e
GROUP BY day, locale, tier, utm_source;

CREATE OR REPLACE VIEW funnel_bots_daily WITH (security_invoker = true) AS
SELECT (created_at AT TIME ZONE 'Europe/Oslo')::date AS day,
       bot_reason, country,
       split_part(coalesce(path, ''), '/', 2) AS path_prefix,
       referrer_host IS NULL AS no_referrer,
       count(*) AS events,
       count(DISTINCT visitor_hash) AS visitors
FROM funnel_events
WHERE is_bot AND NOT is_test
GROUP BY 1, 2, 3, 4, 5;

REVOKE ALL ON funnel_events_human, funnel_daily, funnel_bots_daily FROM anon, authenticated;

-- Retention helper (not scheduled): UTM rows are only needed for the day; events are kept 13 months.
CREATE OR REPLACE FUNCTION funnel_cleanup() RETURNS void
LANGUAGE sql SECURITY INVOKER SET search_path = public AS $$
  DELETE FROM funnel_visitor_utm WHERE day < (now() AT TIME ZONE 'Europe/Oslo')::date - 2;
  DELETE FROM funnel_events WHERE created_at < now() - interval '13 months';
$$;
REVOKE ALL ON FUNCTION funnel_cleanup() FROM PUBLIC, anon, authenticated;
