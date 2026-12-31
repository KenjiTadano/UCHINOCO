import { PHOTO_IMAGE_DELIVERY } from "./photo-image-delivery.ts";

const THUMBNAIL_SIZE = PHOTO_IMAGE_DELIVERY.thumbnail.width;
const THUMBNAIL_QUALITY = PHOTO_IMAGE_DELIVERY.thumbnail.quality / 100;

type DecodedPhoto = { source: CanvasImageSource; width: number; height: number; release: () => void };

// Safari can reject createImageBitmap (or its orientation option) even for a
// photo that its regular image decoder supports. Keep original bytes intact.
async function decodePhoto(file: Blob): Promise<DecodedPhoto> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    } catch {
      // Fall back to the browser image decoder, not an unvalidated upload.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Photo decoding failed"));
      image.src = url;
    });
    if (!image.naturalWidth || !image.naturalHeight) throw new Error("Photo dimensions unavailable");
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function thumbnailFromDecoded(bitmap: DecodedPhoto) {
    const side = Math.min(bitmap.width, bitmap.height);
    const sourceX = (bitmap.width - side) / 2;
    const sourceY = (bitmap.height - side) / 2;
    const canvas = document.createElement("canvas");
    canvas.width = THUMBNAIL_SIZE;
    canvas.height = THUMBNAIL_SIZE;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable");
    context.drawImage(bitmap.source, sourceX, sourceY, side, side, 0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", THUMBNAIL_QUALITY));
    if (!blob || blob.type !== "image/webp" || blob.size <= 0 || blob.size > PHOTO_IMAGE_DELIVERY.thumbnail.maxSizeBytes) {
      throw new Error("Thumbnail conversion failed");
    }
    return blob;
}

async function previewFromDecoded(bitmap: DecodedPhoto) {
    const scale = Math.min(1, PHOTO_IMAGE_DELIVERY.preview.maxDimension / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable");
    context.drawImage(bitmap.source, 0, 0, canvas.width, canvas.height);
    for (const quality of [PHOTO_IMAGE_DELIVERY.preview.quality / 100, 0.72, 0.62]) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", quality));
      if (blob?.type === "image/webp" && blob.size > 0 && blob.size <= PHOTO_IMAGE_DELIVERY.preview.maxSizeBytes) return blob;
    }
    throw new Error("Preview conversion exceeded the storage limit");
}

export async function createPhotoThumbnail(file: Blob) {
  const bitmap = await decodePhoto(file);
  try { return await thumbnailFromDecoded(bitmap); } finally { bitmap.release(); }
}

export async function createPhotoPreview(file: Blob) {
  const bitmap = await decodePhoto(file);
  try { return await previewFromDecoded(bitmap); } finally { bitmap.release(); }
}

// Decode once, encode sequentially to limit mobile memory.
export async function createPhotoDerivatives(file: Blob, options = { thumbnail: true, preview: true }) {
  let bitmap: DecodedPhoto;
  try { bitmap = await decodePhoto(file); } catch { return { thumbnail: null, preview: null }; }
  try {
    const thumbnail = options.thumbnail ? await thumbnailFromDecoded(bitmap).catch(() => null) : null;
    const preview = options.preview ? await previewFromDecoded(bitmap).catch(() => null) : null;
    return { thumbnail, preview };
  } finally { bitmap.release(); }
}

export const PHOTO_THUMBNAIL_SIZE = THUMBNAIL_SIZE;
export const PHOTO_THUMBNAIL_QUALITY = THUMBNAIL_QUALITY;
