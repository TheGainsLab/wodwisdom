/**
 * Training done outside the program, saved by the server (stage 7c). Until
 * 2026-12-18 the browser wrote the activity and its benchmark itself, in
 * three separate writes whose failures were ignored.
 *
 *   save    one activity, checked, and its benchmark when it has one. A new
 *           benchmark becomes the current result for its name and unit and
 *           the earlier one stops being current. If any step fails, what
 *           this save already wrote is taken back out and the member is told
 *           it was not saved.
 *   delete  one of the member's own activities.
 *
 * A screenshot is uploaded by the browser to file storage; only its path
 * arrives here, and only a path inside the member's own folder is kept.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { pullCurrentBenchmarks } from "./member-record.ts";

export const ACTIVITY_WORKOUT_TYPES = ["conditioning", "metcon", "strength", "skills", "other"];

export const ACTIVITY_WORDS = {
  unsaved: "Your activity could not be saved. Try again.",
  undeleted: "That activity could not be removed. Try again.",
  date: "Choose a valid date.",
  type: "Choose what kind of training this was.",
  duration: "Duration is a whole number of minutes, from 1 to 1439.",
  rpe: "Effort is a whole number from 1 to 10.",
  hr: "Heart rate is a whole number from 40 to 250.",
  calories: "Calories is a number above 0.",
  distance: "Distance is a number of 0 or more.",
  sets: "Sets is a whole number from 1 to 50.",
  reps: "Reps is a whole number from 1 to 1000.",
  weight: "Weight is a number above 0 and under 2000.",
  weightUnit: "Weight is in lbs or kg.",
  notFound: "That activity could not be found.",
};
const W = ACTIVITY_WORDS;

export interface ActivityAnswer { status: number; body: Record<string, unknown> }
const refuse = (error: string, status = 400): ActivityAnswer => ({ status, body: { ok: false, error } });

const blank = (v: unknown) => v == null || v === "";
const realDate = (v: unknown): string | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const t = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(t.getTime()) && t.toISOString().slice(0, 10) === v ? v : null;
};
const textOrNull = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.slice(0, max) : null;

/** A number field: empty is null; otherwise it must pass `fits`. */
function numberField(v: unknown, fits: (n: number) => boolean): { value: number | null } | null {
  if (blank(v)) return { value: null };
  return typeof v === "number" && Number.isFinite(v) && fits(v) ? { value: v } : null;
}
const whole = (lo: number, hi: number) => (n: number) => Number.isInteger(n) && n >= lo && n <= hi;

/** The row to save, or the words for what is wrong with what was sent. */
export function readActivity(userId: string, body: Record<string, unknown>): { row: Record<string, unknown> } | { problem: string } {
  const a = (body.activity ?? {}) as Record<string, unknown>;
  const date = realDate(body.date);
  if (!date) return { problem: W.date };
  if (typeof a.workout_type !== "string" || !ACTIVITY_WORKOUT_TYPES.includes(a.workout_type)) return { problem: W.type };

  const checks: Array<[string, { value: number | null } | null, string]> = [
    ["duration_minutes", numberField(a.duration_minutes, whole(1, 1439)), W.duration],
    ["rpe", numberField(a.rpe, whole(1, 10)), W.rpe],
    ["avg_hr", numberField(a.avg_hr, whole(40, 250)), W.hr],
    ["peak_hr", numberField(a.peak_hr, whole(40, 250)), W.hr],
    ["calories", numberField(a.calories, (n) => n > 0 && n < 100000), W.calories],
    ["distance", numberField(a.distance, (n) => n >= 0), W.distance],
    ["sets", numberField(a.sets, whole(1, 50)), W.sets],
    ["reps", numberField(a.reps, whole(1, 1000)), W.reps],
    ["weight", numberField(a.weight, (n) => n > 0 && n < 2000), W.weight],
  ];
  const numbers: Record<string, number | null> = {};
  for (const [name, read, words] of checks) {
    if (!read) return { problem: words };
    numbers[name] = read.value;
  }
  if (!blank(a.weight_unit) && a.weight_unit !== "lbs" && a.weight_unit !== "kg") return { problem: W.weightUnit };

  const summary = typeof a.summary === "string" ? a.summary : "";
  const rawText = typeof body.raw_text === "string" && body.raw_text.trim() !== "" ? body.raw_text : summary;
  const detail = a.detail && typeof a.detail === "object" ? { detail: a.detail } : {};
  // Only a screenshot in the member's own folder is kept.
  const imagePath = typeof body.image_path === "string" && body.image_path.startsWith(`${userId}/`) && !body.image_path.includes("..")
    ? body.image_path : null;

  return {
    row: {
      user_id: userId,
      date,
      raw_text: rawText.slice(0, 20000),
      workout_type: a.workout_type,
      activity_type: textOrNull(a.activity_type, 100),
      ...numbers,
      distance_unit: textOrNull(a.distance_unit, 20),
      score: textOrNull(a.score, 200),
      movement: textOrNull(a.movement, 200),
      weight_unit: blank(a.weight_unit) ? null : a.weight_unit,
      image_path: imagePath,
      parsed: { summary, ...detail },
      is_benchmark: a.is_benchmark === true,
    },
  };
}

/** The benchmark that rides along, when the activity is one and it has a usable result. */
export function readBenchmark(body: Record<string, unknown>): { name: string; value: number; unit: string } | null {
  const a = (body.activity ?? {}) as Record<string, unknown>;
  const b = a.benchmark as Record<string, unknown> | null | undefined;
  if (a.is_benchmark !== true || !b) return null;
  const name = textOrNull(b.name, 200);
  if (!name || typeof b.value !== "number" || !Number.isFinite(b.value) || b.value <= 0) return null;
  return { name, value: b.value, unit: typeof b.unit === "string" ? b.unit.slice(0, 40) : "" };
}

export async function saveActivity(supa: SupabaseClient, userId: string, body: Record<string, unknown>): Promise<ActivityAnswer> {
  if (body.action === "delete") {
    const id = textOrNull(body.id, 64);
    if (!id) return refuse(W.notFound, 404);
    const res = await supa.from("athlete_activities").delete().eq("id", id).eq("user_id", userId).select("id");
    if (res.error) { console.error("[activity-save] delete:", res.error.message); return refuse(W.undeleted, 500); }
    if (((res.data ?? []) as unknown[]).length === 0) return refuse(W.notFound, 404);
    return { status: 200, body: { ok: true } };
  }
  if (body.action !== "save") return refuse("Unknown action");

  const read = readActivity(userId, body);
  if ("problem" in read) return refuse(read.problem);
  const benchmark = readBenchmark(body);

  const inserted = await supa.from("athlete_activities").insert(read.row).select().single();
  if (inserted.error || !inserted.data) {
    console.error("[activity-save] activity:", inserted.error?.message);
    return refuse(W.unsaved, 500);
  }
  const activity = inserted.data as Record<string, unknown>;
  if (!benchmark) return { status: 200, body: { ok: true, activity } };

  // Take back out what this save wrote, so a failed save leaves nothing behind.
  const undo = async (benchmarkId: string | null) => {
    if (benchmarkId) {
      const r = await supa.from("athlete_benchmarks").delete().eq("id", benchmarkId).eq("user_id", userId);
      if (r.error) console.error("[activity-save] undo benchmark:", r.error.message);
    }
    const r = await supa.from("athlete_activities").delete().eq("id", activity.id as string).eq("user_id", userId);
    if (r.error) console.error("[activity-save] undo activity:", r.error.message);
  };

  try {
    // The earlier current results of the same name (any letter case) and unit.
    const earlier = (await pullCurrentBenchmarks(supa, userId, benchmark.unit))
      .filter((b) => b.name.toLowerCase() === benchmark.name.toLowerCase())
      .map((b) => b.id);
    const added = await supa.from("athlete_benchmarks").insert({
      user_id: userId, name: benchmark.name, value: benchmark.value, unit: benchmark.unit,
      date: read.row.date, is_current: true, source_activity_id: activity.id,
    }).select("id").single();
    if (added.error || !added.data) throw new Error(`benchmark: ${added.error?.message}`);
    if (earlier.length > 0) {
      const flipped = await supa.from("athlete_benchmarks").update({ is_current: false }).in("id", earlier).eq("user_id", userId);
      if (flipped.error) {
        await undo((added.data as { id: string }).id);
        console.error("[activity-save] earlier benchmarks:", flipped.error.message);
        return refuse(W.unsaved, 500);
      }
    }
  } catch (e) {
    console.error("[activity-save]", e);
    await undo(null);
    return refuse(W.unsaved, 500);
  }
  return { status: 200, body: { ok: true, activity } };
}
