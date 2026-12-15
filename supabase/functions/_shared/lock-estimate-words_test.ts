// deno test supabase/functions/_shared/lock-estimate-words_test.ts --no-check --allow-read --allow-env
//
// THE LOCK, part 5 of 6: words that ask for an estimate.
//
// THE RULE: no AI estimates, calculates or infers a fact about a member. It
// reads the fact from the member record or says it is not on file.
//
// An instruction to an AI is a line of text in the server's code. This test
// counts, file by file, the lines that use a word such as "estimate",
// "ballpark", "roughly", "assume", "infer" or "best read", and holds the
// counts in lock-counts.json ("estimate_words").
//
// It is a tripwire, not a verdict. A line that FORBIDS estimating uses the
// word too, and so does ordinary code. The lines that really do tell an AI to
// estimate are listed one by one in lock-findings.json (kinds 8a to 8e).
//   - A count went UP: a line with one of these words was added. If it tells
//     an AI to supply a member's figure, take it out. If it does not, raise
//     the number in the same change so the reviewer sees it.
//   - A count went DOWN: lower the number in lock-counts.json to match.
//
// To see today's counts: LOCK_SHOW=1 deno test <this file> ...
import { assertEquals } from "jsr:@std/assert";
import { estimateWordCounts } from "./lock-files.ts";
import { compareCounts, estimateLines } from "./lock-scan.ts";

const LOCKED: Record<string, number> = JSON.parse(Deno.readTextFileSync(new URL("./lock-counts.json", import.meta.url))).estimate_words;

Deno.test("no server file has a new line that asks for an estimate", () => {
  const now = estimateWordCounts();
  if (Deno.env.get("LOCK_SHOW")) console.log(JSON.stringify(now, null, 1));
  const { up, down } = compareCounts(now, LOCKED);
  assertEquals(up, [], "NEW: a line using an estimate word was added (file: was -> now). No AI is told to estimate, assume or infer a member's figure.");
  assertEquals(down, [], "FIXED: these counts came down. Lower them in lock-counts.json (estimate_words) to match.");
  // Where it started (2026-12-15, main 77198d4): 47 lines in 24 files.
  assertEquals(Object.values(LOCKED).reduce((a, b) => a + b, 0) <= 47, true, "estimate-word lines are above where the lock started");
});

Deno.test("the check itself: an instruction to estimate is counted, a comment is not, and plain text is not", () => {
  const prompt = [
    '  "- When asked, give clearly-labeled rough estimates (as a ballpark).\\n" +',
    "  // we used to estimate this here",
    '  "- Quote the stored target pace exactly as given.\\n" +',
    '  "- Assume the rower if they have not picked a machine.\\n" +',
    '  "- Give your best read of their pace.\\n" +',
  ].join("\n");
  assertEquals(estimateLines(prompt).length, 3);
  assertEquals(estimateLines('"- Quote the stored target pace exactly as given.\\n"').length, 0);
  // One more such line in a file is NEW; one fewer is reported as fixed.
  assertEquals(compareCounts({ "p.ts": 3 }, { "p.ts": 2 }), { up: ["p.ts: 2 -> 3"], down: [] });
  assertEquals(compareCounts({ "p.ts": 1 }, { "p.ts": 2 }), { up: [], down: ["p.ts: 2 -> 1"] });
});
