/**
 * engine-day-targets — the pace targets for one Engine day, both formulas
 * (Continuum Phase 2; docs/conditioning_continuum_phase2_plan.md §5).
 *
 * Body: {
 *   workout_id?: string,        the engine_workouts row (catalogue day or sequencer override)
 *   position?: number,          else: the athlete's sequence position (default engine_current_day) → override or mapping
 *   modality?: string, units?: string,   the machine (default: the athlete's most recent current trial)
 *   target_user_id?: string     admin only: another athlete (the rollout view)
 *   rows?: true                 the day page: also return the finished "Workout Details" rows, for the
 *                               machine asked for and every machine the athlete has a time trial on
 * }
 * Returns both the legacy (today's) and curve (Phase 2) target for every work
 * segment, which one the athlete is on (`mode`, from athlete_profiles.engine_targets_v2),
 * and `snapshot` — the shown targets in the shape the day page stores on the
 * session at Start (engine_workout_sessions.targets). Computes only; writes nothing.
 *
 * Deploy: supabase functions deploy engine-day-targets
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import { machineTargets, openEngineDay } from "../_shared/engine-day-load.ts";
import { dayRows } from "../_shared/engine-day-rows.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Unauthorized" }, 401);
    const supa = createClient(SUPABASE_URL, SERVICE_KEY);
    const { data: { user }, error: authErr } = await supa.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
    if (authErr || !user) return json({ error: "Unauthorized" }, 401);

    const body = await req.json().catch(() => ({})) as { workout_id?: string; position?: number; modality?: string; units?: string; target_user_id?: string; rows?: boolean };
    let userId = user.id;
    if (body.target_user_id && body.target_user_id !== user.id) {
      const { data: prof } = await supa.from("profiles").select("role").eq("id", user.id).maybeSingle();
      if (prof?.role !== "admin") return json({ error: "Forbidden" }, 403);
      userId = body.target_user_id;
    }

    const day = await openEngineDay(supa, userId, body);
    if ("error" in day) return json({ error: day.error, position: day.position }, 404);
    const { workout, position } = day;

    // The machine is the one the member picked and the page sent. None sent
    // is none picked: the machine of their latest time trial is not put in
    // its place (owner: the member always picks the machine).
    const modality = body.modality || null, units = body.modality ? (body.units ?? null) : null;

    // rows: the day page's call. Every machine the member has a time trial on
    // comes back in the one answer, with its rows finished, so switching
    // machine on the page needs no second call and no sums in the browser.
    // The machine asked for is included whether or not it has a trial.
    let extra: Record<string, unknown> = {};
    let asked: Awaited<ReturnType<typeof machineTargets>> | null = null;
    if (body.rows === true) {
      const wanted = new Map<string, { modality: string; units: string | null }>();
      if (modality) wanted.set(`${modality}|${units ?? ""}`, { modality, units });
      for (const t of day.trials) if (t.calculated_rpm != null && !wanted.has(`${t.modality}|${t.units ?? ""}`)) wanted.set(`${t.modality}|${t.units ?? ""}`, { modality: t.modality, units: t.units });
      const all = await Promise.all([...wanted.values()].map((m) => machineTargets(supa, day, m.modality, m.units)));
      asked = all.find((x) => x.modality === modality && (x.units ?? "") === (units ?? "")) ?? null;
      extra = {
        day: { rows: dayRows(workout, null), block_rest_seconds: workout.set_rest_seconds ?? null },
        machines: all.map((m) => ({ modality: m.modality, units: m.units, mode: m.mode, trial: m.trial, snapshot: m.snapshot, rows: m.rows, baseline: m.baseline, part_goals: m.part_goals })),
      };
      if (!modality) return json({ user_id: userId, workout: { id: workout.id, day_type: workout.day_type, program_type: workout.program_type, day_number: workout.day_number, position }, flag: day.flag, ...extra });
    }
    if (!modality) return json({ error: "no machine: pass modality and units", position }, 400);

    const m = asked ?? await machineTargets(supa, day, modality, units);
    return json({
      user_id: userId,
      workout: { id: workout.id, day_type: workout.day_type, program_type: workout.program_type, day_number: workout.day_number, position },
      modality, units, mode: m.mode, flag: day.flag,
      trial: m.trial,
      machine_curve: m.machineCurve, k_effort: m.kEffort,
      delivered_floor: m.deliveredFloor, recent_sessions: m.recentSessions,
      rocket_a: day.rocketA,
      athlete_curve: m.athleteCurve,
      ...m.targets,
      snapshot: m.snapshot,
      ...extra,
    });
  } catch (e) {
    console.error("[engine-day-targets]", e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
