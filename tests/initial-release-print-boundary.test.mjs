import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const prefix='app/(app)/pets/[petId]/album/[albumId]/';
function load(path) {
  const source=fs.readFileSync(path,'utf8');
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  const exports={};
  const forbidden=new Proxy(()=>{throw Error('UNEXPECTED_DEPENDENCY_CALL');},{get:()=>forbidden});
  vm.runInNewContext(compiled,{exports,require(name){
    if(name==='@/lib/release-scope')return {isPrintAvailable:()=>false,isCommerceAvailable:()=>false};
    if(name==='next/navigation')return {notFound(){throw Error('NOT_FOUND');}};
    return forbidden;
  },Response,Buffer,process:{env:{NODE_ENV:'test'}}},{timeout:1000});
  return exports;
}
test('initial release print gate is immutable OFF',()=>{
 const gate=load('lib/release-scope.ts');assert.equal(gate.isPrintAvailable(),false);
});
test('direct Print actions return disabled before auth, DB, rendering or Storage',async()=>{
 const actions=load(prefix+'print/actions.ts');
 for(const name of ['inspectAlbumPrint','generateAlbumPrint','startAlbumCheckout']){
   const result=await actions[name]('synthetic','synthetic');assert.equal(result.ok,false);assert.equal(result.href,null);
 }
});
test('PDF route rejects before reading attacker-controlled locator or using admin Storage',async()=>{
 const route=load(prefix+'print/file/route.ts');
 const result=await route.GET(new Request('http://localhost/print/file?fingerprint=untrusted'),{params:Promise.resolve({petId:'synthetic',albumId:'synthetic'})});
 assert.equal(result.status,404);
});
test('Print, product and checkout pages reject direct navigation before any dependency',async()=>{
 for(const path of ['print/page.tsx','product/page.tsx','checkout/page.tsx']){
   const page=load(prefix+path);
   await assert.rejects(()=>page.default({params:Promise.resolve({}),searchParams:Promise.resolve({})}),/NOT_FOUND/);
 }
});
test('checkout action rejects before Stripe or database mutation',async()=>{
 const action=load(prefix+'checkout/actions.ts');
 const result=await action.createCheckoutSession('synthetic','synthetic','synthetic',24,new FormData());assert.equal(typeof result.error,'string');
});

test('new subscription checkout is disabled without changing existing entitlements or billing management',async()=>{
 const gate=load('lib/release-scope.ts');assert.equal(gate.isCommerceAvailable(),false);
 const actions=load('app/(app)/plus/actions.ts');
 const result=await actions.startPlusCheckout({error:null},new FormData());assert.equal(typeof result.error,'string');
});
