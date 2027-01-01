import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../supabase/database.types";
import { PHOTO_INTELLIGENCE_SEMANTIC, SUBJECT_GEOMETRY, SUBJECT_GEOMETRY_VERSION } from "./constants";
import { PHOTO_INTELLIGENCE_VERSION } from "../photo-intelligence/config";
import { sourceFingerprint } from "./fingerprint";
import { canRecoverMetadataOnlyAnalysis } from "./metadata-recovery";
import { parseStoredGeometry, parseStoredSemantic } from "./stored";

/** Rebind an unchanged original's successful result to the current metadata
 * revision. Keep the original result immutable; use the existing owner-checked
 * RPC and never bypass RLS. Any missing proof falls back to normal analysis.
 */
export async function restoreMetadataOnlyAnalysis(
  supabase: SupabaseClient<Database>,
  userId: string,
  work: { id: string; pet_id: string },
  geometryRequired: boolean,
): Promise<boolean> {
  try {
    const photoQuery = await supabase.from("photos")
      .select("id,pet_id,storage_path,content_hash,updated_at,pets!photos_pet_id_fkey!inner(owner_user_id)")
      .eq("id", work.id).eq("pet_id", work.pet_id)
      .eq("uploader_user_id", userId).eq("pets.owner_user_id", userId).maybeSingle();
    const photo = photoQuery.data;
    if (photoQuery.error || !photo?.content_hash) return false;
    const fingerprint = sourceFingerprint(photo);
    const analysisType = geometryRequired ? SUBJECT_GEOMETRY : PHOTO_INTELLIGENCE_SEMANTIC;
    const version = geometryRequired ? SUBJECT_GEOMETRY_VERSION : PHOTO_INTELLIGENCE_VERSION;
    const rows = await supabase.from("photo_analysis_results")
      .select("source_fingerprint,created_at,result")
      .eq("photo_id", photo.id).eq("analysis_type", analysisType)
      .eq("analysis_version", version).eq("result_status", "success")
      .neq("source_fingerprint", fingerprint)
      .order("created_at", { ascending: false }).limit(10);
    if (rows.error || !rows.data?.length) return false;
    const info = await supabase.storage.from("pet-photos").info(photo.storage_path);
    if (info.error || !info.data) {
      console.info("photoMetadataRecoverySkipped", { analysisType, reason: "storage_info_unavailable" });
      return false;
    }
    const metadata = info.data as unknown as Record<string, unknown>;
    const proof = { createdAt: metadata.createdAt ?? metadata.created_at, lastModified: metadata.lastModified ?? metadata.last_modified, updatedAt: metadata.updatedAt ?? metadata.updated_at };
    const previous = rows.data.find((row) => canRecoverMetadataOnlyAnalysis(photo, row.source_fingerprint, row.created_at, proof)
      && (geometryRequired ? parseStoredGeometry(row.result) : parseStoredSemantic(row.result)));
    if (!previous) {
      console.info("photoMetadataRecoverySkipped", { analysisType, reason: "identity_or_payload_unproven" });
      return false;
    }
    // Ensure the photo was not concurrently modified during the Storage check.
    const fresh = await supabase.from("photos").select("storage_path,content_hash,updated_at")
      .eq("id", photo.id).eq("pet_id", work.pet_id).eq("uploader_user_id", userId).maybeSingle();
    if (fresh.error || !fresh.data || sourceFingerprint(fresh.data) !== fingerprint) return false;
    const saved = await supabase.rpc("save_photo_analysis_result", {
      p_photo_id: photo.id,
      p_analysis_type: analysisType,
      p_analysis_version: version,
      p_source_fingerprint: fingerprint,
      p_result_status: "success",
      p_result: previous.result,
    });
    if (saved.error || !saved.data || typeof saved.data !== "object" || Array.isArray(saved.data)) {
      console.info("photoMetadataRecoverySkipped", { analysisType, reason: "save_unavailable" });
      return false;
    }
    const restored = saved.data.stored === true || saved.data.reason === "success_immutable";
    if (restored) console.info("photoMetadataAnalysisRecovered", { analysisType });
    return restored;
  } catch {
    return false;
  }
}
