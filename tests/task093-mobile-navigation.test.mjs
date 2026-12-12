import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";

const authCoreSource = fs.readFileSync(new URL("../lib/request-auth-core.ts", import.meta.url), "utf8");
const authCoreJs = ts.transpileModule(authCoreSource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { verifiedUserId } = await import(`data:text/javascript;base64,${Buffer.from(authCoreJs).toString("base64")}`);

test("verified request user accepts only a UUID", () => {
  const id = "018f3b86-52d2-7d8f-8f0b-7d216f9ddc34";
  assert.equal(verifiedUserId(id), id);
  assert.equal(verifiedUserId("attacker-supplied"), null);
  assert.equal(verifiedUserId(null), null);
});

test("proxy strips client auth header and replaces it from verified claims", () => {
  const source = fs.readFileSync(new URL("../lib/supabase/proxy.ts", import.meta.url), "utf8");
  assert.match(source, /requestHeaders\.delete\(VERIFIED_USER_HEADER\)/);
  assert.match(source, /supabase\.auth\.getClaims\(\)/);
  assert.match(source, /data\?\.claims\?\.sub/);
  assert.match(source, /requestHeaders\.set\(VERIFIED_USER_HEADER, userId\)/);
});

test("navigation paths avoid eager candidate layout generation and global refresh", () => {
  const home = fs.readFileSync(new URL("../app/(app)/home/page.tsx", import.meta.url), "utf8");
  const runner = fs.readFileSync(new URL("../app/(app)/_components/ai-analysis-runner.tsx", import.meta.url), "utf8");
  assert.match(home, /loadPassiveCandidateSummary/);
  assert.doesNotMatch(home, /preparePassiveCandidate/);
  assert.doesNotMatch(runner, /router\.refresh\(\)/);
});

test("pet-context bottom navigation skips selector redirect hops", () => {
  const source = fs.readFileSync(new URL("../app/(app)/_components/bottom-navigation.tsx", import.meta.url), "utf8");
  assert.match(source, /contextPetId \? `\/pets\/\$\{contextPetId\}` : "\/memories"/);
  assert.match(source, /contextPetId \? `\/pets\/\$\{contextPetId\}\/search` : "\/search"/);
  assert.match(source, /contextPetId \? `\/pets\/\$\{contextPetId\}\/album` : "\/album"/);
  assert.match(source, /`\/pets\/\$\{contextPetId\}\/photos\/new`/);
});
