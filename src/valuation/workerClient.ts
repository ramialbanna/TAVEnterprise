import { z } from "zod";
import type { Env } from "../types/env";
import type { MmrParams, MmrResult } from "./mmr";
import { MmrResponseEnvelopeSchema } from "../types/intelligence";
import type { ValuationConfidence, ValuationMethod, NormalizationConfidence } from "../types/domain";
import { getSupabaseClient } from "../persistence/supabase";
import { loadMmrReferenceData } from "./loadMmrReferenceData";
import { normalizeMmrParams } from "./normalizeMmrParams";
import { log, logError } from "../logging/logger";
import { isConfiguredSecret } from "../types/envValidation";
import { extractTitleTrim } from "./extractTitleTrim";
import { resolveListingToCatalogForIngest } from "./resolveListingToCatalog";
import type {
  CatalogMatchSuggestion,
  IngestListingCatalogResolution,
} from "./resolveListingToCatalog";
import {
  catalogModelFitsListing,
  chooseCatalogModel,
  type CatalogModelChoice,
  type CatalogModelEvidence,
} from "./chooseCatalogModel";
import { buildIngestCatalogOfflineDeps } from "./buildIngestCatalogOfflineDeps";
import {
  resolveListingWithLLM,
  buildLlmYmmsDeps,
  llmResolutionToAuditFields,
  isLlmAttemptFailure,
  type LlmYmmsResolution,
  type LlmYmmsResolutionInput,
} from "./resolveListingWithLLM";
import { insertLlmYmmsDecision } from "../persistence/llmYmmsDecisions";
import { maybeLearnIngestStyleAlias } from "./learnIngestStyleAlias";
import {
  deleteMmrStyleAlias,
  listListingStyleAliasLookupKeys,
} from "../persistence/mmrStyleAliases";
import { extractListingAxisTokens } from "./listingAxisEvidence";
import { loadProvenBookableForMake } from "../persistence/coxProvenBookable";
import {
  catalogStyleContainsListingTrim,
  findProvenBookableCombo,
  type ProvenBookableCombo,
} from "./provenBookable";
import type { SupabaseClient } from "../persistence/supabase";

/** Item 72 — only swap to a booked #2 when it is this close to #1. Wider gaps are different vehicles. */
export const LAST_RESORT_CLOSE_SCORE_DELTA = 10;

/**
 * Diagnostic reason an MMR lookup did not produce a value. Caller-visible
 * via the MmrLookupOutcome miss branch — never inferred from a null result.
 *
 *   not_configured       — neither INTEL_WORKER binding nor INTEL_WORKER_URL set
 *   insufficient_params  — no VIN and incomplete YMM (year/make/model missing)
 *   mileage_missing      — legacy reason (pre–item 54 invent gate); unused for
 *                          new lookups — miles are optional; omit odometer instead
 *   model_variant_missing — Cox catalog splits the model (e.g. AWD/FWD), but
 *                          listing evidence is insufficient to choose safely
 *   trim_missing         — Cox YMMT requires bodyname (trim) as path segment
 *   cox_no_data          — worker returned a negative envelope (ok=false or mmr_value=null)
 *   cox_bad_request      — intel rejected our request body (400 / validation_error):
 *                          actionable on OUR side (payload/shape)
 *   cox_auth             — intel auth gate (401/403 / auth_error): service identity
 *   cox_vendor_auth      — Cox/Manheim rejected intel's credentials (manheim_auth_error)
 *   cox_vendor_bad_response — Cox returned a non-404 unusable response
 *                          (manheim_response_error) — e.g. trim sent as bodyname
 *   cox_unavailable      — intel/vendor is down (5xx / manheim_unavailable /
 *                          unclassified non-2xx)
 *   cox_rate_limited     — worker/vendor rate limited (429 / manheim_rate_limited)
 *   cox_timeout          — request exceeded TIMEOUT_MS
 *   envelope_invalid     — worker returned 2xx but body did not match the contract
 *   llm_invalid_pick     — item 57: Claude proposed a model/style that does not exist
 *                          verbatim in the Cox catalog subtree it was given, AND the
 *                          offline-matcher fallback also could not resolve a model —
 *                          distinct from model_variant_missing so eval/dashboards can
 *                          tell "LLM hallucinated" apart from "rules couldn't decide"
 *   llm_unavailable      — item 57: Claude API call errored/timed out/rate-limited and
 *                          the offline-matcher fallback also could not resolve a model
 *   year_below_valuation_floor — item 72: no-VIN listing older than VALUATION_MIN_YEAR,
 *                          which the Unprocessed Leads tab already hides. Skipped before
 *                          any catalog or Manheim call. Ineligible inventory — exclude
 *                          from MMR hit-rate denominators rather than counting it as a
 *                          miss we could have converted.
 *   not_proven_bookable  — item 72 action 2: the tokens we would send have never
 *                          returned money from Cox, and they did not come from a
 *                          catalog-valid ladder hit. Listing garbage and unbookable
 *                          last-resort guesses stop here instead of becoming cox_no_data.
 *   model_conflict       — Claude was unsure, the offline matcher named a different
 *                          model, and the title supports neither; or nothing backed
 *                          Claude up and the ad contradicts its model. Not priced.
 */
export type MmrMissReason =
  | "not_configured"
  | "insufficient_params"
  | "mileage_missing"
  | "model_variant_missing"
  | "trim_missing"
  | "year_below_valuation_floor"
  | "cox_no_data"
  | "cox_bad_request"
  | "cox_auth"
  | "cox_vendor_auth"
  | "cox_vendor_bad_response"
  | "cox_unavailable"
  | "cox_rate_limited"
  | "cox_timeout"
  | "envelope_invalid"
  | "llm_invalid_pick"
  | "llm_unavailable"
  | "not_proven_bookable"
  | "model_conflict";

/**
 * Map an intel non-2xx response to a specific, actionable miss reason.
 * Prefers the structured `error.code` from intel's error envelope
 * (`{ success:false, error:{ code } }` — non-secret, see
 * tav-intelligence-worker/src/types/api.ts); falls back to HTTP status when
 * the body is absent/unparseable. Never inspects secrets.
 */
export function classifyIntelHttpError(
  status: number,
  responseText: string,
): MmrMissReason {
  let code: string | undefined;
  try {
    const parsed = JSON.parse(responseText) as { error?: { code?: unknown } };
    if (parsed && typeof parsed.error === "object" && parsed.error !== null) {
      const c = (parsed.error as { code?: unknown }).code;
      if (typeof c === "string") code = c;
    }
  } catch {
    /* unparseable / empty → status-based fallback below */
  }

  switch (code) {
    case "validation_error":     return "cox_bad_request";
    case "auth_error":           return "cox_auth";
    case "manheim_auth_error":   return "cox_vendor_auth";
    case "manheim_response_error": return "cox_vendor_bad_response";
    case "manheim_rate_limited":
    case "rate_limited":         return "cox_rate_limited";
    case "manheim_unavailable":
    case "external_api_error":   return "cox_unavailable";
  }

  if (status === 400) return "cox_bad_request";
  if (status === 401 || status === 403) return "cox_auth";
  if (status === 429) return "cox_rate_limited";
  return "cox_unavailable";
}

export type MmrLookupOutcome =
  | { kind: "hit"; result: MmrResult; catalogMatchSuggestions?: CatalogMatchSuggestion[] }
  | {
      kind: "miss";
      reason: MmrMissReason;
      method: ValuationMethod | null;
      normalizationConfidence?: NormalizationConfidence;
      mileageUsed?: number | null;
      isInferredMileage?: boolean;
      catalogMatchSuggestions?: CatalogMatchSuggestion[];
      /** Item 72 — Cox tokens actually sent, when the attempt reached Manheim. */
      lookupMake?: string | null;
      lookupModel?: string | null;
      lookupTrim?: string | null;
    };

// tav-intelligence-worker wraps every successful response as
//   { success: true, data: <MmrResponseEnvelope>, requestId, timestamp }
// (see workers/tav-intelligence-worker/src/types/api.ts okResponse). The
// inner envelope matches MmrResponseEnvelopeSchema. Parse the wrapper here
// and drill into `data` so getMmrValueFromWorker sees the documented shape.
const IntelOkEnvelopeSchema = z.object({
  success: z.literal(true),
  data:    MmrResponseEnvelopeSchema,
});

type IntelMmrEnvelope = z.infer<typeof MmrResponseEnvelopeSchema>;

const IntelCatalogEnvelopeSchema = z.object({
  success: z.literal(true),
  data: z.object({
    items: z.array(z.string()),
    catalogState: z.enum(["connected", "not_connected"]),
    cached: z.boolean(),
    reason: z.string().nullable(),
  }),
});

const TIMEOUT_MS = 5_000;

export class WorkerTimeoutError extends Error {
  constructor() {
    super("tav-intelligence-worker call timed out");
    this.name = "WorkerTimeoutError";
  }
}

export class WorkerRateLimitError extends Error {
  constructor() {
    super("tav-intelligence-worker returned 429 rate limit");
    this.name = "WorkerRateLimitError";
  }
}

export class WorkerUnavailableError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`tav-intelligence-worker returned HTTP ${status}`);
    this.name = "WorkerUnavailableError";
    this.status = status;
  }
}

/**
 * Internal placeholder host used when only the `INTEL_WORKER` service binding is wired
 * and `INTEL_WORKER_URL` is empty. Cloudflare's Service Binding `Fetcher.fetch` requires
 * a parseable absolute URL but ignores the host portion — the request is dispatched to
 * the bound worker directly by name. Any reserved-looking host works; this one is
 * obviously internal so it doesn't get mistaken for a real production URL in logs.
 */
const SERVICE_BINDING_PLACEHOLDER_BASE = "https://tav-intelligence-worker.internal";

interface CatalogFetchResult {
  catalogState: "connected" | "not_connected";
  items: string[];
}

async function fetchCatalogItems(args: {
  baseUrl: string;
  env: Env;
  useServiceBinding: boolean;
  path: string;
  eventLabel: string;
  serviceSecretConfigured: boolean;
}): Promise<CatalogFetchResult | null> {
  const endpoint = `${args.baseUrl}${args.path}`;
  const requestInit: RequestInit = {
    method: "GET",
    headers: {
      Accept: "application/json",
      "x-tav-service-secret": args.env.INTEL_WORKER_SECRET,
    },
  };

  try {
    const res = args.useServiceBinding
      ? await args.env.INTEL_WORKER!.fetch(endpoint, requestInit)
      : await fetch(endpoint, requestInit);
    if (!res.ok) {
      log(`ingest.mmr_catalog_${args.eventLabel}_http_error`, {
        endpoint,
        status: res.status,
        service_secret_header_present: args.serviceSecretConfigured,
      });
      return null;
    }
    const raw = await res.json();
    const parsed = IntelCatalogEnvelopeSchema.safeParse(raw);
    if (!parsed.success) {
      log(`ingest.mmr_catalog_${args.eventLabel}_envelope_invalid`, {
        endpoint,
        issues: parsed.error.issues.slice(0, 5),
      });
      return null;
    }
    return {
      catalogState: parsed.data.data.catalogState,
      items: parsed.data.data.items,
    };
  } catch (err) {
    log(`ingest.mmr_catalog_${args.eventLabel}_fetch_failed`, {
      endpoint,
      error: err instanceof Error ? err.name : String(err),
    });
    return null;
  }
}

/**
 * Call tav-intelligence-worker for an MMR valuation lookup.
 *
 * Tries the VIN endpoint first if a VIN is present (bypasses normalization).
 * Falls back to the YMM endpoint when year+make+model+mileage are available;
 * normalizes make/model against reference data before sending.
 *
 * Transport selection:
 *   - `INTEL_WORKER` (Service Binding) present → dispatched via the binding; the
 *     `baseUrl` host is ignored by Cloudflare's `Fetcher.fetch`, so an internal
 *     placeholder is used when `INTEL_WORKER_URL` is empty.
 *   - No Service Binding but `INTEL_WORKER_URL` set → public fetch with that base.
 *   - Neither present → not configured; return null.
 *
 * Returns null when:
 *   - both INTEL_WORKER_URL and INTEL_WORKER are absent (not configured)
 *   - params are insufficient to form any request
 *   - the worker returns a negative-cache envelope (ok=false or mmr_value=null)
 *   - the response body cannot be parsed as MmrResponseEnvelope
 *
 * Throws WorkerTimeoutError, WorkerRateLimitError, or WorkerUnavailableError
 * for error conditions — callers must catch and treat as non-blocking.
 */
/**
 * Internal shape: outcome plus optional HTTP status carried out of the wire
 * call so the legacy throw-on-error adapter can build a WorkerUnavailableError
 * with the right status. The exported `MmrLookupOutcome` strips httpStatus.
 */
type MmrLookupOutcomeInternal = MmrLookupOutcome & { httpStatus?: number };

/** Optional extras a caller may already have on hand for one lookup. */
export type MmrLookupOutcomeOpts = {
  /**
   * Item 57 §6 Phase 1 — a Y/M/M/S resolution already computed by
   * createLlmYmmsPrefetch(). When provided, performMmrCall uses it directly
   * instead of calling resolveListingWithLLM itself, so batched ingest
   * callers can overlap several listings' Claude calls instead of awaiting
   * them one at a time in the main loop. Omit (or pass undefined) for the
   * previous, still-supported behavior of resolving inline.
   */
  llmResolution?: LlmYmmsResolution;
  /**
   * Item 72 — set by the `cox_no_data` retry pass. A corrected second pick is
   * one listing's answer, not a pattern worth caching for every future listing.
   */
  skipAliasLearning?: boolean;
  /**
   * Item 72 audit gap — `tav.llm_ymms_decisions.normalized_listing_id`.
   * Ingest has already upserted the listing when performMmrCall runs.
   * Omit on MMR Lab / VIN-only callers (column stays null).
   */
  normalizedListingId?: string | null;
};

export type LastResortCatalogPick = {
  make: string;
  model: string;
  style: string;
  source: "llm_needs_review" | "catalog_suggestion";
};

/**
 * Item 72 — the best real Cox row we can offer when the ladder failed to
 * commit to one, so ingest stops returning nothing while holding the answer
 * sheet.
 *
 * Both sources are catalog rows, never listing text:
 *   - a `llm_needs_review` pick already passed the deterministic catalog gate;
 *     only Claude's self-reported confidence was low. That is a stronger
 *     candidate than any offline score, so it wins.
 *   - otherwise matcher suggestions. When the allowlist is loaded, only a
 *     booked row in the close-score window of the top suggestion is kept —
 *     walking a far-behind sibling is the blind retry we rejected. If the
 *     listing still names a trim, a booked style that contains those tokens
 *     wins inside that window; a leftover listing word is never the pick.
 *
 * The result is always flagged estimated by the caller, so a closer sees the
 * style was inferred and can correct it (§72 action 9).
 */
export function resolveLastResortCatalogPick(
  llmResolution: LlmYmmsResolution,
  suggestions: CatalogMatchSuggestion[] | undefined,
  provenCombos?: readonly ProvenBookableCombo[] | null,
  listingTrim?: string | null,
): LastResortCatalogPick | null {
  const constrain = (provenCombos?.length ?? 0) > 0;
  const leftoverTrim = listingTrim?.trim() || "";
  const take = (
    pick: { make: string; model: string; style: string },
    source: LastResortCatalogPick["source"],
  ): LastResortCatalogPick | null => {
    if (!constrain) return { ...pick, source };
    const booked = findProvenBookableCombo(provenCombos ?? [], pick);
    return booked ? { ...booked, source } : null;
  };

  if (llmResolution.kind === "llm_needs_review" && llmResolution.canonical) {
    const pick = take(llmResolution.canonical, "llm_needs_review");
    if (pick) return pick;
  }

  const complete = (suggestions ?? []).filter(
    (row): row is CatalogMatchSuggestion & { make: string; model: string; style: string } =>
      Boolean(row.make && row.model && row.style),
  );
  if (complete.length === 0) return null;

  if (!constrain) {
    const top = complete[0]!;
    return take({ make: top.make, model: top.model, style: top.style }, "catalog_suggestion");
  }

  const topScore = complete[0]!.score;
  const closeWindow = complete.filter(
    (row) => row.score >= topScore - LAST_RESORT_CLOSE_SCORE_DELTA,
  );

  const takeSuggestion = (
    row: CatalogMatchSuggestion & { make: string; model: string; style: string },
  ): LastResortCatalogPick | null =>
    take({ make: row.make, model: row.model, style: row.style }, "catalog_suggestion");

  if (leftoverTrim) {
    const trimMatches = closeWindow.filter((row) =>
      catalogStyleContainsListingTrim(row.style, leftoverTrim),
    );
    if (trimMatches.length > 0) {
      for (const row of trimMatches) {
        const pick = takeSuggestion(row);
        if (pick) return pick;
      }
      return null;
    }
    return null;
  }

  for (const row of closeWindow) {
    const pick = takeSuggestion(row);
    if (pick) return pick;
  }

  return null;
}

export type SettledModelDisagreement = {
  /** Null when neither model is supported and the car must not be priced. */
  resolved: IngestListingCatalogResolution | null;
  /** Set when the two named different models, or agreed on one the ad contradicts. */
  choice?: {
    llmModel: string;
    used: "llm" | "fallback" | "none";
    reason: CatalogModelChoice["reason"] | "llm_style_never_booked" | "not_in_listing";
  };
};

/**
 * Claude's low-confidence pick used to lose to any offline match, so a seller's
 * trim word could rename the car. Now the listing's own title decides.
 *
 * A pick Manheim has never priced usually returns no data. If both sides name
 * the same vehicle, keep the offline row and its price. If the offline row is a
 * different vehicle, no price beats that vehicle's price.
 */
export function settleModelDisagreement(
  llmResolution: LlmYmmsResolution,
  ladder: IngestListingCatalogResolution,
  provenCombos: readonly ProvenBookableCombo[],
  evidence: CatalogModelEvidence,
): SettledModelDisagreement {
  if (llmResolution.kind !== "llm_needs_review" || !llmResolution.canonical || !ladder.model) {
    return { resolved: ladder };
  }

  const pick = llmResolution.canonical;
  const { winner, reason } = chooseCatalogModel(pick.model, ladder.model, evidence);
  const llmModel = pick.model;
  const sameVehicle = reason === "same_model" || reason === "same_nameplate";
  if (sameVehicle && !catalogModelFitsListing(llmModel, evidence)) {
    return { resolved: null, choice: { llmModel, used: "none", reason: "not_in_listing" } };
  }
  if (reason === "same_model") return { resolved: ladder };

  if (winner === "conflict") {
    return { resolved: null, choice: { llmModel, used: "none", reason } };
  }
  if (winner === "fallback") {
    return { resolved: ladder, choice: { llmModel, used: "fallback", reason } };
  }

  const booked = findProvenBookableCombo(provenCombos, pick);
  if (!booked && provenCombos.length > 0 && ladder.style && reason === "same_nameplate") {
    return {
      resolved: ladder,
      choice: { llmModel, used: "fallback", reason: "llm_style_never_booked" },
    };
  }

  const { make, model, style } = booked ?? pick;
  return {
    resolved: {
      make,
      model,
      style,
      styleEstimated: true,
      unmatched: [],
      catalogConnected: true,
      modelVariantAmbiguous: false,
      ...(ladder.catalogMatchSuggestions && {
        catalogMatchSuggestions: ladder.catalogMatchSuggestions,
      }),
    },
    choice: { llmModel, used: "llm", reason },
  };
}

async function writeLlmYmmsAudit(
  db: ReturnType<typeof getSupabaseClient>,
  params: Pick<MmrParams, "year" | "make" | "model" | "trim" | "title">,
  llmResolution: LlmYmmsResolution,
  normalizedListingId?: string | null,
): Promise<void> {
  if (llmResolution.kind === "fallback" || llmResolution.reusedPriorDecision) return;
  if (params.year === undefined || !params.make) return;
  try {
    await insertLlmYmmsDecision(db, {
      normalizedListingId: normalizedListingId ?? null,
      year: params.year,
      inputMake: params.make,
      inputModel: params.model,
      inputTrim: params.trim,
      inputTitle: params.title,
      ...llmResolutionToAuditFields(llmResolution),
    });
  } catch (err) {
    logError("valuation", "ingest.llm_ymms_decision_write_failed", err);
  }
}

async function performMmrCall(
  params: MmrParams,
  env: Env,
  opts?: MmrLookupOutcomeOpts,
): Promise<MmrLookupOutcomeInternal> {
  const hasServiceBinding = env.INTEL_WORKER !== undefined;
  const baseUrl =
    env.INTEL_WORKER_URL || (hasServiceBinding ? SERVICE_BINDING_PLACEHOLDER_BASE : "");
  if (!baseUrl) return { kind: "miss", reason: "not_configured", method: null };

  const { vin, year, make, model, mileage } = params;
  const useServiceBinding = hasServiceBinding;
  const serviceSecretConfigured = isConfiguredSecret(env.INTEL_WORKER_SECRET);

  let endpoint: string;
  let body: Record<string, unknown>;
  let confidence: ValuationConfidence;
  let method: ValuationMethod;
  let normalizationMeta:
    | {
        lookupMake: string | null;
        lookupModel: string | null;
        lookupTrim: string | null;
        normalizationConfidence: NormalizationConfidence;
      }
    | undefined;
  let catalogMatchSuggestions: CatalogMatchSuggestion[] | undefined;
  /** Set on the Y/M/M path when Claude returns an accepted pick (item 65). */
  let llmResolutionForLearn: LlmYmmsResolution | undefined;
  // Item 54: never invent odometer. Only forward listing-actual miles to intel;
  // when absent, omit mileage so Cox prices at segment average.
  const actualMileage =
    typeof mileage === "number" && Number.isFinite(mileage) && mileage > 0
      ? Math.round(mileage)
      : undefined;
  const mileageMeta =
    actualMileage !== undefined
      ? { mileageUsed: actualMileage, isInferredMileage: false as const }
      : { mileageUsed: null as number | null, isInferredMileage: false as const };

  if (vin) {
    // VIN path — normalization does not apply
    endpoint = `${baseUrl}/mmr/vin`;
    body = {
      vin,
      ...(year !== undefined && { year }),
      ...(actualMileage !== undefined && { mileage: actualMileage }),
    };
    confidence = "high";
    method = "vin";
  } else if (year !== undefined && make && model) {
    // YMM path — Cox YMMT requires bodyname (trim/style). Odometer is optional:
    // omit when listing miles are unknown (intel → Cox average). Do not invent
    // 15k×age miles (item 54).
    //
    // Item 55 Phase B: resolve listing → Cox catalog Y/M/M/S (item 46) before
    // MMR lookup so ingest sends the same tokens closers get on detail.
    const catalogFetch = (path: string, eventLabel: string) =>
      fetchCatalogItems({
        baseUrl,
        env,
        useServiceBinding,
        path,
        eventLabel,
        serviceSecretConfigured,
      });

    const db = getSupabaseClient(env);
    const offlineDeps = buildIngestCatalogOfflineDeps(db);

    // Item 57 — try the LLM resolver first (flag-gated via LLM_YMMS_ENABLED;
    // no-op today, see docs/LLM-YMMS-Normalization.md). Any non-hit outcome
    // (disabled, not configured, catalog not synced for this year/make,
    // Claude error/timeout, or a proposal that fails the deterministic gate)
    // falls through to the existing offline matcher / live catalog cascade
    // below — this is a pure addition, never a regression vs today's path.
    //
    // §6 Phase 1: a batched ingest caller can pass an already-resolved
    // llmResolution (from createLlmYmmsPrefetch) so several listings' Claude
    // calls run concurrently instead of one sequential await per item here.
    const llmResolution =
      opts?.llmResolution ??
      (await resolveListingWithLLM(
        {
          year,
          make,
          model,
          trim: params.trim,
          title: params.title,
          price: params.price,
          description: params.description,
          condition: params.condition,
          location: params.location,
          listingMileage: params.listingMileage,
        },
        buildLlmYmmsDeps(db, env),
      ));
    llmResolutionForLearn = llmResolution;

    await writeLlmYmmsAudit(db, params, llmResolution, opts?.normalizedListingId);

    const ladderResolved: IngestListingCatalogResolution =
      llmResolution.kind === "alias_hit" ||
      llmResolution.kind === "offline_hit" ||
      llmResolution.kind === "llm_hit"
        ? {
            make: llmResolution.make,
            model: llmResolution.model,
            style: llmResolution.style,
            styleEstimated: llmResolution.kind === "llm_hit",
            unmatched: [] as Array<"make" | "model" | "style">,
            catalogConnected: true,
            modelVariantAmbiguous: false,
          }
        : await resolveListingToCatalogForIngest(
            {
              year,
              make,
              model,
              trim: params.trim,
              title: params.title,
              description: params.description,
            },
            catalogFetch,
            offlineDeps,
          );
    catalogMatchSuggestions = ladderResolved.catalogMatchSuggestions;
    const ref = await loadMmrReferenceData(db);
    const normalized = normalizeMmrParams(
      {
        make,
        model,
        trim:
          params.trim?.trim() ||
          extractTitleTrim(params.title) ||
          extractTitleTrim(params.description) ||
          "",
      },
      ref,
    );

    // Item 72 action 2 — Cox tokens that have already returned money. Stronger
    // than the catalog tree. Last-resort walks this set; listing-text fallback
    // is refused when the set is loaded and the tokens have never booked.
    const provenCombos = await loadProvenBookableForMake(db, year, make);

    const settled = settleModelDisagreement(llmResolution, ladderResolved, provenCombos, {
      title: params.title,
      model,
    });
    if (settled.choice) {
      log("ingest.mmr_model_disagreement", {
        year,
        make,
        listing_model: model,
        llm_model: settled.choice.llmModel,
        fallback_model: ladderResolved.model,
        used: settled.choice.used,
        reason: settled.choice.reason,
        kpi: true,
      });
    }
    const modelConflict = {
      kind: "miss" as const,
      reason: "model_conflict" as const,
      method: "year_make_model" as const,
      normalizationConfidence: normalized.normalizationConfidence,
      catalogMatchSuggestions,
      ...mileageMeta,
    };
    if (!settled.resolved) return modelConflict;
    const catalogResolved = settled.resolved;

    // Item 72 — the ladder used to abstain here even though the catalog for
    // this (year, make) was loaded and every legal style was in hand: 82% of
    // model_variant_missing / trim_missing misses had a tree. Abstaining and
    // failing cost the same, but abstaining cannot win, so fall back to the
    // best real catalog row rather than returning nothing.
    const leftoverListingTrim =
      params.trim?.trim() ||
      extractTitleTrim(params.title) ||
      extractTitleTrim(params.description) ||
      "";

    const lastResort = resolveLastResortCatalogPick(
      llmResolution,
      catalogMatchSuggestions,
      provenCombos,
      leftoverListingTrim || null,
    );

    if (catalogResolved.modelVariantAmbiguous && !catalogResolved.model && !lastResort) {
      log("ingest.mmr_catalog_model_variant_unmatched", {
        year,
        make: catalogResolved.make,
        model,
        title_present: typeof params.title === "string" && params.title.trim().length > 0,
        suggestion_count: catalogResolved.catalogMatchSuggestions?.length ?? 0,
        suggestions: catalogResolved.catalogMatchSuggestions?.slice(0, 3),
      });
      return {
        kind: "miss",
        reason:
          llmResolution.kind === "llm_invalid_pick"
            ? "llm_invalid_pick"
            : isLlmAttemptFailure(llmResolution)
              ? "llm_unavailable"
              : "model_variant_missing",
        method: "year_make_model",
        normalizationConfidence: normalized.normalizationConfidence,
        catalogMatchSuggestions,
        ...mileageMeta,
      };
    }

    // Claude was unsure and no matcher backed it up. Without this check a plain
    // F-150 was priced as a Lightning and became a lead.
    if (
      !catalogResolved.model &&
      lastResort &&
      llmResolution.kind === "llm_needs_review" &&
      !catalogModelFitsListing(lastResort.model, { title: params.title, model })
    ) {
      log("ingest.mmr_model_disagreement", {
        year,
        make,
        listing_model: model,
        llm_model: llmResolution.canonical?.model ?? null,
        fallback_model: lastResort.model,
        used: "none",
        reason: "not_in_listing",
        kpi: true,
      });
      return modelConflict;
    }

    if (!catalogResolved.model && lastResort) {
      log("ingest.mmr_last_resort_catalog_pick", {
        year,
        make: lastResort.make,
        model: lastResort.model,
        style: lastResort.style,
        source: lastResort.source,
        listing_model: model,
        kpi: true,
      });
    }

    const catalogCommitted = Boolean(catalogResolved.model && catalogResolved.style);
    const refuseListingWords = !catalogCommitted && provenCombos.length > 0;
    let sendMake = catalogResolved.make ?? lastResort?.make ?? normalized.canonicalMake ?? make;
    let sendModel = catalogResolved.model ?? lastResort?.model ?? normalized.canonicalModel ?? model;
    // Raw listing trim is never a Cox bodyname. When the allowlist is loaded
    // and the ladder did not commit, only a catalog row (including last-resort)
    // may go to Manheim — leftover words like `XLT` / `Lariat` / `Platinum`
    // miss not_proven_bookable instead of being sent.
    let sendTrim =
      catalogResolved.style ??
      lastResort?.style ??
      (refuseListingWords ? "" : leftoverListingTrim);
    const lookupTrimEstimated = catalogResolved.style
      ? catalogResolved.styleEstimated
      : lastResort != null;

    if (!sendTrim && !refuseListingWords && leftoverListingTrim) {
      sendTrim = leftoverListingTrim;
      if (!params.trim?.trim()) {
        log("ingest.mmr_trim_from_title", { derived_trim: leftoverListingTrim });
      }
    }

    if (!sendTrim) {
      if (refuseListingWords && leftoverListingTrim) {
        log("ingest.mmr_not_proven_bookable", {
          year,
          make: sendMake,
          model: sendModel,
          style: leftoverListingTrim,
          listing_model: model,
          kpi: true,
        });
        return {
          kind: "miss",
          reason: "not_proven_bookable",
          method: "year_make_model",
          normalizationConfidence: "partial",
          lookupMake: sendMake,
          lookupModel: sendModel,
          lookupTrim: leftoverListingTrim,
          catalogMatchSuggestions,
          ...mileageMeta,
        };
      }
      return {
        kind: "miss",
        reason: "trim_missing",
        method: "year_make_model",
        normalizationConfidence: normalized.normalizationConfidence,
        catalogMatchSuggestions,
        ...mileageMeta,
      };
    }

    const provenMatch = findProvenBookableCombo(provenCombos, {
      make: sendMake,
      model: sendModel,
      style: sendTrim,
    });
    if (provenMatch) {
      sendMake = provenMatch.make;
      sendModel = provenMatch.model;
      sendTrim = provenMatch.style;
    } else if (!catalogCommitted && provenCombos.length > 0) {
      log("ingest.mmr_not_proven_bookable", {
        year,
        make: sendMake,
        model: sendModel,
        style: sendTrim,
        listing_model: model,
        kpi: true,
      });
      return {
        kind: "miss",
        reason: "not_proven_bookable",
        method: "year_make_model",
        normalizationConfidence: "partial",
        lookupMake: sendMake,
        lookupModel: sendModel,
        lookupTrim: sendTrim,
        catalogMatchSuggestions,
        ...mileageMeta,
      };
    }

    endpoint = `${baseUrl}/mmr/year-make-model`;
    body = {
      year,
      make: sendMake,
      model: sendModel,
      trim: sendTrim,
      ...(actualMileage !== undefined && { mileage: actualMileage }),
    };

    if (lookupTrimEstimated) {
      log("ingest.mmr_catalog_style_estimated", {
        year,
        make: sendMake,
        model: sendModel,
        style: sendTrim,
      });
    } else if (catalogResolved.variantEstimated) {
      log("ingest.mmr_catalog_variant_estimated", {
        year,
        make: sendMake,
        model: sendModel,
        style: sendTrim,
        suggestion_count: catalogResolved.catalogMatchSuggestions?.length ?? 0,
      });
    } else if (catalogResolved.style) {
      log("ingest.mmr_catalog_style_selected", {
        year,
        make: sendMake,
        model: sendModel,
        style: sendTrim,
      });
    }

    // exact and alias both yield "medium"; partial/none degrades to "low"
    confidence =
      lookupTrimEstimated ||
      normalized.normalizationConfidence === "partial" ||
      normalized.normalizationConfidence === "none"
        ? "low"
        : "medium";
    method = "year_make_model";

    normalizationMeta = {
      lookupMake: sendMake,
      lookupModel: sendModel,
      lookupTrim: sendTrim,
      normalizationConfidence: lookupTrimEstimated
        ? "partial"
        : normalized.normalizationConfidence,
    };
  } else {
    return { kind: "miss", reason: "insufficient_params", method: null };
  }

  const wire = await sendMmrRequest(endpoint, body);
  if (wire.kind === "miss") return wire.outcome;

  const envelope = wire.envelope;

  if (!envelope.ok || envelope.mmr_value === null) {
    return {
      kind: "miss",
      reason: "cox_no_data",
      method,
      ...(normalizationMeta && {
        normalizationConfidence: normalizationMeta.normalizationConfidence,
        // Item 72 — the exact tokens Manheim refused. Persisted on the miss
        // snapshot for triage, and used as the rejected pick by the retry pass.
        lookupMake: normalizationMeta.lookupMake,
        lookupModel: normalizationMeta.lookupModel,
        lookupTrim: normalizationMeta.lookupTrim,
      }),
      mileageUsed: envelope.mileage_used ?? mileageMeta.mileageUsed,
      isInferredMileage: envelope.is_inferred_mileage ?? false,
    };
  }

  const result: MmrResult = {
    mmrValue: envelope.mmr_value,
    confidence,
    method,
    rawResponse: envelope.mmr_payload ?? {},
    ...normalizationMeta,
    mileageUsed: envelope.mileage_used ?? mileageMeta.mileageUsed,
    isInferredMileage: envelope.is_inferred_mileage ?? false,
    ...(envelope.is_inferred_mileage
      ? { mileageMethod: "estimated_annual_average" as const }
      : actualMileage !== undefined
        ? { mileageMethod: "actual" as const }
        : {}),
  };

  // Item 65 — best-effort alias learning after a trusted pick produces MMR.
  // Item 72 — suppressed on a retry: a corrected second pick is one listing's
  // answer, not a pattern confirmed enough to cache for every future listing.
  if (
    !opts?.skipAliasLearning &&
    (llmResolutionForLearn?.kind === "llm_hit" || llmResolutionForLearn?.kind === "offline_hit") &&
    make &&
    model &&
    year !== undefined
  ) {
    try {
      const learnDb = getSupabaseClient(env);
      await maybeLearnIngestStyleAlias(learnDb, {
        year,
        listingMake: make,
        listingModel: model,
        listingTrim: params.trim,
        listingTitle: params.title,
        listingDescription: params.description,
        llmResolution: llmResolutionForLearn,
      });
    } catch (err) {
      logError("valuation", "ingest.llm_alias_learn_failed", err);
    }
  }

  return {
    kind: "hit",
    result,
    ...(catalogMatchSuggestions && { catalogMatchSuggestions }),
  };

  /**
   * One Manheim round-trip. Returns the parsed envelope on any 2xx that matches
   * the contract (caller decides whether `ok`/`mmr_value` count as a hit), or a
   * fully-formed miss outcome for transport, status, and contract failures.
   */
  async function sendMmrRequest(
    reqEndpoint: string,
    reqBody: Record<string, unknown>,
  ): Promise<
    { kind: "envelope"; envelope: IntelMmrEnvelope } | { kind: "miss"; outcome: MmrLookupOutcomeInternal }
  > {
  // Prefer Cloudflare Service Binding when configured (avoids CF 1042 between
  // same-account Workers on public URLs).
  log("ingest.mmr_worker_called", {
    endpoint: reqEndpoint,
    http_method: "POST",
    method,
    vin_present:                   !!vin,
    body_keys:                     Object.keys(reqBody).sort(),
    service_secret_header_present: serviceSecretConfigured,
    transport:                     useServiceBinding ? "service_binding" : "public_fetch",
  });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    const requestInit: RequestInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-tav-service-secret": env.INTEL_WORKER_SECRET,
      },
      body: JSON.stringify(reqBody),
      signal: controller.signal,
    };

    let res: Response;
    try {
      res = useServiceBinding
        ? await env.INTEL_WORKER!.fetch(reqEndpoint, requestInit)
        : await fetch(reqEndpoint, requestInit);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return {
          kind: "miss",
          outcome: {
            kind: "miss",
            reason: "cox_timeout",
            method,
            ...(normalizationMeta && { normalizationConfidence: normalizationMeta.normalizationConfidence }),
            ...mileageMeta,
          },
        };
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 429) {
      return {
        kind: "miss",
        outcome: { kind: "miss", reason: "cox_rate_limited", method, ...mileageMeta },
      };
    }

    if (!res.ok) {
      // Read response body so the failure log captures intel's error envelope.
      // Capped at 500 chars to keep log lines bounded; truncation is explicit.
      let responseText = "";
      try {
        responseText = await res.text();
        if (responseText.length > 500) responseText = responseText.slice(0, 500) + "...[truncated]";
      } catch { /* body unreadable, log empty string */ }

      log("ingest.mmr_worker_http_error", {
        endpoint: reqEndpoint,
        http_method:                   "POST",
        status:                        res.status,
        body_keys:                     Object.keys(reqBody).sort(),
        service_secret_header_present: serviceSecretConfigured,
        response_text:                 responseText,
      });

      return {
        kind: "miss",
        outcome: {
          kind: "miss",
          reason: classifyIntelHttpError(res.status, responseText),
          method,
          httpStatus: res.status,
          ...mileageMeta,
        },
      };
    }

    let data: unknown;
    try {
      data = await res.json();
    } catch {
      return {
        kind: "miss",
        outcome: { kind: "miss", reason: "envelope_invalid", method, ...mileageMeta },
      };
    }

    const wrapped = IntelOkEnvelopeSchema.safeParse(data);
    if (!wrapped.success) {
      log("ingest.mmr_worker_envelope_invalid", {
        endpoint: reqEndpoint,
        issues: wrapped.error.issues.slice(0, 5),
      });
      return {
        kind: "miss",
        outcome: { kind: "miss", reason: "envelope_invalid", method, ...mileageMeta },
      };
    }

    return { kind: "envelope", envelope: wrapped.data.data };
  }

}

/** Item 72 action 7 — retire only after a booked replacement, not before the re-ask. */
async function retireAliasAfterSuccessfulNoDataRetry(
  db: SupabaseClient,
  params: MmrParams,
  rejected: { make: string; model: string; style: string },
): Promise<void> {
  const { year, make, model } = params;
  if (year === undefined || !make || !model) return;

  const titleTrim =
    extractTitleTrim(params.title) ?? extractTitleTrim(params.description) ?? null;
  const axisTokens = extractListingAxisTokens({
    title: params.title,
    trim: params.trim,
    description: params.description,
  });
  const aliasKeys = listListingStyleAliasLookupKeys(
    make,
    model,
    params.trim,
    titleTrim,
    axisTokens,
  );

  for (const aliasKey of aliasKeys) {
    await deleteMmrStyleAlias(db, {
      aliasKey,
      canonicalMake: rejected.make,
      canonicalModel: rejected.model,
    });
  }

  log("ingest.mmr_alias_retired_after_no_data", {
    year,
    listing_make: make,
    listing_model: model,
    alias_model: rejected.model,
    alias_style: rejected.style,
    alias_keys: aliasKeys,
    axis_tokens: axisTokens,
    kpi: true,
  });
}

/**
 * Item 72 — second and final identity attempt after Manheim returned no book
 * value on the Y/M/M path.
 *
 * Runs *outside* the ingest item loop (see coxNoDataRetryPass.ts). The first
 * cut did this inline and it almost never fired: the batch already spends its
 * full 23.5s budget and truncates, so the headroom check rejected nearly every
 * candidate (`ingest.mmr_no_data_retry_skipped`, `reason: batch_deadline`).
 *
 * Retires the alias behind the rejected pick only after Claude finds a different
 * pick that Manheim books, then re-asks Claude with that pick named as
 * already-wrong, then re-prices by handing the new resolution back to
 * performMmrCall as a precomputed `llmResolution` — so the send, envelope
 * parsing, and miss classification all stay on one code path. Alias learning is
 * suppressed: a corrected second pick is one listing's answer, not a confirmed
 * pattern.
 */
export async function retryMmrAfterCoxNoData(
  params: MmrParams,
  env: Env,
  rejected: { make?: string | null; model: string; style: string },
  opts?: { normalizedListingId?: string | null },
): Promise<MmrLookupOutcome & { retried: boolean }> {
  const { year, make, model } = params;
  const notRetried = { kind: "miss", reason: "cox_no_data", method: "year_make_model", retried: false } as const;

  if (year === undefined || !make || !model) return notRetried;

  const db = getSupabaseClient(env);

  const retryResolution = await resolveListingWithLLM(
    {
      year,
      make,
      model,
      trim: params.trim,
      title: params.title,
      price: params.price,
      description: params.description,
      condition: params.condition,
      location: params.location,
      listingMileage: params.listingMileage,
      priorMissReason: "cox_no_data",
      skipShortcuts: true,
      rejectedPicks: [{ model: rejected.model, style: rejected.style }],
    },
    buildLlmYmmsDeps(db, env),
  );

  if (retryResolution.kind !== "llm_hit") {
    await writeLlmYmmsAudit(db, params, retryResolution, opts?.normalizedListingId);
    log("ingest.mmr_no_data_retry_skipped", {
      year,
      make,
      model: rejected.model,
      style: rejected.style,
      reason: retryResolution.kind === "fallback" ? retryResolution.reason : retryResolution.kind,
    });
    return notRetried;
  }

  const samePick =
    retryResolution.model.trim().toLowerCase() === rejected.model.trim().toLowerCase() &&
    retryResolution.style.trim().toLowerCase() === rejected.style.trim().toLowerCase();
  if (samePick) {
    await writeLlmYmmsAudit(db, params, retryResolution, opts?.normalizedListingId);
    log("ingest.mmr_no_data_retry_skipped", {
      year,
      make,
      model: rejected.model,
      style: rejected.style,
      reason: "same_pick",
    });
    return notRetried;
  }

  const outcome = await getMmrLookupOutcome(params, env, {
    llmResolution: retryResolution,
    skipAliasLearning: true,
    normalizedListingId: opts?.normalizedListingId,
  });

  if (outcome.kind === "hit" && rejected.make) {
    try {
      await retireAliasAfterSuccessfulNoDataRetry(db, params, {
        make: rejected.make,
        model: rejected.model,
        style: rejected.style,
      });
    } catch (err) {
      logError("valuation", "ingest.mmr_alias_retire_failed", err);
    }
  }

  log("ingest.mmr_no_data_retry", {
    year,
    make,
    rejected_model: rejected.model,
    rejected_style: rejected.style,
    retry_model: retryResolution.model,
    retry_style: retryResolution.style,
    retry_confidence: retryResolution.confidence,
    recovered: outcome.kind === "hit",
    kpi: true,
  });

  return { ...outcome, retried: true };
}

/**
 * Outcome-shaped MMR lookup. Returns a discriminated union of hit or miss
 * with a structured reason — never throws for expected non-blocking
 * failures (timeouts, 429, 5xx, envelope mismatch). Used by ingest for
 * per-listing valuation-miss observability so misses can be persisted
 * with a `missing_reason` instead of disappearing silently.
 */
export async function getMmrLookupOutcome(
  params: MmrParams,
  env: Env,
  opts?: MmrLookupOutcomeOpts,
): Promise<MmrLookupOutcome> {
  const raw = await performMmrCall(params, env, opts);
  if (raw.kind === "hit") {
    return {
      kind: "hit",
      result: raw.result,
      ...(raw.catalogMatchSuggestions && { catalogMatchSuggestions: raw.catalogMatchSuggestions }),
    };
  }
  // Strip the internal httpStatus from the exported outcome shape.
  return {
    kind: "miss",
    reason: raw.reason,
    method: raw.method,
    ...(raw.normalizationConfidence && { normalizationConfidence: raw.normalizationConfidence }),
    ...(raw.mileageUsed !== undefined && { mileageUsed: raw.mileageUsed }),
    ...(raw.isInferredMileage !== undefined && { isInferredMileage: raw.isInferredMileage }),
    ...(raw.catalogMatchSuggestions && { catalogMatchSuggestions: raw.catalogMatchSuggestions }),
    ...(raw.lookupMake !== undefined && { lookupMake: raw.lookupMake }),
    ...(raw.lookupModel !== undefined && { lookupModel: raw.lookupModel }),
    ...(raw.lookupTrim !== undefined && { lookupTrim: raw.lookupTrim }),
  };
}

/**
 * Legacy null/throw-shape adapter preserved for /app/mmr/vin and any caller
 * that has not adopted the outcome shape. Internally delegates to
 * performMmrCall; translates miss reasons cox_timeout / cox_rate_limited /
 * cox_unavailable back into the historical thrown errors so the public
 * contract is unchanged.
 */
export async function getMmrValueFromWorker(
  params: MmrParams,
  env: Env,
): Promise<MmrResult | null> {
  const outcome = await performMmrCall(params, env);
  if (outcome.kind === "hit") return outcome.result;
  switch (outcome.reason) {
    case "cox_timeout":      throw new WorkerTimeoutError();
    case "cox_rate_limited": throw new WorkerRateLimitError();
    case "cox_bad_request":
    case "cox_auth":
    case "cox_vendor_auth":
    case "cox_vendor_bad_response":
    case "cox_unavailable":  throw new WorkerUnavailableError(outcome.httpStatus ?? 0);
    default:                 return null;
  }
}

/**
 * Item 57 §6 Phase 1 — ingest batch concurrency for the LLM Y/M/M/S step.
 *
 * Everything else in ingestCore (raw insert, adapter, dedupe, scoring, lead
 * upsert) stays exactly as-is and per-item sequential — this exists solely
 * so the Claude round-trip for several listings in one ingest batch can
 * overlap instead of running one-at-a-time inside the main loop, which was
 * exhausting the ~23.5s batch budget after ~15 items (see
 * docs/LLM-YMMS-Normalization.md §6).
 *
 * Callers build `inputsByIndex` up front (one entry per item that will reach
 * the YMM worker-mode valuation branch: no VIN, year+make+model present) and
 * then call `consume(i)` at the same point in the loop where the lookup used
 * to happen inline. `consume` returns `undefined` immediately for any index
 * not registered (VIN path, direct mode, insufficient YMM) — callers should
 * pass that straight through to getMmrLookupOutcome's `llmResolution` opt,
 * which falls back to resolving inline exactly as before.
 *
 * A fixed-size window of calls is kept in flight (default 8): all indices up
 * to the cap start immediately, and each `consume()` call slides the window
 * forward by one as soon as its own promise resolves. Items that never get
 * consumed (e.g. the batch is truncated by the deadline before reaching
 * them) leave their already-started Claude call to resolve and be
 * discarded — a small, bounded amount of wasted spend, not a correctness
 * issue, and only possible up to `concurrency` items per batch.
 */
export interface LlmYmmsPrefetch {
  consume(index: number): Promise<LlmYmmsResolution | undefined>;
}

const DEFAULT_LLM_PREFETCH_CONCURRENCY = 8;

export function createLlmYmmsPrefetch(
  inputsByIndex: Map<number, LlmYmmsResolutionInput>,
  env: Env,
  concurrency: number = DEFAULT_LLM_PREFETCH_CONCURRENCY,
): LlmYmmsPrefetch {
  const db = getSupabaseClient(env);
  const deps = buildLlmYmmsDeps(db, env);
  const orderedIndices = [...inputsByIndex.keys()].sort((a, b) => {
    const left = inputsByIndex.get(a)!;
    const right = inputsByIndex.get(b)!;
    const yearDiff = left.year - right.year;
    if (yearDiff !== 0) return yearDiff;
    return left.make.localeCompare(right.make);
  });
  let nextToStart = 0;
  const inFlight = new Map<number, Promise<LlmYmmsResolution>>();
  const sharedByListingUrl = new Map<string, Promise<LlmYmmsResolution>>();

  function start(index: number): Promise<LlmYmmsResolution> {
    const input = inputsByIndex.get(index);
    if (!input) throw new Error(`createLlmYmmsPrefetch: no input registered for index ${index}`);
    const listingUrl = input.listingUrl?.trim();
    if (listingUrl) {
      const shared = sharedByListingUrl.get(listingUrl);
      if (shared) return shared;
    }
    const promise = resolveListingWithLLM(input, deps).catch((err) => {
      logError("valuation", "ingest.llm_ymms_prefetch_failed", err);
      return { kind: "fallback", reason: "http_error" } as LlmYmmsResolution;
    });
    if (listingUrl) sharedByListingUrl.set(listingUrl, promise);
    return promise;
  }

  function fillWindow(): void {
    while (inFlight.size < concurrency && nextToStart < orderedIndices.length) {
      const idx = orderedIndices[nextToStart];
      nextToStart += 1;
      if (idx !== undefined) inFlight.set(idx, start(idx));
    }
  }

  fillWindow();

  return {
    async consume(index: number): Promise<LlmYmmsResolution | undefined> {
      if (!inputsByIndex.has(index)) return undefined;
      let promise = inFlight.get(index);
      if (!promise) {
        // Defensive only — normal traversal consumes indices in the same
        // order they were registered, so the window should already be
        // running this one. Start it directly if not.
        promise = start(index);
        inFlight.set(index, promise);
      }
      const result = await promise;
      inFlight.delete(index);
      fillWindow();
      return result;
    },
  };
}
