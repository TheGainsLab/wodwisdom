// deno test supabase/functions/_shared/lock-findings_test.ts --no-check --allow-read --allow-env
//
// THE LOCK, part 6 of 6: the known ways around the one-source rule.
//
// THE RULE (founder, 2026-12-15): every figure about a member is worked out
// in one place, the server, and every page, coach and writer reads it from
// there. The browser displays and collects.
//
// In December 2026 the app was read line by line. 1,145 lines were found
// that work out, estimate, default or carry a member fact some other way.
// lock-findings.json is that list: file, the line it was on, the code quoted
// from it, what it does. Each one is to be fixed, or accepted by the owner.
//
// This test holds the list still while that happens:
//   - a finding's quoted code is gone from its file: the test fails until the
//     entry is dealt with. Fixed? Delete the entry and lower OPEN below. Only
//     reworded, and it still does the same thing? Update the entry's text.
//   - the number of open findings is written here and can only come down.
//
// What it cannot do: notice a NEW way around that nobody has listed. The
// other five lock tests are tripwires for that.
//
// Kinds: 1 handed to an AI by the app · 2 read from the database outside the
// member record · 3 one AI's output given to another · 4 worked out by server
// code as it is read · 5 a default in place of a missing value · 6 a fixed
// statement about the member · 7 enters the record from outside the member's
// rows · 8a an AI told to estimate · 8b to calculate · 8c to infer · 8d to
// answer from general knowledge · 8e a fallback when a fact is missing ·
// 9 worked out in the browser · 10 fixed text chosen by a browser rule ·
// 11 a saved answer · 12 a stored value that is itself an estimate.
import { assert, assertEquals } from "jsr:@std/assert";
import { repoFile } from "./lock-files.ts";
import { type Finding, findingsNoLongerThere } from "./lock-scan.ts";

const FINDINGS: Finding[] = JSON.parse(Deno.readTextFileSync(new URL("./lock-findings.json", import.meta.url)));

/** Where the list started (2026-12-15, main 77198d4): 1,145 found, 4 accepted by the owner. */
const STARTED_AT = 1141;
/** Open findings today. Lower it each time entries are deleted. It never goes up. */
const OPEN = 1136;

const where = (f: Finding) => `${f.file}:${f.line}  ${f.text.trim().slice(0, 70)}`;

Deno.test("every listed way around the one-source rule is still where it was found, or has been dealt with", () => {
  const gone = findingsNoLongerThere(FINDINGS, repoFile);
  assertEquals(
    gone.map(where),
    [],
    "These quoted lines are no longer in their files. If the finding is FIXED, delete its entry from lock-findings.json and lower OPEN in this file. If the line was only reworded and still does the same thing, update the entry's text.",
  );
});

Deno.test("the number of open findings only comes down", () => {
  const open = FINDINGS.filter((f) => !f.accepted);
  assertEquals(open.length, OPEN, "The number of open entries in lock-findings.json and OPEN in this file must match. Entries are deleted when fixed; none are added without the owner's say.");
  assert(OPEN <= STARTED_AT, "OPEN is above where the list started. A new finding is a new way around the rule: fix it instead of listing it.");
});

Deno.test("an accepted finding says who accepted it and when", () => {
  for (const f of FINDINGS.filter((x) => x.accepted)) assert(/Owner, \d{4}-\d{2}-\d{2}:/.test(f.accepted!), where(f));
});

Deno.test("every entry names a file, a line, the quoted code and what it does", () => {
  for (const f of FINDINGS) {
    assert(f.file && f.line > 0 && f.text.trim().length >= 3 && f.what && f.kind, JSON.stringify(f).slice(0, 200));
  }
});

Deno.test("the check itself: a quote that is in the file passes, one that has been removed is reported", () => {
  const f = (text: string, file = "a.ts"): Finding => ({ file, line: 1, text, kind: "9", group: null, fact: null, what: "x" });
  const files: Record<string, string> = { "a.ts": "const pace = output / minutes;\nconst pace = output / minutes;\nreturn pace;" };
  const text = (file: string) => files[file] ?? null;
  // There, wherever in the file it now sits: nothing reported.
  assertEquals(findingsNoLongerThere([f("return pace;"), f("  const pace = output / minutes;")], text), []);
  // Removed from the file: reported.
  assertEquals(findingsNoLongerThere([f("const target = trial * 0.95;")], text).length, 1);
  // The file itself is gone: reported.
  assertEquals(findingsNoLongerThere([f("return pace;", "gone.ts")], text).length, 1);
  // Findings on the same text at three different lines need it three times; the file has it twice.
  const at = (line: number): Finding => ({ ...f("const pace = output / minutes;"), line });
  assertEquals(findingsNoLongerThere([at(1), at(2), at(3)], text).length, 1);
  // Two findings about the SAME line (it does two things) need it once.
  assertEquals(findingsNoLongerThere([f("return pace;"), f("return pace;")], text), []);
});
