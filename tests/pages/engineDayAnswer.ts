/**
 * The engine-day-targets function's answer for a page test, built by the
 * server's own code (the pure parts: no database). A page test that opens an
 * Engine day gives this to the fake, so the rows on the test's screen are the
 * rows the real function would send for that workout and those time trials.
 */
import { analyticsAnswer } from '../../supabase/functions/_shared/engine-analytics-answer.ts';
import { resolveSegments } from '../../supabase/functions/_shared/engine-block-resolve.ts';
import { dashboardAnswer, dashboardSlots } from '../../supabase/functions/_shared/engine-dashboard-answer.ts';
import { restartAtFor } from '../../supabase/functions/_shared/engine-restart.ts';
import { dayOpened } from '../../supabase/functions/_shared/engine-day-opened.ts';
import { baselineLine, dayRows, paceMap, partGoals } from '../../supabase/functions/_shared/engine-day-rows.ts';
import { partsSummary, readSessionInput, resultVerdict, scoreSession } from '../../supabase/functions/_shared/engine-session.ts';
import { dayTargets } from '../../supabase/functions/_shared/engine-targets.ts';

type Row = Record<string, unknown>;

export function engineDayAnswer(workout: Row, trials: Row[], rollingRatio: number | null = null) {
  // deno-lint-ignore no-explicit-any
  const day = workout as any;
  const machines = trials.filter((t) => t.is_current && t.calculated_rpm != null).map((t) => {
    const targets = dayTargets(day, { trialPace: Number(t.calculated_rpm), machineCurve: null, kEffort: null, athleteCurve: null, rollingRatio, isGenerated: String(workout.program_type).startsWith('gen:'), deliveredFloor: null });
    const mode = 'legacy' as const;
    const rows = dayRows(day, { modality: t.modality as string, units: (t.units as string | null) ?? '', paceOf: paceMap(targets, mode) });
    return {
      modality: t.modality as string,
      units: (t.units as string | null) ?? null,
      mode,
      trial: { id: t.id as string, pace: Number(t.calculated_rpm), date: t.date as string },
      rows,
      baseline: baselineLine(t as never, t.modality as string),
      part_goals: partGoals(resolveSegments(day), rows, (t.units as string | null) ?? ''),
    };
  });
  return {
    workout: { id: workout.id },
    day: { rows: dayRows(day, null), block_rest_seconds: (workout.set_rest_seconds as number | null) ?? null },
    machines,
  };
}

/**
 * The engine-day-targets function for a page test, over the test's tables:
 * the day asked for, every machine the member has a time trial on, and the
 * machine asked for whether or not it has one (as the real function answers).
 */
export function engineDayTargets(tables: Record<string, Row[]>) {
  return (body: unknown) => {
    const asked = (body ?? {}) as { workout_id?: string; modality?: string; units?: string };
    const workout = (tables.engine_workouts ?? []).find((w) => w.id === asked.workout_id);
    if (!workout) return { error: 'no workout for that day' };
    const answer = engineDayAnswer(workout, tables.engine_time_trials ?? []);
    if (asked.modality && !answer.machines.some((m) => m.modality === asked.modality && (m.units ?? '') === (asked.units ?? ''))) {
      // deno-lint-ignore no-explicit-any
      const rows = dayRows(workout as any, { modality: asked.modality, units: asked.units ?? '', paceOf: new Map() });
      // deno-lint-ignore no-explicit-any
      answer.machines.push({ modality: asked.modality, units: asked.units ?? null, mode: 'legacy', trial: null as never, rows, baseline: null, part_goals: partGoals(resolveSegments(workout as any), rows, asked.units ?? '') });
    }
    return JSON.parse(JSON.stringify(answer));
  };
}

/**
 * The engine-session-save function for a page test: the server's own scoring
 * (the pure parts) over the test's tables. What it would have saved is kept in
 * `saved`, so a test can see that nothing was saved, or what was.
 */
export function engineSessionSave(tables: Record<string, Row[]>, rollingRatio: number | null = null) {
  const saved: Row[] = [];
  const answer = (sent: unknown) => {
    const body = (sent ?? {}) as Row;
    if (body.parts === true) return partsSummary(body.interval_scores, body.units as string);
    const position = body.position as number, modality = body.modality as string, units = body.units as string;
    const map = (tables.engine_program_mapping ?? []).find((m) => m.program_sequence_order === position);
    // deno-lint-ignore no-explicit-any
    const day = (tables.engine_workouts ?? []).find((w) => w.day_number === (map?.engine_workout_day_number ?? position)) as any;
    if (!day) return { error: 'no workout for that day' };
    const trial = (tables.engine_time_trials ?? []).find((t) => t.is_current && t.modality === modality && t.units === units && t.calculated_rpm != null);
    const trialPace = trial ? Number(trial.calculated_rpm) : null;
    const targets = dayTargets(day, { trialPace, machineCurve: null, kEffort: null, athleteCurve: null, rollingRatio, isGenerated: String(day.program_type).startsWith('gen:') }, {});
    let weight = 0, sum = 0;
    for (const b of targets.blocks) for (const seg of b.segments) {
      if (seg.legacy.target_pace != null && seg.legacy.target_pace > 0) { weight += seg.duration_seconds; sum += seg.duration_seconds * seg.legacy.target_pace; }
    }
    const read = readSessionInput(body, units);
    if ('problem' in read) return { saved: false, problem: read.problem, field: read.field };
    const score = scoreSession(day, modality, units, read.input.output, weight > 0 ? sum / weight : null, trialPace, Number(body.elapsed_seconds) || 0);
    if (body.check === true) return { pace_text: score.pace_text, work_seconds: score.work_seconds };
    if (score.question && body.confirmed !== true) return { saved: false, question: score.question };
    const earlier = (tables.engine_workout_sessions ?? []).filter((x) => x.day_type === day.day_type && x.modality === modality && x.units === units).map((x) => Number(x.actual_pace));
    const session = {
      id: `saved${saved.length + 1}`, user_id: 'u', date: new Date().toISOString().slice(0, 10), sequence_position: position, day_type: day.day_type, modality, units,
      target_pace: score.target_pace, actual_pace: score.pace, calculated_rpm: score.pace, total_output: read.input.output, performance_ratio: score.performance_ratio,
      average_heart_rate: read.input.average_heart_rate, peak_heart_rate: read.input.peak_heart_rate, perceived_exertion: read.input.perceived_exertion, completed: true,
    };
    saved.push(session);
    return {
      saved: true, session, is_pr: day.day_type !== 'time_trial' && (earlier.length === 0 || score.pace > Math.max(...earlier)),
      target_output: score.target_output, percent_of_target: score.performance_ratio == null ? null : Math.round(score.performance_ratio * 100), work_seconds: score.work_seconds, problems: [], verdict: resultVerdict(score.performance_ratio),
    };
  };
  return { answer, saved };
}

/**
 * The engine-analytics function for a page test: the server's own working
 * (the pure part) over the test's tables, and its rule for who may see it.
 */
export function engineAnalytics(tables: Record<string, Row[]>) {
  const newest = (rows: Row[]) => rows.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const sessions = newest((tables.engine_workout_sessions ?? []).filter((s) => s.completed === true));
  const trials = newest(tables.engine_time_trials ?? []);
  const entitled = (tables.user_entitlements ?? []).some((e) => e.feature === 'engine') || (tables.profiles ?? []).some((p) => p.role === 'admin');
  const access = entitled ? 'full' : sessions.length > 0 ? 'look_back' : 'none';
  if (access === 'none') return { access };
  // Through JSON, as it travels from the server.
  return JSON.parse(JSON.stringify({ access, analytics: analyticsAnswer(sessions as never, trials as never) }));
}

/**
 * The engine-dashboard function for a page test: the server's own working
 * (the pure part) over the test's tables.
 */
export function engineDashboard(tables: Record<string, Row[]>) {
  const profile = (tables.athlete_profiles ?? [])[0] ?? null;
  const version = (profile?.engine_program_version as string | null) ?? null;
  const base = { program_version: version, goal: (profile?.engine_goal as string | null) ?? null, ai_sequencing: profile?.engine_ai_sequencing === true };
  if (!version) return base;
  const mapping = (tables.engine_program_mapping ?? []).filter((m) => m.engine_program_id === version)
    .sort((a, b) => Number(a.program_sequence_order) - Number(b.program_sequence_order));
  const overrides = (tables.engine_user_day_overrides ?? []).filter((o) => o.program_version === version && o.archived_at == null);
  const days = tables.engine_workouts ?? [];
  const sessions = (tables.engine_workout_sessions ?? []).filter((s) => s.completed === true);
  // Through JSON, as it travels from the server.
  return JSON.parse(JSON.stringify({
    ...base,
    dashboard: dashboardAnswer({
      version,
      currentDay: (profile?.engine_current_day as number | null) ?? null,
      monthsUnlocked: (profile?.engine_months_unlocked as number | null) ?? null,
      restartAt: restartAtFor(profile?.engine_restarts, version),
      slots: dashboardSlots(mapping as never, days.filter((d) => d.program_type === 'main_5day'), overrides, days),
      sessions: sessions as never,
    }),
  }));
}

/**
 * The engine-day-open function for a page test: the server's own working (the
 * pure part, engine-day-opened.ts) over the test's tables. The fake answers
 * with this unless a test gives its own answer.
 */
export function engineDayOpen(tables: Record<string, Row[]>) {
  return (body: unknown) => {
    const position = Number((body as { position?: number } | null)?.position);
    const profile = (tables.athlete_profiles ?? [])[0] ?? null;
    const track = (profile?.engine_program_version as string | null) || null;
    if (!track) return { no_program: true };
    const mapping = (tables.engine_program_mapping ?? []).filter((m) => m.engine_program_id === track)
      .sort((a, b) => Number(a.program_sequence_order) - Number(b.program_sequence_order));
    const at = (pos: number) => mapping.find((m) => m.program_sequence_order === pos) ?? null;
    const days = tables.engine_workouts ?? [];
    const catalog = (n: unknown) => days.find((d) => d.program_type === 'main_5day' && d.day_number === n) ?? null;
    const written = (pos: number) => {
      const o = (tables.engine_user_day_overrides ?? []).find((r) => r.program_version === track && r.sequence_position === pos && r.archived_at == null) ?? null;
      const day = o ? days.find((d) => d.id === o.engine_workout_id) ?? null : null;
      return day ? { day, reason: typeof o?.reason === 'string' && o.reason.trim() !== '' ? o.reason.trim() : null } : null;
    };
    const dayAt = (pos: number) => written(pos)?.day ?? (at(pos) ? catalog(at(pos)!.engine_workout_day_number) : null);
    const here = at(position), after = at(position + 1);
    const inMonth = here?.month != null ? mapping.filter((m) => m.month === here.month) : [];
    const workout = here ? dayAt(position) : null;
    // Rocket Races B: the nearest A before it, and the pace held in it.
    let rocketA: { position: number; pace: number | null } | null = null;
    if (workout?.day_type === 'rocket_races_b') {
      const a = mapping.filter((m) => Number(m.program_sequence_order) < position).reverse().slice(0, 30).find((m) => dayAt(Number(m.program_sequence_order))?.day_type === 'rocket_races_a');
      if (a) {
        const raced = (tables.engine_workout_sessions ?? []).find((s) => s.completed === true && s.sequence_position === a.program_sequence_order && Number(s.actual_pace) > 0);
        rocketA = { position: Number(a.program_sequence_order), pace: raced ? Number(raced.actual_pace) : null };
      }
    }
    // Through JSON, as it travels from the server.
    return JSON.parse(JSON.stringify(dayOpened({
      position,
      profile,
      place: {
        inProgram: here != null,
        month: (here?.month as number | null) ?? null,
        programLength: mapping.length,
        next: after ? { position: position + 1, day_type: (dayAt(position + 1)?.day_type as string | null) ?? null } : null,
        timeTrialPosition: (inMonth.find((m) => catalog(m.engine_workout_day_number)?.day_type === 'time_trial')?.program_sequence_order as number | null) ?? null,
        reason: written(position)?.reason ?? null,
        typeNames: Object.fromEntries(((tables.engine_day_types ?? []) as Array<{ id: string; name: string }>).map((t) => [t.id, t.name])),
      },
      // deno-lint-ignore no-explicit-any
      day: workout ? ({ workout, rocketA } as any) : null,
    })));
  };
}
