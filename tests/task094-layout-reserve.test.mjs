import assert from "node:assert/strict";
import { test } from "node:test";
import { albumReadiness, albumLayoutReservePending } from "../lib/album-readiness.ts";
const requestedAt="2027-01-01T00:00:00.000Z", now=Date.parse(requestedAt);
const intent={phase:"preparing",requestedAt,pageCount:24};
const r=(eligible,pending,total=47)=>albumReadiness({total,ready:eligible,pending,pages:24,eligible});
test("holds early generation at 12-15 eligible when pending sources remain",()=>{
  for(let i=12;i<=15;i++)assert.equal(albumLayoutReservePending(intent,r(i,30),now+1000),true);
});
test("unblocks at 16 eligible",()=>assert.equal(albumLayoutReservePending(intent,r(16,29),now+1000),false));
test("does not demand extra photos if none remain",()=>assert.equal(albumLayoutReservePending(intent,r(12,0,12),now+1000),false));
test("does not wait beyond two minutes",()=>assert.equal(albumLayoutReservePending(intent,r(14,30),now+120000),false));
test("does not interfere with existing generation or absent intent",()=>{
  assert.equal(albumLayoutReservePending({...intent,phase:"generating"},r(14,30),now+1000),false);
  assert.equal(albumLayoutReservePending(null,r(14,30),now+1000),false);
});
test("does not change the minimum or preparation status",()=>{
  assert.equal(r(12,0).state,"ready");assert.equal(r(11,3).state,"preparing");
  assert.equal(albumLayoutReservePending(intent,r(11,3),now+1000),false);
});
