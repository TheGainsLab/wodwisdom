/**
 * engine-day-targets — the pace targets for one Engine day, both formulas
 * (Continuum Phase 2; docs/conditioning_continuum_phase2_plan.md §5).
 *
 * Body: {
 *   workout_id?: string,        the engine_workouts row (catalogue day or sequencer override)
 *   position?: number,          else: the athlete's sequence position (default engine_current_day) → override or mapping
 *   modality?: string, units?: string,   the machine (default: the athlete's most recent current trial)
 *   target_user_id?: string     admin only: another athlete (the rollout view)
 * }
 * Returns both the legacy (today's) and curve (Phase 2) target for every work
 * segment, which one the athlete is on (`mode`, from athlete_profiles.engine_targets_v2),
 * and `snapshot` — the shown targets in the shape the day page stores on the
 * session at Start (engine_workout_sessions.targets). Computes only; writes nothing.
 *
 * Deploy: supabase functions deploy engine-day-targets
 */

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/cors.ts";
import type { CatalogEngineDay } from "../_shared/engine-block-resolve.ts";
import { type EngineCurve, type PdCurvePoint } from "../_shared/engine-continuum.ts";
import { CATALOG_PROGRAM } from "../_shared/engine-continuum-io.ts";
import { resetCutoff } from "../_shared/engine-reset.ts";
import { restartAtFor } from "../_shared/engine-restart.ts";
import { applyRocketB, dayTargets, type DayTargets, deliveredPaceFloor, previousFromSnapshot, type SegmentTarget } from "../_shared/engine-targets.ts";
import { pullProfileRow } from "../_shared/member-record.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SNAPSHOT_VERSION = 1;

interface WorkoutRow extends CatalogEngineDay { id: string; program_type: string }

async function loadDay(supa: SupabaseClient, userId: string, body: { workout_id?: string; position?: number }, version: string, currentDay: number): Promise<{ workout: WorkoutRow | null; position: number | null }> {
  const SEL = "id, program_type, day_number, day_type, phase, month, block_count, set_rest_seconds, block_1_params, block_2_params, block_3_params, block_4_params, total_duration_minutes";
  if (body.workout_id) {
    const { data } = await supa.from("engine_workouts").select(SEL).eq("id", body.workout_id).maybeSingle();
    return { workout: (data as WorkoutRow | null) ?? null, position: null };
  }
  const position = typeof body.position === "number" ? body.position : currentDay;
  const { data: ov } = await supa.from("engine_user_day_overrides").select("engine_workout_id").eq("user_id", userId).eq("program_version", version).eq("sequence_position", position)
    .is("archived_at", null) // a day retired by an Engine reset is history, never served (2026-11-21)
    .maybeSingle();
  if (ov?.engine_workout_id) {
    const { data } = await supa.from("engine_workouts").select(SEL).eq("id", ov.engine_workout_id).maybeSingle();
    if (data) return { workout: data as WorkoutRow, position };
  }
  const { data: map } = await supa.from("engine_program_mapping").select("engine_workout_day_number").eq("engine_program_id", version).eq("program_sequence_order", position).maybeSingle();
  if (!map) return { workout: null, position };
  // catalogue content is stored under main_5day for every program (variants map onto its day numbers)
  const { data } = await supa.from("engine_workouts").select(SEL).eq("program_type", CATALOG_PROGRAM).eq("day_number", map.engine_workout_day_number).maybeSingle();
  return { workout: (data as WorkoutRow | null) ?? null, position };
}

/** The preceding Rocket Races A session's actual pace, or null. Mirrors the day
 *  page's findPrecedingRocketRacesA: a 30-position window, effective type per
 *  position = override ?? catalogue, nearest A wins. */
async function findPrecedingRocketA(supa: SupabaseClient, userId: string, version: string, position: number, restartAt: string | null): Promise<{ position: number; pace: number } | null> {
  const { data: map } = await supa.from("engine_program_mapping").select("engine_workout_day_number, program_sequence_order")
    .eq("engine_program_id", version).lt("program_sequence_order", position).order("program_sequence_order", { ascending: false }).limit(30);
  const window = (map ?? []) as Array<{ engine_workout_day_number: number; program_sequence_order: number }>;
  if (!window.length) return null;
  const positions = window.map((m) => m.program_sequence_order);
  const [{ data: ovs }, { data: cat }] = await Promise.all([
    supa.from("engine_user_day_overrides").select("sequence_position, engine_workouts(day_type)").eq("user_id", userId).eq("program_version", version).is("archived_at", null).in("sequence_position", positions),
    supa.from("engine_workouts").select("day_number, day_type").eq("program_type", CATALOG_PROGRAM).in("day_number", window.map((m) => m.engine_workout_day_number)),
  ]);
  const ovType = new Map<number, string>();
  for (const o of (ovs ?? []) as Array<{ sequence_position: number; engine_workouts: { day_type: string } | { day_type: string }[] | null }>) {
    const w = Array.isArray(o.engine_workouts) ? o.engine_workouts[0] : o.engine_workouts;
    if (w?.day_type) ovType.set(o.sequence_position, w.day_type);
  }
  const catType = new Map(((cat ?? []) as Array<{ day_number: number; day_type: string }>).map((w) => [w.day_number, w.day_type]));
  const a = window.find((m) => (ovType.get(m.program_sequence_order) ?? catType.get(m.engine_workout_day_number)) === "rocket_races_a");
  if (!a) return null;
  // Only an A raced since the athlete's last restart of this program (their
  // own restart, or an Engine reset) — the day page's rule (2026-11-21).
  const { data: sess } = await supa.from("engine_workout_sessions").select("actual_pace").eq("user_id", userId).eq("program_version", version)
    .eq("sequence_position", a.program_sequence_order).eq("completed", true).gt("created_at", restartAt ?? "1970-01-01T00:00:00Z")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  const pace = sess?.actual_pace != null ? Number(sess.actual_pace) : null;
  return pace && pace > 0 ? { position: a.program_sequence_order, pace } : null;
}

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

    const body = await req.json().catch(() => ({})) as { workout_id?: string; position?: number; modality?: string; units?: string; target_user_id?: string };
    let userId = user.id;
    if (body.target_user_id && body.target_user_id !== user.id) {
      const { data: prof } = await supa.from("profiles").select("role").eq("id", user.id).maybeSingle();
      if (prof?.role !== "admin") return json({ error: "Forbidden" }, 403);
      userId = body.target_user_id;
    }

    // From the member record. A read that fails is an error here: it used to
    // fall through to the 5-day program at day 1, which could show a member
    // targets for the wrong day.
    const profile = await pullProfileRow(supa, userId);
    const version = (profile?.engine_program_version as string | null) ?? "main_5day";
    const currentDay = (profile?.engine_current_day as number | null) ?? 1;
    const flag = profile?.engine_targets_v2 === true;

    const { workout, position } = await loadDay(supa, userId, body, version, currentDay);
    if (!workout) return json({ error: "no workout for that day", position }, 404);

    // The machine: given, else the athlete's most recent current trial.
    let modality = body.modality ?? null, units = body.units ?? null;
    const { data: trials } = await supa.from("engine_time_trials").select("id, modality, units, calculated_rpm, date").eq("user_id", userId).eq("is_current", true).order("date", { ascending: false });
    const trialRows = (trials ?? []) as Array<{ id: string; modality: string; units: string | null; calculated_rpm: number | null; date: string }>;
    if (!modality) { modality = trialRows[0]?.modality ?? null; units = trialRows[0]?.units ?? null; }
    if (!modality) return json({ error: "no machine: pass modality/units or record a time trial", position }, 400);
    const trial = trialRows.find((t) => t.modality === modality && (t.units ?? "") === (units ?? "") && t.calculated_rpm != null) ?? null;

    const since28 = new Date(Date.now() - 28 * 86400000).toISOString().slice(0, 10);
    // Engine reset (2026-11-21): pacing starts fresh after a reset, so the
    // two "recent sessions" reads below never reach back past it (someone who
    // returns within the month must not inherit their old delivered pace).
    const sinceReset = resetCutoff(profile?.engine_reset_at) ?? "1970-01-01T00:00:00Z";
    const [{ data: curveRows }, { data: metric }, { data: prevSess }, { data: recent }] = await Promise.all([
      supa.from("engine_pd_curves").select("r, seconds, k_effort").eq("modality", modality).eq("units", units ?? ""),
      supa.from("engine_user_performance_metrics").select("rolling_avg_ratio").eq("user_id", userId).eq("day_type", workout.day_type).eq("modality", modality).maybeSingle(),
      supa.from("engine_workout_sessions").select("targets, date").eq("user_id", userId).eq("modality", modality).eq("units", units ?? "")
        .not("targets", "is", null).gt("created_at", sinceReset).gte("date", new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)).order("date", { ascending: false }).limit(1).maybeSingle(),
      // the delivered-pace floor: what the athlete has recently delivered on this day type and machine
      supa.from("engine_workout_sessions").select("actual_pace").eq("user_id", userId).eq("completed", true).eq("day_type", workout.day_type).eq("modality", modality).eq("units", units ?? "").gt("created_at", sinceReset).gte("date", since28),
    ]);
    const deliveredFloor = deliveredPaceFloor(((recent ?? []) as Array<{ actual_pace: number | null }>).map((r) => (r.actual_pace != null ? Number(r.actual_pace) : null)));
    const machineCurve: PdCurvePoint[] | null = curveRows && curveRows.length >= 2 ? (curveRows as Array<{ r: number; seconds: number }>).map((p) => ({ r: Number(p.r), seconds: Number(p.seconds) })) : null;
    const kEffort = curveRows?.[0] ? Number((curveRows[0] as { k_effort: number }).k_effort) : null;
    const athleteCurve = (profile?.engine_curve as EngineCurve | null) ?? null;

    // The share is derived per segment from the day's own pace fraction at its own
    // duration (decided 2026-11-17); only a block carrying its OWN intensityShare
    // (a sequenced day from rollout stage 3) overrides that. The envelope's
    // intensityShare on engine_day_types is the sequencer's choice range, not
    // merged here.
    let targets: DayTargets = dayTargets(workout, {
      trialPace: trial?.calculated_rpm != null ? Number(trial.calculated_rpm) : null,
      machineCurve,
      kEffort,
      athleteCurve,
      rollingRatio: metric?.rolling_avg_ratio != null ? Number(metric.rolling_avg_ratio) : null,
      isGenerated: String(workout.program_type).startsWith("gen:"),
      deliveredFloor,
    }, previousFromSnapshot((prevSess?.targets as Parameters<typeof previousFromSnapshot>[0]) ?? null));

    // Rocket Races B re-races the preceding A's intervals at A's actual pace
    // (the day page's rule). Find A the way the day page does: the nearest
    // preceding position whose effective type (override ?? catalogue) is A.
    let rocketA: { position: number; pace: number } | null = null;
    if (workout.day_type === "rocket_races_b" && position != null) {
      const a = await findPrecedingRocketA(supa, userId, version, position, restartAtFor(profile?.engine_restarts, version));
      if (a) {
        rocketA = a;
        targets = applyRocketB(targets, a.pace, trial?.calculated_rpm != null ? Number(trial.calculated_rpm) : null);
      }
    }

    const mode: "curve" | "legacy" = flag ? "curve" : "legacy";
    const snapshot = {
      version: SNAPSHOT_VERSION,
      mode,
      trial: trial ? { id: trial.id, pace: Number(trial.calculated_rpm), date: trial.date } : null,
      machine: `${modality}|${units ?? ""}`,
      computed_at: new Date().toISOString(),
      blocks: targets.blocks.map((b) => b.segments.map((s): SegmentTarget & { block_index: number; label: string; round_index: number; duration_seconds: number } => ({ ...s[mode], block_index: b.block_index, label: s.label, round_index: s.round_index, duration_seconds: s.duration_seconds }))),
    };

    return json({
      user_id: userId,
      workout: { id: workout.id, day_type: workout.day_type, program_type: workout.program_type, day_number: workout.day_number, position },
      modality, units, mode, flag,
      trial: snapshot.trial,
      machine_curve: machineCurve != null, k_effort: kEffort,
      delivered_floor: deliveredFloor, recent_sessions: (recent ?? []).length,
      rocket_a: rocketA,
      athlete_curve: athleteCurve != null,
      ...targets,
      snapshot,
    });
  } catch (e) {
    console.error("[engine-day-targets]", e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
