-- =============================================================================
-- Migration 0087 — one read for the Opportunities queue
--
-- The Worker rebuilt the queue with ~60 Data API calls per refresh (4-7 s). The
-- Data API also cuts every result at 1,000 rows, so:
--   - only the newest 1,000 active leads loaded (about 3.5 days, not 7);
--   - only 1,000 of ~5,900 blocked sellers loaded, so blocked dealers showed.
--
-- This returns one JSON value, which that cut does not apply to. It only reads.
-- Business rules (views, badges, near miss) stay in TypeScript. This picks the
-- candidate cars and returns the raw rows.
--
-- p_flagged = false: active leads from the last p_lead_days, every assigned or
--   claimed car, manual submissions, and the p_recent_limit newest sightings.
-- p_flagged = true: flagged leads only, so they never take room from active ones.
--
-- Rollback:
--   DROP FUNCTION tav.opportunity_queue_rows(integer, integer, boolean, text, text);
--   DROP INDEX CONCURRENTLY tav.idx_maxbuy_rec_listing_created;
-- =============================================================================

CREATE OR REPLACE FUNCTION tav.opportunity_queue_rows(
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
        AND (p_source IS NULL OR n.source = p_source)
        AND (p_region IS NULL OR n.region = p_region)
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
      n.city, n.state, n.tav_scraper_seen_at
    FROM candidate_ids c
    JOIN tav.normalized_listings n ON n.id = c.id
    WHERE (p_source IS NULL OR n.source = p_source)
      AND (p_region IS NULL OR n.region = p_region)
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

REVOKE ALL ON FUNCTION tav.opportunity_queue_rows(integer, integer, boolean, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tav.opportunity_queue_rows(integer, integer, boolean, text, text)
  TO service_role;

-- Latest Max buy per car becomes one index lookup. Run this statement on its own:
-- CONCURRENTLY keeps the table writable and cannot run inside a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_maxbuy_rec_listing_created
  ON tav.maxbuy_recommendations (normalized_listing_id, created_at DESC)
  WHERE normalized_listing_id IS NOT NULL;
