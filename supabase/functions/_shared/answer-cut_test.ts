// deno test supabase/functions/_shared/answer-cut_test.ts --no-check
//
// An answer cut at its hard stop ends at its last finished sentence
// (answer-length.ts, founder 2026-12-15).
import { assertEquals } from "jsr:@std/assert";
import { sentenceHold, trimToLastSentence } from "./answer-length.ts";

Deno.test("a cut answer ends at its last finished sentence", () => {
  assertEquals(trimToLastSentence("Hold 16.1 cal/min today. Then ease off for the last"), "Hold 16.1 cal/min today.");
  assertEquals(trimToLastSentence("Go easy! Is that clear? Your target is **15"), "Go easy! Is that clear?");
  assertEquals(trimToLastSentence('He said "stop." And then'), 'He said "stop."');
  assertEquals(trimToLastSentence("**Bold end.** And more tex"), "**Bold end.**");
});

Deno.test("a number with a decimal point is not the end of a sentence", () => {
  assertEquals(trimToLastSentence("Your pace is 16.1 cal/min and your best is 17"), "Your pace is 16.1 cal/min and your best is 17");
  assertEquals(trimToLastSentence("First point. Your pace is 16.1 cal/min and your best is 17"), "First point.");
});

Deno.test("a cut list ends at its last whole line", () => {
  assertEquals(trimToLastSentence("- Day 1: back squat\n- Day 2: snatch\n- Day 3: dead"), "- Day 1: back squat\n- Day 2: snatch");
});

Deno.test("an answer with no finished sentence is left as it is", () => {
  assertEquals(trimToLastSentence("Your target today is roughly"), "Your target today is roughly");
  assertEquals(trimToLastSentence(""), "");
});

Deno.test("an answer that already ends on a sentence is not changed", () => {
  assertEquals(trimToLastSentence("One. Two."), "One. Two.");
});

const stream = (pieces: string[], cut: boolean) => {
  const hold = sentenceHold();
  let out = "";
  for (const p of pieces) out += hold.push(p);
  return out + hold.end(cut);
};

Deno.test("sent piece by piece: an answer that was not cut arrives whole", () => {
  const pieces = ["Hold 16", ".1 cal/min", " today. Then ", "ease off for the last two"];
  assertEquals(stream(pieces, false), pieces.join(""));
  assertEquals(stream(["No full stop at all"], false), "No full stop at all");
});

Deno.test("sent piece by piece: a cut answer never shows its half sentence", () => {
  assertEquals(stream(["Hold 16", ".1 cal/min", " today. Then ", "ease off for the last"], true).trimEnd(), "Hold 16.1 cal/min today.");
  // The stop fell exactly on a full stop: the sentence is kept.
  assertEquals(stream(["One. ", "Two."], true), "One. Two.");
  // Nothing finished at all: the half sentence is shown rather than nothing.
  assertEquals(stream(["Your target today is", " roughly"], true), "Your target today is roughly");
});

Deno.test("sent piece by piece and trimmed whole give the same answer", () => {
  const cases = [
    ["Hold 16", ".1 cal/min", " today. Then ", "ease off for the last"],
    ["- Day 1: back squat\n", "- Day 2: sna"],
    ["One! Two? Thr"],
    ["**Bold end.** And", " more tex"],
  ];
  for (const pieces of cases) assertEquals(stream(pieces, true).trimEnd(), trimToLastSentence(pieces.join("")));
});
