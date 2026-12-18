/**
 * Stage 5c: what the AI is told about the profile.
 * Run: deno test --no-check --allow-read --allow-env
 */
import { assert } from "jsr:@std/assert";
import { SKILL_RATINGS_PROMPT } from "./conditioning-definitions.ts";

const read = (p: string) => Deno.readTextFileSync(new URL(p, import.meta.url));

Deno.test("writers are not told to use their judgment for an unrated skill: every skill has a rating", () => {
  assert(!/not rated|use your judgment/i.test(SKILL_RATINGS_PROMPT));
  for (const r of ["none:", "beginner:", "intermediate:", "advanced:"]) assert(SKILL_RATINGS_PROMPT.includes(`  - ${r}`), r);
  assert(read("./build-writer-payload.ts").includes('asSkillLevel((profile.skills ?? {})[k]) ?? "none"'));
});

Deno.test("the notes an AI wrote from the signup answers reach no reader: not the profile text, not the writer's athlete model", () => {
  assert(!read("./profile-on-file.ts").includes("Noted from those answers"));
  assert(!read("./build-writer-payload.ts").includes("coachingIntake: profile.coaching_intake"));
});

Deno.test("the coach suggests weights, the written one first, and names the lift on file it worked from", () => {
  const chat = read("../chat/index.ts");
  assert(chat.includes("SUGGESTING A WEIGHT is your job when the athlete asks for one."));
  assert(chat.includes("Give the weight written in the program first"));
  assert(chat.includes("name the lift on file you worked from and its number"));
  assert(chat.includes("If no lift on file supports a number, say that and give no number."));
});

Deno.test("5d: the retired sorting AI is gone: its function, its instructions, and the column and slot that carried its notes", () => {
  const gone = (p: string) => { try { Deno.statSync(new URL(p, import.meta.url)); return false; } catch { return true; } };
  assert(gone("../process-coaching-intake/index.ts") && gone("./coaching-intake.ts"));
  assert(!read("../../config.toml").includes("process-coaching-intake"));
  assert(!/"coaching_intake"/.test(read("./member-record.ts")));
  assert(!read("./athlete-model.ts").includes("self_report:"));
});
