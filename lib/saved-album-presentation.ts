import type { EffectiveCover } from "./album-persistence/cover.ts";

type SavedAlbum = {
  title: string;
  cover_photo_id: string | null;
  created_at: string;
};

/** List and preview use the same effective (user-over-AI) cover values. */
export function savedAlbumPresentation(
  album: SavedAlbum,
  cover: EffectiveCover | undefined,
  firstPhotoId: string | undefined,
  generationMetadata: unknown,
) {
  const metadata = generationMetadata as Record<string, unknown> | null | undefined;
  const requested = metadata?.requested_body_pages;
  const bodyPages = typeof requested === "number" && [24, 48, 72].includes(requested) ? requested : null;
  const date = new Date(album.created_at);
  const createdLabel = Number.isNaN(date.valueOf()) ? "" : new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "numeric", day: "numeric",
  }).format(date);
  return {
    title: cover?.title.trim() || album.title || "アルバム",
    coverTitle: cover?.title ?? (album.title || "アルバム"),
    subtitle: cover?.subtitle ?? "",
    photoId: cover ? cover.photoId : album.cover_photo_id ?? firstPhotoId ?? null,
    bodyPages,
    createdLabel,
  };
}
