import assert from "node:assert/strict";
import { test } from "node:test";
import { recoverAnalysisBatch } from "../lib/photo-analysis/recovery-batch.ts";
const work = (id, geometryRequired = false, stage = "intelligence") => ({ photo: { id }, geometryRequired, stage });
test("recovers successive stages for the same photo and caps at six", async () => {
  const tasks = [work("a",true),work("a"),work("b",true),work("b"),work("c",true),work("c"),work("d")];
  const seen = [];
  const n = await recoverAnalysisBatch({ first: tasks.shift(), next: async () => tasks.shift() ?? null, restore: async w => { seen.push(w); return true; } });
  assert.equal(n,6); assert.equal(seen.length,6); assert.equal(tasks.length,1);
});
test("does not repeat the same stage", async () => {
  const a=work("a"); let calls=0;
  assert.equal(await recoverAnalysisBatch({first:a,next:async()=>a,restore:async()=>{calls++;return true;}}),1);
  assert.equal(calls,1);
});
test("does not consume unproven work",async()=>{
  let next=0;
  assert.equal(await recoverAnalysisBatch({first:work("a"),next:async()=>{next++;return null;},restore:async()=>false}),0);
  assert.equal(next,0);
});
test("never consumes ordinary semantic work",async()=>{
  assert.equal(await recoverAnalysisBatch({first:work("a"),next:async()=>work("b",false,"semantic"),restore:async()=>true}),1);
});
test("stops on deadline after a successful recovery",async()=>{
  let now=0,next=0;
  assert.equal(await recoverAnalysisBatch({first:work("a"),next:async()=>{next++;return null;},restore:async()=>{now=20000;return true;},now:()=>now}),1);
  assert.equal(next,0);
});
test("retains completed work if next lookup fails",async()=>{
  assert.equal(await recoverAnalysisBatch({first:work("a"),next:async()=>{throw Error("unavailable");},restore:async()=>true}),1);
});
