/**
 * One member file, one set of reading lines, for every writer (stage 1,
 * 2026-12-01). These fail if a writer is again told about the member some
 * other way, or if what was removed comes back anywhere.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { computeMergedAvoidance } from "./build-writer-payload.ts";
import { buildComposerUserMessage } from "./metcon-composer.ts";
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
  for (const f of ["./engine/pipeline.ts", "./metcon-composer.ts", "./day-writer.ts"]) {
    assert(read(f).includes("memberFileBlock("), `${f} does not send the member's file`);
  }
});

Deno.test("the composer is told about the member by the file and nothing else", () => {
  const composer = buildComposerUserMessage({
    slots: [], member_file: FILE, units: "lbs", vocabulary: [], previous_cycle_metcons: [], examples: "", articles: "", engine_training: null,
  } as Any);
  assert(composer.includes(memberFileBlock(FILE)));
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
    const src = Deno.readTextFileSync(f);
    for (const g of gone) assert(!src.includes(g), `${f.split("/functions/")[1]} still has "${g}"`);
  }
  // The parser that made the list was deleted (2026-12-05), and nothing calls it: not a build, not a profile save, not the coach's card.
  for (const f of files) {
    assert(!Deno.readTextFileSync(f).includes("functions/v1/parse-injuries-constraints"), f);
  }
  assert(!Deno.readTextFileSync(new URL("../../../src/pages/AthletePage.tsx", import.meta.url)).includes("parse-injuries-constraints"));
});

Deno.test("the avoid list is the equipment list only, whatever an AI or the member put in the old lists", () => {
  // A profile row read before the old columns are dropped can still carry them.
  const merged = computeMergedAvoidance({
    equipment: { barbell: true, rower: false },
    injuries_structured: { summary: "AI SUMMARY", do_not_program: ["FROM-AI"], suggested_subs: [] },
    injuries_constraints_hash: "h",
    injuries_avoidance_confirmed: { do_not_program: ["FROM-CONFIRMATION"], confirmed_at: "x", confirmed_against_hash: "h" },
  } as Any);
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
  assert(gen.includes("callWeekFill(payload, skeleton, weekNum, priorWeeks, context, PACK, weekMetcons, await memberFileFor(supa, job, rs))"));
});

// 2026-12-06: the three columns the retired injury parser filled are frozen
// and are to be dropped. A reader that still names one would have its whole
// profile read refused by the database once they are gone.
Deno.test("nothing asks the database for the retired injury-list columns", async () => {
  const { MEMBER_PROFILE_COLUMNS } = await import("./member-record.ts");
  const { PROFILE_ON_FILE_COLUMNS } = await import("./profile-on-file.ts");
  const retired = ["injuries_structured", "injuries_constraints_hash", "injuries_avoidance_confirmed"];
  for (const col of retired) {
    assert(!(MEMBER_PROFILE_COLUMNS as readonly string[]).includes(col), `the member record still reads ${col}`);
    assert(!(PROFILE_ON_FILE_COLUMNS as readonly string[]).includes(col), `the profile block still lists ${col}`);
  }
  // No select anywhere names one: in the functions or on the website. A
  // select is a quoted, comma-separated list of column names.
  const inSelect = new RegExp(`["'\`][^"'\`\n]*\\b(${retired.join("|")})\\b[^"'\`\n]*,|,[^"'\`\n]*\\b(${retired.join("|")})\\b[^"'\`\n]*["'\`]`);
  const walk = (dir: URL, out: URL[] = []): URL[] => {
    for (const e of Deno.readDirSync(dir)) {
      const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
      if (e.isDirectory) { if (e.name !== "node_modules") walk(u, out); }
      else if (/\.(ts|tsx)$/.test(e.name) && !/_test\.ts$|\.test\.tsx?$/.test(e.name)) out.push(u);
    }
    return out;
  };
  const files = [...walk(new URL("../", import.meta.url)), ...walk(new URL("../../../src/", import.meta.url))];
  assert(files.length > 300, `expected the functions and the site, found ${files.length} files`);
  for (const f of files) {
    for (const line of Deno.readTextFileSync(f).split("\n")) {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue; // a comment
      assert(!inSelect.test(line), `${f.pathname.split("/wodwisdom/")[1]} names a retired column in a column list: ${line.trim().slice(0, 120)}`);
    }
  }
});
