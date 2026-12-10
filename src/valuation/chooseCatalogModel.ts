/**
 * Claude was unsure and the offline matcher landed on a different Cox model.
 * Decide which one the listing supports, so a seller's stray trim word cannot
 * turn an A5 into an RS 5 (or an F-150 into a Lightning).
 *
 * Only the title and the model field count as evidence here. The trim box and
 * the description are free text, and the trim box is what caused the RS 5 case.
 */

export type CatalogModelChoice = {
  winner: "llm" | "fallback" | "conflict";
  reason:
    | "same_model"
    | "same_nameplate"
    | "only_llm_supported"
    | "only_fallback_supported"
    | "more_specific"
    | "title_supported"
    | "both_supported"
    | "neither_supported";
};

export type CatalogModelEvidence = {
  title?: string | null | undefined;
  model?: string | null | undefined;
};

/** Cox packs drivetrain, engine and body into the model name. They are not the nameplate. */
const CONFIGURATION_TOKENS = new Set([
  "awd",
  "fwd",
  "rwd",
  "2wd",
  "4wd",
  "4x2",
  "4x4",
  "3c",
  "4c",
  "5c",
  "6c",
  "v6",
  "v8",
  "v10",
  "v12",
  "w12",
  "ffv",
  "tdsl",
  "elec",
  "hybrid",
  "srw",
  "drw",
  "cargo",
  "wagon",
  "van",
]);

/** Facebook's body style. Left in, every SUV would look like a Range Rover Sport. */
const BODY_PHRASES = /\bsport utility\b/g;

function tokens(value: string | null | undefined): string[] {
  return (value ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** `1500 SILVERADO 4WD V8 FFV` → `["1500", "silverado"]`. */
export function catalogNameplateTokens(model: string): string[] {
  return tokens(model).filter((token) => !CONFIGURATION_TOKENS.has(token));
}

function listingWords(value: string | null | undefined): string[] {
  const text = (value ?? "").toLowerCase().replace(BODY_PHRASES, " ");
  // `F250SD` is how sellers write F-250 Super Duty.
  return tokens(text.replace(/(\d{3})sd\b/g, "$1 sd"));
}

/** Single words plus neighbours joined, so `F-150` and `F150` both read as `f150`. */
function spellings(words: readonly string[]): Set<string> {
  const out = new Set(words);
  for (let i = 0; i + 1 < words.length; i++) out.add(`${words[i]}${words[i + 1]}`);
  return out;
}

/**
 * Sellers write `Transit 250` and `Silverado 2500`. Cox writes `T250` and
 * `2500HD`. Only truck and van sizes get this, so `A5` still needs `A5`.
 */
function truckSize(token: string): string | null {
  return /^(?:[tg])?(\d{3,4})(?:hd)?$/.exec(token)?.[1] ?? null;
}

function tokenIsSupported(
  nameplate: readonly string[],
  i: number,
  listing: ReadonlySet<string>,
): boolean {
  const token = nameplate[i] ?? "";
  return (
    listing.has(token) ||
    listing.has(truckSize(token) ?? token) ||
    listing.has(`${token}${nameplate[i + 1] ?? ""}`) ||
    (i > 0 && listing.has(`${nameplate[i - 1]}${token}`))
  );
}

function nameplateIsSupported(nameplate: readonly string[], listing: ReadonlySet<string>): boolean {
  return nameplate.length > 0 && nameplate.every((_, i) => tokenIsSupported(nameplate, i, listing));
}

function nameplateKey(nameplate: readonly string[]): string {
  return nameplate.join("");
}

function contains(outer: readonly string[], inner: readonly string[]): boolean {
  const have = spellings(outer);
  return outer.length > inner.length && inner.every((token) => have.has(token));
}

export function chooseCatalogModel(
  llmModel: string,
  fallbackModel: string,
  evidence: CatalogModelEvidence,
): CatalogModelChoice {
  if (tokens(llmModel).join(" ") === tokens(fallbackModel).join(" ")) {
    return { winner: "fallback", reason: "same_model" };
  }

  const llmName = catalogNameplateTokens(llmModel);
  const fallbackName = catalogNameplateTokens(fallbackModel);

  // Same truck, different engine or drivetrain. Claude read the whole ad. The
  // matcher breaks these ties by score and spelling.
  if (nameplateKey(llmName) === nameplateKey(fallbackName)) {
    return { winner: "llm", reason: "same_nameplate" };
  }

  const title = spellings(listingWords(evidence.title));
  const listing = new Set([...title, ...spellings(listingWords(evidence.model))]);
  const llmSupported = nameplateIsSupported(llmName, listing);
  const fallbackSupported = nameplateIsSupported(fallbackName, listing);

  if (llmSupported && fallbackSupported) {
    if (contains(llmName, fallbackName)) return { winner: "llm", reason: "more_specific" };
    if (contains(fallbackName, llmName)) return { winner: "fallback", reason: "more_specific" };
    // Facebook files an RS 5 under the A5 model field. The title is the one people read.
    const llmInTitle = nameplateIsSupported(llmName, title);
    const fallbackInTitle = nameplateIsSupported(fallbackName, title);
    if (llmInTitle && !fallbackInTitle) return { winner: "llm", reason: "title_supported" };
    if (fallbackInTitle && !llmInTitle) return { winner: "fallback", reason: "title_supported" };
    return { winner: "conflict", reason: "both_supported" };
  }
  if (llmSupported) return { winner: "llm", reason: "only_llm_supported" };
  if (fallbackSupported) return { winner: "fallback", reason: "only_fallback_supported" };
  return { winner: "conflict", reason: "neither_supported" };
}

/**
 * Words that make a different vehicle out of a shared name: a Transit Connect
 * is not a Transit, a Lightning is not an F-150. `e` is the E in `E-TRANSIT`.
 */
const DIFFERENT_VEHICLE_WORDS = new Set([
  "lightning",
  "police",
  "responder",
  "special",
  "serv",
  "ev",
  "e",
  "connect",
  "city",
  "4xe",
  "gx",
]);

const TRUCK_SIZES = /^[fetg]?(1500|2500|3500|4500|5500|6500|150|250|350|450|550)(?:hd)?$/;

function truckSizes(words: Iterable<string>): Set<string> {
  const sizes = new Set<string>();
  for (const word of words) {
    const size = TRUCK_SIZES.exec(word)?.[1];
    if (size) sizes.add(size);
  }
  return sizes;
}

/**
 * Is Claude's unsure model believable when nothing else offered a model?
 *
 * Looser than choosing between two: `GTI` is enough for `GOLF GTI`. It fails
 * only when no part of the name is in the ad, the name says it is a different
 * vehicle and the ad does not, or the ad gives another truck size.
 */
export function catalogModelFitsListing(model: string, evidence: CatalogModelEvidence): boolean {
  const name = catalogNameplateTokens(model);
  const listing = new Set([
    ...spellings(listingWords(evidence.title)),
    ...spellings(listingWords(evidence.model)),
  ]);
  const supported = (token: string, i: number): boolean => tokenIsSupported(name, i, listing);

  if (!name.some(supported)) return false;
  if (name.some((token, i) => DIFFERENT_VEHICLE_WORDS.has(token) && !supported(token, i))) {
    return false;
  }
  const listed = truckSizes(listing);
  const named = [...truckSizes(name)];
  return named.length === 0 || listed.size === 0 || named.some((size) => listed.has(size));
}
