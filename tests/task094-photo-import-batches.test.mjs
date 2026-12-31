import test from "node:test";
import assert from "node:assert/strict";
import { MAX_SELECTED_PHOTOS, PHOTO_UPLOAD_REQUEST_SIZE, PHOTO_UPLOAD_CONCURRENCY, photoUploadChunks } from "../lib/photo-upload-batch.ts";

test("100 selected photos use bounded ten-photo server requests in order", () => {
  const photos = Array.from({ length: MAX_SELECTED_PHOTOS }, (_, i) => i);
  const chunks = [...photoUploadChunks(photos, PHOTO_UPLOAD_REQUEST_SIZE)];
  assert.equal(MAX_SELECTED_PHOTOS, 100);
  assert.equal(chunks.length, 10);
  assert.ok(chunks.every(chunk => chunk.length === 10));
  assert.deepEqual(chunks.flat(), photos);
});
test("upload groups use at most two concurrent photos and keep the remainder", () => {
  const photos = [0,1,2,3,4];
  assert.deepEqual([...photoUploadChunks(photos, PHOTO_UPLOAD_CONCURRENCY)], [[0,1],[2,3],[4]]);
  assert.deepEqual([...photoUploadChunks([], 2)], []);
  assert.throws(() => [...photoUploadChunks(photos, 0)], RangeError);
});
