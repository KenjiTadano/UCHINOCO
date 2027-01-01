import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { encodeServerPhotoWebp, recoverStoredPhotoDerivatives, derivativePaths, MAX_DERIVATIVE_SOURCE_BYTES } from "../lib/photo-derivative-server.ts";
import { createPhotoDerivatives } from "../lib/photo-thumbnail.ts";
import { readFileSync } from "node:fs";

const userId="11111111-1111-4111-8111-111111111111", petId="22222222-2222-4222-8222-222222222222";
const path=`${userId}/${petId}/2027/01/33333333-3333-4333-8333-333333333333.jpg`;
const input={storagePath:path,userId,petId,thumbnail:true,preview:true};
const paths=derivativePaths(path,userId,petId);
const source=await sharp({create:{width:2400,height:1800,channels:3,background:"#d9ae92"}}).jpeg().toBuffer();

function storage({uploadFails=false,invalidSource=false,already=false}={}) {
  const objects=new Map([[path, source]]);
  if(already) objects.set(paths.thumbnail,Buffer.from(awaitedWebp));
  const calls=[];
  return {objects,calls,storage:{from(bucket){return {
    async info(key){calls.push(["info",bucket,key]);const data=objects.get(key);return data?{data:{size:invalidSource&&key===path?MAX_DERIVATIVE_SOURCE_BYTES+1:data.length,contentType:key===path?"image/jpeg":"image/webp"},error:null}:{data:null,error:{}};},
    async download(key){calls.push(["download",bucket,key]);return {data:new Blob([objects.get(key)]),error:null};},
    async upload(key,data,options){calls.push(["upload",bucket,key,options]); if(uploadFails)return {error:{}}; if(objects.has(key))return {error:{}}; objects.set(key,Buffer.from(data));return {error:null};}
  };}}};
}
const awaitedWebp=await encodeServerPhotoWebp(source,"thumbnail");
test("server encodes actual WebP, square thumbnail and full-frame preview, source remains unchanged",async()=>{
  const backup=Buffer.from(source);
  const thumb=await sharp(awaitedWebp).metadata();
  const preview=await sharp(await encodeServerPhotoWebp(source,"preview")).metadata();
  assert.deepEqual([thumb.format,thumb.width,thumb.height],["webp",400,400]);
  assert.deepEqual([preview.format,preview.width,preview.height],["webp",1600,1200]);
  assert.deepEqual(source,backup);
});
test("EXIF orientation respected by preview",async()=>{
  const rotated=await sharp({create:{width:900,height:600,channels:3,background:"red"}}).jpeg().withMetadata({orientation:6}).toBuffer();
  const info=await sharp(await encodeServerPhotoWebp(rotated,"preview")).metadata();
  assert.deepEqual([info.width,info.height],[600,900]);
});
test("missing WebPs are recovered from one private source download without overwrite",async()=>{
  const c=storage();const r=await recoverStoredPhotoDerivatives(c,input);
  assert.equal(r.thumbnailPath,paths.thumbnail);assert.equal(r.previewPath,paths.preview);
  assert.equal(c.calls.filter(x=>x[0]==="download").length,1);
  for(const call of c.calls.filter(x=>x[0]==="upload")){assert.equal(call[1],"pet-photo-thumbnails");assert.equal(call[3].upsert,false);}
  assert.deepEqual(c.objects.get(path),source);
});
test("valid existing derivative is not re-encoded or overwritten",async()=>{
  const c=storage({already:true});const r=await recoverStoredPhotoDerivatives(c,input);
  assert.equal(r.thumbnailReason,"ready");assert.ok(r.previewPath);
  assert.deepEqual(c.calls.filter(x=>x[0]==="upload").map(x=>x[2]),[paths.preview]);
});
test("wrong owner, oversized source and failed upload fail safely",async()=>{
  const wrong=storage();assert.equal((await recoverStoredPhotoDerivatives(wrong,{...input,userId:petId})).thumbnailReason,"invalid_path");assert.equal(wrong.calls.length,0);
  const big=storage({invalidSource:true});assert.equal((await recoverStoredPhotoDerivatives(big,input)).thumbnailReason,"invalid_source");assert.equal(big.calls.filter(x=>x[0]==="download").length,0);
  const bad=storage({uploadFails:true});const r=await recoverStoredPhotoDerivatives(bad,input);assert.equal(r.thumbnailPath,null);assert.equal(r.previewReason,"store_failed");assert.deepEqual(bad.objects.get(path),source);
});
test("invalid WebP bytes are never uploaded",async()=>{
  const c=storage();const r=await recoverStoredPhotoDerivatives(c,input,async()=>Buffer.from("png impostor"));
  assert.equal(r.thumbnailReason,"encode_failed");assert.equal(c.calls.filter(x=>x[0]==="upload").length,0);
});
test("browser returning PNG for WebP is detected explicitly",async(t)=>{
  const original=Object.fromEntries(["createImageBitmap","document"].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{for(const [key,d] of Object.entries(original)){if(d)Object.defineProperty(globalThis,key,d);else delete globalThis[key];}});
  globalThis.createImageBitmap=async()=>({width:800,height:600,close(){}});
  globalThis.document={createElement:()=>({getContext:()=>({drawImage(){}}),toBlob:cb=>cb(new Blob(["png"],{type:"image/png"}))})};
  const result=await createPhotoDerivatives(new Blob(["original"],{type:"image/jpeg"}));
  assert.equal(result.thumbnail,null);assert.equal(result.preview,null);assert.equal(result.thumbnailIssue,"webp_unsupported");assert.equal(result.previewIssue,"webp_unsupported");
});
test("intake uses bounded recovery before persisting original; legacy auto recovery uses owner scoped action",()=>{
  const action=readFileSync("app/(app)/pets/[petId]/photos/actions.ts","utf8");
  assert.match(action,/Date.now\(\) - intakeStartedAt < DERIVATIVE_BATCH_BUDGET_MS/);
  assert.ok(action.indexOf("await recoverStoredPhotoDerivatives")<action.indexOf('const { data: insertedPhoto, error: insertError }'));
  assert.match(action,/BROWSER_DERIVATIVE_ISSUES.has\(reported\)/);
  const backfill=readFileSync("app/(app)/pets/[petId]/thumbnail-backfill-actions.ts","utf8");
  const fallback=backfill.slice(backfill.indexOf("export async function recoverExistingPhotoDerivatives"));
  assert.match(fallback,/\.eq\("uploader_user_id", user.id\)/);
  assert.match(fallback,/await finalizeThumbnailBackfill\(petId, photoId\)/);
  const component=readFileSync("app/(app)/pets/[petId]/_components/photo-thumbnail-backfill.tsx","utf8");
  assert.match(component,/await recoverExistingPhotoDerivatives\(petId, item.photoId\)/);
});
