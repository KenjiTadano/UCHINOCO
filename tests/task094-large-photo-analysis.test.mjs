import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { isSupportedAnalysisSourceSize, MAX_ANALYSIS_SOURCE_BYTES, canClaimAnalysis, hasScheduledAnalysisRetry, isTerminalAnalysisFailure } from "../lib/photo-analysis-policy.ts";

test("analysis admits the existing upload size range across the old 5 MiB boundary", () => {
  assert.equal(MAX_ANALYSIS_SOURCE_BYTES, 10 * 1024 * 1024);
  for (const bytes of [1, 5 * 1024 * 1024, 5 * 1024 * 1024 + 1, 7 * 1024 * 1024, MAX_ANALYSIS_SOURCE_BYTES]) {
    assert.equal(isSupportedAnalysisSourceSize(bytes), true);
  }
  for (const bytes of [0, -1, NaN, Infinity, 1.5, MAX_ANALYSIS_SOURCE_BYTES + 1]) {
    assert.equal(isSupportedAnalysisSourceSize(bytes), false);
  }
});

test("legacy size errors retry within the existing budget but new over-limit errors do not", () => {
  const now = Date.parse("2027-01-01T00:10:00Z");
  const legacy = { status: "failed", attempts: 1, updated_at: "2027-01-01T00:00:00Z", error_code: "image_too_large" };
  assert.equal(canClaimAnalysis(legacy, now), true);
  assert.equal(hasScheduledAnalysisRetry(legacy), true);
  assert.equal(isTerminalAnalysisFailure(legacy), false);
  assert.equal(canClaimAnalysis({ ...legacy, attempts: 3 }, now), false);
  assert.equal(canClaimAnalysis({ ...legacy, status: "completed" }, now), false);
  assert.equal(canClaimAnalysis({ ...legacy, updated_at: "2027-01-01T00:09:50Z" }, now), false);
  const terminal = { ...legacy, error_code: "image_exceeds_upload_limit" };
  assert.equal(canClaimAnalysis(terminal, now), false);
  assert.equal(hasScheduledAnalysisRetry(terminal), false);
  assert.equal(isTerminalAnalysisFailure(terminal), true);
  assert.equal(canClaimAnalysis({ ...legacy, error_code: "invalid_image_content" }, now), false);
});

test("all three analysis paths share the same bound and preserve original-byte analysis", async () => {
  const src = p => readFile(new URL("../" + p, import.meta.url), "utf8");
  const [initial, geometry, intelligence, upload] = await Promise.all([
    src("app/(app)/pets/[petId]/photos/[photoId]/actions.ts"),
    src("app/(app)/dev/smart-crop/actions.ts"),
    src("app/(app)/dev/photo-intelligence/actions.ts"),
    src("app/(app)/pets/[petId]/photos/actions.ts"),
  ]);
  assert.match(upload, /MAX_FILE_SIZE = 10 \* 1024 \* 1024/);
  for (const s of [initial, geometry, intelligence]) {
    assert.match(s, /isSupportedAnalysisSourceSize\((image|blob)\.size\)/);
    assert.match(s, /hasExpectedImageSignature/);
    assert.match(s, /\.download\(photo\.storage_path\)/);
    assert.doesNotMatch(s, /MAX_AI_IMAGE_SIZE|LARGE_IMAGE_SKIPPED/);
  }
  assert.match(initial, /markFailed\("image_exceeds_upload_limit"\)/);
  assert.match(geometry, /sourceFingerprint: fingerprint/);
  assert.match(intelligence, /sourceFingerprint: fingerprint/);
  assert.match(intelligence, /measureTechnicalQuality\(imageBytes, blob\.type\)/);
});
