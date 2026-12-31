export const MAX_ANALYSIS_ATTEMPTS = 3;
// Match the existing upload contract. The old 5 MiB gate was stricter than upload.
export const MAX_ANALYSIS_SOURCE_BYTES = 10 * 1024 * 1024;
export function isSupportedAnalysisSourceSize(bytes: number) {
  return Number.isSafeInteger(bytes) && bytes > 0 && bytes <= MAX_ANALYSIS_SOURCE_BYTES;
}
export const ANALYSIS_RETRY_DELAY_MS = 60_000;
export const ANALYSIS_STALE_MS = 30 * 60_000;

// Legacy image_too_large failures are retryable under the existing attempt budget.
// New over-limit failures are terminal; do not reset attempts or completed rows.
export const TERMINAL_ANALYSIS_ERRORS = ["storage_missing", "unsupported_image", "image_exceeds_upload_limit", "invalid_image_content"] as const;
export function isTerminalAnalysisError(code: string | null | undefined) {
  return TERMINAL_ANALYSIS_ERRORS.some((value) => value === code);
}

export function isTerminalAnalysisFailure(analysis: { status: string; attempts: number; error_code?: string | null }) {
  return ["pending", "failed", "processing"].includes(analysis.status) && (analysis.attempts >= MAX_ANALYSIS_ATTEMPTS || isTerminalAnalysisError(analysis.error_code));
}

export function hasScheduledAnalysisRetry(analysis: { status: string; attempts: number; error_code?: string | null }) {
  return (analysis.status === "failed" || analysis.status === "processing") && analysis.attempts < MAX_ANALYSIS_ATTEMPTS && !isTerminalAnalysisError(analysis.error_code);
}

export function canClaimAnalysis(analysis: { status: string; attempts: number; updated_at: string; error_code?: string | null }, now = Date.now()) {
  if (isTerminalAnalysisError(analysis.error_code) || analysis.attempts >= MAX_ANALYSIS_ATTEMPTS) return false;
  if (analysis.status === "pending") return true;
  const age = now - Date.parse(analysis.updated_at);
  return (analysis.status === "failed" && age >= ANALYSIS_RETRY_DELAY_MS) || (analysis.status === "processing" && age >= ANALYSIS_STALE_MS);
}
