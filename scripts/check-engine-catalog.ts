// check-engine-catalog.ts: reads the live Engine catalog (read-only) and
// checks every session the way the timer plays it.
//
//   node --experimental-strip-types scripts/check-engine-catalog.ts
//
// Fails (exit 1) when any of the 720 catalog sessions:
//   - has no playable segments;
//   - runs longer than 60 minutes, work plus rest;
//   - is a Flux or Flux Stages day that does not end after a full surge.
//
// Why (2026-12-14): two Infinity days ran about 21 hours and thirteen sessions
// ran over an hour because of mistyped round counts, unnoticed for a year. The
// app's tests run without the database, so they cannot see the catalog; this
// can. Run it after any edit to engine_workouts.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CatalogEngineDay, resolveSegments, sessionSeconds } from "../supabase/functions/_shared/engine-block-resolve.ts";

const here = dirname(fileURLToPath(import.meta.url));
const read = (query: string) => JSON.parse(execFileSync(join(here, "db-query.sh"), [query], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
const COLS = "day_number,day_type,phase,month,block_count,set_rest_seconds,block_1_params,block_2_params,block_3_params,block_4_params";
const days: CatalogEngineDay[] = [
  ...read(`engine_workouts?select=${COLS}&program_type=eq.main_5day&day_number=lte.400&order=day_number`),
  ...read(`engine_workouts?select=${COLS}&program_type=eq.main_5day&day_number=gt.400&order=day_number`),
];

const MAX_MINUTES = 60;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const problems: string[] = [];
for (const day of days) {
  const segments = resolveSegments(day);
  const total = sessionSeconds(segments);
  if (segments.length === 0) { problems.push(`Day ${day.day_number} (${day.day_type}): no playable session`); continue; }
  if (total > MAX_MINUTES * 60) problems.push(`Day ${day.day_number} (${day.day_type}): runs ${clock(total)}, over ${MAX_MINUTES} minutes`);
  if (day.day_type === "flux" || day.day_type === "flux_stages") {
    const work = segments.filter((s) => s.type === "work");
    const last = work[work.length - 1];
    const surge = Number((day.block_1_params as Record<string, unknown> | null)?.fluxDuration);
    if (last.label !== "Flux" || last.duration_seconds !== surge) problems.push(`Day ${day.day_number} (${day.day_type}): ends on ${clock(last.duration_seconds)} of ${last.label}, not a full surge`);
  }
}
console.log(`${days.length} catalog sessions read.`);
if (days.length !== 720) problems.push(`expected 720 catalog sessions, read ${days.length}`);
if (problems.length) {
  console.log(`${problems.length} problem${problems.length === 1 ? "" : "s"}:`);
  for (const p of problems) console.log(`  ${p}`);
  process.exit(1);
}
console.log(`All sessions are playable, none runs over ${MAX_MINUTES} minutes, and every Flux day ends after a full surge.`);
