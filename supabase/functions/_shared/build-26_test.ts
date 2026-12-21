/**
 * Build 26: competition power is one set of figures for every reader, and a
 * logged competition workout stores no power without a bodyweight.
 * Run: deno test --no-check --no-lock --allow-env --allow-read supabase/functions/_shared/build-26_test.ts
 */
import { assertEquals } from "jsr:@std/assert";
import { repoFile } from "./lock-files.ts";
import { powerNote } from "./training-metcons-answer.ts";

Deno.test("a logged competition workout: no bodyweight on file, the service is not asked and the member is told (owner, 2026-12-20)", () => {
  const src = repoFile("supabase/functions/log-throwback/index.ts");
  for (const kept of [
    "if (workoutCatalogId && bodyMassKg == null) {",
    'powerNoteSaid = powerNote("no_bodyweight");',
    "body_mass_kg: bodyMassKg,",
    "power_note: powerNoteSaid",
    "result.fully_modeled && confirmed",
  ]) assertEquals(src.includes(kept), true, kept);
  assertEquals(src.includes("bodyMassKg ?? undefined"), false);
  assertEquals(powerNote("no_bodyweight"), "No power: add your bodyweight to your profile.");
});

Deno.test("the member record works competition power out once, with the screen's own function, for every other reader", () => {
  const record = repoFile("supabase/functions/_shared/member-record.ts");
  assertEquals(record.includes("power_shown: powerForReaders(powerAnswer(bundle.all_results ?? [], logged, catalog, memberKg), bundle.power_profile ?? null)"), true);
  assertEquals(record.includes("() => pullLinkedCompetitionWithPower(supa, userId, profile)"), true);
  assertEquals(repoFile("supabase/functions/_shared/competition-text.ts").includes("power: bundle.power_shown ?? null,"), true);
  assertEquals(repoFile("supabase/functions/_shared/build-writer-payload.ts").includes("power: bundle.power_shown ?? null,"), true);
});
