/** Initial Product release: Print/Commerce require a separate reviewed release.
 * Deliberately independent of query strings and environment overrides. */
export function isPrintAvailable(): boolean {
  return false;
}

/** Existing entitlements and subscription management remain separate. */
export function isCommerceAvailable(): boolean {
  return false;
}
