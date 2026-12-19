// D96 (owner, 2026-12-18): every date and window about a member uses their own
// saved time zone. No other zone stands in: a missing zone is a logged error,
// and the text says the date could not be worked out.
import { assert, assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { memberDay, MemberZoneError, validZone } from "./account-status.ts";
import { localDateAnchor } from "./training-history.ts";
import { outsideTrainingFromRows } from "./athlete-activities.ts";
import { zoneOfRecord } from "./member-record.ts";

const read = (f: string) => Deno.readTextFileSync(new URL(f, import.meta.url));
const quiet = <T>(run: () => T): T => { const was = console.error; console.error = () => {}; try { return run(); } finally { console.error = was; } };

Deno.test("a member's date is not worked out in another zone", () => {
  assertEquals(validZone("America/Chicago"), "America/Chicago");
  assertEquals(validZone("Not/A_Zone"), null);
  assertEquals(validZone(""), null);
  quiet(() => assertThrows(() => localDateAnchor(""), MemberZoneError));
  quiet(() => assertThrows(() => localDateAnchor("Not/A_Zone"), MemberZoneError));
  assert(/^\d{4}-\d{2}-\d{2}$/.test(localDateAnchor("Asia/Tokyo").todayIso));
  // Account status still answers for an account with no zone, and says so.
  assertEquals(quiet(() => memberDay(null)).timezone_on_file, false);
});

Deno.test("no reader falls back to UTC for a member's date", () => {
  for (const f of ["./member-record.ts", "./member-record-text.ts", "./training-history.ts", "./program-position-answer.ts", "./build-writer-payload.ts", "./athlete-activities.ts", "./coach-notes.ts"]) {
    const src = read(f);
    assert(!src.includes('|| "UTC"') && !src.includes('?? "UTC"') && !src.includes('words("UTC")') && !src.includes('iso(now, "UTC")'), f);
  }
  const record = read("./member-record.ts");
  // A missing or unreal zone is a failed read for every endpoint that dates something.
  assert(record.includes("return { ok: false, error: new MemberZoneError().message };"));
  // The Engine's 28 and 21 days, and the logged-sets window, count back from the member's own date.
  assert(record.includes("const since = daysBefore(28);") && record.includes("sessions[0].date >= daysBefore(21)"));
  assert(!record.includes("Date.parse(readAt.slice(0, 10)) - LOGGED_SETS_DAYS"));
});

Deno.test("the zone is kept on the record itself; an older stored record gives the zone its logs were read in", () => {
  // deno-lint-ignore no-explicit-any
  const rec = (timezone: unknown, logsZone: unknown): any => ({ timezone, sections: { recent_training: { data: { timezone: logsZone } } } });
  assertEquals(zoneOfRecord(rec("Europe/London", "")), "Europe/London");
  assertEquals(zoneOfRecord(rec(undefined, "America/Denver")), "America/Denver");
  assertEquals(zoneOfRecord(rec(null, "")), null);
});

Deno.test("outside training counts its 30 days back from the member's own date", () => {
  // deno-lint-ignore no-explicit-any
  const rows: any[] = [{ date: "2026-11-19", activity_type: "run", duration_minutes: 30 }, { date: "2026-11-18", activity_type: "run", duration_minutes: 30 }];
  assertEquals(outsideTrainingFromRows(rows, [], "2026-12-19")!.last30.count, 1);
  assertEquals(outsideTrainingFromRows(rows, [], "2026-12-18")!.last30.count, 2);
});

Deno.test("the database's own date is replaced in the prepared statement", () => {
  const sql = read("../../migrations/20261219100000_my_training_counts_member_date.sql");
  const body = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION"));
  assert(!body.includes("CURRENT_DATE"));
  assert(body.includes("SELECT (now() AT TIME ZONE p.timezone)::date INTO STRICT today FROM profiles p WHERE p.id = uid;"));
  assertEquals(body.split("(today - 30)").length - 1, 4);
});
