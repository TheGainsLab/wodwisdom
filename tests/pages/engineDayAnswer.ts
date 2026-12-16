/**
 * The engine-day-targets function's answer for a page test, built by the
 * server's own code (the pure parts: no database). A page test that opens an
 * Engine day gives this to the fake, so the rows on the test's screen are the
 * rows the real function would send for that workout and those time trials.
 */
import { dayRows, paceMap } from '../../supabase/functions/_shared/engine-day-rows.ts';
import { dayTargets } from '../../supabase/functions/_shared/engine-targets.ts';

type Row = Record<string, unknown>;

export function engineDayAnswer(workout: Row, trials: Row[], rollingRatio: number | null = null) {
  // deno-lint-ignore no-explicit-any
  const day = workout as any;
  const machines = trials.filter((t) => t.is_current && t.calculated_rpm != null).map((t) => {
    const targets = dayTargets(day, { trialPace: Number(t.calculated_rpm), machineCurve: null, kEffort: null, athleteCurve: null, rollingRatio, isGenerated: String(workout.program_type).startsWith('gen:'), deliveredFloor: null });
    const mode = 'legacy' as const;
    return {
      modality: t.modality as string,
      units: (t.units as string | null) ?? null,
      mode,
      trial: { id: t.id as string, pace: Number(t.calculated_rpm), date: t.date as string },
      rows: dayRows(day, { modality: t.modality as string, units: (t.units as string | null) ?? '', paceOf: paceMap(targets, mode) }),
    };
  });
  return {
    workout: { id: workout.id },
    day: { rows: dayRows(day, null), block_rest_seconds: (workout.set_rest_seconds as number | null) ?? null },
    machines,
  };
}
