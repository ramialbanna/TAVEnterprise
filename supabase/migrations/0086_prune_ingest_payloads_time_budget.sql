-- prune_ingest_payloads() failed every night from 2026-11-15: the Data API
-- cancels a statement after 8 seconds, the whole call is one transaction, so a
-- timeout rolled back every delete. raw_listings grew to 18 GB.
--
-- The function now stops itself after ~4 seconds, keeps what it deleted, and
-- says whether more is left (has_more). The Worker calls it again until done.
-- Oldest rows go first so the received_at index does the work.

CREATE OR REPLACE FUNCTION tav.prune_ingest_payloads(
  retention_days integer DEFAULT 14,
  max_raw_deletes integer DEFAULT 3000
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  cutoff timestamptz := now() - make_interval(days => GREATEST(retention_days, 1));
  deadline timestamptz := clock_timestamp() + interval '4 seconds';
  drift_deleted bigint := 0;
  raw_deleted bigint := 0;
  batch int;
  remaining int := GREATEST(max_raw_deletes, 1);
  has_more boolean := false;
BEGIN
  DELETE FROM tav.schema_drift_events WHERE created_at < cutoff;
  GET DIAGNOSTICS drift_deleted = ROW_COUNT;

  WHILE remaining > 0 AND clock_timestamp() < deadline LOOP
    DELETE FROM tav.raw_listings
    WHERE id IN (
      SELECT id FROM tav.raw_listings
      WHERE received_at < cutoff
      ORDER BY received_at
      LIMIT LEAST(remaining, 500)
    );
    GET DIAGNOSTICS batch = ROW_COUNT;
    EXIT WHEN batch = 0;
    raw_deleted := raw_deleted + batch;
    remaining := remaining - batch;
  END LOOP;

  has_more := EXISTS (
    SELECT 1 FROM tav.raw_listings WHERE received_at < cutoff
  );

  RETURN jsonb_build_object(
    'drift_deleted', drift_deleted,
    'raw_deleted', raw_deleted,
    'has_more', has_more
  );
END;
$$;

GRANT EXECUTE ON FUNCTION tav.prune_ingest_payloads(integer, integer) TO service_role;
