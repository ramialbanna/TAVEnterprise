/** Score one priced listing and create its lead. Both ingest orders use it. */
import type { Env } from "../types/env";
import type { BuyBoxRule, NormalizedListingInput, ScoredLead } from "../types/domain";
import type { SupabaseClient } from "../persistence/supabase";
import type { MmrResult } from "../valuation/mmr";
import type { ExcellentLeadSummary } from "../alerts/alerts";
import { withRetry } from "../persistence/retry";
import { upsertLead } from "../persistence/leads";
import { getSegmentAvgMarginPct } from "../persistence/purchaseOutcomes";
import { getDemandScoreForRegion } from "../persistence/marketDemandIndex";
import { insertBuyBoxScoreAttribution } from "../persistence/buyBoxScoreAttributions";
import { computeStaleScore } from "../stale/scorer";
import { computeDealScore } from "../scoring/deal";
import { matchBuyBox } from "../scoring/buyBox";
import {
  computeFreshnessScore,
  computeSourceConfidenceScore,
  computeRegionScore,
  computeFinalScore,
} from "../scoring/lead";
import { computeHybridBuyBoxScore } from "../scoring/hybrid";
import { computeSegmentProfitScore } from "../scoring/segment";
import { computeRegionDemandScore } from "../scoring/demand";
import { log, logError, type LogContext } from "../logging/logger";

export type LeadResult = {
  created: boolean;
  /** Set when a new lead graded excellent, so the batch alert can name it. */
  excellentLead: ExcellentLeadSummary | null;
};

const NO_LEAD: LeadResult = { created: false, excellentLead: null };

export type ScoreAndCreateLeadInput = {
  db: SupabaseClient;
  env: Env;
  region: string;
  normalizedListingId: string;
  vehicleCandidateId?: string;
  listing: NormalizedListingInput;
  mmrResult: MmrResult | null;
  rules: BuyBoxRule[];
  /** `grade` skips a "pass" grade. `always` is for callers that already decided on price. */
  leadRule: "grade" | "always";
  ctx: LogContext;
};

export async function scoreAndCreateLead(input: ScoreAndCreateLeadInput): Promise<LeadResult> {
  const { db, env, region, normalizedListingId, vehicleCandidateId, listing, mmrResult, rules, ctx } =
    input;

  const staleResult = computeStaleScore(new Date(listing.scrapedAt));
  const freshnessScore = computeFreshnessScore(staleResult.score);
  const sourceConfidenceScore = computeSourceConfidenceScore(listing.source);
  const regionScore = computeRegionScore(listing.region);
  const dealScore = computeDealScore(listing.price, mmrResult?.mmrValue);

  const buyBoxMatch = matchBuyBox(listing, rules, mmrResult?.mmrValue);
  const buyBoxScore = buyBoxMatch?.score ?? 0;

  let effectiveBuyBoxScore = buyBoxScore;
  let segmentProfitScore = 50;
  let regionDemandScore = 50;

  if (env.HYBRID_BUYBOX_ENABLED === "true") {
    try {
      const marginPct = await getSegmentAvgMarginPct(db, {
        year: listing.year,
        make: listing.make,
        model: listing.model,
        mileageBucket:
          listing.mileage != null ? Math.floor(listing.mileage / 10_000) * 10_000 : undefined,
      });
      segmentProfitScore = computeSegmentProfitScore(marginPct);
    } catch (err) {
      logError("scoring", "ingest.segment_score_failed", err, ctx);
    }

    try {
      const demandScore = await getDemandScoreForRegion(db, listing.region ?? "", null);
      regionDemandScore = computeRegionDemandScore(demandScore);
    } catch (err) {
      logError("scoring", "ingest.demand_score_failed", err, ctx);
    }

    effectiveBuyBoxScore = computeHybridBuyBoxScore(
      buyBoxScore,
      segmentProfitScore,
      regionDemandScore,
    );
  }

  const { finalScore, grade } = computeFinalScore({
    dealScore,
    buyBoxScore: effectiveBuyBoxScore,
    freshnessScore,
    regionScore,
    sourceConfidenceScore,
  });

  const scoreComponents: Record<string, unknown> = {
    rule_score: buyBoxScore,
    segment_score: segmentProfitScore,
    demand_score: regionDemandScore,
    hybrid_score: effectiveBuyBoxScore,
    deal_score: dealScore,
    freshness_score: freshnessScore,
    region_score: regionScore,
    source_confidence_score: sourceConfidenceScore,
  };

  const scored: ScoredLead = {
    dealScore,
    buyBoxScore: effectiveBuyBoxScore,
    freshnessScore,
    regionScore,
    sourceConfidenceScore,
    finalScore,
    grade,
    reasonCodes: [],
    matchedRuleId: buyBoxMatch?.ruleId,
    matchedRuleVersion: buyBoxMatch?.ruleVersion,
    valuationConfidence: mmrResult?.confidence ?? "none",
  };

  if (input.leadRule === "grade" && grade === "pass") return NO_LEAD;

  try {
    const lead = await withRetry(() =>
      upsertLead(db, {
        normalizedListingId,
        ...(vehicleCandidateId && { vehicleCandidateId }),
        listing,
        scored,
        mmrValue: mmrResult?.mmrValue,
        matchedRuleDbId: buyBoxMatch?.ruleDbId,
        scoreComponents,
      }),
    );
    if (!lead.created) return NO_LEAD;

    log(
      "lead.created",
      {
        lead_id: lead.id,
        grade,
        final_score: finalScore,
        matched_rule: buyBoxMatch?.ruleId,
        kpi: true,
      },
      ctx,
    );

    try {
      await insertBuyBoxScoreAttribution(db, {
        leadId: lead.id,
        ruleId: buyBoxMatch?.ruleId ?? null,
        ruleVersion: buyBoxMatch?.ruleVersion ?? null,
        ruleScore: buyBoxScore,
        segmentScore: env.HYBRID_BUYBOX_ENABLED === "true" ? segmentProfitScore : null,
        demandScore: env.HYBRID_BUYBOX_ENABLED === "true" ? regionDemandScore : null,
        hybridScore: effectiveBuyBoxScore,
        components: scoreComponents,
      });
    } catch (err) {
      logError("scoring", "ingest.attribution_failed", err, ctx);
    }

    const excellentLead: ExcellentLeadSummary | null =
      grade === "excellent"
        ? {
            leadId: lead.id,
            finalScore,
            year: listing.year,
            make: listing.make,
            model: listing.model,
            region: listing.region ?? region,
            listingUrl: listing.url,
            listingPrice: listing.price,
          }
        : null;
    return { created: true, excellentLead };
  } catch (err) {
    logError("lead", "ingest.lead_upsert_failed", err, ctx);
    return NO_LEAD;
  }
}
