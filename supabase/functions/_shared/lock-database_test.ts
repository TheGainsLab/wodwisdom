// deno test supabase/functions/_shared/lock-database_test.ts --no-check --allow-read --allow-env
//
// THE LOCK, the database side (stage 7e, owner agreed 2026-12-18).
//
// The database no longer lets a signed-in browser write the 27 member tables
// listed in supabase/lock/browser-write-rules-removed.json: the 65 rules that
// allowed it were removed. A page that writes one of them would be refused
// for every member. This test fails before that can ship.
//
//   1. No file under src (admin and nutrition screens included) writes one of
//      the locked tables, or reaches one without saying what it does to it.
//   2. No file under src writes a table it names only at run time.
//   3. Only the server functions listed here act with the member's own
//      permission instead of the server's. A new one must not write a locked
//      table: it would be refused.
import { assertEquals } from "jsr:@std/assert";
import { repoFile, sourceFiles } from "./lock-files.ts";
import { dbCalls } from "./lock-scan.ts";

const removed: Array<{ table: string; policy: string; cmd: string }> = JSON.parse(
  Deno.readTextFileSync(new URL("../../lock/browser-write-rules-removed.json", import.meta.url)),
);
const LOCKED = new Set(removed.map((r) => r.table));
const isTest = (p: string) => /\.test\.|_test\.|\/tests\//.test(p);

Deno.test("the record of removed rules is the 65 rules on 27 tables the owner agreed", () => {
  assertEquals([removed.length, LOCKED.size], [65, 27]);
  const lock = Deno.readTextFileSync(new URL("../../migrations/20261218200000_browser_write_lock.sql", import.meta.url));
  const undo = Deno.readTextFileSync(new URL("../../lock/undo_browser_write_lock.sql", import.meta.url));
  const missing = removed.filter((r) =>
    !lock.includes(`DROP POLICY IF EXISTS "${r.policy}" ON public.${r.table};`) ||
    !undo.includes(`CREATE POLICY "${r.policy}" ON public.${r.table} FOR ${r.cmd} TO public`)
  ).map((r) => `${r.table}: ${r.policy}`);
  assertEquals(missing, [], "every removed rule is dropped by the lock and put back by the undo");
});

Deno.test("no page writes a table the database has locked", () => {
  const found: string[] = [];
  for (const file of sourceFiles("src").filter((p) => !isTest(p))) {
    const text = repoFile(file) ?? "";
    for (const call of dbCalls(text)) {
      if (LOCKED.has(call.table) && call.kind !== "read") found.push(`${file}: ${call.table} (${call.kind})`);
    }
  }
  assertEquals(found, [], "LOCKED: the database refuses a browser write to these tables. Have a server function save it.");
});

Deno.test("no page writes a table it names only at run time", () => {
  const found: string[] = [];
  for (const file of sourceFiles("src").filter((p) => !isTest(p))) {
    const text = repoFile(file) ?? "";
    for (const m of text.matchAll(/\.from\(\s*[^"'`\s)][^)]*\)\s*\.\s*(insert|update|upsert|delete)\s*\(/g)) {
      if (/storage\s*$/.test(text.slice(Math.max(0, (m.index ?? 0) - 12), m.index))) continue;
      found.push(`${file}: ${m[0].slice(0, 60)}`);
    }
  }
  assertEquals(found, [], "LOCKED: a write to a table chosen at run time cannot be checked against the lock.");
});

Deno.test("only the listed server functions act with the member's own permission", () => {
  // summarize reads the member's chat answer with their permission and writes
  // the summary with the server's.
  const ALLOWED = ["supabase/functions/summarize/index.ts"];
  const found = sourceFiles("supabase/functions")
    .filter((p) => !isTest(p) && (repoFile(p) ?? "").includes("SUPABASE_ANON_KEY"));
  assertEquals(found, ALLOWED, "A function acting with the member's permission cannot write a locked table. Use the server's permission, or add it here after checking what it writes.");
});
