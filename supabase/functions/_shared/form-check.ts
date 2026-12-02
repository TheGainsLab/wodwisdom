/**
 * form-check.ts — THE check on anything an AI writes into a program
 * (2026-12-02, "one checking process").
 *
 * It asks one question: can this be saved and read? A block has a real type
 * and a valid typed format; every movement has a name; a movement in a
 * working block has its numbers; a max-effort row sits where a clock can cap
 * it; a week has its days and each day the blocks its plan gave it.
 *
 * It judges NOTHING about what was chosen: no movement is matched against a
 * list of words, no coaching rule is enforced here. Coaching rules are in
 * the writers' instructions.
 *
 * ONE check, used for everything written:
 *   - the week writer's week      (generate-program-v3)
 *   - the composer's metcons      (compose-metcons.ts)
 *   - the change writer's blocks  (chat)
 * and ONE response to a miss: it goes back, once, to the AI that wrote it.
 *
 * BEFORE: four paths had four sets of checks (12 week audits sorted three
 * ways, a block rewriter that redid a failing block up to 6 passes, a
 * separate checker for coach-made changes that demanded numbers on a warm-up
 * movement a week was allowed to write name-only, and word-matching checks
 * on metcons). In 16 builds the rewriter ran once.
 *
 * Every check is a typed comparison. Pure, no IO.
 */

import { BLOCK_TYPES, type BlockPrescription, type MovementPrescription, type WeekPrescription } from "./v2-output-schema.ts";

// ── a movement has its numbers ────────────────────────────────────────────

function movementHasAnyPrescription(m: MovementPrescription): boolean {
  return (
    // max_effort IS a prescription: "as many as possible in the window".
    // Placement legality is auditMaxEffort's job, not this rule's.
    m.max_effort === true ||
    (m.sets != null && m.sets > 0) ||
    (m.reps != null && m.reps > 0) ||
    // rep_scheme is the canonical rep specifier — writer prompt tells the
    // LLM to emit this and leave reps null (the save layer derives reps as
    // sum(rep_scheme)). Required-fields must accept it as a valid prescription.
    (Array.isArray(m.rep_scheme)
      && m.rep_scheme.length > 0
      && m.rep_scheme.some((n) => typeof n === "number" && n > 0)) ||
    // calories is the typed specifier for Cal Row / Cal Bike / Cal Ski;
    // cal_scheme/distance_scheme are the varying-round mirrors of rep_scheme.
    (m.calories != null && m.calories > 0) ||
    (Array.isArray(m.cal_scheme) && m.cal_scheme.some((n) => typeof n === "number" && n > 0)) ||
    (Array.isArray(m.distance_scheme) && m.distance_scheme.some((n) => typeof n === "number" && n > 0)) ||
    (m.weight != null && m.weight > 0) ||
    (m.time_seconds != null && m.time_seconds > 0) ||
    (m.distance != null && m.distance > 0)
  );
}

/** Block types whose every movement carries numbers. Warm-up, mobility,
 *  cool-down and active recovery read naturally by name alone ("Cat-cow,
 *  slow"), whoever writes them. */
const NUMBERS_REQUIRED = new Set(["strength", "accessory", "metcon", "skills"]);

// ── the typed format is valid ─────────────────────────────────────────────

const SCHEME_REQUIRED_BLOCK_TYPES = new Set([
  "strength",
  "accessory",
  "metcon",
  "skills",
  "cardio",
]);

/** Per-block scheme_format problems — shared by the generation audit and
 *  the chat-proposal validator so both paths enforce one contract. All
 *  checks are typed comparisons; no prose parsing (project law). */
export function blockSchemeFormatProblems(b: BlockPrescription): string[] {
  const problems: string[] = [];
  const sf = b.scheme_format;
  if (!SCHEME_REQUIRED_BLOCK_TYPES.has(b.block_type)) return problems;
  if (!sf || !sf.format) {
    problems.push(`(${b.block_type}): scheme_format is missing — every prescription block declares its typed format (amrap/emom/rft/for_time/intervals/steady/work_sets/work_up/complex/straight_sets/rounds_ntf).`);
    return problems;
  }
  const need = (cond: boolean, msg: string) => { if (!cond) problems.push(`(${b.block_type}, ${sf.format}): ${msg}`); };
  switch (sf.format) {
    case "amrap":
      need(sf.minutes != null && sf.minutes > 0, "minutes is required.");
      break;
    case "emom": {
      need(sf.minutes != null && sf.minutes > 0, "minutes is required.");
      if (Array.isArray(sf.stations) && sf.stations.length > 0) {
        const slots = sf.stations.length;
        if (sf.minutes != null && sf.minutes % slots !== 0) {
          problems.push(`(${b.block_type}, emom): ${sf.minutes} minutes is not a multiple of ${slots} stations — every station gets the same number of rounds (use ${Math.floor(sf.minutes / slots) * slots} or ${Math.ceil(sf.minutes / slots) * slots}).`);
        }
        const movementCount = (b.movements ?? []).length;
        const referenced = new Set<number>();
        for (const slot of sf.stations) {
          for (const idx of slot) {
            if (!Number.isInteger(idx) || idx < 0 || idx >= movementCount) {
              problems.push(`(${b.block_type}, emom): station index ${idx} does not point at a movement row (0..${movementCount - 1}).`);
            } else {
              referenced.add(idx);
            }
          }
        }
        // Coverage — the mirror of the in-range check. A movement in the
        // block but in no station is work the header cannot place: the
        // athlete can't tell which minute it belongs to.
        for (let mi = 0; mi < movementCount; mi++) {
          if (!referenced.has(mi)) {
            const name = b.movements?.[mi]?.movement ?? `movement ${mi}`;
            problems.push(`(${b.block_type}, emom): movement[${mi}] "${name}" is not assigned to any station — every movement must appear in the station map (pack it into a slot, add a station with a divisible minute count, or remove it).`);
          }
        }
      }
      break;
    }
    case "rft":
    case "rounds_ntf":
      need(sf.rounds != null && sf.rounds > 0, "rounds is required.");
      break;
    case "intervals":
      need(sf.rounds != null && sf.rounds > 0, "rounds is required.");
      need(sf.work_seconds != null && sf.work_seconds > 0, "work_seconds is required.");
      need(sf.rest_seconds != null && sf.rest_seconds > 0, "rest_seconds is required.");
      break;
    case "for_time": {
      const pattern = sf.rounds_pattern;
      if (Array.isArray(pattern) && pattern.length > 1) {
        for (const m of b.movements ?? []) {
          for (const arr of [m.rep_scheme, m.cal_scheme, m.distance_scheme]) {
            if (!Array.isArray(arr) || arr.length < 2) continue;
            if (arr.every((n) => n === arr[0])) continue; // uniform — not pattern-shaped
            if (arr.length !== pattern.length || arr.some((n, k) => n !== pattern[k])) {
              problems.push(`(metcon, for_time): rounds_pattern [${pattern.join(",")}] does not match "${m.movement}" scheme [${arr.join(",")}] — they must be identical.`);
            }
          }
        }
      }
      break;
    }
    default:
      break; // steady / work_sets / work_up / complex / straight_sets: no required numerics
  }
  return problems;
}

// ── a max-effort row sits where a clock caps it ───────────────────────────

/** max_effort means "as many as possible in the remaining window": only in a
 *  metcon, only on the last row, at most one, never in a plain AMRAP, only
 *  where a clock bounds it, and with no number beside it. */
function maxEffortProblems(b: BlockPrescription): string[] {
  const movements = b.movements ?? [];
  const flagged = movements.map((m, j) => ({ m, j })).filter(({ m }) => m.max_effort === true);
  if (flagged.length === 0) return [];
  const out: string[] = [];
  const fmt = b.scheme_format?.format;
  if (b.block_type !== "metcon") out.push(`(${b.block_type}): max_effort is only valid in a metcon block — give this movement a number.`);
  if (fmt === "amrap") out.push(`(${b.block_type}): max_effort inside an AMRAP. An AMRAP's movements carry fixed reps each round; the rounds are what is open-ended.`);
  if (flagged.length > 1) out.push(`(${b.block_type}): ${flagged.length} max_effort movements. At most one per block.`);
  if (flagged.some(({ j }) => j !== movements.length - 1)) out.push(`(${b.block_type}): max_effort on a movement that is not the last. Only the block's last movement may be max_effort.`);
  const bounded = (b.time_cap_seconds != null && b.time_cap_seconds > 0) || fmt === "intervals" || fmt === "emom";
  if (!bounded) out.push(`(${b.block_type}): max_effort with no clock to cap it. The block needs work/rest windows, an EMOM, or a time cap.`);
  for (const { m } of flagged) {
    const hasVolume = (m.reps != null && m.reps > 0) || (m.calories != null && m.calories > 0) ||
      (m.time_seconds != null && m.time_seconds > 0) || (m.distance != null && m.distance > 0) ||
      (Array.isArray(m.rep_scheme) && m.rep_scheme.length > 0) ||
      (Array.isArray(m.cal_scheme) && m.cal_scheme.length > 0) ||
      (Array.isArray(m.distance_scheme) && m.distance_scheme.length > 0);
    if (hasVolume) out.push(`(${b.block_type}) "${m.movement}": max_effort together with a number. max_effort means the amount is not known until it is done: leave the number fields empty.`);
  }
  return out;
}

// ── one block ─────────────────────────────────────────────────────────────

/** What stops ONE block from being saved and read. Empty = nothing. */
export function blockFormProblems(b: BlockPrescription): string[] {
  const problems: string[] = [];
  if (!(BLOCK_TYPES as readonly string[]).includes(b?.block_type as string)) {
    problems.push(`block_type "${String(b?.block_type)}" is not one of: ${BLOCK_TYPES.join(", ")}.`);
  }
  const movements = Array.isArray(b?.movements) ? b.movements : [];
  if (movements.length === 0) {
    problems.push(`(${b?.block_type}): the block has no movements.`);
    return problems;
  }
  problems.push(...blockSchemeFormatProblems(b));
  for (const m of movements) {
    const name = (m?.movement ?? "").trim();
    if (!name) { problems.push(`(${b.block_type}): a movement has no name.`); continue; }
    if (NUMBERS_REQUIRED.has(b.block_type) && !movementHasAnyPrescription(m)) {
      problems.push(`(${b.block_type}) "${name}": no numbers. Fill at least one of sets, reps, rep_scheme, calories, weight, time_seconds, distance, or mark it max_effort.`);
    }
    // A distance without a unit reads as a bare number.
    const hasDistance = (m.distance != null && m.distance > 0) ||
      (Array.isArray(m.distance_scheme) && m.distance_scheme.some((n) => typeof n === "number" && n > 0));
    if (hasDistance && m.distance_unit !== "ft" && m.distance_unit !== "m") {
      problems.push(`(${b.block_type}) "${name}": a distance with no distance_unit (ft or m).`);
    }
  }
  problems.push(...maxEffortProblems(b));
  return problems;
}

// ── one week ──────────────────────────────────────────────────────────────

interface PlanDayLike { day_num: number; block_types?: string[] }

/**
 * What stops a written WEEK from being saved and read: it has its days, each
 * day has the block types its plan gave it and at most one metcon, and every
 * block passes blockFormProblems. Each line starts "Week W Day D".
 *
 * `leaveOut` names blocks that are not this writer's to answer for: a day's
 * metcon written by the composer was checked when it was composed, and its
 * misses went back to the composer.
 */
export function weekFormProblems(
  week: WeekPrescription,
  opts: { daysPerWeek: number; planDays?: PlanDayLike[] | null; leaveOut?: (dayNum: number, block: BlockPrescription) => boolean },
): string[] {
  const out: string[] = [];
  const days = Array.isArray(week?.days) ? week.days : [];
  if (days.length !== opts.daysPerWeek) out.push(`Week ${week?.week_num}: has ${days.length} day(s); it must have exactly ${opts.daysPerWeek}.`);
  const seen = new Set<number>();
  for (const day of days) {
    const where = `Week ${week.week_num} Day ${day.day_num}`;
    if (!Number.isInteger(day.day_num) || day.day_num < 1 || day.day_num > opts.daysPerWeek) out.push(`${where}: day_num must be 1 to ${opts.daysPerWeek}.`);
    if (seen.has(day.day_num)) out.push(`${where}: this day appears twice.`);
    seen.add(day.day_num);
    const blocks = Array.isArray(day.blocks) ? day.blocks : [];
    if (blocks.length === 0) { out.push(`${where}: the day has no blocks.`); continue; }
    if (blocks.filter((b) => b.block_type === "metcon").length > 1) out.push(`${where}: more than one metcon block. A day has one.`);
    const planned = (opts.planDays ?? []).find((d) => d.day_num === day.day_num)?.block_types ?? [];
    const written = new Set(blocks.map((b) => b.block_type as string));
    const missing = [...new Set(planned)].filter((t) => !written.has(t));
    if (missing.length > 0) out.push(`${where}: the plan gave this day ${missing.join(", ")} and the day has none.`);
    for (const b of blocks) {
      if (opts.leaveOut?.(day.day_num, b)) continue;
      for (const p of blockFormProblems(b)) out.push(`${where} ${p}`);
    }
  }
  return out;
}

/**
 * The send-back, as the week writer reads it: what it wrote, and each place
 * that cannot be saved. It is shown its own week so that it can fix those
 * places and leave the rest exactly as it was.
 */
export function formSendBack(problems: string[], asWritten: unknown): string {
  return [
    "WHAT YOU WROTE CANNOT BE SAVED AS IT IS. Below is the week exactly as you wrote it, then each place that is wrong. Emit the week again with every line fixed, and everything else exactly as it is below.",
    "",
    `THE WEEK AS YOU WROTE IT:\n${JSON.stringify(asWritten)}`,
    "",
    "WHAT IS WRONG:",
    ...problems.map((p) => `  - ${p}`),
  ].join("\n");
}
