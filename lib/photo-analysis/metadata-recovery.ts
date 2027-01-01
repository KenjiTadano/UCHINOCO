import { sourceFingerprint, type PhotoSource } from "./fingerprint.ts";

/** Old analysis must refer to the same original path and content hash,
 * and the original Storage object must predate that analysis's source revision.
 * Never infer byte identity from a client-supplied hash alone.
 * The timestamp margin covers Storage timestamps rounded to seconds.
 */
export function canRecoverMetadataOnlyAnalysis(
  photo: PhotoSource,
  previousFingerprint: string,
  analysisCreatedAt: string,
  object: { createdAt: unknown; lastModified: unknown; updatedAt?: unknown },
): boolean {
  if (!photo.content_hash || !/^[0-9a-f]{64}$/.test(photo.content_hash)) return false;
  if (photo.storage_path.includes("|")) return false;
  const prefix = `src1|${photo.storage_path}|${photo.content_hash}|`;
  if (!previousFingerprint.startsWith(prefix) || previousFingerprint === sourceFingerprint(photo)) return false;
  const parse = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : NaN;
  const old = parse(previousFingerprint.slice(prefix.length));
  const current = parse(photo.updated_at);
  const analysis = parse(analysisCreatedAt);
  const created = parse(object.createdAt);
  const modified = parse(object.lastModified);
  const updated = object.updatedAt == null ? modified : parse(object.updatedAt);
  if (![old, current, analysis, created, modified, updated].every(Number.isFinite)) return false;
  return old < current && old <= analysis && Math.max(created, modified, updated) <= old - 1000;
}
