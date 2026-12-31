// UI selection limit is separate from the server request and network limits.
export const MAX_SELECTED_PHOTOS = 100;
export const PHOTO_UPLOAD_REQUEST_SIZE = 10;
export const PHOTO_UPLOAD_CONCURRENCY = 2;

export function* photoUploadChunks<T>(items: readonly T[], size: number): Generator<T[]> {
  if (!Number.isSafeInteger(size) || size <= 0) throw new RangeError("Invalid photo batch size");
  for (let offset = 0; offset < items.length; offset += size) {
    yield items.slice(offset, offset + size);
  }
}
