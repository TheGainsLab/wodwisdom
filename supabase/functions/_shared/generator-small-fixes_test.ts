// deno test supabase/functions/_shared/generator-small-fixes_test.ts --no-check --allow-read
//
// A re-planned month keeps its written weeks (2026-11-24). The other fixes
// this file covered were to checks and a repair loop that are gone
// (2026-12-02, form-check.ts): the week-count check, the plate check, and
// the rewriter's pass ceiling.
import { assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("a re-planned month keeps its written weeks, and the mix is counted on the re-planned ones", async () => {
  const gen = await Deno.readTextFile(new URL("../generate-program-v3/index.ts", import.meta.url));
  const replan = gen.slice(gen.indexOf("const fresh = await generateSkeletonWithAudits(tdi, PACK, undefined, replanDoc);"));
  const stored = replan.indexOf(".update({ skeleton, replanned_at");
  assertMatch(replan.slice(0, stored), /\.\.\.store\.skeleton\.weeks\.filter\(\(w\) => w\.week_num < weekNum\)/);
  assertMatch(replan, /withMixCheck\(supa, job, rs, \{ skeleton: finish\(fresh\), tdi, doc: replanDoc, fromWeek: weekNum, finish \}\)/);
  // No cardio block is planned for anyone, so there is nothing to strip.
  assertEquals(gen.includes("stripCardioBlocks"), false);
});
