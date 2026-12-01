/**
 * One member file, one set of reading lines, for every writer (stage 1,
 * 2026-12-01). These fail if a writer is again told about the member some
 * other way, or if what was removed comes back anywhere.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { computeMergedAvoidance } from "./build-writer-payload.ts";
import { buildComposerUserMessage } from "./metcon-composer.ts";
import { buildSurgicalUserMessage } from "./surgical-block-fix.ts";
import { HOW_TO_READ_THE_FILE, memberFileBlock } from "./writer-rules.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));
const FILE = "=== THEIR PROFILE ===\n- Injury note (whole, their words): \"MEMBER-WORDS\"";

Deno.test("every writer is sent the member's file followed by the same reading lines", () => {
  const block = memberFileBlock(FILE);
  assert(block.startsWith("=== THE MEMBER'S FILE ===\n=== THEIR PROFILE ==="));
  assert(block.endsWith(HOW_TO_READ_THE_FILE));
  // The four writers all build it with the one function.
  for (const f of ["./engine/pipeline.ts", "./metcon-composer.ts", "./surgical-block-fix.ts", "./block-writer.ts"]) {
    assert(read(f).includes("memberFileBlock("), `${f} does not send the member's file`);
  }
});

Deno.test("the composer and the rewriter are told about the member by the file and nothing else", () => {
  const composer = buildComposerUserMessage({
    slots: [], member_file: FILE, units: "lbs", vocabulary: [], previous_cycle_metcons: [], examples: "", articles: "", engine_training: null,
  } as Any);
  assert(composer.includes(memberFileBlock(FILE)));
  const payload: Any = { basics: { units: "kg" }, lifts: { back_squat: 987 }, vocabulary: ["Air Squat"], training_context: { injuries_structured: { do_not_program: ["LISTED"] } } };
  const block: Any = { block_type: "strength", movements: [{ movement: "Back Squat", sets: 5, reps: 5 }] };
  const rewriter = buildSurgicalUserMessage(payload, null, 1, 1, 0, block, ["x"], null, FILE);
  assert(rewriter.includes(memberFileBlock(FILE)));
  assert(rewriter.includes("All weights in kg."));
  for (const leaked of ["987", "LISTED", "do_not_program", "ATHLETE CONTEXT (slim"]) assert(!rewriter.includes(leaked), leaked);
});

Deno.test("what the reading lines replaced is gone from every function, not left beside them", () => {
  const files: string[] = [];
  const walk = (dir: URL) => {
    for (const e of Deno.readDirSync(dir)) {
      const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
      if (e.isDirectory) walk(u);
      else if (e.name.endsWith(".ts") && !e.name.endsWith("_test.ts")) files.push(u.pathname);
    }
  };
  walk(new URL("../", import.meta.url));
  const gone = [
    "restrictionsForPrompt", "athleteFileForWriter", "athleteWordsElsewhere", "ABSOLUTE RESTRICTIONS", "THIS ATHLETE'S FILE (yours to get right",
    "Never program:", "these outrank every other rule", "refreshAvoidListForBuild", "enforceInjuryConfirmationGuard", "INJURY_CONFIRMATION_ENFORCED", "machineRowM1",
  ];
  for (const f of files) {
    if (f.includes("/parse-injuries-constraints/")) continue; // the retired parser itself; nothing calls it
    const src = Deno.readTextFileSync(f);
    for (const g of gone) assert(!src.includes(g), `${f.split("/functions/")[1]} still has "${g}"`);
  }
  // Nothing calls the parser that made the list: not a build, not a profile save, not the coach's card.
  for (const f of files) {
    if (f.includes("/parse-injuries-constraints/")) continue;
    assert(!Deno.readTextFileSync(f).includes("functions/v1/parse-injuries-constraints"), f);
  }
  assert(!Deno.readTextFileSync(new URL("../../../src/pages/AthletePage.tsx", import.meta.url)).includes("parse-injuries-constraints"));
});

Deno.test("the avoid list is the equipment list only, whatever an AI or the member put in the old lists", () => {
  const merged = computeMergedAvoidance({
    equipment: { barbell: true, rower: false },
    injuries_structured: { summary: "AI SUMMARY", do_not_program: ["FROM-AI"], suggested_subs: [] } as Any,
    injuries_constraints_hash: "h",
    injuries_avoidance_confirmed: { do_not_program: ["FROM-CONFIRMATION"], confirmed_at: "x", confirmed_against_hash: "h" } as Any,
  });
  const list = merged.injuries_structured.do_not_program;
  assert(!list.includes("FROM-AI") && !list.includes("FROM-CONFIRMATION"));
  assert(list.length > 0, "movements that need the rower are still on it");
  assertEquals([...new Set(Object.values(merged.injuries_structured.blocked_by ?? {}))], ["equipment"]);
  assertEquals(merged.injuries_structured.summary, "");
});

Deno.test("the week writer: a member is written from their file; a gym class from its payload; both by the same lines", () => {
  const src = read("./engine/pipeline.ts");
  assert(src.includes("? `${memberFileBlock(memberFile)}\\n\\nTHE MOVEMENT LIST:\\n${JSON.stringify(payload.vocabulary_by_block ?? payload.vocabulary)}`"));
  assert(src.includes(": `ATHLETE PAYLOAD (JSON):\\n${JSON.stringify(fillPayload, null, 2)}\\n\\n${HOW_TO_READ_THE_FILE}`;"));
  const gen = read("../generate-program-v3/index.ts");
  assert(gen.includes("callWeekFill(payload, skeleton, weekNum, priorWeeks, evidence, PACK, weekMetcons, await memberFileFor(supa, job.user_id))"));
});
