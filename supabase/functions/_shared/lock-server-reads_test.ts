// deno test supabase/functions/_shared/lock-server-reads_test.ts --no-check --allow-read --allow-env
//
// THE LOCK, part 3 of 6: the server's reads outside the member record.
//
// The member record (member-record.ts) is the one reader of a member's rows.
// A function that reads a table for itself can hand an AI, or a page, a
// second version of something the record already holds.
//
// This test counts every read (and every database function call) a server
// file makes for itself, file by file and table by table, and holds the
// counts in lock-counts.json ("server_reads"). Writes are the server's job
// and are not counted.
//
// It is a tripwire, not a verdict: many of today's reads are harmless
// (a payment hook reading its own rows). What it stops is a NEW one going in
// unseen.
//   - A count went UP, or a new line appeared: read it through the member
//     record instead, or, if it truly is not a member fact, raise the number
//     in the same change so the reviewer sees it.
//   - A count went DOWN: lower the number in lock-counts.json to match.
//
// Admin, nutrition and the gym side are not counted (lock-files.ts says why).
// To see today's counts: LOCK_SHOW=1 deno test <this file> ...
import { assertEquals } from "jsr:@std/assert";
import { MEMBER_RECORD, serverFiles, serverReadCounts } from "./lock-files.ts";
import { compareCounts, dbCalls } from "./lock-scan.ts";

const LOCKED: Record<string, number> = JSON.parse(Deno.readTextFileSync(new URL("./lock-counts.json", import.meta.url))).server_reads;

Deno.test("no server file has a new read of its own outside the member record", () => {
  const now = serverReadCounts();
  if (Deno.env.get("LOCK_SHOW")) console.log(JSON.stringify(now, null, 1));
  const { up, down } = compareCounts(now, LOCKED);
  assertEquals(up, [], "NEW: a server file reads a table or calls a database function itself where it did not before (file table kind: was -> now). Read it through the member record.");
  assertEquals(down, [], "FIXED: these counts came down. Lower them in lock-counts.json (server_reads) to match.");
});

Deno.test("the member record is read, and is the one file not counted", () => {
  assertEquals(serverFiles().includes(MEMBER_RECORD), true);
  assertEquals(Object.keys(LOCKED).some((k) => k.startsWith(`${MEMBER_RECORD} `)), false);
  // Where it started (2026-12-15, main 77198d4): 266 reads and calls.
  assertEquals(Object.values(LOCKED).reduce((a, b) => a + b, 0) <= 266, true, "server reads outside the member record are above where the lock started");
});

Deno.test("the check itself: a planted read is counted and a write is not", () => {
  const fn = [
    'const { data } = await supa.from("athlete_profiles").select("bodyweight").eq("user_id", id).maybeSingle();',
    'await supa.from("chat_messages").insert({ user_id: id, question });',
  ].join("\n");
  const reads = dbCalls(fn).filter((c) => c.kind !== "write");
  assertEquals(reads, [{ table: "athlete_profiles", kind: "read" }]);
  assertEquals(compareCounts({ "f.ts athlete_profiles read": 1 }, {}), { up: ["f.ts athlete_profiles read: 0 -> 1"], down: [] });
});
