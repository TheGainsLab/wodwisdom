/**
 * metcon-workcalc.ts — compute power (joules/watts) for a LOGGED metcon block.
 *
 * P5's converter. A logged metcon stores per-round movement volumes + a
 * scheme string + a result; work-calc's inline mode needs pre-expanded
 * totals + the decomposed result. Bridging that:
 *
 *   1. Code reads the workout's SHAPE (how many times each movement is
 *      done) from the written block's typed format and its movement rows,
 *      and the member's result from the saved score (shapeFromFormat). No AI
 *      reads a workout for a stored figure (owner, 2026-12-20).
 *   2. Code does the arithmetic (sum the sequences), builds the
 *      WorkCalcMovement[], calls work-calc, applies the store-gate.
 *
 * Exact-or-skip: any gap — no bodyweight or gender on file, a format code
 * cannot read exactly, a capped finish, work-calc failure, an un-modeled
 * movement — gives no power and a stored reason. A wrong figure is worse
 * than none.
 *
 * A workout logged from a written block with a typed format can have power.
 * One typed in freely, or written before the format was saved, has none.
 */

import { computeWork } from "./work-calc.ts";
import type { WorkCalcMovement, Gender } from "./compute-benchmarks.ts";
import { bodyweightKg, KG_PER_LB } from "./units.ts";

const LBS_PER_KG = KG_PER_LB;

// ── athlete param normalizers (mirror log-throwback) ───────────────────────

/** Stored bodyweight → kilograms. Null when unusable; a unit that is
 *  neither "lbs" nor "kg" is not read as either (units.ts). */
export const toKg = bodyweightKg;

/** Profile gender → work-calc "men"/"women"; null when unknown. */
export function normalizeGender(raw: unknown): Gender | null {
  if (typeof raw !== "string") return null;
  const g = raw.trim().toLowerCase();
  if (g === "men" || g === "male" || g === "m") return "men";
  if (g === "women" || g === "female" || g === "w" || g === "f") return "women";
  return null;
}

/** Distance value + its (tolerantly-spelled) unit → metres. work-calc's
 *  inline API only accepts "m", so everything is normalized to metres. */
function toMeters(value: number, unit: string | null): number {
  const u = (unit ?? "").trim().toLowerCase();
  if (u === "ft" || u === "feet" || u === "foot") return value * 0.3048;
  return value;
}

// ── input / output types ───────────────────────────────────────────────────

export interface MetconMovementInput {
  movement: string;
  reps: number | null;
  weight: number | null;
  weight_unit: string | null; // "lbs" | "kg"
  distance: number | null;
  distance_unit: string | null; // "ft" | "m"
  calories: number | null;
}

export interface MetconBlockInput {
  block_scheme: string | null;
  block_text: string | null;
  score: string | null;
  capped: boolean | null;
  capped_reps: number | null;
  /** AMRAP duration / time cap in seconds — the AMRAP watts divisor. */
  time_cap_seconds: number | null;
  movements: MetconMovementInput[];
  /** The written block's typed format, and the counts of the written row
   *  each logged line was built from (same order). Absent for a workout
   *  that was not logged from a written block. */
  scheme_format?: PowerFormat | null;
  written?: WrittenCounts[] | null;
}

export interface MetconAthlete {
  bodyweight: number | null;
  units: string | null;
  gender: string | null;
}

export interface MetconPowerResult {
  joules: number;
  avg_power_watts: number | null;
  avg_w_per_kg: number | null;
  body_mass_kg: number | null;
  /** The clock the power is worked out over: the finish time, or the fixed
   *  time of an AMRAP or EMOM. */
  work_seconds: number;
  /** True when the service used its default bodyweight (84 kg men, 64 kg
   *  women) because none was sent. */
  body_mass_was_default: boolean;
}

/** Why a metcon has no power. Stored with the result, so the causes can be
 *  counted (owner, 2026-12-17). */
export type MetconPowerSkip =
  | "no_gender"
  | "no_bodyweight"       // none on file: the service's default is not used
  | "no_saved_format"     // no typed format to read the workout's shape from
  | "no_movements"
  | "capped"
  | "not_read"            // (stored before 2026-12-20, when an AI read the shape)
  | "unsure"              // (the same)
  | "format_not_covered"  // the saved format is not one code reads exactly
  | "no_time"
  | "no_rounds"
  | "nothing_to_compute"
  | "service_no_answer"
  | "movement_not_computed"; // the service could not compute every movement

export type MetconPowerOutcome =
  | { ok: true; power: MetconPowerResult }
  | { ok: false; reason: MetconPowerSkip; detail: { movements: string[]; note?: string; reply?: unknown } };

/** A saved metcon's movement lines as the power step reads them. A calorie
 *  line carries its count in `calories` (the day page's save), or, from the
 *  older page, in `reps` under a "cal" distance unit. Either way it goes to
 *  the service as calories, never as reps. */
export function powerMovements(entries: ReadonlyArray<{
  movement?: string | null; reps?: number | null; weight?: number | null; weight_unit?: string | null;
  distance?: number | null; distance_unit?: string | null; calories?: number | null;
}>): MetconMovementInput[] {
  return entries.filter((e) => e.movement?.trim()).map((e) => {
    const flagged = e.distance_unit === "cal";
    const calories = typeof e.calories === "number" && e.calories > 0 ? e.calories : flagged ? (e.reps ?? e.distance ?? null) : null;
    const isCal = calories != null || flagged;
    return {
      movement: (e.movement as string).trim(),
      reps: isCal ? null : (e.reps ?? null),
      weight: e.weight ?? null,
      weight_unit: e.weight_unit ?? null,
      distance: isCal ? null : (e.distance ?? null),
      distance_unit: isCal ? null : (e.distance_unit ?? null),
      calories,
    };
  });
}

// ── the workout's shape, read by code from its saved format ─────────────────
//
// Owner, 2026-12-20: no AI reads a workout for a stored figure. The shape
// (how many times each movement is done) is read from the written block's
// typed format (scheme_format) and its movement rows, and the member's result
// is read from the score as saved. A workout this cannot read exactly has no
// power, and the reason is stored. Nothing is estimated.

/** The written block's format, as far as this reads it. */
export interface PowerFormat {
  format?: string | null;
  minutes?: number | null;
  rounds?: number | null;
  rounds_pattern?: number[] | null;
  stations?: number[][] | null;
}
/** One written movement row's counts (the row a logged line was built from). */
export interface WrittenCounts {
  reps?: number | null; rep_scheme?: number[] | null;
  calories?: number | null; cal_scheme?: number[] | null;
  distance?: number | null; distance_scheme?: number[] | null;
}

interface Resolution {
  workout_type: "for_time" | "amrap" | "emom";
  movements: { index: number; volume_by_round: number[] }[];
  decomposed_result: { time_seconds?: number; rounds?: number; partial_reps?: number };
  /** The fixed clock of an AMRAP or EMOM, from the format's minutes. */
  clock_seconds?: number;
}
type Shape = { ok: true; resolution: Resolution } | { ok: false; reason: MetconPowerSkip; note: string };

const whole = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const list = (v: unknown): number[] | null => (Array.isArray(v) && v.length > 0 && v.every((n) => typeof n === "number" && n > 0) ? v as number[] : null);

/** "6:45" or "1:02:10" → seconds. A bare number is not read: it does not say
 *  whether it is seconds or minutes. */
export function finishSeconds(score: string | null): number | null {
  const m = (score ?? "").trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const sec = Number(m[3]);
  if (sec > 59) return null;
  const t = Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + sec;
  return t > 0 ? t : null;
}

/** "8+12" → 8 rounds and 12 reps; "8" → 8 rounds. */
export function roundsScore(score: string | null): { rounds: number; partial: number } | null {
  const m = (score ?? "").trim().match(/^(\d+)(?:\s*\+\s*(\d+))?(?:\s*(?:rounds?|rds?))?$/i);
  return m ? { rounds: Number(m[1]), partial: Number(m[2] ?? 0) } : null;
}

/** Pure: how many times each movement was done, from the saved format. */
export function shapeFromFormat(block: MetconBlockInput): Shape {
  const no = (reason: MetconPowerSkip, note: string): Shape => ({ ok: false, reason, note });
  const sf = block.scheme_format ?? null;
  const written = block.written ?? null;
  if (!sf?.format || !written) return no("no_saved_format", "the workout has no saved format to read");
  if (written.length !== block.movements.length) return no("no_saved_format", "the logged lines are not the written movements");

  // Each movement: its written scheme (a list, one count per round), or the
  // one count logged for it (per round, or per minute in an EMOM).
  const counts = block.movements.map((logged, i) => {
    const w = written[i];
    const scheme = list(w.rep_scheme) ?? list(w.cal_scheme) ?? list(w.distance_scheme);
    const loggedCount = logged.calories ?? logged.distance ?? logged.reps ?? null;
    const writtenCount = w.calories ?? w.distance ?? w.reps ?? null;
    return { scheme, loggedCount, writtenCount, isDistance: typeof logged.distance === "number" && logged.distance > 0 };
  });
  for (const [i, c] of counts.entries()) {
    const name = block.movements[i].movement;
    // A scheme's logged count is its written total. One the member changed
    // does not say how the change fell across the rounds.
    if (c.scheme && c.loggedCount !== c.writtenCount) return no("format_not_covered", `${name}: the count was changed on a movement written as a scheme`);
    if (!c.scheme && !(typeof c.loggedCount === "number" && c.loggedCount > 0)) return no("format_not_covered", `${name}: no count is logged for it`);
  }
  const fixed = (i: number) => counts[i].loggedCount as number;
  const each = (build: (i: number) => number[] | null): Resolution["movements"] | null => {
    const out: Resolution["movements"] = [];
    for (let i = 0; i < counts.length; i++) {
      const v = build(i);
      if (!v) return null;
      out.push({ index: i, volume_by_round: v });
    }
    return out;
  };

  if (sf.format === "amrap") {
    if (!whole(sf.minutes)) return no("no_time", "the AMRAP has no minutes saved");
    if (counts.some((c) => c.scheme)) return no("format_not_covered", "an AMRAP with a movement written as a scheme");
    const r = roundsScore(block.score);
    if (!r) return no("no_rounds", "the result is not rounds, or rounds + reps");
    // Reps into the next round are handed to the movements in order. Past a
    // distance movement that is not a count of reps, so it is not read.
    if (r.partial > 0 && counts.some((c) => c.isDistance)) return no("format_not_covered", "extra reps in an AMRAP with a distance movement");
    if (r.partial >= counts.reduce((n, _c, i) => n + fixed(i), 0)) return no("no_rounds", "the extra reps are a whole round or more");
    return { ok: true, resolution: { workout_type: "amrap", movements: each((i) => [fixed(i)])!, decomposed_result: { rounds: r.rounds, partial_reps: r.partial }, clock_seconds: sf.minutes * 60 } };
  }

  if (sf.format === "emom") {
    if (!whole(sf.minutes)) return no("no_time", "the EMOM has no minutes saved");
    const slots = Array.isArray(sf.stations) ? sf.stations : [];
    if (slots.length === 0) return no("format_not_covered", "an EMOM with no minute-by-minute stations saved");
    if (sf.minutes % slots.length !== 0) return no("format_not_covered", "the EMOM's minutes are not a whole number of rotations");
    if (counts.some((c) => c.scheme)) return no("format_not_covered", "an EMOM with a movement written as a scheme");
    const turns = sf.minutes / slots.length;
    const moves = each((i) => {
      const inSlots = slots.filter((s) => Array.isArray(s) && s.includes(i)).length;
      return inSlots > 0 ? Array(inSlots * turns).fill(fixed(i)) : null;
    });
    if (!moves) return no("format_not_covered", "a movement of the EMOM is in no minute");
    return { ok: true, resolution: { workout_type: "emom", movements: moves, decomposed_result: {}, clock_seconds: sf.minutes * 60 } };
  }

  if (sf.format === "rft" || sf.format === "for_time") {
    const time = finishSeconds(block.score);
    if (time == null) return no("no_time", "the result is not a finish time");
    const pattern = sf.format === "for_time" ? list(sf.rounds_pattern) : null;
    const rounds = whole(sf.rounds) ? sf.rounds : null;
    let moves: Resolution["movements"] | null;
    if (pattern && pattern.length > 1) {
      // A ladder: every movement must carry the ladder's own list. A movement
      // with one fixed count beside a ladder does not say whether it is done
      // once or every round.
      moves = each((i) => (counts[i].scheme && counts[i].scheme!.length === pattern.length ? counts[i].scheme : null));
      if (!moves) return no("format_not_covered", "a ladder with a movement that does not carry the ladder's counts");
    } else if (rounds != null) {
      moves = each((i) => counts[i].scheme ? (counts[i].scheme!.length === rounds ? counts[i].scheme : null) : Array(rounds).fill(fixed(i)));
      if (!moves) return no("format_not_covered", "a scheme that does not have one count per round");
    } else if (sf.format === "rft") {
      return no("format_not_covered", "rounds for time with no number of rounds saved");
    } else {
      // One pass: each movement once, or through its own scheme.
      moves = each((i) => counts[i].scheme ?? [fixed(i)]);
    }
    return { ok: true, resolution: { workout_type: "for_time", movements: moves!, decomposed_result: { time_seconds: time } } };
  }

  return no("format_not_covered", `the format "${sf.format}" is not one power is worked out for`);
}

// ── public entry point ─────────────────────────────────────────────────────

/**
 * Compute power for a logged metcon block. Returns the power columns to store
 * on workout_log_blocks, or null (skip — leave the columns null).
 */
export async function computeMetconPower(
  block: MetconBlockInput,
  athlete: MetconAthlete,
): Promise<MetconPowerResult | null> {
  const outcome = await metconPowerOutcome(block, athlete);
  return outcome.ok ? outcome.power : null;
}

/**
 * The same, with the reason when there is no power: what the save stores.
 */
export async function metconPowerOutcome(
  block: MetconBlockInput,
  athlete: MetconAthlete,
  deps: { work?: typeof computeWork } = {},
): Promise<MetconPowerOutcome> {
  const names = block.movements.map((m) => m.movement);
  const skip = (reason: MetconPowerSkip, extra: { note?: string; reply?: unknown } = {}): MetconPowerOutcome =>
    ({ ok: false, reason, detail: { movements: names, ...extra } });
  const gender = normalizeGender(athlete.gender);
  if (!gender) {
    console.warn("[metcon-workcalc] skip: athlete gender unknown");
    return skip("no_gender");
  }
  if (!block.movements.length) {
    console.warn("[metcon-workcalc] skip: block has no movements");
    return skip("no_movements");
  }
  if (block.capped) {
    console.warn("[metcon-workcalc] skip: block is capped");
    return skip("capped");
  }

  // The member's own bodyweight, or nothing: with none sent the service would
  // use 84 kg (men) or 64 kg (women) and the figure would not be theirs
  // (owner, 2026-12-20).
  const bodyMassKg = toKg(athlete.bodyweight, athlete.units);
  if (bodyMassKg == null) {
    console.warn("[metcon-workcalc] skip: no bodyweight on file");
    return skip("no_bodyweight");
  }

  const shape = shapeFromFormat(block);
  if (!shape.ok) {
    console.warn(`[metcon-workcalc] skip: ${shape.reason} — ${shape.note}`);
    return skip(shape.reason, { note: shape.note });
  }
  const resolution = shape.resolution;

  const isAmrap = resolution.workout_type === "amrap";
  const isEmom = resolution.workout_type === "emom";
  // AMRAP + EMOM run on a fixed clock — the time cap (AMRAP) / the EMOM
  // duration; both stored in time_cap_seconds. For-Time's clock is the
  // finish time decomposed from the score.
  const isTimeFixed = isAmrap || isEmom;

  // Resolve the workout clock.
  let timeSeconds: number;
  if (isTimeFixed) {
    // The format's own minutes; the block's cap is the same clock, stored.
    const cap = resolution.clock_seconds ?? block.time_cap_seconds;
    if (typeof cap !== "number" || cap <= 0) {
      console.warn(`[metcon-workcalc] skip: ${resolution.workout_type} has no time_cap_seconds`);
      return skip("no_time", { note: `${resolution.workout_type} with no time cap` });
    }
    timeSeconds = cap;
  } else {
    const t = resolution.decomposed_result.time_seconds;
    if (typeof t !== "number" || t <= 0) {
      console.warn("[metcon-workcalc] skip: no usable time_seconds for For-Time");
      return skip("no_time");
    }
    timeSeconds = t;
  }

  // AMRAP rounds + partial reps, from the decomposed score ("3+11" → 3, 11).
  let rounds = 0;
  let partialRemaining = 0;
  if (isAmrap) {
    const r = resolution.decomposed_result.rounds;
    if (typeof r !== "number" || r < 0) {
      console.warn("[metcon-workcalc] skip: AMRAP missing rounds in decomposed_result");
      return skip("no_rounds");
    }
    rounds = r;
    partialRemaining = resolution.decomposed_result.partial_reps ?? 0;
  }

  // movement index → its per-round volume sequence (the AI's enumeration).
  const volByIndex = new Map<number, number[]>();
  for (const r of resolution.movements) {
    if (Array.isArray(r.volume_by_round)) volByIndex.set(r.index, r.volume_by_round);
  }

  // Build WorkCalcMovement[] — every movement carries its WHOLE-WORKOUT total
  // (work-calc then returns a per_workout figure):
  //   For-Time / EMOM → sum of the per-round / per-minute sequence (both are
  //              fully prescribed — the AI enumerated every entry).
  //   AMRAP    → rounds × per-round + the partial reps, allocated across
  //              movements in workout order (partial 11 over [8 thruster,
  //              10 pull-up] → 8 thruster + 3 pull-up).
  const movements: WorkCalcMovement[] = [];
  for (let i = 0; i < block.movements.length; i++) {
    const entry = block.movements[i];
    const vbr = volByIndex.get(i);
    if (!entry || !vbr || vbr.length === 0) continue;

    let total: number;
    if (isAmrap) {
      const perRound = vbr[0] ?? 0;
      const take = Math.max(0, Math.min(partialRemaining, perRound));
      partialRemaining -= take;
      total = rounds * perRound + take;
    } else {
      total = vbr.reduce((s, n) => s + (Number.isFinite(n) ? n : 0), 0);
    }
    if (total <= 0) continue;

    const mv: WorkCalcMovement = { movement_name: entry.movement };

    if (typeof entry.weight === "number" && entry.weight > 0) {
      const lbs = entry.weight_unit === "kg" ? entry.weight / LBS_PER_KG : entry.weight;
      if (gender === "men") mv.load_lbs_men = lbs;
      else mv.load_lbs_women = lbs;
    }

    // Specifier — exactly one of calories / distance / reps, per the entry.
    if (typeof entry.calories === "number" && entry.calories > 0) {
      mv.calories = total;
    } else if (typeof entry.distance === "number" && entry.distance > 0) {
      mv.distance_value = toMeters(total, entry.distance_unit);
      mv.distance_unit = "m";
    } else {
      mv.reps_total = total;
    }
    movements.push(mv);
  }
  if (movements.length === 0) {
    console.warn("[metcon-workcalc] skip: no usable movements after build");
    return skip("nothing_to_compute");
  }

  const result = await (deps.work ?? computeWork)(
    { movements },
    {
      gender,
      body_mass_kg: bodyMassKg,
      time_seconds: timeSeconds,
    },
  );
  if (!result) {
    console.warn("[metcon-workcalc] skip: work-calc returned null");
    return skip("service_no_answer");
  }
  // Store only when every movement was computed — then total_joules is the
  // athlete's complete effort. `unit`/`compute_status` are not validity
  // signals (a `per_round`-tagged result can still carry a complete total);
  // `fully_computed` is.
  if (!result.fully_computed) {
    console.warn(
      `[metcon-workcalc] skip: gate — fully_computed=${result.fully_computed} fully_modeled=${result.fully_modeled} unit=${result.unit}`,
    );
    // What was sent and what came back, so the movement at fault can be found.
    return skip("movement_not_computed", { reply: result.reply ?? { fully_modeled: result.fully_modeled, fully_computed: result.fully_computed, unit: result.unit } });
  }

  // The member's bodyweight was sent. The figure is stored only when the
  // service confirms that is the body mass it used: its flag says so, or the
  // mass it reports using is the one sent.
  const used = result.body_mass_kg_used;
  if (result.body_mass_was_default === true) {
    console.warn("[metcon-workcalc] skip: the service used its default bodyweight");
    return skip("no_bodyweight", { note: "the service used its default bodyweight" });
  }
  const confirmed = result.body_mass_was_default === false || (used != null && Math.abs(used - bodyMassKg) < 0.001);
  if (!confirmed || (used != null && Math.abs(used - bodyMassKg) >= 0.001)) {
    console.warn("[metcon-workcalc] skip: the service did not confirm the bodyweight it used");
    return skip("service_no_answer", { note: "the service did not confirm it used the bodyweight sent" });
  }

  // Average power = work ÷ time, at the member's own body mass (owner,
  // 2026-12-20: kept here, the one place). The service returns watts:null
  // for inline workouts, so: avg watts = total_joules / time_seconds.
  const bodyMass = bodyMassKg;
  const rawWatts = result.watts ??
    (typeof timeSeconds === "number" && timeSeconds > 0
      ? result.total_joules / timeSeconds
      : null);
  const watts = rawWatts != null ? Math.round(rawWatts * 10) / 10 : null;
  const rawWPerKg = result.w_per_kg ??
    (watts != null && typeof bodyMass === "number" && bodyMass > 0
      ? watts / bodyMass
      : null);
  const wPerKg = rawWPerKg != null ? Math.round(rawWPerKg * 100) / 100 : null;

  console.log(
    `[metcon-workcalc] computed: joules=${result.total_joules} watts=${watts} w/kg=${wPerKg}`,
  );
  return {
    ok: true,
    power: {
      joules: result.total_joules,
      avg_power_watts: watts,
      avg_w_per_kg: wPerKg,
      body_mass_kg: bodyMass,
      work_seconds: timeSeconds,
      body_mass_was_default: result.body_mass_was_default === true,
    },
  };
}
