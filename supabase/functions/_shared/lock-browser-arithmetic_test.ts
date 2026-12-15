// deno test supabase/functions/_shared/lock-browser-arithmetic_test.ts --no-check --allow-read --allow-env
//
// THE LOCK, part 7: arithmetic in a page.
//
// THE RULE: every figure about a member is worked out on the server. The
// browser displays and collects. It does not work a figure out, saved or not.
//
// The other parts cannot see a NEW figure that a page works out from data it
// already reads and only shows. This one counts, file by file, the lines of
// the app's pages that do arithmetic (times, divided by, plus, minus,
// rounding, a running total), and holds the counts in lock-counts.json
// ("browser_arithmetic").
//
// It is a tripwire, not a verdict. It cannot tell a member's figure from a
// layout sum, a timer or a list position, so all of them are counted.
//   - A count went UP: a line that does arithmetic was added to a page. If it
//     works out anything about a member, move it to the server and have the
//     page read the answer. If it does not (layout, a timer, a position in a
//     list), raise the number in the same change so the reviewer sees it.
//   - A count went DOWN: lower the number in lock-counts.json to match.
// When the pages read every figure from the server (stage 7), this becomes a
// ban on a member's arithmetic in a page rather than a count.
//
// To see today's counts: LOCK_SHOW=1 deno test <this file> ...
import { assertEquals } from "jsr:@std/assert";
import { browserArithmeticCounts } from "./lock-files.ts";
import { arithmeticLines, compareCounts } from "./lock-scan.ts";

const LOCKED: Record<string, number> = JSON.parse(Deno.readTextFileSync(new URL("./lock-counts.json", import.meta.url))).browser_arithmetic;

Deno.test("no page has a new line that does arithmetic", () => {
  const now = browserArithmeticCounts();
  if (Deno.env.get("LOCK_SHOW")) console.log(JSON.stringify(now, null, 1));
  const { up, down } = compareCounts(now, LOCKED);
  assertEquals(up, [], "NEW: a line that does arithmetic was added to a page (file: was -> now). A member's figure is worked out on the server, not in the browser.");
  assertEquals(down, [], "FIXED: these counts came down. Lower them in lock-counts.json (browser_arithmetic) to match.");
  // Where it started (2026-12-15, main 77198d4): 974 lines in 115 files.
  assertEquals(Object.values(LOCKED).reduce((a, b) => a + b, 0) <= 974, true, "arithmetic lines in pages are above where the lock started");
});

Deno.test("the check itself: sums are counted; comments, quoted text, tags and imports are not", () => {
  const counted = [
    "const pace = distance / seconds;",
    "const pct = Math.round((done / total) * 100);",
    "const total = sets.reduce((a, s) => a + s.reps, 0);",
    "const perKg = watts / bodyweight;",
    "volume += reps * weight;",
    "const gap = target - actual;",
    "<span>{(lift * 0.8).toFixed(1)}</span>",
    "const label = `${reps * weight} kg`;",
  ];
  for (const line of counted) assertEquals(arithmeticLines(line).length, 1, line);
  const notCounted = [
    "// pace = distance / seconds",
    'import { a } from "../lib/a-b/c";',
    'const path = "/engine/day/" + id;',
    "<div className='mt-2 text-sm'>{member.name}</div>",
    "const { weight, reps } = set;",
    "<Icon />",
    "const label = `per kg / lb`;",
    "items.map((x) => x.id)",
  ];
  for (const line of notCounted) assertEquals(arithmeticLines(line).length, 0, line);
  // One more such line in a file is NEW; one fewer is reported as fixed.
  assertEquals(compareCounts({ "p.tsx": 3 }, { "p.tsx": 2 }), { up: ["p.tsx: 2 -> 3"], down: [] });
  assertEquals(compareCounts({ "p.tsx": 1 }, { "p.tsx": 2 }), { up: [], down: ["p.tsx: 2 -> 1"] });
});
