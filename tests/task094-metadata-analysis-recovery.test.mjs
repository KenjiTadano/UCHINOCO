import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { canRecoverMetadataOnlyAnalysis } from "../lib/photo-analysis/metadata-recovery.ts";
import { sourceFingerprint } from "../lib/photo-analysis/fingerprint.ts";

const photo = {storage_path:"owner/pet/photo.jpg", content_hash:"a".repeat(64), updated_at:"2027-01-01T01:05:00.000Z"};
const previous = {...photo, updated_at:"2027-01-01T01:00:00.000Z"};
const fingerprint = sourceFingerprint(previous);
const analysisTime = "2027-01-01T01:00:05.000Z";
const proof = {createdAt:"2027-01-01T00:59:00.000Z",lastModified:"2027-01-01T00:59:02.000Z"};
const recover = (p=photo, f=fingerprint, a=analysisTime, o=proof) => canRecoverMetadataOnlyAnalysis(p,f,a,o);
test("thumbnail metadata change reuses proven unchanged original",()=>assert.equal(recover(),true));
test("changed content hash, path, or absent hash refuses recovery",()=>{
  assert.equal(recover({...photo,content_hash:"b".repeat(64)}),false);
  assert.equal(recover({...photo,storage_path:"owner/pet/new.jpg"}),false);
  assert.equal(recover({...photo,content_hash:null}),false);
});
test("same claimed hash and path do not authorize replacement",()=>{
  assert.equal(recover(photo,fingerprint,analysisTime,{...proof,createdAt:"2027-01-01T01:03:00.000Z"}),false);
  assert.equal(recover(photo,fingerprint,analysisTime,{...proof,lastModified:"2027-01-01T01:03:00.000Z"}),false);
  assert.equal(recover(photo,fingerprint,analysisTime,{...proof,updatedAt:"2027-01-01T01:03:00.000Z"}),false);
});
test("missing, malformed, equal second or ambiguous timestamps fail closed",()=>{
  assert.equal(recover(photo,fingerprint,analysisTime,{...proof,lastModified:undefined}),false);
  assert.equal(recover(photo,fingerprint,analysisTime,{...proof,createdAt:"invalid"}),false);
  assert.equal(recover(photo,fingerprint,analysisTime,{...proof,lastModified:"2027-01-01T00:59:59.500Z"}),false);
  assert.equal(recover(photo,fingerprint,"2027-01-01T00:59:00.000Z"),false);
  assert.equal(recover(previous),false);
  assert.equal(recover(photo, "src2|"+fingerprint),false);
});
test("original strict fingerprint remains unchanged",()=>{
  assert.notEqual(sourceFingerprint(photo),fingerprint);
});
test("recovery is scoped and only uses existing immutable-success RPC in POST work",async()=>{
  const worker=await readFile("app/api/photo-analysis/route.ts","utf8");
  const restore=await readFile("lib/photo-analysis/restore-metadata.ts","utf8");
  assert.match(worker,/if \(run && work\)[\s\S]*?restoreMetadataOnlyAnalysis/);
  assert.match(worker,/restoreMetadataOnlyAnalysis[\s\S]*visionCalled: false/);
  for (const contract of [/\.eq\("uploader_user_id", userId\)/,/\.eq\("pets.owner_user_id", userId\)/,/\.eq\("result_status", "success"\)/,/\.eq\("analysis_version", version\)/,/\.from\("pet-photos"\)\.info\(photo.storage_path\)/,/sourceFingerprint\(fresh.data\) !== fingerprint/,/rpc\("save_photo_analysis_result"/,/p_result: previous.result/]) assert.match(restore,contract);
  assert.doesNotMatch(restore,/service_role|\.delete\(|\.update\(/);
});
