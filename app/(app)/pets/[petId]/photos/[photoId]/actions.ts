"use server";

import { canClaimAnalysis, MAX_ANALYSIS_ATTEMPTS, ANALYSIS_STALE_MS, isSupportedAnalysisSourceSize } from "@/lib/photo-analysis-policy";
import OpenAI from "openai";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { parseTokyoLocalDateTime } from "@/lib/photo-timeline";
import { createClient } from "@/lib/supabase/server";

export type AnalyzePhotoState = {
  success: boolean;
  message: string | null;
};

export type PhotoMutationState = {
  success: boolean;
  message: string | null;
};

export type TakenAtMutationState = PhotoMutationState & {
  value: string;
};

export type DeletePhotoState = {
  success: boolean;
  message: string | null;
};

const PROMPT_VERSION = "photo-analysis-v1";
const DEFAULT_VISION_MODEL = "gpt-4o";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);
const ACTIVITIES = new Set([
  "散歩",
  "睡眠",
  "食事",
  "遊び",
  "お出かけ",
  "抱っこ",
  "その他",
]);
const SCENES = new Set([
  "室内",
  "公園",
  "道路",
  "海",
  "山",
  "カフェ",
  "車内",
  "その他",
]);
const EMOTIONS = new Set(["リラックス", "楽しそう", "眠そう", "不明"]);

type PhotoAnalysis = {
  description: string;
  tags: string[];
  activity: string;
  scene: string;
  emotion: string;
  contains_pet: boolean;
};

const PHOTO_ANALYSIS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    description: {
      type: "string",
      description: "写真から確認できる内容の簡潔な日本語説明",
    },
    tags: {
      type: "array",
      items: { type: "string" },
    },
    activity: {
      type: "string",
      enum: Array.from(ACTIVITIES),
    },
    scene: {
      type: "string",
      enum: Array.from(SCENES),
    },
    emotion: {
      type: "string",
      enum: Array.from(EMOTIONS),
    },
    contains_pet: { type: "boolean" },
  },
  required: [
    "description",
    "tags",
    "activity",
    "scene",
    "emotion",
    "contains_pet",
  ],
} as const;

const ANALYSIS_PROMPT = `
この写真を、ペットの思い出アルバム用に日本語で分析してください。
写真に写っている事実だけを簡潔に説明し、判断できない情報は作らないでください。
動物の感情は表情や姿勢から明確に推測できる場合だけ候補を選び、それ以外は「不明」にしてください。
健康状態、病気、品種、個体識別を断定しないでください。
タグは検索しやすい短い日本語を最大10件にしてください。
`.trim();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAnalysis(value: string): PhotoAnalysis | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }

  const description =
    typeof parsed.description === "string" ? parsed.description.trim() : "";
  const tags = Array.isArray(parsed.tags)
    ? parsed.tags.map((tag) => (typeof tag === "string" ? tag.trim() : ""))
    : [];
  if (
    description.length === 0 ||
    description.length > 500 ||
    tags.length > 10 ||
    tags.some((tag) => tag.length === 0 || tag.length > 30) ||
    new Set(tags).size !== tags.length ||
    typeof parsed.activity !== "string" ||
    !ACTIVITIES.has(parsed.activity) ||
    typeof parsed.scene !== "string" ||
    !SCENES.has(parsed.scene) ||
    typeof parsed.emotion !== "string" ||
    !EMOTIONS.has(parsed.emotion) ||
    typeof parsed.contains_pet !== "boolean"
  ) {
    return null;
  }

  return {
    description,
    tags,
    activity: parsed.activity,
    scene: parsed.scene,
    emotion: parsed.emotion,
    contains_pet: parsed.contains_pet,
  };
}

function hasExpectedImageSignature(mimeType: string, bytes: Uint8Array) {
  if (mimeType === "image/jpeg") {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === "image/png") {
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return signature.every((byte, index) => bytes[index] === byte);
  }
  if (mimeType === "image/webp") {
    return (
      String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
    );
  }
  return false;
}

function errorState(message: string): AnalyzePhotoState {
  return { success: false, message };
}

function logPhotoMutationFailure(
  stage: string,
  error: { code?: string; message?: string } | null,
  affectedRow: boolean,
) {
  console.error("Photo mutation failed", {
    stage,
    code: error?.code ?? null,
    message: error?.message ?? null,
    affected_row: affectedRow,
  });
}

function logPhotoDeletionFailure(
  stage: string,
  error: { code?: string; error?: string; message?: string } | null,
  photoId: string,
  storageDeleted: boolean,
  databaseDeleted: boolean,
) {
  console.error("Photo deletion failed", {
    stage,
    code: error?.code ?? error?.error ?? null,
    message: error?.message ?? null,
    photo_id: photoId,
    storage_deleted: storageDeleted,
    database_deleted: databaseDeleted,
  });
}

function isMissingStorageObject(error: {
  code?: string;
  error?: string;
  message?: string;
}) {
  return error.code === "NoSuchKey" || error.error === "NoSuchKey";
}

async function getOwnedPhotoContext(petId: string, photoId: string) {
  const supabase = await createClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError || !user) {
    logPhotoMutationFailure("authorization_get_user", userError, false);
    return null;
  }

  if (!UUID_PATTERN.test(petId) || !UUID_PATTERN.test(photoId)) {
    logPhotoMutationFailure("authorization_invalid_identifier", null, false);
    return null;
  }

  const [petResult, photoResult] = await Promise.all([
    supabase
      .from("pets")
      .select("id, owner_user_id")
      .eq("id", petId)
      .maybeSingle(),
    supabase
      .from("photos")
      .select("id, pet_id, uploader_user_id, storage_path, thumbnail_path, favorite")
      .eq("id", photoId)
      .eq("pet_id", petId)
      .eq("uploader_user_id", user.id)
      .maybeSingle(),
  ]);
  const pet = petResult.data;
  const photo = photoResult.data;

  if (petResult.error || !pet) {
    logPhotoMutationFailure("authorization_pet_lookup", petResult.error, false);
  }
  if (photoResult.error || !photo) {
    logPhotoMutationFailure(
      "authorization_photo_lookup",
      photoResult.error,
      false,
    );
  }

  if (
    petResult.error ||
    photoResult.error ||
    !pet ||
    !photo ||
    photo.pet_id !== pet.id ||
    photo.uploader_user_id !== user.id
  ) {
    if (pet && photo && !petResult.error && !photoResult.error) {
      logPhotoMutationFailure("authorization_ownership_check", null, false);
    }
    return null;
  }

  return { supabase, user, photo };
}

async function getDeletablePhotoContext(petId: string, photoId: string) {
  const supabase = await createClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user || !UUID_PATTERN.test(petId) || !UUID_PATTERN.test(photoId)) return null;
  const [petResult, photoResult] = await Promise.all([
    supabase.from("pets").select("id,owner_user_id").eq("id", petId).maybeSingle(),
    supabase.from("photos").select("id,pet_id,uploader_user_id,storage_path,thumbnail_path,favorite").eq("id", photoId).eq("pet_id", petId).maybeSingle(),
  ]);
  const pet = petResult.data;
  const photo = photoResult.data;
  if (petResult.error || photoResult.error || !pet || !photo || photo.pet_id !== pet.id) return null;
  if (photo.uploader_user_id !== user.id && pet.owner_user_id !== user.id) return null;
  return { supabase, user, pet, photo };
}

function revalidatePhotoPages(petId: string, photoId: string) {
  revalidatePath(`/pets/${petId}`);
  revalidatePath(`/pets/${petId}/photos/${photoId}`);
  revalidatePath(`/pets/${petId}/search`);
  revalidatePath("/home");
}

function revalidatePhotoRelationPages(primaryPetId: string, photoId: string, targetPetId: string) {
  revalidatePath(`/pets/${primaryPetId}/photos/${photoId}`);
  for (const petId of new Set([primaryPetId, targetPetId])) {
    revalidatePath(`/pets/${petId}`);
    revalidatePath(`/pets/${petId}/favorites`);
    revalidatePath(`/pets/${petId}/search`);
  }
  revalidatePath("/search");
}

async function mutatePhotoPet(
  operation: "add_photo_pet" | "remove_photo_pet",
  primaryPetId: string,
  photoId: string,
  targetPetId: string,
): Promise<PhotoMutationState> {
  const failure = operation === "add_photo_pet"
    ? "ペットを追加できませんでした。"
    : "関連を解除できませんでした。";
  try {
    if (!UUID_PATTERN.test(targetPetId) || targetPetId === primaryPetId) {
      return { success: false, message: failure };
    }
    // Preserve the existing primary-route/uploader boundary before calling the
    // RPC, which independently checks uploader + primary owner + target owner.
    const context = await getOwnedPhotoContext(primaryPetId, photoId);
    if (!context) return { success: false, message: failure };
    const { error } = await context.supabase.rpc(operation, {
      p_photo_id: context.photo.id,
      p_pet_id: targetPetId,
    });
    if (error) return { success: false, message: failure };
  } catch {
    return { success: false, message: failure };
  }
  revalidatePhotoRelationPages(primaryPetId, photoId, targetPetId);
  return {
    success: true,
    message: operation === "add_photo_pet" ? "ペットを追加しました。" : "関連を解除しました。",
  };
}

export async function addPhotoPet(primaryPetId: string, photoId: string, targetPetId: string) {
  return mutatePhotoPet("add_photo_pet", primaryPetId, photoId, targetPetId);
}

export async function removePhotoPet(primaryPetId: string, photoId: string, targetPetId: string) {
  return mutatePhotoPet("remove_photo_pet", primaryPetId, photoId, targetPetId);
}

const FUTURE_TOLERANCE_MILLISECONDS = 5 * 60 * 1000;

export async function updatePhotoTakenAt(
  petId: string,
  photoId: string,
  _previousState: TakenAtMutationState,
  formData: FormData,
): Promise<TakenAtMutationState> {
  void _previousState;
  const input = formData.get("taken_at");
  const value = typeof input === "string" ? input.trim() : "";
  const context = await getOwnedPhotoContext(petId, photoId);

  if (!context) {
    logPhotoMutationFailure("taken_at_authorization", null, false);
    return {
      success: false,
      message: "撮影日時の更新に失敗しました。",
      value,
    };
  }

  const takenAt = parseTokyoLocalDateTime(value);
  if (!takenAt) {
    return {
      success: false,
      message: "正しい撮影日時を入力してください。",
      value,
    };
  }
  if (takenAt.getTime() > Date.now() + FUTURE_TOLERANCE_MILLISECONDS) {
    return {
      success: false,
      message: "未来の撮影日時は指定できません。",
      value,
    };
  }

  const isoTakenAt = takenAt.toISOString();
  const { error: updateError } = await context.supabase
    .from("photos")
    .update({ taken_at: isoTakenAt })
    .eq("id", context.photo.id)
    .eq("pet_id", petId)
    .eq("uploader_user_id", context.user.id);

  if (updateError) {
    logPhotoMutationFailure("taken_at_update", updateError, false);
    return {
      success: false,
      message: "撮影日時の更新に失敗しました。",
      value,
    };
  }

  const { data: updatedPhoto, error: verifyError } = await context.supabase
    .from("photos")
    .select("id, taken_at")
    .eq("id", context.photo.id)
    .eq("pet_id", petId)
    .eq("uploader_user_id", context.user.id)
    .maybeSingle();
  const takenAtWasUpdated = updatedPhoto?.taken_at
    ? new Date(updatedPhoto.taken_at).getTime() === takenAt.getTime()
    : false;

  if (verifyError || !takenAtWasUpdated) {
    logPhotoMutationFailure(
      "taken_at_verify",
      verifyError,
      takenAtWasUpdated,
    );
    return {
      success: false,
      message: "撮影日時の更新に失敗しました。",
      value,
    };
  }

  revalidatePhotoPages(petId, photoId);
  return {
    success: true,
    message: "撮影日時を更新しました。",
    value,
  };
}

export async function updatePhotoCaption(
  petId: string,
  photoId: string,
  _previousState: PhotoMutationState,
  formData: FormData,
): Promise<PhotoMutationState> {
  void _previousState;

  const captionValue = formData.get("caption");
  if (typeof captionValue !== "string") {
    return { success: false, message: "キャプションを確認してください。" };
  }

  const caption = captionValue.trim();
  if (caption.length > 500) {
    return {
      success: false,
      message: "キャプションは500文字以内で入力してください。",
    };
  }

  const context = await getOwnedPhotoContext(petId, photoId);
  if (!context) {
    logPhotoMutationFailure("caption_authorization", null, false);
    return { success: false, message: "キャプションの更新に失敗しました。" };
  }

  const { error: updateError } = await context.supabase
    .from("photos")
    .update({ caption: caption || null })
    .eq("id", context.photo.id)
    .eq("pet_id", petId)
    .eq("uploader_user_id", context.user.id);

  if (updateError) {
    logPhotoMutationFailure("caption_update", updateError, false);
    return { success: false, message: "キャプションの更新に失敗しました。" };
  }

  const { data: updatedPhoto, error: verifyError } = await context.supabase
    .from("photos")
    .select("id, caption")
    .eq("id", context.photo.id)
    .eq("pet_id", petId)
    .eq("uploader_user_id", context.user.id)
    .maybeSingle();
  const captionWasUpdated =
    Boolean(updatedPhoto) && updatedPhoto?.caption === (caption || null);

  if (verifyError || !captionWasUpdated) {
    logPhotoMutationFailure(
      "caption_verify",
      verifyError,
      captionWasUpdated,
    );
    return { success: false, message: "キャプションの更新に失敗しました。" };
  }

  revalidatePhotoPages(petId, photoId);
  return { success: true, message: "キャプションを更新しました。" };
}

export async function togglePhotoFavorite(
  petId: string,
  photoId: string,
  _previousState: PhotoMutationState,
  _formData: FormData,
): Promise<PhotoMutationState> {
  void _previousState;
  void _formData;

  const context = await getOwnedPhotoContext(petId, photoId);
  if (!context) {
    logPhotoMutationFailure("favorite_authorization", null, false);
    return { success: false, message: "お気に入りの更新に失敗しました。" };
  }

  const nextFavorite = !context.photo.favorite;
  const { error: updateError } = await context.supabase
    .from("photos")
    .update({ favorite: nextFavorite })
    .eq("id", context.photo.id)
    .eq("pet_id", petId)
    .eq("uploader_user_id", context.user.id);

  if (updateError) {
    logPhotoMutationFailure("favorite_update", updateError, false);
    return { success: false, message: "お気に入りの更新に失敗しました。" };
  }

  const { data: updatedPhoto, error: verifyError } = await context.supabase
    .from("photos")
    .select("id, favorite")
    .eq("id", context.photo.id)
    .eq("pet_id", petId)
    .eq("uploader_user_id", context.user.id)
    .maybeSingle();
  const favoriteWasUpdated =
    Boolean(updatedPhoto) && updatedPhoto?.favorite === nextFavorite;

  if (verifyError || !favoriteWasUpdated) {
    logPhotoMutationFailure(
      "favorite_verify",
      verifyError,
      favoriteWasUpdated,
    );
    return { success: false, message: "お気に入りの更新に失敗しました。" };
  }

  revalidatePhotoPages(petId, photoId);
  return {
    success: true,
    message: nextFavorite
      ? "お気に入りに追加しました。"
      : "お気に入りから外しました。",
  };
}

export async function deletePhoto(
  petId: string,
  photoId: string,
  _previousState: DeletePhotoState,
  _formData: FormData,
): Promise<DeletePhotoState> {
  void _previousState;
  void _formData;

  const context = await getDeletablePhotoContext(petId, photoId);
  if (!context) {
    logPhotoDeletionFailure(
      "authorization",
      null,
      photoId,
      false,
      false,
    );
    return { success: false, message: "写真の削除に失敗しました。もう一度お試しください。" };
  }

  const { supabase, photo } = context;

  // Guard: block deletion if photo is referenced by a paid order snapshot.
  // order_photos rows only exist for paid orders (created inside mark_order_paid).
  const { count: orderedCount } = await supabase
    .from("order_photos")
    .select("id", { count: "exact", head: true })
    .eq("photo_id", photo.id);

  if ((orderedCount ?? 0) > 0) {
    return {
      success: false,
      message: "この写真はご注文済みのアルバムに含まれているため削除できません。",
    };
  }

  const pathParts = photo.storage_path.split("/");
  const fileName = pathParts.at(-1);
  const folder = pathParts.slice(0, -1).join("/");
  const storagePathIsOwned =
    pathParts.length === 5 &&
    pathParts[0] === photo.uploader_user_id &&
    pathParts[1] === petId &&
    /^\d{4}$/.test(pathParts[2] ?? "") &&
    /^(0[1-9]|1[0-2])$/.test(pathParts[3] ?? "") &&
    /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(jpg|png|webp)$/i.test(
      fileName ?? "",
    ) &&
    Boolean(folder) &&
    Boolean(fileName);
  const thumbnailPathIsOwned =
    !photo.thumbnail_path ||
    (photo.thumbnail_path ===
      `${pathParts[0]}/${pathParts[1]}/${pathParts[2]}/${pathParts[3]}/${fileName?.replace(/\.(jpg|png|webp)$/i, ".webp")}`);

  if (!storagePathIsOwned || !thumbnailPathIsOwned || !fileName) {
    logPhotoDeletionFailure(
      "storage_path_validation",
      null,
      photo.id,
      false,
      false,
    );
    return { success: false, message: "写真の削除に失敗しました。もう一度お試しください。" };
  }

  const { error: databaseError } = await supabase
    .from("photos")
    .delete()
    .eq("id", photo.id)
    .eq("pet_id", petId);
  if (databaseError) {
    logPhotoDeletionFailure(
      "database_delete",
      databaseError,
      photo.id,
      false,
      false,
    );
    return { success: false, message: "写真の削除に失敗しました。もう一度お試しください。" };
  }

  const { data: remainingPhoto, error: verifyError } = await supabase
    .from("photos")
    .select("id")
    .eq("id", photo.id)
    .eq("pet_id", petId)
    .maybeSingle();
  const databaseDeleted = !remainingPhoto && !verifyError;

  if (!databaseDeleted) {
    logPhotoDeletionFailure(
      "database_delete_verify",
      verifyError,
      photo.id,
      false,
      false,
    );
    return { success: false, message: "写真の削除に失敗しました。もう一度お試しください。" };
  }

  const { error: storageError } = await supabase.storage
    .from("pet-photos")
    .remove([photo.storage_path]);
  if (storageError && !isMissingStorageObject(storageError)) {
    logPhotoDeletionFailure(
      "storage_cleanup_after_database_delete",
      storageError,
      photo.id,
      false,
      true,
    );
  }
  if (photo.thumbnail_path) {
    const { error: thumbnailError } = await supabase.storage
      .from("pet-photo-thumbnails")
      .remove([photo.thumbnail_path]);
    if (thumbnailError && !isMissingStorageObject(thumbnailError)) {
      logPhotoDeletionFailure(
        "thumbnail_cleanup_after_database_delete",
        thumbnailError,
        photo.id,
        !storageError,
        true,
      );
    }
  }

  revalidatePath(`/pets/${petId}`);
  revalidatePath(`/pets/${petId}/search`);
  revalidatePath(`/pets/${petId}/album`);
  revalidatePath(`/pets/${petId}/favorites`);
  revalidatePath("/home");
  redirect(`/pets/${petId}`);
}

export async function analyzePhoto(
  petId: string,
  photoId: string,
  _previousState: AnalyzePhotoState,
  _formData: FormData,
): Promise<AnalyzePhotoState> {
  void _previousState;
  void _formData;

  if (!UUID_PATTERN.test(petId) || !UUID_PATTERN.test(photoId)) {
    return errorState("写真を確認できませんでした。");
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError || !user) {
    return errorState("ログイン状態を確認してください。");
  }

  const [petResult, photoResult] = await Promise.all([
    supabase
      .from("pets")
      .select("id, owner_user_id")
      .eq("id", petId)
      .maybeSingle(),
    supabase
      .from("photos")
      .select("id, pet_id, uploader_user_id, storage_path")
      .eq("id", photoId)
      .eq("pet_id", petId)
      .eq("uploader_user_id", user.id)
      .maybeSingle(),
  ]);
  const pet = petResult.data;
  const photo = photoResult.data;
  if (
    petResult.error ||
    photoResult.error ||
    !pet ||
    !photo ||
    photo.pet_id !== pet.id ||
    photo.uploader_user_id !== user.id
  ) {
    return errorState("写真を確認できませんでした。");
  }

  const client = supabase;
  const { data: existing, error: existingError } = await client
    .from("photo_ai_analyses")
    .select("id, status, attempts, updated_at, error_code")
    .eq("photo_id", photo.id)
    .maybeSingle();
  if (existingError) {
    return errorState("AI解析を開始できませんでした。");
  }
  if (existing?.status === "completed") {
    return errorState("この写真はすでにAI解析済みです。");
  }
  // The row version and attempt number fence off late responses from an old claim.
  if (existing?.status === "processing" &&
      Date.now() - Date.parse(existing.updated_at) >= ANALYSIS_STALE_MS &&
      existing.attempts >= MAX_ANALYSIS_ATTEMPTS) {
    await client.from("photo_ai_analyses")
      .update({ status: "failed", error_code: "retry_limit_reached" })
      .eq("id", existing.id).eq("status", "processing")
      .eq("attempts", existing.attempts).eq("updated_at", existing.updated_at);
    return errorState("写真の整理を停止しました。");
  }
  if (existing && !canClaimAnalysis(existing)) {
    return errorState("現在は再試行できません。自動再試行は最大3回までです。");
  }

  const attempt = (existing?.attempts ?? 0) + 1;
  const claim = existing
    ? client.from("photo_ai_analyses")
        .update({ status: "processing", attempts: attempt, error_code: null })
        .eq("id", existing.id).eq("status", existing.status)
        .eq("attempts", existing.attempts).eq("updated_at", existing.updated_at)
    : client.from("photo_ai_analyses")
        .insert({ photo_id: photo.id, status: "processing", attempts: attempt,
          prompt_version: PROMPT_VERSION });
  const { data: claimed, error: claimError } = await claim.select("id").maybeSingle();
  if (claimError || !claimed) {
    // Includes deletion races and another runner winning the unique photo_id insert.
    return errorState("この写真は現在整理できません。");
  }
  const analysisId = claimed.id;

  async function markFailed(errorCode: string) {
    await client.from("photo_ai_analyses")
      .update({ status: "failed", error_code: errorCode })
      .eq("id", analysisId).eq("status", "processing").eq("attempts", attempt);
    revalidatePath("/pets/" + petId + "/photos/" + photoId);
  }

  const apiKey = process.env.OPENAI_API_KEY?.trim();
  const configuredModel =
    process.env.OPENAI_VISION_MODEL?.trim() || DEFAULT_VISION_MODEL;
  if (!apiKey) {
    await markFailed("configuration_missing");
    return errorState("AI解析の設定が完了していません。");
  }

  try {
    const { data: image, error: downloadError } = await supabase.storage
      .from("pet-photos")
      .download(photo.storage_path);
    if (downloadError || !image || image.size <= 0) {
      await markFailed(downloadError && isMissingStorageObject(downloadError)
        ? "storage_missing" : "storage_download_failed");
      return errorState("写真を読み込めませんでした。");
    }
    if (!ALLOWED_MIME_TYPES.has(image.type)) {
      await markFailed("unsupported_image");
      return errorState("この画像形式はAI解析に対応していません。");
    }
    if (!isSupportedAnalysisSourceSize(image.size)) {
      await markFailed("image_exceeds_upload_limit");
      return errorState("AI解析できる画像サイズは10MBまでです。");
    }

    let imageBytes: Uint8Array;
    try {
      imageBytes = new Uint8Array(await image.arrayBuffer());
    } catch {
      await markFailed("image_read_failed");
      return errorState("写真を読み込めませんでした。");
    }
    if (!hasExpectedImageSignature(image.type, imageBytes.slice(0, 12))) {
      await markFailed("invalid_image_content");
      return errorState("画像の内容を確認できませんでした。");
    }

    const openai = new OpenAI({
      apiKey,
      timeout: 45_000,
      maxRetries: 0,
    });
    const imageDataUrl = `data:${image.type};base64,${Buffer.from(imageBytes).toString("base64")}`;
    const response = await openai.responses.create({
      model: configuredModel,
      store: false,
      max_output_tokens: 600,
      instructions: ANALYSIS_PROMPT,
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: "この思い出写真を指定されたJSON Schemaに従って解析してください。",
            },
            {
              type: "input_image",
              image_url: imageDataUrl,
              detail: "low",
            },
          ],
        },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "uchinoco_photo_analysis",
          description: "ペットの思い出写真から確認できる情報",
          strict: true,
          schema: PHOTO_ANALYSIS_SCHEMA,
        },
      },
    });
    const parsed = parseAnalysis(response.output_text);
    if (!parsed) {
      await markFailed("invalid_structured_output");
      return errorState("AI解析結果を確認できませんでした。再試行してください。");
    }

    const { data: completed, error: completeError } = await client
      .from("photo_ai_analyses")
      .update({
        status: "completed",
        description: parsed.description,
        tags: parsed.tags,
        activity: parsed.activity,
        scene: parsed.scene,
        emotion: parsed.emotion,
        contains_pet: parsed.contains_pet,
        model: response.model || configuredModel,
        prompt_version: PROMPT_VERSION,
        error_code: null,
        analyzed_at: new Date().toISOString(),
      })
      .eq("id", analysisId)
      .eq("status", "processing")
      .eq("attempts", attempt)
      .select("id")
      .maybeSingle();
    if (completeError || !completed) {
      await markFailed("database_update_failed");
      return errorState("AI解析結果を保存できませんでした。");
    }

    revalidatePath(`/pets/${petId}/photos/${photoId}`);
    revalidatePath("/search");
    revalidatePath("/pets/" + petId + "/search");
    revalidatePath("/home");
    revalidatePath("/memories");
    return { success: true, message: "写真を整理しました。" };
  } catch (error) {
    if (error instanceof OpenAI.APIError) {
      console.error("OpenAI API request failed", {
        status: error.status,
        code: error.code,
        type: error.type,
        ...(error.requestID ? { request_id: error.requestID } : {}),
      });
    }

    const errorCode =
      error instanceof Error && error.name.toLowerCase().includes("timeout")
        ? "openai_timeout"
        : "openai_request_failed";
    await markFailed(errorCode);
    return errorState("AI解析に失敗しました。時間をおいて再度お試しください。");
  }
}
