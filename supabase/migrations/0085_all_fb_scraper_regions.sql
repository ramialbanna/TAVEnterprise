-- =============================================================================
-- Migration 0085 — Every region the own Facebook scraper sends.
--
-- Already applied to production on 2026-11-30 under the name
-- `0084_all_fb_scraper_regions` (supabase_migrations version 20261130135739).
-- The number 0084 was already taken in git by 0084_tav_scraper_seen_at.sql, so
-- the file is 0085 here; the SQL below is exactly what ran. Safe to re-run:
-- each constraint is dropped and re-added, and the buy-box update skips rules
-- that already include the new regions.
--
-- The TAV-owned Facebook scraper (POST /ingest, signer fb_scraper) searches 44
-- markets and sends each car to the nearest region key. 24 of those keys were
-- not in REGION_KEYS, so /ingest answered 400 invalid_payload for them
-- (about 1,800 cars a day held on the scraper side, 2026-11-28 to 11-30).
-- Adds those 24 keys to the region CHECKs and the two broad buy-box rules,
-- same as 0082 and 0083. See ADR 0005.
-- =============================================================================

ALTER TABLE tav.source_runs
  DROP CONSTRAINT IF EXISTS source_runs_region_check;
ALTER TABLE tav.source_runs
  ADD CONSTRAINT source_runs_region_check
    CHECK (region IN ('dallas_tx','houston_tx','austin_tx','san_antonio_tx','lubbock_tx','oklahoma_city_ok','phoenix_az','kansas_city_mo','minneapolis_mn','lincoln_ne','denver_co','salt_lake_city_ut','chicago_il','louisville_ky','nashville_tn','birmingham_al','jackson_ms','atlanta_ga','miami_fl','indianapolis_in','des_moines_ia','los_angeles_ca','philadelphia_pa','new_york_ny','columbus_oh','detroit_mi','seattle_wa','boston_ma','charlotte_nc','richmond_va','little_rock_ar','columbia_sc','new_orleans_la','milwaukee_wi','portland_or','boise_id','las_vegas_nv','wichita_ks','cheyenne_wy','billings_mt','fargo_nd','albuquerque_nm','sioux_falls_sd','charleston_wv','baltimore_md'));

ALTER TABLE tav.normalized_listings
  DROP CONSTRAINT IF EXISTS normalized_listings_region_check;
ALTER TABLE tav.normalized_listings
  ADD CONSTRAINT normalized_listings_region_check
    CHECK (region IN ('dallas_tx','houston_tx','austin_tx','san_antonio_tx','lubbock_tx','oklahoma_city_ok','phoenix_az','kansas_city_mo','minneapolis_mn','lincoln_ne','denver_co','salt_lake_city_ut','chicago_il','louisville_ky','nashville_tn','birmingham_al','jackson_ms','atlanta_ga','miami_fl','indianapolis_in','des_moines_ia','los_angeles_ca','philadelphia_pa','new_york_ny','columbus_oh','detroit_mi','seattle_wa','boston_ma','charlotte_nc','richmond_va','little_rock_ar','columbia_sc','new_orleans_la','milwaukee_wi','portland_or','boise_id','las_vegas_nv','wichita_ks','cheyenne_wy','billings_mt','fargo_nd','albuquerque_nm','sioux_falls_sd','charleston_wv','baltimore_md'));

ALTER TABLE tav.vehicle_candidates
  DROP CONSTRAINT IF EXISTS vehicle_candidates_region_check;
ALTER TABLE tav.vehicle_candidates
  ADD CONSTRAINT vehicle_candidates_region_check
    CHECK (region IN ('dallas_tx','houston_tx','austin_tx','san_antonio_tx','lubbock_tx','oklahoma_city_ok','phoenix_az','kansas_city_mo','minneapolis_mn','lincoln_ne','denver_co','salt_lake_city_ut','chicago_il','louisville_ky','nashville_tn','birmingham_al','jackson_ms','atlanta_ga','miami_fl','indianapolis_in','des_moines_ia','los_angeles_ca','philadelphia_pa','new_york_ny','columbus_oh','detroit_mi','seattle_wa','boston_ma','charlotte_nc','richmond_va','little_rock_ar','columbia_sc','new_orleans_la','milwaukee_wi','portland_or','boise_id','las_vegas_nv','wichita_ks','cheyenne_wy','billings_mt','fargo_nd','albuquerque_nm','sioux_falls_sd','charleston_wv','baltimore_md'));

ALTER TABLE tav.leads
  DROP CONSTRAINT IF EXISTS leads_region_check;
ALTER TABLE tav.leads
  ADD CONSTRAINT leads_region_check
    CHECK (region IN ('dallas_tx','houston_tx','austin_tx','san_antonio_tx','lubbock_tx','oklahoma_city_ok','phoenix_az','kansas_city_mo','minneapolis_mn','lincoln_ne','denver_co','salt_lake_city_ut','chicago_il','louisville_ky','nashville_tn','birmingham_al','jackson_ms','atlanta_ga','miami_fl','indianapolis_in','des_moines_ia','los_angeles_ca','philadelphia_pa','new_york_ny','columbus_oh','detroit_mi','seattle_wa','boston_ma','charlotte_nc','richmond_va','little_rock_ar','columbia_sc','new_orleans_la','milwaukee_wi','portland_or','boise_id','las_vegas_nv','wichita_ks','cheyenne_wy','billings_mt','fargo_nd','albuquerque_nm','sioux_falls_sd','charleston_wv','baltimore_md'));

ALTER TABLE tav.market_velocities
  DROP CONSTRAINT IF EXISTS market_velocities_region_check;
ALTER TABLE tav.market_velocities
  ADD CONSTRAINT market_velocities_region_check
    CHECK (region IS NULL OR region IN ('dallas_tx','houston_tx','austin_tx','san_antonio_tx','lubbock_tx','oklahoma_city_ok','phoenix_az','kansas_city_mo','minneapolis_mn','lincoln_ne','denver_co','salt_lake_city_ut','chicago_il','louisville_ky','nashville_tn','birmingham_al','jackson_ms','atlanta_ga','miami_fl','indianapolis_in','des_moines_ia','los_angeles_ca','philadelphia_pa','new_york_ny','columbus_oh','detroit_mi','seattle_wa','boston_ma','charlotte_nc','richmond_va','little_rock_ar','columbia_sc','new_orleans_la','milwaukee_wi','portland_or','boise_id','las_vegas_nv','wichita_ks','cheyenne_wy','billings_mt','fargo_nd','albuquerque_nm','sioux_falls_sd','charleston_wv','baltimore_md'));

UPDATE tav.buy_box_rules
SET regions = regions || ARRAY['los_angeles_ca','philadelphia_pa','new_york_ny','columbus_oh','detroit_mi','seattle_wa','boston_ma','charlotte_nc','richmond_va','little_rock_ar','columbia_sc','new_orleans_la','milwaukee_wi','portland_or','boise_id','las_vegas_nv','wichita_ks','cheyenne_wy','billings_mt','fargo_nd','albuquerque_nm','sioux_falls_sd','charleston_wv','baltimore_md']
WHERE rule_id IN ('bbr-all-2018-2023-100k', 'bbr-truck-2017-2023-120k')
  AND regions IS NOT NULL
  AND NOT ('los_angeles_ca' = ANY(regions));
