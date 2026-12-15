// deno test supabase/functions/_shared/lock-browser_test.ts --no-check --allow-read --allow-env
//
// THE LOCK, part 4 of 6: the browser and the database.
//
// THE RULE (founder, 2026-12-15): the browser displays and collects; the
// server works out every figure about a member and saves it.
//
// A page that reads a member's rows itself is where a second working starts,
// and a page that writes them itself is where a figure the browser worked out
// gets saved. This test counts both, page by page and table by table, and
// holds the counts in lock-counts.json ("browser_database").
//
//   - A count went UP, or a new line appeared: a page has a new read, write or
//     database call of its own. Have the server do it instead.
//   - A count went DOWN: that is the work. Lower the number in
//     lock-counts.json to match, so it cannot creep back.
//
// Admin screens and nutrition are not counted (lock-files.ts says why).
// To see today's counts: LOCK_SHOW=1 deno test <this file> ...
import { assertEquals } from "jsr:@std/assert";
import { browserDatabaseCounts } from "./lock-files.ts";
import { bump, compareCounts, dbCalls, rpcCalls } from "./lock-scan.ts";

const LOCKED: Record<string, number> = JSON.parse(Deno.readTextFileSync(new URL("./lock-counts.json", import.meta.url))).browser_database;

Deno.test("no page has a new read, write or database call of its own", () => {
  const now = browserDatabaseCounts();
  if (Deno.env.get("LOCK_SHOW")) console.log(JSON.stringify(now, null, 1));
  const { up, down } = compareCounts(now, LOCKED);
  assertEquals(up, [], "NEW: a page reads, writes or calls the database itself where it did not before (file table kind: was -> now). The browser displays and collects; have the server do this.");
  assertEquals(down, [], "FIXED: these counts came down. Lower them in lock-counts.json (browser_database) to match.");
});

Deno.test("the browser's own reads and writes are counted, and the totals only come down", () => {
  const total = (kind: string) => Object.entries(LOCKED).filter(([k]) => k.endsWith(` ${kind}`)).reduce((n, [, c]) => n + c, 0);
  // Where it started (2026-12-15, main 77198d4).
  assertEquals(total("write") <= 65, true, "browser writes are above where the lock started");
  assertEquals(total("read") <= 151, true, "browser reads are above where the lock started");
  assertEquals(total("call") <= 13, true, "browser database calls are above where the lock started");
  assertEquals(total("other"), 0);
});

Deno.test("the check itself: a planted write is counted, a read is told from a write, and file storage is not a table", () => {
  const page = [
    "const { data } = await supabase.from('workout_logs').select('id').eq('user_id', uid);",
    "await supabase",
    "  .from('athlete_profiles')",
    "  .update({ engine_current_day: next })",
    "  .eq('user_id', uid);",
    "await supabase.storage.from('photos').upload(path, file);",
    "await supabase.rpc('update_engine_performance_metrics', { p_user_id: uid });",
  ].join("\n");
  assertEquals(dbCalls(page), [{ table: "workout_logs", kind: "read" }, { table: "athlete_profiles", kind: "write" }]);
  assertEquals(rpcCalls(page), ["update_engine_performance_metrics"]);
  // Against a lock that knows only the read, the write is NEW.
  const now: Record<string, number> = {};
  for (const c of dbCalls(page)) bump(now, `p.tsx ${c.table} ${c.kind}`);
  assertEquals(compareCounts(now, { "p.tsx workout_logs read": 1 }), { up: ["p.tsx athlete_profiles write: 0 -> 1"], down: [] });
  // With the write taken out again, nothing is new; and a count that fell is reported as fixed.
  assertEquals(compareCounts({ "p.tsx workout_logs read": 1 }, { "p.tsx workout_logs read": 1 }), { up: [], down: [] });
  assertEquals(compareCounts({}, { "p.tsx workout_logs read": 1 }), { up: [], down: ["p.tsx workout_logs read: 1 -> 0"] });
});
