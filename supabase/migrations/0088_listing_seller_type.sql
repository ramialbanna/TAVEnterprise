-- =============================================================================
-- Migration 0088 — who is selling each car, and a queue per side
--
-- 1. Optional seller columns on normalized_listings. They describe who posted
--    that ad. Empty means the car arrived before MMR-first ingest (ADR 0006).
-- 2. A second version of tav.opportunity_queue_rows that takes p_side
--    ('individual' or 'dealer') and gives each side its own p_recent_limit
--    newest cars, so dealer cars cannot push individual cars out of Unprocessed.
--
-- Safe to apply before the Worker that uses it. The 0087 version of the function
-- is not touched: p_side has no default, so a call without it still reaches the
-- old one. Remove the old one after one release.
--
-- No existing row is changed. The checks are NOT VALID so adding them does not
-- scan the table; every row is empty in these columns, and new writes are checked.
--
-- Run the last statement on its own. CONCURRENTLY cannot run in a transaction.
--
-- Rollback (the columns can stay):
--   DROP FUNCTION tav.opportunity_queue_rows(text, integer, integer, boolean, text, text);
--   DROP INDEX CONCURRENTLY tav.normalized_listings_recent_dealer_idx;
-- =============================================================================

-- Give up rather than queue behind ingest and hold up every reader.
SET lock_timeout = '5s';

ALTER TABLE tav.normalized_listings
  ADD COLUMN IF NOT EXISTS seller_type text,
  ADD COLUMN IF NOT EXISTS seller_type_source text,
  ADD COLUMN IF NOT EXISTS seller_type_confidence numeric,
  ADD COLUMN IF NOT EXISTS dealership_name text,
  ADD COLUMN IF NOT EXISTS seller_type_at timestamptz;

ALTER TABLE tav.normalized_listings
  ADD CONSTRAINT normalized_listings_seller_type_check
    CHECK (seller_type IN ('dealer', 'private_party', 'curbstoner_suspected', 'unknown')) NOT VALID,
  ADD CONSTRAINT normalized_listings_seller_type_confidence_check
    CHECK (seller_type_confidence BETWEEN 0 AND 1) NOT VALID;

RESET lock_timeout;

COMMENT ON COLUMN tav.normalized_listings.seller_type IS
  'Who posted the ad. Empty: arrived before MMR-first ingest. Only ''dealer'' goes to Dealerships.';
COMMENT ON COLUMN tav.normalized_listings.seller_type_source IS
  'Which check decided. ''buyer'' means a person did, and no automatic check may change it.';

CREATE OR REPLACE FUNCTION tav.opportunity_queue_rows(
  p_side text,
  p_lead_days integer DEFAULT 7,
  p_recent_limit integer DEFAULT 500,
  p_flagged boolean DEFAULT false,
  p_source text DEFAULT NULL,
  p_region text DEFAULT NULL
)
RETURNS json
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH suppressed AS (
    -- Keep in step with SUPPRESSED_QUEUE_STATUSES in opportunityWorkflow.ts.
    SELECT ARRAY['bad_lead','passed','purchased','duplicate','stale','sold','archived'] AS statuses
  ),
  active_ids AS (
    SELECT l.normalized_listing_id AS id
    FROM tav.leads l
    LEFT JOIN tav.opportunity_workflow w ON w.normalized_listing_id = l.normalized_listing_id
    CROSS JOIN suppressed s
    WHERE NOT p_flagged
      AND l.created_at > now() - make_interval(days => p_lead_days)
      AND (COALESCE(w.status, l.status) IS NULL OR COALESCE(w.status, l.status) <> ALL (s.statuses))
    UNION
    SELECT l.normalized_listing_id
    FROM tav.leads l
    WHERE NOT p_flagged AND l.assigned_to IS NOT NULL
    UNION
    SELECT w.normalized_listing_id
    FROM tav.opportunity_workflow w
    WHERE NOT p_flagged
      AND (w.assigned_to_user_id IS NOT NULL OR w.claimed_by_user_id IS NOT NULL)
    UNION
    (
      SELECT n.id
      FROM tav.normalized_listings n
      WHERE NOT p_flagged
        AND p_side IS DISTINCT FROM 'dealer'
        AND n.seller_type IS DISTINCT FROM 'dealer'
        AND (p_source IS NULL OR n.source = p_source)
        AND (p_region IS NULL OR n.region = p_region)
      ORDER BY n.last_seen_at DESC
      LIMIT p_recent_limit
    )
    UNION
    (
      -- Dealer cars at or over MMR never show, so only cars with no MMR take one
      -- of the places. Uses normalized_listings_recent_dealer_idx.
      SELECT n.id
      FROM tav.normalized_listings n
      WHERE NOT p_flagged
        AND p_side = 'dealer'
        AND n.seller_type = 'dealer'
        AND n.last_seen_at > now() - make_interval(days => p_lead_days)
        AND (p_source IS NULL OR n.source = p_source)
        AND (p_region IS NULL OR n.region = p_region)
        AND NOT EXISTS (
          SELECT 1 FROM tav.valuation_snapshots s
          WHERE s.normalized_listing_id = n.id AND s.mmr_value IS NOT NULL
        )
      ORDER BY n.last_seen_at DESC
      LIMIT p_recent_limit
    )
  ),
  flagged_ids AS (
    SELECT l.normalized_listing_id AS id
    FROM tav.leads l
    WHERE p_flagged AND l.status = 'bad_lead'
  ),
  candidate_ids AS (
    SELECT id FROM active_ids
    UNION
    SELECT id FROM flagged_ids
    UNION
    SELECT m.normalized_listing_id FROM tav.manual_opportunity_submissions m
  ),
  listings AS (
    -- Contact, title, lien and tag fields are left out: only the deal page shows them.
    SELECT
      n.id, n.source, n.source_run_id, n.region, n.title, n.year, n.make, n.model, n.trim,
      n.vin, n.price, n.mileage, n.listing_url, n.entry_method, n.first_seen_at, n.last_seen_at,
      n.posted_at, n.scrape_count, n.price_changed, n.mileage_changed, n.freshness_status,
      n.body_type, n.engine, n.transmission, n.exterior_color, n.seller_name, n.seller_url,
      n.city, n.state, n.tav_scraper_seen_at,
      n.seller_type, n.seller_type_source, n.dealership_name
    FROM candidate_ids c
    JOIN tav.normalized_listings n ON n.id = c.id
    WHERE (p_source IS NULL OR n.source = p_source)
      AND (p_region IS NULL OR n.region = p_region)
      -- Only drops cars that cannot be on this side. opportunitySide() in
      -- opportunities.ts makes the final call.
      AND CASE
        WHEN p_side = 'dealer' THEN
          n.seller_type = 'dealer'
          OR (
            n.seller_type IS NOT NULL
            AND n.source = 'facebook'
            AND EXISTS (
              SELECT 1 FROM tav.blocked_sellers b
              WHERE b.source = 'facebook'
                AND b.seller_key = 'url:' || lower(
                  regexp_replace(regexp_replace(btrim(n.seller_url), '[?#].*$', ''), '/+$', '')
                )
            )
          )
        ELSE
          n.seller_type IS DISTINCT FROM 'dealer'
          OR EXISTS (
            SELECT 1 FROM tav.manual_opportunity_submissions m
            WHERE m.normalized_listing_id = n.id
          )
      END
  ),
  joined AS (
    SELECT
      row_to_json(n) AS listing,
      (
        SELECT row_to_json(v)
        FROM (
          SELECT s.normalized_listing_id, s.mmr_value, s.mileage, s.missing_reason,
                 s.vehicle_candidate_id, s.lookup_trim, s.normalization_confidence, s.fetched_at
          FROM tav.valuation_snapshots s
          WHERE s.normalized_listing_id = n.id
          ORDER BY s.fetched_at DESC
          LIMIT 1
        ) v
      ) AS valuation,
      (
        SELECT row_to_json(x)
        FROM (
          SELECT l.id, l.normalized_listing_id, l.vehicle_candidate_id, l.status, l.grade,
                 l.final_score, l.reason_codes, l.mmr_value, l.assigned_to, l.assigned_at,
                 l.lock_expires_at, l.created_at
          FROM tav.leads l
          WHERE l.normalized_listing_id = n.id
        ) x
      ) AS lead,
      (
        SELECT row_to_json(x)
        FROM (
          SELECT w.normalized_listing_id, w.status, w.assigned_to_user_id, w.assigned_at,
                 w.assigned_by_user_id, w.claimed_by_user_id, w.claimed_at, w.claim_expires_at,
                 w.last_evaluated_by_user_id, w.last_evaluated_at,
                 ua.display_name AS assigned_to_name,
                 uc.display_name AS claimed_by_name,
                 ue.display_name AS last_evaluated_by_name
          FROM tav.opportunity_workflow w
          LEFT JOIN tav.users ua ON ua.id = w.assigned_to_user_id
          LEFT JOIN tav.users uc ON uc.id = w.claimed_by_user_id
          LEFT JOIN tav.users ue ON ue.id = w.last_evaluated_by_user_id
          WHERE w.normalized_listing_id = n.id
        ) x
      ) AS workflow,
      (
        SELECT row_to_json(x)
        FROM (
          SELECT m.submitted_by_user_id, m.assigned_to_user_id, m.created_at,
                 us.display_name AS submitted_by_name,
                 ua.display_name AS assigned_to_name
          FROM tav.manual_opportunity_submissions m
          LEFT JOIN tav.users us ON us.id = m.submitted_by_user_id
          LEFT JOIN tav.users ua ON ua.id = m.assigned_to_user_id
          WHERE m.normalized_listing_id = n.id
          ORDER BY m.created_at DESC
          LIMIT 1
        ) x
      ) AS manual,
      (
        SELECT row_to_json(x)
        FROM (
          SELECT r.id, r.verdict, r.recommended_max_buy, r.data_strength, r.created_at
          FROM tav.maxbuy_recommendations r
          WHERE r.normalized_listing_id = n.id
          ORDER BY r.created_at DESC
          LIMIT 1
        ) x
      ) AS maxbuy
    FROM listings n
  ),
  blocked AS (
    -- Same key as normalizeSellerUrl() in blockedSellers.ts, only for cars returned here.
    SELECT b.seller_key
    FROM (
      SELECT DISTINCT 'url:' || lower(
        regexp_replace(regexp_replace(btrim(n.seller_url), '[?#].*$', ''), '/+$', '')
      ) AS seller_key
      FROM listings n
      WHERE n.source = 'facebook' AND n.seller_url IS NOT NULL
    ) k
    JOIN tav.blocked_sellers b ON b.source = 'facebook' AND b.seller_key = k.seller_key
  )
  SELECT json_build_object(
    -- Empty fields are dropped to keep the response small.
    'rows', COALESCE((SELECT json_agg(json_strip_nulls(row_to_json(j))) FROM joined j), '[]'::json),
    'blocked_seller_keys', COALESCE((SELECT json_agg(DISTINCT seller_key) FROM blocked), '[]'::json)
  );
$$;

REVOKE ALL ON FUNCTION tav.opportunity_queue_rows(text, integer, integer, boolean, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tav.opportunity_queue_rows(text, integer, integer, boolean, text, text)
  TO service_role;

CREATE INDEX CONCURRENTLY IF NOT EXISTS normalized_listings_recent_dealer_idx
  ON tav.normalized_listings (last_seen_at DESC)
  WHERE seller_type = 'dealer';
