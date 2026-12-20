// deno test supabase/functions/_shared/place-metcons_test.ts --no-check --allow-read --allow-env
//
// ONE METCON WRITER (2026-12-02). The composer writes each metcon in its
// final saved form; code puts that block into the day unchanged; the week
// writer writes every other block and no metcon. Before this the week writer
// transcribed the composer's design, and 20 of 136 saved metcons came out as
// a different workout from the one designed.
import { assert, assertEquals } from "jsr:@std/assert";
import { buildEmitMetconMonthTool, type ComposedMetcon } from "./metcon-composer.ts";
import { metconComposerSystemPrompt } from "./metcon-composer-prompt.ts";
const METCON_COMPOSER_SYSTEM_PROMPT = metconComposerSystemPrompt("lbs");
import { weekWriterSystemPrompt } from "./v2-system-prompt.ts";
import { buildEmitWeekTool, buildMovementSchema } from "./v2-output-schema.ts";
import { metconBlockOf, placeComposedMetcons, slotsWithoutAPiece } from "./place-metcons.ts";
import { metconFormProblems } from "./compose-metcons.ts";
import { dayWriterSystemPrompt } from "./day-writer.ts";
import { WRITER_RULE_LOADS } from "./writer-rules.ts";
import { renderWeekSchemesInPlace } from "./compose-block-scheme.ts";
import { SCHEME_FORMAT_RULES, WEIGHT_FIELD_RULES, WORK_SPECIFIER_RULES } from "./row-rules.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));

const PIECE: ComposedMetcon = {
  week_num: 1, day_num: 2, format: "rft", scheme_format: { format: "rft", rounds: 3 }, stated_duration_minutes: 9,
  stimulus_note: "Fast and unbroken.", monostructural: false,
  movements: [
    { movement: "Power Clean", rep_scheme: [10, 10, 10], weight: 135, weight_unit: "lbs", on_barbell: true, counts_toward: "power_clean" },
    { movement: "Box Jump", rep_scheme: [15, 15, 15], scaling_note: "24-inch box", counts_toward: "none" },
    { movement: "Rowing", calories: 15, sets: 3, machine: "row", counts_toward: "none" },
  ],
};

Deno.test("the composer's form is the saved movement row: the same fields the week writer fills, and no design-only fields", () => {
  const piece = (buildEmitMetconMonthTool("kg").input_schema as Any).properties.metcons.items;
  const row = piece.properties.movements.items;
  const weekRow = buildMovementSchema("kg") as Any;
  // The percentage and its lift are offered since 2026-12-20: the app works a barbell weight out from them.
  const expected = Object.keys(weekRow.properties).filter((k) => k !== "cardio_modality").concat("machine").sort();
  assertEquals(Object.keys(row.properties).sort(), expected);
  // Field for field the same definition as the week writer's row.
  for (const k of ["rep_scheme", "calories", "distance", "distance_unit", "weight", "weight_unit", "on_barbell", "load_lift", "target_pct_1rm", "counts_toward", "scaling_note", "max_effort", "sets"]) {
    assertEquals(row.properties[k], weekRow.properties[k], k);
  }
  assertEquals(row.required, ["movement", "counts_toward"]);
  assertEquals(row.properties.weight_unit.enum, ["kg"]);
  for (const gone of ["prescription", "load_class", "load_band"]) assertEquals(gone in row.properties, false, gone);
  assertEquals("block_scheme" in piece.properties, false);
  assertEquals(piece.properties.scheme_format.properties.format.enum, ["amrap", "emom", "rft", "for_time", "intervals"]);
  assert(piece.required.includes("scheme_format"));
});

Deno.test("a composed metcon becomes the day's block with every number and name as the composer wrote it", () => {
  const block: Any = metconBlockOf(PIECE);
  assertEquals(block.block_type, "metcon");
  assertEquals(block.scheme_format, { format: "rft", rounds: 3 });
  assertEquals([block.block_notes, block.stimulus_note], ["Fast and unbroken.", "Fast and unbroken."]);
  // Each row is the composer's row, minus only its machine flag (a count's input, not part of a saved row).
  assertEquals(block.movements, PIECE.movements.map(({ machine: _m, ...row }) => row));
  // The piece itself is not altered.
  assertEquals(PIECE.movements[2].machine, "row");
});

Deno.test("the metcon goes where the plan put it in the day's order; a day with no composed piece is left as written", () => {
  const b = (t: string) => ({ block_type: t, movements: [{ movement: t }] });
  const week: Any = { week_num: 1, days: [
    { day_num: 1, blocks: [b("warm-up"), b("skills"), b("strength"), b("accessory"), b("cool-down")] },
    { day_num: 2, blocks: [b("warm-up"), b("skills"), b("strength"), b("accessory"), b("cool-down")] },
    // The week writer's form offers no metcon; if one arrives anyway it is replaced, never kept beside the composer's.
    { day_num: 3, blocks: [b("warm-up"), b("strength"), b("metcon"), b("mobility"), b("cool-down")] },
  ] };
  const plan = [
    { day_num: 2, block_types: ["warm-up", "skills", "strength", "accessory", "metcon", "cool-down"] },
    { day_num: 3, block_types: ["warm-up", "strength", "metcon", "mobility", "cool-down"] },
  ];
  const day1 = JSON.stringify(week.days[0]);
  placeComposedMetcons(week, [PIECE, { ...PIECE, day_num: 3 }, { ...PIECE, week_num: 2, day_num: 1 }], plan);
  assertEquals(JSON.stringify(week.days[0]), day1);
  assertEquals(week.days[1].blocks.map((x: Any) => x.block_type), ["warm-up", "skills", "strength", "accessory", "metcon", "cool-down"]);
  assertEquals(week.days[2].blocks.map((x: Any) => x.block_type), ["warm-up", "strength", "metcon", "mobility", "cool-down"]);
  assertEquals(week.days[2].blocks[2].movements[0].movement, "Power Clean");
  // With no plan order to read, it sits before the cool-down.
  const bare: Any = { week_num: 1, days: [{ day_num: 2, blocks: [b("warm-up"), b("strength"), b("cool-down")] }] };
  placeComposedMetcons(bare, [PIECE], null);
  assertEquals(bare.days[0].blocks.map((x: Any) => x.block_type), ["warm-up", "strength", "metcon", "cool-down"]);
});

Deno.test("what is saved is what the composer wrote: the header is rendered from its format, and no number changes on the way", () => {
  const week: Any = { week_num: 1, days: [{ day_num: 2, blocks: [{ block_type: "warm-up", block_label: "Prep", movements: [{ movement: "Row" }] }] }] };
  placeComposedMetcons(week, [PIECE], [{ day_num: 2, block_types: ["warm-up", "metcon"] }]);
  renderWeekSchemesInPlace(week);
  const saved = week.days[0].blocks[1];
  assertEquals(saved.block_scheme, "3 rounds for time");
  assertEquals(saved.movements.map((m: Any) => [m.movement, m.rep_scheme ?? m.calories, m.weight ?? null]), [
    ["Power Clean", [10, 10, 10], 135], ["Box Jump", [15, 15, 15], null], ["Rowing", 15, null],
  ]);
});

Deno.test("the week writer's form offers no metcon when the week's metcons are already written", () => {
  const types = (tool: Any) => tool.input_schema.properties.days.items.properties.blocks.items.properties.block_type.enum as string[];
  assertEquals(types(buildEmitWeekTool(5, "lbs", 60, { metconsAlreadyWritten: true })).includes("metcon"), false);
  assert(types(buildEmitWeekTool(5, "lbs", 60, { metconsAlreadyWritten: true })).includes("strength"));
  // A gym class has no composer: its writer writes the metcon, as before.
  assert(types(buildEmitWeekTool(5, "lbs", 60)).includes("metcon"));
  const pipeline = read("./engine/pipeline.ts");
  assert(pipeline.includes("{ metconsAlreadyWritten: hasComposed }"));
  assert(pipeline.includes("THE WEEK'S METCONS ARE ALREADY WRITTEN (below). Each is put into its day for you exactly as shown. Do NOT write a metcon block"));
  assert(pipeline.includes("composedMetcons!.map(pieceAsText)"));
});

Deno.test("nobody is told to copy a metcon, and nobody is handed a load to work out", () => {
  const pipeline = read("./engine/pipeline.ts");
  for (const text of [pipeline, weekWriterSystemPrompt("lbs")]) {
    for (const gone of ["PRE-COMPOSED", "transcribe each EXACTLY", "COMPOSED METCONS (2026-08 composer split)", "emit each EXACTLY", "load_class + load_band", "COMPOSED PIECE"]) {
      assert(!text.includes(gone), gone);
    }
  }
  const w = weekWriterSystemPrompt("lbs");
  assert(w.includes("THE METCON IS NOT YOURS TO WRITE"));
  assert(w.includes("Never write a metcon block: your form does not offer one."));
  assert(w.includes("written AROUND that metcon"));
  // The week writer carries no rule about WRITING a metcon: it never writes one.
  for (const gone of [
    "METCON LOADS", "CYCLING LOAD BANDS", "Metcon character:", "mixed-modal by default", "Combine-prevention",
    "Every training day includes a METCON block", "At most ONE monostructural cardio modality per metcon block",
    "Barbell movements within a single metcon block must share ONE load", "NO positional/core drills in metcons",
    "exactly one main conditioning piece", '"block_type": "metcon"', "The metcon rules below apply only",
  ]) assert(!w.includes(gone), `the week writer is still told: ${gone}`);
  const c = METCON_COMPOSER_SYSTEM_PROMPT;
  for (const want of [
    "YOU WRITE THE FINAL WORKOUT",
    "What you emit is saved as the member's metcon exactly as you write it.",
    "One number is not yours: a barbell's weight, which the app works out from the percentage you choose (see LOADS).",
    WRITER_RULE_LOADS,
    "give target_pct_1rm as the middle of the band, with load_lift the parent lift from the table",
    "Barbell movements within one piece share ONE load: the bar is loaded once.",
    "No max on file for the parent lift, nor for the next lift in its chain: give load_lift (the first parent) and target_pct_1rm all the same, and no weight",
  ]) assert(c.includes(want), want);
  // D98: no writer is told to multiply, round or work a weight out. The same LOADS rule reaches all three.
  for (const text of [c, weekWriterSystemPrompt("lbs"), weekWriterSystemPrompt("kg"), dayWriterSystemPrompt("lbs")]) {
    assert(text.includes(WRITER_RULE_LOADS));
    for (const gone of ["LOADS — YOU WRITE THE WEIGHT", "work the weight out yourself", "round DOWN", "round down", "Math: multiply", "the load math", "416.25", "from their lifts", "of related primary 1RM", "loads worked out from the athlete's own numbers"]) assert(!text.includes(gone), gone);
  }
  for (const gone of ["LOADS ARE TYPED, NEVER ADJECTIVES", "the writer works out the exact weight", "load_class", "load_band", "block_scheme carries NO per-movement"]) assert(!c.includes(gone), gone);
  // The composer and the week writer read the SAME text on how a block is written down.
  for (const shared of [SCHEME_FORMAT_RULES, WORK_SPECIFIER_RULES, WEIGHT_FIELD_RULES]) {
    assert(c.includes(shared) && weekWriterSystemPrompt("lbs").includes(shared));
  }
});

Deno.test("the checks every saved metcon gets run on the composer's piece, and each miss names its slot for the send-back", () => {
  assertEquals(metconFormProblems([PIECE]), []);
  const noFormat: Any = { ...PIECE, scheme_format: undefined };
  const noNumbers: Any = { ...PIECE, day_num: 4, movements: [{ movement: "Burpee", counts_toward: "none" }] };
  const lines = metconFormProblems([noFormat, noNumbers]);
  assert(lines.length >= 2, lines.join(" | "));
  assert(lines.every((l) => /^W1D[24]/.test(l)), lines.join(" | "));
  assert(lines.some((l) => l.startsWith("W1D2")) && lines.some((l) => l.startsWith("W1D4")));
  const src = read("./compose-metcons.ts");
  // One send-back carries the month's counts and the form misses together.
  assert(src.includes("return { violations: [...counts.violations, ...form, ...loads.flatMap((l) => l.problems)], warnings: counts.warnings };"));
  assertEquals((src.match(/await composeRepaired\(/g) ?? []).length, 2);
});

Deno.test("a slot the composer leaves empty stops the build: there is no second writer", () => {
  const slots: Any[] = [{ week_num: 1, day_num: 1 }, { week_num: 1, day_num: 2 }, { week_num: 1, day_num: 3 }];
  assertEquals(slotsWithoutAPiece(slots, [PIECE]), ["W1D1", "W1D3"]);
  assertEquals(slotsWithoutAPiece(slots.slice(1, 2), [PIECE]), []);
  const gen = read("../generate-program-v3/index.ts");
  const stage = gen.slice(gen.indexOf("const composed = await composeMetconsForSlots({"), gen.indexOf("async function stageFillWeek("));
  assert(/if \(composed\.emptySlots\.length > 0\) \{\s*throw new Error\(/.test(stage));
  // And the week is assembled by placing the composer's blocks, not by a copy.
  const fill = gen.slice(gen.indexOf("async function stageFillWeek("), gen.indexOf("async function stageBenchmarkAudit("));
  assert(fill.includes("placeComposedMetcons(wk, weekMetcons,"));
  assert(fill.indexOf("placeComposedMetcons(wk, weekMetcons,") < fill.lastIndexOf("renderWeekSchemesInPlace(wk);"));
  // A job caught mid-flight by the release holds pieces in the old design form: it stops and is run again.
  assert(/const oldForm = weekMetcons\.filter\(\(m\) => !m\.scheme_format\);\s*if \(oldForm\.length > 0\) \{\s*throw new Error\(/.test(fill));
  for (const gone of ["metconBlock.block_notes = m.stimulus_note", "rs.composedMetcons ?? [], await memberFileFor"]) assert(!gen.includes(gone), gone);
});
