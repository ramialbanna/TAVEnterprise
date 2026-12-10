/**
 * `MMR_FIRST_REGIONS` turns on MMR-first ingest (ADR 0006): price every car, then
 * work out who is selling it, and keep dealer cars. Empty means the old order.
 * Takes region keys separated by commas, or `all`.
 */
export function isMmrFirstRegion(setting: string | undefined, region: string): boolean {
  const regions = (setting ?? "").split(",").map((part) => part.trim().toLowerCase());
  return regions.includes("all") || regions.includes(region.toLowerCase());
}
