// A member record made from table rows, for tests of the texts written from it.
// deno-lint-ignore-file no-explicit-any
import type { MemberRecord } from "../member-record.ts";

const sec = (data: any) => ({ status: "loaded", data });

export function recordOf(t: {
  program_workouts?: any[]; program_blocks_v2?: any[]; program_movements_v2?: any[];
  workout_logs?: any[]; workout_log_blocks?: any[]; workout_log_entries?: any[];
  program_month_skeletons?: any[];
}): MemberRecord {
  const logs = t.workout_logs ?? [];
  const logBlocks = t.workout_log_blocks ?? [];
  return {
    userId: "U",
    readAt: "2026-12-07T00:00:00Z",
    sections: {
      program: sec({ program: { id: "P", name: "P" }, days: t.program_workouts ?? [] }),
      day_blocks: sec({ blocks: t.program_blocks_v2 ?? [], movements: t.program_movements_v2 ?? [] }),
      // What the database gives day-trained.ts: each saved block with its
      // count of sets not marked not done.
      trained: sec({
        logs,
        savedBlocks: logBlocks.map((b) => ({
          log_id: b.log_id,
          block_type: b.block_type ?? null,
          score: b.score ?? null,
          sets_logged: (t.workout_log_entries ?? []).filter((e) => e.block_id === b.id && e.completed !== false).length,
          rx: b.rx ?? null,
          rpe: b.rpe ?? null,
        })),
        blocks: logBlocks,
        entries: t.workout_log_entries ?? [],
      }),
      recent_training: sec({ timezone: "UTC", days: 62, logs, blocks: logBlocks, entries: t.workout_log_entries ?? [], engineSessions: [], archivedDayIds: [] }),
      month_plans: sec(t.program_month_skeletons ?? []),
    },
  } as any;
}
