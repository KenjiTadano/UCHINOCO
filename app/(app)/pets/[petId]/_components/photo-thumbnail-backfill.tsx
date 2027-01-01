"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { hasMatchingImageSignature } from "@/lib/image-signature";
import { createPhotoDerivatives } from "@/lib/photo-thumbnail";
import { PHOTO_IMAGE_DELIVERY } from "@/lib/photo-image-delivery";
import { createClient } from "@/lib/supabase/client";
import { finalizeThumbnailBackfill, prepareThumbnailBackfillBatch, recoverExistingPhotoDerivatives, refreshThumbnailBackfillViews } from "../thumbnail-backfill-actions";

type Progress = {
  processed: number;
  total: number;
  succeeded: number;
  failed: number;
};

export function PhotoThumbnailBackfill({ petId, initialPendingCount }: { petId: string; initialPendingCount: number | null }) {
  const mounted = useRef(true);
  const running = useRef(false);
  const abortController = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortController.current?.abort();
    };
  }, []);

  async function startBackfill() {
    if (running.current || !mounted.current) return;
    running.current = true;
    setPending(true);
    setMessage(null);
    setError(null);
    let cursor: { createdAt: string; id: string } | null = null;
    let processed = 0;
    let succeeded = 0;
    let changed = 0;
    let failed = 0;
    let total = initialPendingCount ?? 0;

    try {
      while (mounted.current && document.visibilityState === "visible") {
        const batch = await prepareThumbnailBackfillBatch(petId, cursor);
        if (!mounted.current || document.visibilityState !== "visible") break;
        if (!batch.success) {
          throw new Error(batch.message ?? "対象の写真を取得できませんでした。");
        }
        if (cursor === null) {
          total = batch.remainingCount;
        }
        failed += batch.failedCount;
        processed += batch.failedCount;
        setProgress({ processed, total, succeeded, failed });

        if (batch.items.length === 0) {
          if (!batch.nextCursor) break;
          cursor = batch.nextCursor;
          continue;
        }

        for (const item of batch.items) {
          if (!mounted.current || document.visibilityState !== "visible") break;
          if (item.previewReady && !item.needsThumbnail) {
            succeeded += 1;
            processed += 1;
            setProgress({ processed, total, succeeded, failed });
            continue;
          }
          if (!item.originalSignedUrl) {
            failed += 1;
            processed += 1;
            setProgress({ processed, total, succeeded, failed });
            continue;
          }
          const controller = new AbortController();
          abortController.current = controller;
          try {
            if (!item.originalSignedUrl) throw new Error("元画像を取得できませんでした。");
            const response = await fetch(item.originalSignedUrl, {
              signal: controller.signal,
              cache: "no-store",
            });
            if (!response.ok) throw new Error("元画像を取得できませんでした。");
            const original = await response.blob();
            if (!mounted.current) break;
            const { thumbnail, preview } = await createPhotoDerivatives(original, { thumbnail: item.needsThumbnail, preview: !item.previewReady });
            if ((item.needsThumbnail && !thumbnail) || (!item.previewReady && !preview)) throw new Error("表示用画像を作成できませんでした。");
            if (thumbnail && !(await hasMatchingImageSignature(thumbnail, "image/webp"))) throw new Error("サムネイルを作成できませんでした。");
            if (preview && !(await hasMatchingImageSignature(preview, "image/webp"))) throw new Error("PREVIEWを作成できませんでした。");

            if (!mounted.current) break;
            const storage = createClient().storage.from("pet-photo-thumbnails");
            const [thumbnailUpload, previewUpload] = await Promise.all([
              thumbnail && item.thumbnailPath && item.thumbnailToken ? storage.uploadToSignedUrl(item.thumbnailPath, item.thumbnailToken, thumbnail, { contentType: "image/webp", cacheControl: PHOTO_IMAGE_DELIVERY.thumbnail.cacheControl, upsert: false }) : Promise.resolve({ error: null }),
              preview && item.previewToken ? storage.uploadToSignedUrl(item.previewPath, item.previewToken, preview, { contentType: "image/webp", cacheControl: PHOTO_IMAGE_DELIVERY.preview.cacheControl, upsert: false }) : Promise.resolve({ error: null }),
            ]);
            void thumbnailUpload;
            void previewUpload;

            if (!mounted.current) break;
            const finalized = await finalizeThumbnailBackfill(petId, item.photoId);
            if (!finalized.success) {
              throw new Error(finalized.message ?? "PREVIEWの保存に失敗しました。");
            }
            succeeded += 1;
            changed += 1;
          } catch (cause) {
            if (cause instanceof DOMException && cause.name === "AbortError") break;
            if (!mounted.current || document.visibilityState !== "visible") break;
            try {
              const recovered = await recoverExistingPhotoDerivatives(petId, item.photoId);
              if (recovered.success) { succeeded += 1; changed += 1; }
              else failed += 1;
            } catch { failed += 1; }
          } finally {
            abortController.current = null;
            processed += 1;
            if (mounted.current) {
              setProgress({ processed, total, succeeded, failed });
            }
          }
          await new Promise<void>((resolve) => setTimeout(resolve, 1000));
        }

        if (!mounted.current || document.visibilityState !== "visible" || !batch.nextCursor) break;
        cursor = batch.nextCursor;
      }

      if (mounted.current) {
        const completed = document.visibilityState === "visible" && processed >= total && failed === 0;
        if (completed) {
          try { sessionStorage.setItem(`uchinoco:derivative-scan:${petId}`, JSON.stringify({ total, checkedAt: Date.now() })); } catch { /* optional session hint */ }
        }
        setMessage(completed ? "表示用画像の準備が完了しました。" : "残りの写真は次回の表示時に自動で準備します。");
        if (changed > 0) await refreshThumbnailBackfillViews(petId);
      }
    } catch (cause) {
      if (mounted.current) {
        setError(cause instanceof Error ? cause.message : "写真の軽量化に失敗しました。もう一度お試しください。");
      }
    } finally {
      running.current = false;
      if (mounted.current) setPending(false);
    }
  }

  const startAutomatically = useEffectEvent(() => {
    if (initialPendingCount === 0 || running.current || document.visibilityState !== "visible") return;
    try {
      const previous = JSON.parse(sessionStorage.getItem(`uchinoco:derivative-scan:${petId}`) ?? "null") as { total: number; checkedAt: number } | null;
      if (initialPendingCount !== null && previous?.total === initialPendingCount && Date.now() - previous.checkedAt < 10 * 60_000) return;
    } catch { /* continue if storage is unavailable */ }
    void startBackfill();
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") timer = setTimeout(() => startAutomatically(), 5000);
    };
    schedule();
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("online", schedule);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("online", schedule);
    };
  }, [petId, initialPendingCount]);

  if (!pending && !error && !message) return null;
  return (
    <div className="app-help" role="status" aria-live="polite">
      {pending ? `表示用画像を自動で準備中${progress ? `（${progress.processed} / ${progress.total}枚）` : ""}。このまま写真を見ることができます。` : error ? "表示用画像の準備を次回の表示時に再試行します。" : message}
    </div>
  );
}
