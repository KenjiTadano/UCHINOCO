"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { loadUserEntitlements } from "@/lib/entitlements-server";
import { parseTokyoLocalDateTime } from "@/lib/photo-timeline";
import { PHOTO_IMAGE_DELIVERY, photoPreviewPath, rememberPhotoPreviewPresent } from "@/lib/photo-image-delivery";
import { albumCandidateTransition } from "@/lib/photo-intake";
import { analyticsEventKey, recordProductAnalyticsEvent } from "@/lib/product-analytics-server";
import { tokyoDateParts, tokyoRange } from "@/lib/uchinoco-now";
import { createClient } from "@/lib/supabase/server";
import { DERIVATIVE_BATCH_BUDGET_MS, recoverStoredPhotoDerivatives } from "@/lib/photo-derivative-server";

type PhotoMetadata = {
  clientId: string;
  mimeType: string;
  size: number;
  contentHash: string;
};

export type SignedPhotoUpload = {
  clientId: string;
  path: string;
  token: string;
  thumbnailPath: string;
  thumbnailToken: string;
  previewPath: string | null;
  previewToken: string | null;
  contentHash: string;
};

export type PreparePhotoUploadsResult = {
  success: boolean;
  message: string | null;
  uploads: SignedPhotoUpload[];
  failedCount: number;
  duplicateCount: number;
};

export type FinalizePhotoUploadsResult = {
  savedCount: number;
  failedCount: number;
  duplicateCount: number;
  batchId?: string;
  mediaReadyCount?: number;
  analysisQueuedCount?: number;
  candidateBefore?: number;
  candidateAfter?: number;
  candidateBecameReady?: boolean;
};

type FinalizePhotoUpload = {
  storagePath: string;
  thumbnailPath: string | null;
  previewPath?: string | null;
  clientThumbnailIssue?: string | null;
  clientPreviewIssue?: string | null;
  takenAt: string | null;
  favorite?: boolean;
  contentHash: string;
};

const BUCKET = "pet-photos";
const MAX_FILES = 10;
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_THUMBNAIL_SIZE = PHOTO_IMAGE_DELIVERY.thumbnail.maxSizeBytes;
const MAX_PREVIEW_SIZE = PHOTO_IMAGE_DELIVERY.preview.maxSizeBytes;
const FUTURE_TOLERANCE_MILLISECONDS = 5 * 60 * 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const BROWSER_DERIVATIVE_ISSUES = new Set(["decode_failed", "canvas_unavailable", "webp_unsupported", "encode_empty", "size_limit", "encode_failed", "signature_invalid", "upload_failed", "token_missing"]);
const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const EXTENSION_MIME_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function albumClient(client: Awaited<ReturnType<typeof createClient>>) {
  // Task 007 migration適用・型再生成までの一時的な型境界。
  return client as unknown as SupabaseClient;
}

function uploadYearMonth() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return { year: values.year, month: values.month };
}

function validMetadata(metadata: PhotoMetadata) {
  return UUID_PATTERN.test(metadata.clientId) && Boolean(IMAGE_EXTENSIONS[metadata.mimeType]) && Number.isSafeInteger(metadata.size) && metadata.size > 0 && metadata.size <= MAX_FILE_SIZE && SHA256_PATTERN.test(metadata.contentHash);
}

async function accessiblePet(client: SupabaseClient, petId: string) {
  const { data, error } = await client.from("pets").select("id, owner_user_id").eq("id", petId).maybeSingle();
  return !error && data ? data : null;
}

async function canUploadToPet(client: SupabaseClient, userId: string, petId: string) {
  const pet = await accessiblePet(client, petId);
  if (!pet) return false;
  if (pet.owner_user_id === userId) return true;
  const ownerEntitlements = await loadUserEntitlements(client, pet.owner_user_id);
  return ownerEntitlements.canUseFamilySharing;
}

async function cleanupUploadedPhoto(supabase: Awaited<ReturnType<typeof createClient>>, storagePath: string, thumbnailPath: string | null, previewPath: string | null = null) {
  await supabase.storage.from(BUCKET).remove([storagePath]);
  if (thumbnailPath) {
    await supabase.storage.from("pet-photo-thumbnails").remove([thumbnailPath]);
  }
  if (previewPath) await supabase.storage.from("pet-photo-thumbnails").remove([previewPath]);
}

async function countCurrentMonthPhotos(client: SupabaseClient, petId: string) {
  const parts = tokyoDateParts(new Date());
  const range = tokyoRange(parts.year, parts.month, 1, true);
  const { count, error } = await client
    .from("photos")
    .select("id", { count: "exact", head: true })
    .eq("pet_id", petId)
    .gte("timeline_at", range.start)
    .lt("timeline_at", range.end);
  return error ? null : (count ?? 0);
}

export async function preparePhotoUploads(petId: string, metadata: PhotoMetadata[]): Promise<PreparePhotoUploadsResult> {
  if (!UUID_PATTERN.test(petId) || !Array.isArray(metadata) || metadata.length === 0 || metadata.length > MAX_FILES || !metadata.every(validMetadata) || new Set(metadata.map((item) => item.clientId)).size !== metadata.length) {
    return {
      success: false,
      message: "選択した写真を確認してください。",
      uploads: [],
      failedCount: 0,
      duplicateCount: 0,
    };
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError || !user) {
    return {
      success: false,
      message: "ログイン状態を確認してください。",
      uploads: [],
      failedCount: 0,
      duplicateCount: 0,
    };
  }

  const client = albumClient(supabase);
  if (!(await canUploadToPet(client, user.id, petId))) {
    return {
      success: false,
      message: "このペットへの写真追加は現在利用できません。オーナーの共有設定を確認してください。",
      uploads: [],
      failedCount: 0,
      duplicateCount: 0,
    };
  }
  const { data: existing, error: duplicateError } = await client
    .from("photos")
    .select("content_hash")
    .eq("pet_id", petId)
    .in(
      "content_hash",
      metadata.map((item) => item.contentHash),
    );
  if (duplicateError) return { success: false, message: "写真の重複を確認できませんでした。", uploads: [], failedCount: 0, duplicateCount: 0 };
  const existingHashes = new Set((existing ?? []).flatMap((item) => (item.content_hash ? [item.content_hash as string] : [])));
  const newMetadata = metadata.filter((item) => !existingHashes.has(item.contentHash));
  const duplicateCount = metadata.length - newMetadata.length;
  const { year, month } = uploadYearMonth();
  const results = await Promise.all(
    newMetadata.map(async (item) => {
      const extension = IMAGE_EXTENSIONS[item.mimeType];
      const photoId = crypto.randomUUID();
      const path = `${user.id}/${petId}/${year}/${month}/${photoId}.${extension}`;
      const thumbnailPath = `${user.id}/${petId}/${year}/${month}/${photoId}.webp`;
      const previewPath = photoPreviewPath(path);
      const [original, thumbnail, preview] = await Promise.all([supabase.storage.from(BUCKET).createSignedUploadUrl(path), supabase.storage.from("pet-photo-thumbnails").createSignedUploadUrl(thumbnailPath), previewPath ? supabase.storage.from("pet-photo-thumbnails").createSignedUploadUrl(previewPath) : Promise.resolve({ data: null, error: null })]);

      return original.error || !original.data || thumbnail.error || !thumbnail.data
        ? null
        : {
            clientId: item.clientId,
            path,
            token: original.data.token,
            thumbnailPath,
            thumbnailToken: thumbnail.data.token,
            previewPath: preview?.data ? previewPath : null,
            previewToken: preview.data?.token ?? null,
            contentHash: item.contentHash,
          };
    }),
  );
  const uploads = results.filter((result): result is SignedPhotoUpload => result !== null);

  return {
    success: uploads.length > 0 || newMetadata.length === 0,
    message: uploads.length > 0 ? null : "選んだ写真はすべて保存済みです。",
    uploads,
    failedCount: newMetadata.length - uploads.length,
    duplicateCount,
  };
}

export async function finalizePhotoUploads(petId: string, uploads: FinalizePhotoUpload[]): Promise<FinalizePhotoUploadsResult> {
  const uploadCount = Array.isArray(uploads) ? uploads.length : 0;
  if (
    !UUID_PATTERN.test(petId) ||
    !Array.isArray(uploads) ||
    uploads.length === 0 ||
    uploads.length > MAX_FILES ||
    uploads.some(
      (upload) =>
        !upload ||
        typeof upload.storagePath !== "string" ||
        (upload.thumbnailPath !== null && typeof upload.thumbnailPath !== "string") ||
        (upload.previewPath != null && typeof upload.previewPath !== "string") ||
        (upload.takenAt !== null && typeof upload.takenAt !== "string") ||
        (upload.favorite !== undefined && typeof upload.favorite !== "boolean") ||
        !SHA256_PATTERN.test(upload.contentHash),
    ) ||
    new Set(uploads.map((upload) => upload.storagePath)).size !== uploads.length ||
    new Set(uploads.flatMap((upload) => (upload.thumbnailPath ? [upload.thumbnailPath] : []))).size !== uploads.filter((upload) => upload.thumbnailPath).length ||
    new Set(uploads.flatMap((upload) => (upload.previewPath ? [upload.previewPath] : []))).size !== uploads.filter((upload) => upload.previewPath).length
  ) {
    return { savedCount: 0, failedCount: uploadCount || 1, duplicateCount: 0 };
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError || !user) {
    return { savedCount: 0, failedCount: uploads.length, duplicateCount: 0 };
  }

  const client = albumClient(supabase);
  if (!(await canUploadToPet(client, user.id, petId))) {
    return { savedCount: 0, failedCount: uploads.length, duplicateCount: 0 };
  }
  const petContext = await accessiblePet(client, petId);

  let savedCount = 0;
  let failedCount = 0;
  let duplicateCount = 0;
  let mediaReadyCount = 0;
  let analysisQueuedCount = 0;
  const batchId = crypto.randomUUID();
  let clientThumbnailMissing = 0;
  let clientPreviewMissing = 0;
  let serverThumbnailRecovered = 0;
  let serverPreviewRecovered = 0;
  let recoveryDeferred = 0;
  const recoveryReasons: Record<string, number> = {};
  const browserReasons: Record<string, number> = {};
  const intakeStartedAt = Date.now();
  const candidateBefore = await countCurrentMonthPhotos(client, petId);

  for (const { storagePath, thumbnailPath, previewPath = null, clientThumbnailIssue, clientPreviewIssue, takenAt: takenAtInput, favorite = false, contentHash } of uploads) {
    const pathParts = storagePath.split("/");
    const [pathUserId, pathPetId, year, month, fileName] = pathParts;
    const fileMatch = fileName?.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(jpg|png|webp)$/i);
    const validPath = pathParts.length === 5 && pathUserId === user.id && pathPetId === petId && /^\d{4}$/.test(year ?? "") && /^(0[1-9]|1[0-2])$/.test(month ?? "") && Boolean(fileMatch);

    if (!validPath || !fileMatch) {
      failedCount += 1;
      continue;
    }

    const expectedThumbnailPath = `${pathUserId}/${pathPetId}/${year}/${month}/${fileMatch[1]}.webp`;
    const validThumbnailPath = thumbnailPath === null || thumbnailPath === expectedThumbnailPath;
    const expectedPreviewPath = photoPreviewPath(storagePath);
    const validPreviewPath = previewPath === null || previewPath === expectedPreviewPath;
    if (!validThumbnailPath || !validPreviewPath) {
      await cleanupUploadedPhoto(supabase, storagePath, thumbnailPath, previewPath);
      failedCount += 1;
      continue;
    }

    const takenAt = takenAtInput ? parseTokyoLocalDateTime(takenAtInput) : null;
    if ((takenAtInput && !takenAt) || (takenAt && takenAt.getTime() > Date.now() + FUTURE_TOLERANCE_MILLISECONDS)) {
      await cleanupUploadedPhoto(supabase, storagePath, thumbnailPath, previewPath);
      failedCount += 1;
      continue;
    }

    const folder = `${user.id}/${petId}/${year}/${month}`;
    const { data: objects, error: listError } = await supabase.storage.from(BUCKET).list(folder, { limit: 2, search: fileName });
    const photoObject = objects?.find((object) => object.name === fileName);
    const expectedMimeType = EXTENSION_MIME_TYPES[fileMatch[2].toLowerCase()];
    const storedSize = Number(photoObject?.metadata?.size);
    const storedMimeType = photoObject?.metadata?.mimetype;

    if (listError || !photoObject || !Number.isSafeInteger(storedSize) || storedSize <= 0 || storedSize > MAX_FILE_SIZE || storedMimeType !== expectedMimeType) {
      await cleanupUploadedPhoto(supabase, storagePath, thumbnailPath, previewPath);
      failedCount += 1;
      continue;
    }

    let confirmedThumbnailPath: string | null = null;
    if (thumbnailPath) {
      const thumbnailFolder = `${user.id}/${petId}/${year}/${month}`;
      const thumbnailName = `${fileMatch[1]}.webp`;
      const { data: thumbnailObjects, error: thumbnailListError } = await supabase.storage.from("pet-photo-thumbnails").list(thumbnailFolder, { limit: 2, search: thumbnailName });
      const thumbnailObject = thumbnailObjects?.find((object) => object.name === thumbnailName);
      const thumbnailSize = Number(thumbnailObject?.metadata?.size);
      if (!thumbnailListError && thumbnailObject && Number.isSafeInteger(thumbnailSize) && thumbnailSize > 0 && thumbnailSize <= MAX_THUMBNAIL_SIZE && thumbnailObject.metadata?.mimetype === "image/webp") {
        confirmedThumbnailPath = thumbnailPath;
      } else {
        await supabase.storage.from("pet-photo-thumbnails").remove([thumbnailPath]);
      }
    }

    let confirmedPreviewPath: string | null = null;
    if (previewPath) {
      const previewParts = previewPath.split("/");
      const previewName = previewParts.at(-1)!;
      const { data: previewObjects, error: previewListError } = await supabase.storage.from("pet-photo-thumbnails").list(previewParts.slice(0, -1).join("/"), { limit: 2, search: previewName });
      const previewObject = previewObjects?.find((object) => object.name === previewName);
      const previewSize = Number(previewObject?.metadata?.size);
      if (!previewListError && previewObject && Number.isSafeInteger(previewSize) && previewSize > 0 && previewSize <= MAX_PREVIEW_SIZE && previewObject.metadata?.mimetype === "image/webp") {
        confirmedPreviewPath = previewPath;
      } else {
        await supabase.storage.from("pet-photo-thumbnails").remove([previewPath]);
      }
    }

    // Missing/failed browser WebP must not prevent registration of the original.
    // Bound work per request; the automatic photo-list recovery handles the remainder.
    if (!confirmedThumbnailPath) clientThumbnailMissing += 1;
    if (!confirmedPreviewPath) clientPreviewMissing += 1;
    for (const [kind, missing, reported] of [
      ["thumbnail", !confirmedThumbnailPath, clientThumbnailIssue],
      ["preview", !confirmedPreviewPath, clientPreviewIssue],
    ] as const) {
      if (!missing) continue;
      const reason = typeof reported === "string" && BROWSER_DERIVATIVE_ISSUES.has(reported) ? reported : "unknown";
      const key = `${kind}:${reason}`;
      browserReasons[key] = (browserReasons[key] ?? 0) + 1;
    }
    if (!confirmedThumbnailPath || !confirmedPreviewPath) {
      if (Date.now() - intakeStartedAt < DERIVATIVE_BATCH_BUDGET_MS) {
        try {
          const recovered = await recoverStoredPhotoDerivatives(supabase, {
            storagePath, userId: user.id, petId, thumbnail: !confirmedThumbnailPath, preview: !confirmedPreviewPath,
          });
          if (recovered.thumbnailPath) { confirmedThumbnailPath = recovered.thumbnailPath; serverThumbnailRecovered += 1; }
          if (recovered.previewPath) { confirmedPreviewPath = recovered.previewPath; serverPreviewRecovered += 1; }
          for (const reason of [recovered.thumbnailReason, recovered.previewReason]) {
            if (reason !== "not_requested") recoveryReasons[reason] = (recoveryReasons[reason] ?? 0) + 1;
          }
        } catch { recoveryReasons.unexpected = (recoveryReasons.unexpected ?? 0) + 1; }
      } else recoveryDeferred += 1;
    }

    const { data: insertedPhoto, error: insertError } = await client
      .from("photos")
      .insert({
        pet_id: petId,
        uploader_user_id: user.id,
        storage_path: storagePath,
        thumbnail_path: confirmedThumbnailPath,
        taken_at: takenAt?.toISOString() ?? null,
        favorite: favorite === true,
        content_hash: contentHash,
      })
      .select("id")
      .single();

    if (insertError) {
      await cleanupUploadedPhoto(supabase, storagePath, confirmedThumbnailPath, confirmedPreviewPath);
      if (insertError.code === "23505") duplicateCount += 1;
      else failedCount += 1;
      continue;
    }

    savedCount += 1;
    if (confirmedThumbnailPath && confirmedPreviewPath) mediaReadyCount += 1;
    if (confirmedPreviewPath) rememberPhotoPreviewPresent(user.id, confirmedPreviewPath);
    // Photo registration has succeeded. Queue failure must never undo that success.
    // A persisted photo without an analysis is also discovered by the runner.
    try {
      if (insertedPhoto) {
        const queued = await supabase.from("photo_ai_analyses").upsert({ photo_id: insertedPhoto.id, status: "pending" }, { onConflict: "photo_id", ignoreDuplicates: true });
        if (!queued.error) analysisQueuedCount += 1;
      }
    } catch {
      // Retry discovery on the next authenticated visit; never delete the photo.
    }
  }

  if (savedCount > 0) {
    revalidatePath(`/pets/${petId}`);
    revalidatePath(`/pets/${petId}/album`);
    revalidatePath("/memories");
    revalidatePath("/home");
    if (petContext && petContext.owner_user_id !== user.id) {
      await recordProductAnalyticsEvent({
        supabase: client,
        userId: user.id,
        eventType: "family_photo_added",
        eventKey: await analyticsEventKey(`family-photo-batch:${batchId}`),
        eventData: { photo_count: savedCount },
      });
    }
  }

  const candidateAfter = candidateBefore == null
    ? null
    : await countCurrentMonthPhotos(client, petId);
  const transition = candidateBefore != null && candidateAfter != null
    ? albumCandidateTransition(candidateBefore, candidateAfter)
    : null;
  {
    // Fixed counters only: no user IDs, file names, storage paths, tokens or image bytes.
    console.info("Photo intake batch", {
      photoCount: uploads.length,
      clientThumbnailMissing,
      clientPreviewMissing,
      serverThumbnailRecovered,
      serverPreviewRecovered,
      recoveryDeferred,
      recoveryReasons,
      browserReasons,
      mediaReadyCount,
      analysisQueuedCount,
      analysisCalled: 0,
      analysisFailed: 0,
      candidateBefore,
      candidateAfter,
    });
  }
  return {
    savedCount,
    failedCount,
    duplicateCount,
    batchId,
    mediaReadyCount,
    analysisQueuedCount,
    candidateBefore: candidateBefore ?? undefined,
    candidateAfter: candidateAfter ?? undefined,
    candidateBecameReady: transition?.becameReady ?? false,
  };
}
