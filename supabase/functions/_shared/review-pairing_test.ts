import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { faultsOf, pairReviewWithDay } from "./review-pairing.ts";

const cues = [
  { movement: "Back Squat", cues: [], common_faults: ["knees cave"] },
  { movement: "Squat", cues: [], common_faults: ["heels lift"] },
];

Deno.test("a movement's faults: the note with the same name first, else the first whose name contains it", () => {
  assertEquals(faultsOf(cues, "back-squat"), ["knees cave"]);
  assertEquals(faultsOf(cues, "Squat"), ["heels lift"]);
  assertEquals(faultsOf(cues, "Front Squat"), ["heels lift"]);
  assertEquals(faultsOf(cues, "Deadlift"), []);
  assertEquals(faultsOf(cues, ""), []);
});

Deno.test("coaching goes with the block it was written for; saved without a place, only when one block of that type exists", () => {
  const day = [
    { sort_order: 1, block_type: "strength", movements: ["Back Squat"] },
    { sort_order: 2, block_type: "strength", movements: ["Deadlift"] },
    { sort_order: 3, block_type: "metcon", movements: ["Squat"] },
  ];
  const paired = pairReviewWithDay({ intent: "x", blocks: [
    { block_type: "strength", cues_and_faults: cues, block_order: 2 },
    { block_type: "metcon", cues_and_faults: cues },
  ] }, day).blocks as Array<Record<string, unknown>>;
  assertEquals(paired.map((b) => b.block_order), [2, 3]);
  assertEquals(paired[0].movement_faults, { Deadlift: [] });
  assertEquals(paired[1].movement_faults, { Squat: ["heels lift"] });
  // Two strength blocks and no saved place: it cannot be known which was reviewed.
  const old = pairReviewWithDay({ blocks: [{ block_type: "strength", cues_and_faults: cues }] }, day).blocks as Array<Record<string, unknown>>;
  assertEquals([old[0].block_order, old[0].movement_faults], [null, {}]);
  // A review with no blocks is returned as it is.
  assertEquals(pairReviewWithDay({ intent: "only" }, day), { intent: "only" });
});
