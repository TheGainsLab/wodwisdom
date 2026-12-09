/**
 * previous-cycle.ts — the planner's "last cycle": the month before the one
 * being planned (founder, 2026-12-08).
 *
 * Counted in code from what the member record already holds (the program's
 * days, their written blocks, and the logs of the trained days). Until then a
 * database function (user_previous_cycle_summary) summed the WHOLE program,
 * every month of it, and counted only logs marked completed.
 *
 * The rules:
 *   - Only the month before the one being planned. Month 1 has none.
 *   - A day is trained by the one rule (day-trained.ts).
 *   - A movement's lift or skill is its tag (counts_toward). Its name is not
 *     read to decide either; an untagged lift is listed under its written name.
 *   - A set marked not done, or skipped, is not counted.
 *   - A lift's top weight is in the member's own unit, and says which.
 */
import type { PreviousCycleSummary } from "./build-writer-payload.ts";
import { skillCountedToward } from "./counts-toward.ts";
import { trainedDayLogs } from "./day-trained.ts";
import { liftKeyOf } from "./lift-key.ts";
import type { DayBlockRows, ProgramRows, TrainedRows } from "./member-record.ts";

const NOTES_KEPT = 30;
const NOTE_LENGTH = 500;
const LIFT_BLOCKS = ["strength", "accessory"];

interface WrittenBlock { id: string; program_workout_id: string; block_type: string | null; time_cap_seconds: number | null }
interface WrittenMovement {
  block_id: string;
  movement: string;
  weight: number | null;
  weight_unit: string | null;
  target_pct_1rm: number | null;
  counts_toward?: string | null;
}

/** The lift a movement is listed under: its tag, or its name as written. */
const liftOf = (m: { movement: string; counts_toward?: string | null }): string => liftKeyOf(m) ?? m.movement.trim();

export function previousCycleOf(
  program: ProgramRows,
  dayBlocks: DayBlockRows,
  trained: TrainedRows,
  /** The month being planned. */
  monthNumber: number,
  /** The unit the member's weights are written in (their profile's). */
  unit: "lbs" | "kg",
): PreviousCycleSummary | null {
  const header = program.program;
  if (!header || monthNumber < 2) return null;
  const dayIds = new Set(
    program.days.filter((d) => d.status !== "outline" && (d.month_number ?? 1) === monthNumber - 1).map((d) => d.id),
  );
  const blocks = (dayBlocks.blocks as WrittenBlock[]).filter((b) => dayIds.has(b.program_workout_id));
  if (blocks.length === 0) return null;
  const blockById = new Map(blocks.map((b) => [b.id, b]));

  // What was written: each lift's heaviest percentage and weight, and how
  // many times it appeared in a strength or accessory block.
  const written = new Map<string, { top_pct_1rm: number | null; top_weight: number | null; sessions: number }>();
  const higher = (a: number | null, b: number | null) => (b == null ? a : a == null ? b : Math.max(a, b));
  for (const m of dayBlocks.movements as WrittenMovement[]) {
    const block = blockById.get(m.block_id);
    if (!block || !LIFT_BLOCKS.includes(block.block_type ?? "")) continue;
    const lift = liftOf(m);
    const have = written.get(lift) ?? { top_pct_1rm: null, top_weight: null, sessions: 0 };
    written.set(lift, {
      top_pct_1rm: higher(have.top_pct_1rm, m.target_pct_1rm),
      // In the member's own unit (founder, 2026-12-09). Until then only lbs
      // weights were read, so a kg member never had a top weight.
      top_weight: higher(have.top_weight, m.weight_unit === unit ? m.weight : null),
      sessions: have.sessions + 1,
    });
  }

  // What was logged on the month's trained days.
  const logs = [...trainedDayLogs(trained.logs, trained.savedBlocks).values()].filter((l) => dayIds.has(l.source_id));
  const logById = new Map(logs.map((l) => [l.id, l]));
  const logBlocks = trained.blocks.filter((b) => logById.has(b.log_id));
  const logBlockById = new Map(logBlocks.map((b) => [b.id, b]));
  const sets = trained.entries.filter((e) => logById.has(e.log_id) && e.completed !== false && !e.skip_reason);

  const logged = new Map<string, { efforts: number[]; hit: number; judged: number }>();
  const skills = new Map<string, { reps: number; hold: number; days: Set<string> }>();
  for (const e of sets) {
    const block = e.block_id ? logBlockById.get(e.block_id) : undefined;
    if (block && LIFT_BLOCKS.includes(block.block_type)) {
      const lift = liftOf(e);
      const have = logged.get(lift) ?? { efforts: [], hit: 0, judged: 0 };
      const effort = e.rpe ?? block.rpe;
      if (effort != null) have.efforts.push(effort);
      if (e.prescribed_weight != null && e.weight != null) {
        have.judged += 1;
        if (e.weight >= e.prescribed_weight) have.hit += 1;
      }
      logged.set(lift, have);
    }
    const skill = skillCountedToward(e.counts_toward);
    if (skill) {
      const have = skills.get(skill) ?? { reps: 0, hold: 0, days: new Set<string>() };
      have.reps += e.reps_completed ?? e.reps ?? 0;
      have.hold += e.hold_seconds ?? 0;
      const day = logById.get(e.log_id)?.workout_date;
      if (day) have.days.add(day);
      skills.set(skill, have);
    }
  }

  const strength = [...written.entries()]
    .map(([lift, w]) => {
      const l = logged.get(lift);
      return {
        lift,
        ...w,
        top_weight_unit: w.top_weight == null ? null : unit,
        logged_avg_rpe: l && l.efforts.length > 0
          ? Math.round((l.efforts.reduce((a, b) => a + b, 0) / l.efforts.length) * 10) / 10
          : null,
        logged_hit_rate: l && l.judged > 0 ? Math.round((100 * l.hit) / l.judged) : null,
      };
    })
    .sort((a, b) => b.sessions - a.sessions || a.lift.localeCompare(b.lift));

  const caps = blocks.filter((b) => b.block_type === "metcon").map((b) => b.time_cap_seconds);
  const skill_volume: PreviousCycleSummary["skill_volume"] = {};
  for (const [key, v] of skills) {
    if (v.reps > 0 || v.hold > 0) skill_volume[key] = { total_reps: v.reps, total_hold_seconds: v.hold, days: v.days.size };
  }

  const block_notes = logBlocks
    .filter((b) => (b.notes ?? "").trim() !== "")
    .map((b) => ({
      date: b.performed_date ?? logById.get(b.log_id)?.workout_date ?? "",
      block_type: b.block_type,
      note: (b.notes ?? "").trim().slice(0, NOTE_LENGTH),
      sort_order: b.sort_order,
    }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.sort_order - b.sort_order)
    .slice(0, NOTES_KEPT)
    .map(({ date, block_type, note }) => ({ date, block_type, note }));

  const dates = logs.map((l) => l.workout_date).filter((d): d is string => !!d).sort();
  return {
    program_id: header.id,
    program_name: header.name ?? null,
    last_completed_date: dates.at(-1) ?? null,
    logged: logs.length > 0,
    strength,
    conditioning: {
      metcons: caps.length,
      time_domains: {
        short: caps.filter((c) => c != null && c < 480).length,
        medium: caps.filter((c) => c != null && c >= 480 && c <= 900).length,
        long: caps.filter((c) => c != null && c > 900).length,
        untimed: caps.filter((c) => c == null).length,
      },
    },
    skill_volume,
    block_notes,
  };
}
