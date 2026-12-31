import assert from "node:assert/strict";
import test from "node:test";
import { createPhotoThumbnail, createPhotoPreview, createPhotoDerivatives } from "../lib/photo-thumbnail.ts";

test("browser decoder fallback produces WebP derivatives and revokes URLs", async (t) => {
  const original = Object.fromEntries(["createImageBitmap", "Image", "document"].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{for(const [key,desc] of Object.entries(original)) { if(desc) Object.defineProperty(globalThis,key,desc); else delete globalThis[key]; }});
  const revoked = [], draws = [];
  t.mock.method(URL,"createObjectURL",()=> "blob:test");
  t.mock.method(URL,"revokeObjectURL",url=>revoked.push(url));
  globalThis.createImageBitmap=async()=>{throw new Error("decoder unavailable");};
  class FakeImage {
    naturalWidth=800; naturalHeight=600;
    set src(value) { queueMicrotask(()=>this.onload()); }
  }
  globalThis.Image=FakeImage;
  globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({drawImage:(...args)=>draws.push(args)}),toBlob:cb=>cb(new Blob(["webp"],{type:"image/webp"}))})};
  const originalPhoto=new Blob(["photo"],{type:"image/jpeg"});
  assert.equal((await createPhotoThumbnail(originalPhoto)).type,"image/webp");
  assert.equal((await createPhotoPreview(originalPhoto)).type,"image/webp");
  assert.ok(draws[0][0] instanceof FakeImage);
  assert.deepEqual(draws[0].slice(1),[100,0,600,600,0,0,400,400]);
  assert.deepEqual(draws[1].slice(1),[0,0,800,600]);
  assert.deepEqual(revoked,["blob:test","blob:test"]);
  assert.equal(await originalPhoto.text(),"photo");
  let closed=0;
  globalThis.createImageBitmap=async()=>({width:800,height:600,close:()=>closed++});
  await createPhotoThumbnail(originalPhoto);
  assert.equal(closed,1);
  const derivatives = await createPhotoDerivatives(originalPhoto);
  assert.equal(derivatives.thumbnail.type, "image/webp");
  assert.equal(derivatives.preview.type, "image/webp");
  assert.equal(closed,2); // one decode for both derivatives
  assert.equal(revoked.length,2);
  globalThis.createImageBitmap=async()=>{throw new Error("unsupported");};
  globalThis.Image=class {set src(value) {queueMicrotask(()=>this.onerror());}};
  await assert.rejects(createPhotoThumbnail(originalPhoto),/decoding failed/);
  assert.equal(revoked.length,3);
});
