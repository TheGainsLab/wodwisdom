/**
 * The Engine day open on the member's screen, for the chat coach.
 *
 * What the member's Engine IS (program, time trials, each session type, the
 * days ahead) is THEIR ENGINE in the member's text, written once from the
 * member record (engine-section.ts). This file adds only what the member
 * record does not hold: the day page they have open, the machine they picked
 * on it and the targets it shows (founder, 2026-12-09: "info should be in one
 * place, one time").
 *
 * The Engine catalog (days, day types) is the same for every member and is
 * read here directly. No member table is read here.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { CatalogEngineDay } from "./engine-block-resolve.ts";
import { describeEngineDay, describeEngineDayLength } from "./engine-day-text.ts";
import { ENGINE_EFFORT_LINES, noTrialCase } from "./engine-no-time-trial.ts";
import { SCREEN_TARGETS_RULES, screenTargetsBlock } from "./engine-screen-targets.ts";
import type { EngineDetailRows } from "./member-record.ts";

type Row = Record<string, unknown>;

/** What the coach does with THEIR ENGINE (the section holds facts only). */
export const ENGINE_SECTION_RULES =
  "\n\nUSING THEIR ENGINE: Use it to ground Engine questions — trends, readiness, time trials, summaries and insights on recent sessions. " +
  "Exact pacing targets for a specific training day are computed on that day's screen; for \"what's my target today\" questions, where they have a time trial on that machine, give your best read from " +
  "their time trials and sessions, and point the athlete to the training day page for the precise number. " +
  // Founder, 2026-12-14: the time trial sets the pacing for every other day.
  "TIME TRIAL FIRST: where THEIR ENGINE says no time trial is recorded, or none on the machine or in the unit they are asking about, there is no personal target there. " +
  "Whenever pacing, targets or how they are doing comes up, say so plainly and encourage them to do the time trial, naming its day: it is 10 minutes and it sets the pacing for every other session. " +
  "Encourage it; never refuse to help and never make it a condition. Until they have one, never give them a pace or any number as a target on that machine: describe the effort instead. " +
  "When they ask which program they're on, the answer is the program named there — never tell them they're \"on Year of the Engine\" unless that is the program named. " +
  "Connect your coaching to their stated goal where it's relevant. " +
  "For machine-specific answers, use the machine the athlete names; if they don't name one, use the machine they chose last, and say which machine you're assuming. " +
  "When they ask where a target comes from or say it feels wrong, explain the method; the exact number is worked out on the day's screen, so never contradict the screen.";

/** What the Coach does with THE ENGINE DAY OPEN ON THEIR SCREEN (the text holds facts only). */
export const ENGINE_DAY_RULES =
  "\n\nUSING THE ENGINE DAY OPEN ON THEIR SCREEN: You are coaching this athlete through that Engine session. Ground advice in its day type and what that type trains, and in THEIR ENGINE when relevant. " +
  "Where the day they are viewing is not the day they are on: if day position comes up, state plainly the day they are ON and the day they are VIEWING. NEVER assert the viewed day as the athlete's position, and never invent an explanation for the difference. " +
  "Where the session was written for them by the AI sequencer: coach THAT session; never reference or reconstruct the catalogue workout it replaced. " +
  "Where a machine is chosen for the session: tailor pacing and warm-up advice to THAT machine — do not hedge across machines. " +
  SCREEN_TARGETS_RULES;

const DAY_COLUMNS = "day_type, phase, block_count, set_rest_seconds, block_1_params, block_2_params, block_3_params, block_4_params";

/**
 * The day page the member has open, as text: which day it is and whether it
 * is the day they are on, the session as their page shows it, what its day
 * type trains, the machine they picked and the targets on the screen.
 *
 * "" when the program has no day at that position or the day has no stored
 * workout.
 */
export async function buildEngineDayOnScreen(
  // Read only for the Engine catalog: the same for every member.
  supa: SupabaseClient,
  // The member's Engine, from the member record.
  engine: EngineDetailRows,
  programVersion: string,
  // The position (1..N in their program) of the page open: the member's own day number.
  scopedSeq: number,
  selectedModality: string | null,
  selectedUnits: string | null,
  // The app's average target pace for the day, across all work. NOT what the
  // screen shows part by part: see screenTargets.
  targetPace: number | null,
  // The day they are on. The page open is only the page open: browsing other
  // days is a normal feature (July '26: a member on Day 3 viewed Day 4, and the
  // coach told him "the app has you on Day 4").
  athleteCurrentDay: number | null,
  // The day page's "Workout Details" rows, as the member sees them.
  screenTargets: string[] = [],
): Promise<string> {
  const at = engine.program.days.find((d) => d.program_sequence_order === scopedSeq);
  if (!at) return "";

  // The day page shows the sequencer's day when one is in force, else the
  // catalog day. The chat reads the same way.
  const override = (engine.dayOverrides as Row[]).find((o) => o.program_version === programVersion && o.sequence_position === scopedSeq);
  const written = override ? (engine.sequencedDays as Row[]).find((d) => d.id === override.engine_workout_id) : undefined;
  const workout = (written ?? (await supa.from("engine_workouts").select(DAY_COLUMNS)
    // The catalog is program_type 'main_5day': every program maps into it.
    .eq("program_type", "main_5day").eq("day_number", at.engine_workout_day_number).maybeSingle()).data) as (CatalogEngineDay & Row) | null | undefined;
  if (!workout) return "";

  const { data: dayType } = await supa.from("engine_day_types").select("name, coaching_intent").eq("id", workout.day_type).maybeSingle();

  const parts: string[] = [`They have the page of Day ${scopedSeq} (Month ${at.month}, Week ${at.week_number}) open.`];
  if (athleteCurrentDay != null && athleteCurrentDay !== scopedSeq) {
    parts.push(`It is NOT the day they are on: they are ON Day ${athleteCurrentDay} and VIEWING Day ${scopedSeq}, a day ${athleteCurrentDay > scopedSeq ? "behind" : "ahead of"} where they are in the program (browsing days is a normal app feature).`);
  } else if (athleteCurrentDay != null) {
    parts.push("It is the day they are on.");
  }

  const inWords = describeEngineDay(workout);
  parts.push(`\nThe session on that page: ${dayType?.name ?? workout.day_type.replace(/_/g, " ")}${inWords ? ` — ${inWords}` : ""}`);
  // Its length, summed from the session itself: the same segments the timer
  // plays. A member asked how long sessions take and was told "20 to 45
  // minutes", then "60 to 90" (July 2026): the coach had no figure to read.
  const length = describeEngineDayLength(workout);
  if (length) parts.push(`This session runs ${length}. A warm-up is not part of it and is extra.`);
  if (written) {
    const reason = typeof override?.reason === "string" && override.reason.trim() !== "" ? override.reason.trim() : null;
    parts.push(`It was written for them by the AI sequencer, in place of the catalogue day.${reason ? ` Their day page says: "${reason}"` : ""}`);
  }
  // The day type's description is general: its "Structure" line gives
  // examples ("e.g., 4x4 minutes, equal work-to-rest"), and the coach took
  // them for the session (2026-12-04: called a 10 x 90s day "the same
  // long-interval format" as a 4 x 4:00 one, twice in two runs).
  if (dayType?.coaching_intent) {
    parts.push(
      "",
      "ABOUT THIS DAY TYPE IN GENERAL (what it trains and why. Its \"Structure\" line describes the day type across the whole program, with examples; it is NOT the session on the page, which is the line above, and only that):",
      dayType.coaching_intent,
    );
  }

  if (selectedModality) {
    parts.push(`\nMachine they picked on that page: ${selectedModality.replace(/_/g, " ")}${selectedUnits ? ` (measured in ${selectedUnits})` : ""}.`);
  }
  // Whether a time trial is recorded on the machine and unit picked, said
  // outright (2026-12-14). With none, the page still sends its rows, as
  // percentages or "—", and nothing told the coach there was no target: two
  // new members were paced on Day 3 as if one existed.
  if (selectedModality && selectedUnits && workout.day_type !== "time_trial") {
    const trials = (engine.timeTrials as Row[])
      .filter((t) => t.is_current === true && Number(t.calculated_rpm) > 0 && typeof t.modality === "string")
      .map((t) => ({ modality: String(t.modality), units: typeof t.units === "string" ? t.units : null }));
    const which = noTrialCase(trials, selectedModality, selectedUnits);
    if (which) {
      const machine = selectedModality.replace(/_/g, " ");
      parts.push(
        `\nNO TIME TRIAL is recorded on ${machine} in ${selectedUnits}, so this day has NO personal target for them. ` +
        (which.kind === "none" ? "They have no time trial on any machine."
          : which.kind === "other_unit" ? `Their only time trial on ${machine} is in ${which.units}; a pace in one unit does not convert reliably to another.`
          : `They have a time trial on ${which.modality.replace(/_/g, " ")}, not on ${machine}; each machine measures output differently, so a pace on one does not carry over to another.`),
      );
      const trialDay = engine.program.days.find((d) => d.month === at.month)?.program_sequence_order;
      if (trialDay != null) parts.push(`The time trial of this month is Day ${trialDay}: 10 minutes, on the machine and in the unit they pick.`);
      const feel = ENGINE_EFFORT_LINES[workout.day_type];
      if (feel) parts.push(`Without a target, this kind of day is paced by feel (the app's own words): ${feel}`);
    }
  }
  // The screen's own rows when the page sent them; else the average, said to
  // be an average. See engine-screen-targets.ts (2026-11-26).
  const targets = screenTargetsBlock(screenTargets, targetPace, selectedUnits);
  if (targets) parts.push(targets);
  else if (selectedModality) parts.push("\nNo computed target pace is available for this exchange.");

  return parts.join("\n");
}
