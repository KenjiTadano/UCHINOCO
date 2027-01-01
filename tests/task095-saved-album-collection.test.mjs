import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mapDraftCoverRow, resolveEffectiveCover } from "../lib/album-persistence/cover.ts";
import { savedAlbumPresentation } from "../lib/saved-album-presentation.ts";

const album = { title: "Original", cover_photo_id: "old", created_at: "2026-12-31T15:05:00Z", period_from: "1970-01-01" };
test("saved book uses the actual edited cover and Tokyo creation date, not the photo period", () => {
  const cover = resolveEffectiveCover(mapDraftCoverRow({ id: "c", draft_version_id: "d", ai_photo_id: "ai", user_photo_id: "edited", ai_title: "AI", user_title: "Edited", ai_subtitle: "AI date", user_subtitle: "Edited subtitle", ai_template_id: "simple", user_template_id: "polaroid", ai_color_id: "white", user_color_id: "sage" }));
  assert.deepEqual(savedAlbumPresentation(album, cover, "first", { requested_body_pages: 24 }), { title: "Edited", coverTitle: "Edited", subtitle: "Edited subtitle", photoId: "edited", bodyPages: 24, createdLabel: "2027/1/1" });
  assert.equal(cover.templateId, "polaroid");
  assert.equal(cover.colorId, "sage");
});
test("legacy album falls back to its stored cover or first photo, without guessing pages", () => {
  assert.equal(savedAlbumPresentation(album, undefined, "first", null).photoId, "old");
  assert.equal(savedAlbumPresentation({ ...album, cover_photo_id: null }, undefined, "first", {}).photoId, "first");
  assert.equal(savedAlbumPresentation(album, undefined, "first", { requested_body_pages: 13 }).bodyPages, null);
});
test("blank edited cover remains blank rather than silently substituting unrelated photos", () => {
  const cover = resolveEffectiveCover(mapDraftCoverRow({ id: "c", draft_version_id: "d", ai_title: "AI", user_title: "", ai_subtitle: "AI", user_subtitle: "" }));
  const presentation = savedAlbumPresentation(album, cover, "first", null);
  assert.equal(presentation.photoId, null);
  assert.equal(presentation.coverTitle, "");
  assert.equal(presentation.title, "Original");
  assert.equal(presentation.subtitle, "");
});
const page = readFileSync(new URL("../app/(app)/pets/[petId]/album/page.tsx", import.meta.url), "utf8");
test("collection is saved albums in creation order, independent of month and photo count", () => {
  assert.match(page, /\.from\("albums"\)[\s\S]*?\.order\("created_at", \{ ascending: false \}\)/);
  assert.match(page, /const savedBooks = albumList\.map/);
  assert.match(page, /savedBooks\.map\(\(\{ album, cover, presentation \}\)/);
  assert.match(page, /grid-cols-2/);
  assert.match(page, /<AlbumCoverBook/);
  assert.match(page, /templateId=\{cover\?\.templateId\}/);
  assert.match(page, /colorId=\{cover\?\.colorId\}/);
  assert.match(page, /prefetch=\{false\}/);
  assert.ok(page.indexOf("フォトブックコレクション") < page.indexOf("{photoCount === 0"));
  assert.doesNotMatch(page, /shelfMonths|list\.shelf-months|key: `album:\$\{album\.id\}`/);
});
test("generation success invalidates the collection before navigating", () => {
  const actions = readFileSync(new URL("../app/(app)/pets/[petId]/album/new/actions.ts", import.meta.url), "utf8");
  assert.match(actions, /revalidatePath\(`\/pets\/\$\{anchorPet\.id\}\/album`\);\s+if \(intentId\) return/);
  assert.match(actions, /revalidatePath\(`\/pets\/\$\{previous\.pet_id\}\/album`\);\s+return/);
});
