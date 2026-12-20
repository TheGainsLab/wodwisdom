// D93 (owner, 2026-12-19): one summary of a logged session, made once on the
// server, used by every reader. Sets that differ are shown as logged;
// identical sets are counted together.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { doneSetGroups, movementWork, setsOfBlock, setWasDone } from "./logged-block-summary.ts";

const set = (n: number, weight: number, o: Record<string, unknown> = {}) =>
  ({ set_number: n, sets: 1, reps: 5, reps_completed: 5, weight, weight_unit: "lbs", rpe: null, completed: true, skip_reason: null, ...o });

Deno.test("identical sets are counted together; sets that differ are each shown, in the order logged", () => {
  assertEquals(movementWork([set(1, 245), set(2, 245), set(3, 245)], "lbs"), "3×5 at 245 lbs");
  assertEquals(movementWork([set(1, 245), set(2, 245), set(3, 245), set(4, 255)], "lbs"), "3×5 at 245 lbs, 1×5 at 255 lbs");
  // No "top set", no range, no first-set-stands-for-all: 225 then 245 then 225 is three lines.
  assertEquals(doneSetGroups([set(1, 225), set(2, 245), set(3, 225)], "lbs").map((g) => `${g.n}@${g.weight}`), ["1@225", "1@245", "1@225"]);
});

Deno.test("a set not done, or skipped, is in no summary; the reps said are the reps completed", () => {
  assertEquals(setWasDone(set(1, 100, { completed: false })), false);
  assertEquals(setWasDone(set(1, 100, { skip_reason: "shoulder" })), false);
  assertEquals(movementWork([set(1, 100), set(2, 100, { completed: false }), set(3, 100, { reps_completed: 3 })], "lbs"), "1×5 at 100 lbs, 1×3 at 100 lbs");
});

Deno.test("a set belongs to the block whose id it carries; one with no block id belongs to the block whose label it carries", () => {
  const sets = [{ block_id: "a", block_label: "Strength" }, { block_id: null, block_label: "Strength" }, { block_id: "b", block_label: "Strength" }];
  assertEquals(setsOfBlock(sets, { id: "a", block_label: "Strength" }).length, 2);
  assertEquals(setsOfBlock(sets, { id: "b", block_label: "Other" }).length, 1);
});

Deno.test("every server reader of logged sets uses the one summary and has none of its own", () => {
  const read = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
  for (const [file, uses] of [
    ["./training-history.ts", ["movementWork(", "setsOfBlock(", "setWasDone("]],
    ["./program-evidence.ts", ["movementWork(", "setsOfBlock(", ".filter(setWasDone)"]],
    ["./program-review.ts", ["doneSetGroups(", ".filter(setWasDone)"]],
  ] as const) {
    const src = read(file);
    for (const u of uses) assert(src.includes(u), `${file} does not use ${u}`);
    for (const own of ["Math.max(...weights)", "Math.min(...weights)", "done[0]?.reps", "completed !== false", "byId.length > 0 ? byId : byLabel"]) {
      assert(!src.includes(own), `${file} still has its own ${own}`);
    }
  }
  assert(!read("./logged-block-summary.ts").includes("sets, top"));
});
