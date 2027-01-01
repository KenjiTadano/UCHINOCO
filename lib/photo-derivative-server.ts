import type { SupabaseClient } from "@supabase/supabase-js";
import { detectImageMimeType } from "./image-signature.ts";
import { PHOTO_IMAGE_BUCKET, ORIGINAL_PHOTO_BUCKET, PHOTO_IMAGE_DELIVERY, photoPreviewPath } from "./photo-image-delivery.ts";

export const MAX_DERIVATIVE_SOURCE_BYTES = 10 * 1024 * 1024;
export const MAX_DERIVATIVE_SOURCE_PIXELS = 64_000_000;
export const DERIVATIVE_BATCH_BUDGET_MS = 12_000;

type Kind = "thumbnail" | "preview";
export type RecoveryReason = "ready" | "not_requested" | "invalid_path" | "source_unavailable" | "invalid_source" | "encode_failed" | "store_failed";
type Result = { thumbnailPath: string | null; previewPath: string | null; thumbnailReason: RecoveryReason; previewReason: RecoveryReason };

export function derivativePaths(storagePath: string, userId: string, petId: string) {
  const parts = storagePath.split("/");
  const [owner, pet, year, month, name] = parts;
  const match = name?.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(jpg|png|webp)$/i);
  if (parts.length !== 5 || owner !== userId || pet !== petId || !/^\d{4}$/.test(year) || !/^(0[1-9]|1[0-2])$/.test(month) || !match) return null;
  const preview = photoPreviewPath(storagePath);
  if (!preview) return null;
  return { thumbnail: `${owner}/${pet}/${year}/${month}/${match[1]}.webp`, preview,
    mime: match[2].toLowerCase() === "jpg" ? "image/jpeg" : `image/${match[2].toLowerCase()}` };
}

/** Original data is read only. Only real WebP bytes with the existing size limit are returned. */
export async function encodeServerPhotoWebp(bytes: Uint8Array, kind: Kind) {
  const { default: sharp } = await import("sharp");
  const settings = PHOTO_IMAGE_DELIVERY[kind];
  for (const quality of [settings.quality, 60]) {
    const image = sharp(bytes, { limitInputPixels: MAX_DERIVATIVE_SOURCE_PIXELS, autoOrient: true, failOn: "warning", pages: 1 });
    const resized = kind === "thumbnail"
      ? image.resize(PHOTO_IMAGE_DELIVERY.thumbnail.width, PHOTO_IMAGE_DELIVERY.thumbnail.height, { fit: "cover", position: "centre" })
      : image.resize(PHOTO_IMAGE_DELIVERY.preview.maxDimension, PHOTO_IMAGE_DELIVERY.preview.maxDimension, { fit: "inside", withoutEnlargement: true });
    const encoded = await resized.webp({ quality, effort: 3 }).timeout({ seconds: 5 }).toBuffer();
    if (encoded.byteLength <= settings.maxSizeBytes && detectImageMimeType(encoded) === "image/webp") return encoded;
  }
  throw new Error("Derivative size limit");
}

/** Requires the authenticated caller's RLS client. No upsert, service key or arbitrary URL. */
export async function recoverStoredPhotoDerivatives(
  client: Pick<SupabaseClient, "storage">,
  input: { storagePath: string; userId: string; petId: string; thumbnail: boolean; preview: boolean },
  encode = encodeServerPhotoWebp,
): Promise<Result> {
  const result: Result = { thumbnailPath: null, previewPath: null, thumbnailReason: "not_requested", previewReason: "not_requested" };
  const paths = derivativePaths(input.storagePath, input.userId, input.petId);
  const requested = (["thumbnail", "preview"] as const).filter(kind => input[kind]);
  const setReason = (kind: Kind, reason: RecoveryReason) => { if (kind === "thumbnail") result.thumbnailReason = reason; else result.previewReason = reason; };
  const setReady = (kind: Kind, path: string) => { if (kind === "thumbnail") result.thumbnailPath = path; else result.previewPath = path; setReason(kind, "ready"); };
  if (!paths) { requested.forEach(kind => setReason(kind, "invalid_path")); return result; }
  if (!requested.length) return result;
  const derivatives = client.storage.from(PHOTO_IMAGE_BUCKET);
  async function exists(kind: Kind) {
    try {
      const info = await derivatives.info(paths![kind]);
      const size = Number(info.data?.size);
      return !info.error && info.data?.contentType === "image/webp" && Number.isSafeInteger(size) && size > 0 && size <= PHOTO_IMAGE_DELIVERY[kind].maxSizeBytes;
    } catch { return false; }
  }
  const missing: Kind[] = [];
  for (const kind of requested) {
    if (await exists(kind)) setReady(kind, paths[kind]); else missing.push(kind);
  }
  if (!missing.length) return result;
  let bytes: Uint8Array;
  try {
    const original = client.storage.from(ORIGINAL_PHOTO_BUCKET);
    const info = await original.info(input.storagePath);
    const size = Number(info.data?.size);
    if (info.error || !Number.isSafeInteger(size) || size <= 0 || size > MAX_DERIVATIVE_SOURCE_BYTES || info.data?.contentType !== paths.mime) {
      missing.forEach(kind => setReason(kind, "invalid_source")); return result;
    }
    const download = await original.download(input.storagePath);
    if (download.error || !download.data) { missing.forEach(kind => setReason(kind, "source_unavailable")); return result; }
    if (download.data.size !== size || download.data.size > MAX_DERIVATIVE_SOURCE_BYTES) { missing.forEach(kind => setReason(kind, "invalid_source")); return result; }
    bytes = new Uint8Array(await download.data.arrayBuffer());
    if (detectImageMimeType(bytes) !== paths.mime) { missing.forEach(kind => setReason(kind, "invalid_source")); return result; }
  } catch { missing.forEach(kind => setReason(kind, "source_unavailable")); return result; }
  for (const kind of missing) {
    let encoded: Uint8Array;
    try {
      encoded = await encode(bytes, kind);
      if (encoded.byteLength > PHOTO_IMAGE_DELIVERY[kind].maxSizeBytes || detectImageMimeType(encoded) !== "image/webp") throw new Error("Invalid WebP");
    } catch { setReason(kind, "encode_failed"); continue; }
    try {
      await derivatives.upload(paths[kind], Buffer.from(encoded), { contentType: "image/webp", cacheControl: PHOTO_IMAGE_DELIVERY[kind].cacheControl, upsert: false });
    } catch { /* A concurrent successful insertion is accepted only after verification. */ }
    if (await exists(kind)) setReady(kind, paths[kind]); else setReason(kind, "store_failed");
  }
  return result;
}
