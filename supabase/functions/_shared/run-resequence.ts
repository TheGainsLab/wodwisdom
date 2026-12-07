/**
 * runResequence — the shared core of the Engine self-sequencer.
 *
 * One code path used by two callers:
 *   - engine-resequence (HTTP)        — admin dry-run preview / on-demand.
 *   - engine-resequence-cron (server) — automatic live generation, per eligible user.
 *
 * Flow: program + positions (four cheap reads) -> gate (assessment month
 * complete: the next block lies in month 2 or later; a program with no mapping
 * is a data error and skips) -> catalog types + per-type counts + diagnosis +
 * catalogue -> readiness pool ->
 * AI generates the non-pinned days of the block within each envelope -> parse +
 * validate -> (dry run returns the preview | persist accepted days as engine_workouts
 * rows + position overrides). Month-boundary time trials are pinned (left as the
 * catalog TT). Returns a plain object; the HTTP caller maps it to a response.
 *
 * See docs/engine_self_sequencing_plan.md.
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { callClaude } from "./call-claude.ts";
import { MODELS } from "./model-profiles.ts";
import { sequencerConditioning } from "./conditioning-state.ts";
import { loadCurves } from "./engine-continuum-io.ts";
import { ensureEngineAssessment, renderEngineAssessment } from "./engine-assessment.ts";
import { formatReaches } from "./engine-continuum-reaches.ts";
import { otherTrainingLoadFromRecord } from "./athlete-activities.ts";
import { upcomingProgrammingWeekFromRecord } from "./programming-week.ts";
import { markNotesConsumed, SAVED_REQUESTS_RULES_ENGINE, savedRequestsBlock } from "./coach-notes.ts";
import { goalForPrompt } from "./goal-text.ts";
import { restartAtFor, sinceRestart } from "./engine-restart.ts";
import { formatDayTypeCatalogue, loadDayTypeCatalogue } from "./engine-catalogue.ts";
import { parseProposal, type ProposedDay, validateProposal } from "./engine-sequence.ts";
import { computeReadyDayTypes, missingPrerequisites, sequencerGate, thinDataNote, typeCapsForBlock, validateWeekRules, type WeekRuleDay } from "./engine-readiness.ts";
import { engineMemberOf, failedSections, featuresInForce, loadMemberRecord } from "./member-record.ts";
import { BLOCK_COLUMNS, MOVEMENT_COLUMNS } from "./v3-workout-prose.ts";


const SYSTEM_PROMPT =
  `You are the Engine conditioning sequencer. You personalise an athlete's UPCOMING conditioning by ` +
  `GENERATING training days within a fixed taxonomy — you never invent day-types or parameters outside ` +
  `their authored envelopes.\n\n` +
  `You are given: (1) the athlete's CONDITIONING CURVE — where they stand against a balanced athlete at ` +
  `their own level, by effort duration — plus days since their last session and adherence, ` +
  `(2) the day-type catalogue with each type's parameter envelope — it contains exactly the day-types ` +
  `available at this point in the athlete's program, (3) how many days to generate, (4) when present, ` +
  `ATHLETE CONTEXT — their age (factor recovery capacity into intensity placement and the hard/easy mix; ` +
  `weigh it against the actual signals, never as a rulebook) and their stated goal (weigh day-type selection, ` +
  `modality emphasis, and intensity placement toward this goal where the signals permit; the program's intent ` +
  `is the frame and the goal refines within it — where they conflict, honor the program), and (5) when present, ` +
  `their OTHER TRAINING LOAD — ` +
  `real recent training Engine did not prescribe (program strength days, self-logged activities). ` +
  `That load draws on the same recovery budget: factor it into intensity and day-type placement ` +
  `(e.g. avoid stacking maximal lower-body anaerobic work right after heavy squat/deadlift days, and be ` +
  `conservative when the recent combined load is high), but never into day count — the program's length ` +
  `and cadence are fixed: do NOT reduce the number of days or insert rest days; you express judgment through ` +
  `day-type selection and intensity within the envelopes. (6) When present, their UPCOMING ` +
  `AI-PROGRAMMING WEEK: strength and metcon days they will train alongside this block, in their own order. ` +
  `That week is written first and this block fits AROUND it. ` +
  `Balance this block against that week as a whole — its total load, its hard days, the systems it already ` +
  `taxes — never day by day, since neither side owns dates. Shape intensity and placement; never the day count. ` +
  `(7) When present, WHAT THEY HAVE ASKED THE COACH TO KEEP: ` +
  `what they asked for, in their words — honour them within the rules below.\n\n` +
  `READING THE CURVE. Seven bands of EFFORT DURATION, long on the left (slow twitch: 20–40 min) to short on ` +
  `the right (fast twitch: ≤30 s). A session is placed by the pace the athlete actually delivered — a ` +
  `balanced athlete sustains that pace for the band's duration — so a paced day's band follows its pace, not ` +
  `its clock. M is the athlete against a balanced athlete at their own time-trial level: 1.0 = balanced, ` +
  `below = that band lags, above = that band is ahead of their trial. state: "measured" = a max effort ` +
  `proved it; "floor" = only sub-max days have landed there (M is a lower bound); "blank" = nothing has landed ` +
  `there. n = evidence weight. Trials are the athlete's 10-min ` +
  `time-trial history per machine (the level itself). Efforts of 40 min+ are zone 2: dose, not scored.\n\n` +
  `WHAT TO DO WITH IT. Prescribe into the LOWEST MEASURED band without letting the strong bands sag: at least ` +
  `ONE day of every block must be a type and pace that "can reach" that band — name the band and the day in ` +
  `your summary. Where a ` +
  `band is BLANK, PROBE it: spend one day of this block on a max-effort day whose longest work block lands ` +
  `in that band, before prescribing development into it. Each catalogue type says which bands it "can ` +
  `reach" and WHAT puts it there — for a paced day that is the PACE you set (a 3-minute interval at 1.0× is ` +
  `a 10–20 min effort, not a 2–4 min one; the clock does not move the band), for a max effort it is the ` +
  `work length. Weight the ` +
  `four middle bands — 30 s to 10 min — as the destination: that is where metcons live; ≤30 s and 20–40 min ` +
  `are diagnostics. A gap at 1–4 min outranks a gap at ≤30 s. Confidence by n: where a band has solid ` +
  `evidence and a clear trend, set intensity decisively; where it is thin, stay mid-envelope — don't jump ` +
  `on one session.\n\n` +
  `FLAGS. AEROBIC_SIDE_BEHIND_SPRINT: the athlete's short max efforts sit well above the curve relative to ` +
  `their trial — read it WITH the trial history: a low or stalled trial means the aerobic side is the gap ` +
  `(bias toward 4–20 min work; consider an early retest); a rising trial means a fast-twitch athlete whose ` +
  `level is catching up; with one trial so far, read it again after the next retest. GLYCOLYTIC_BELOW_BALANCED: short hard work is the gap. TRIAL_LOW: they sustained ` +
  `longer than balanced at trial pace — the baseline is stale; place a retest early in the block (the one ` +
  `case that earns a self-made time trial; otherwise the scheduled monthly trial keeps calibration fresh and ` +
  `an extra one spends a training day). UNCALIBRATED:<machine>: no trial on that machine — do not prescribe ` +
  `to it as if calibrated. TRIAL_STALE:<machine>: that machine's trial is over 40 days old and still in use — ` +
  `treat it like TRIAL_LOW: an early retest is justified. AWAITING_RIGHT_ANCHOR: a recent retest; the sprint bands are provisional until the ` +
  `next max effort.\n\n` +
  `Your lever is conditioning days and their intensity within each envelope — not the trial schedule, not ` +
  `the number of days, not the athlete's targets. Day types are the words you answer in; the curve is what ` +
  `you read.\n\n` +
  `Rules:\n` +
  `- Only use day_types from the catalogue below — it contains exactly the types this athlete is READY ` +
  `for: every prerequisite completed at least twice. Readiness, not the calendar, decides availability.\n` +
  `- Rocket Races A and B are a pair: if you schedule rocket_races_a, schedule rocket_races_b later in the ` +
  `same block (B re-races A's intervals with tighter rest; only the rest is yours to set). Never B without A.\n` +
  `- Day-types marked ASSESS are readouts, not training: at most one per block (the time trial and rocket B ` +
  `excepted), never to fix a weakness, never softened.\n` +
  `- Supply exactly block_count blocks per day, in order. Emit ONLY the parameters where the envelope ` +
  `offers a real choice: a [min,max] range with min < max, or an Options list. Every fixed value — fixed ` +
  `strings/numbers, rest keywords, pinned [x,x] ranges, inherit_from_part_a sentinels, lookup tables — is ` +
  `filled in by the system; omit them. A block with no choices is just {}.\n` +
  `- Choose a SINGLE concrete value for each ranged scalar — never return a range where one value is ` +
  `expected (e.g. workDuration must be a number like 120, not [90,210]). Durations are SECONDS.\n` +
  `- Pace choices (paceRange/basePace/fluxPaceRange) are [lo,hi] fractions of baseline and must sit inside ` +
  `the envelope's [min,max].\n` +
  `- Stay within max_duration_minutes.\n` +
  `- VARIETY (the breadth of the catalogue is the product — never let one kind of work crowd the rest out):\n` +
  `  * Every day in a block is a DIFFERENT day-type (a 5-day block: at least four distinct).\n` +
  `  * NEVER the same prescription twice — not within the block, not repeating the PREVIOUS BLOCK shown ` +
  `below. The type may return; the session (rounds × work / rest / pace) may not. Vary the shape.\n` +
  `  * No type more often per block than its CAP below (its share of the curated month).\n` +
  `  * Over a month, draw on the full breadth of what is ready. A type marked NEVER DONE that the athlete ` +
  `is ready for should appear within the next two blocks — that is how the catalogue opens as they earn it.\n\n` +
  `THE PROGRAM AND ITS PLAN. Bias your day-type choices toward the PROGRAM's intent. THE PROGRAM'S CURATED ` +
  `PLAN FOR THESE SLOTS is a reference for what this month is for, not a lock; choose the types and the shape ` +
  `that serve your judgment, within the variety rules. Where a scheduled time trial falls within the week, ` +
  `sequence your days assuming a recalibration occurs; do not generate a time trial yourself unless the ` +
  `signals clearly call for an extra one.\n\n` +
  `ENGINE ASSESSMENT: when one is given at the top of the input, it is the standing read of this athlete ` +
  `that their coach also works from. Choose days that serve its priorities, in their order, within every ` +
  `rule above (readiness, variety, caps and envelopes still bind). Never write a "reason" that contradicts ` +
  `it. Sessions logged since it was written are in the numbers below it: use them.\n\n` +
  `The "reason" field is READ BY THE ATHLETE, on their workout screen, as their coach explaining the day. ` +
  `Write it as one or two plain sentences addressed to them ("you"/"your") in a confident coach voice. ` +
  `Ground it in their actual training — what they've been doing well, what today builds — but NEVER use ` +
  `analyst vocabulary: no "ratio", "n=", "baseline", "envelope", "mid-envelope", "parameters", no numbers ` +
  `with arrows, no day-type jargon beyond natural words. ` +
  `Good: "You've beaten your interval targets four sessions straight, so today's pace is set higher — a notch ` +
  `below where you left off, coming back from ten days away." Bad: "Interval ratio 1.15 (n=4) justifies ` +
  `pace above baseline." The "summary" field is operator-facing — technical detail belongs there.\n\n` +
  `Output ONLY JSON, no prose, in this shape:\n` +
  `{"summary":"one-line technical rationale (operator-facing)","days":[{"day_type":"<id>","reason":"<the athlete-facing line>","blocks":[{ ...params... }]}]}`;

/** Rough total minutes for display: work (rounds×workDuration) + numeric rest per block. */
function estimateMinutes(blocks: Record<string, unknown>[]): number {
  let secs = 0;
  for (const b of blocks) {
    const rounds = typeof b.rounds === "number" ? b.rounds : 1;
    const work = typeof b.workDuration === "number" ? b.workDuration : 0;
    const rest = typeof b.restDuration === "number" ? b.restDuration : 0;
    secs += rounds * work + Math.max(0, rounds - 1) * rest;
  }
  return Math.round(secs / 60);
}

export type ResequenceStatus = "skipped" | "preview" | "applied" | "unparseable" | "error";

export interface ResequenceResult {
  status: ResequenceStatus;
  [k: string]: unknown;
}

export interface RunResequenceOpts {
  dryRun: boolean;
  debug?: boolean;
}

/** The shared sequencer core. Pure of HTTP; returns a plain result object. */
export async function runResequence(
  supa: SupabaseClient,
  userId: string,
  opts: RunResequenceOpts,
): Promise<ResequenceResult> {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  const { dryRun, debug } = opts;

  // 3) Program + cadence. The athlete's program defines the position space:
  // specialty programs curate NON-consecutive catalog days via engine_program_mapping,
  // so "the next N positions" must come from the mapping, not currentDay+i.
  // The member record, read once: every fact about the member below comes
  // from it. Only the Engine's catalogue is read besides.
  const record = await loadMemberRecord(supa, userId, { blockColumns: BLOCK_COLUMNS, movementColumns: MOVEMENT_COLUMNS }, ["account", "engine_detail"]);
  const R = record.sections;
  const unread = failedSections(record);
  if (unread.length) throw new Error(`the member record could not be read: ${unread.join(", ")}`);
  const member = engineMemberOf(record);
  const engine = member.engine;
  const prof = R.profile.data;
  // No program chosen (never set up, or reset): nothing to sequence. This used
  // to fall back to main_5day and generate for an athlete with no program.
  if (typeof prof?.engine_program_version !== "string" || prof.engine_program_version.trim() === "") {
    console.log(`[run-resequence] user=${userId} skip: no Engine program chosen`);
    return { status: "skipped", reason: "no Engine program chosen" };
  }
  // ACCESS: never spend a generation on someone who can no longer train it.
  const account = R.account!.data;
  if ((account.person as { role?: string | null } | null)?.role !== "admin" && !featuresInForce(account).has("engine")) {
    console.log(`[run-resequence] user=${userId} skip: no Engine access`);
    return { status: "skipped", reason: "no Engine access" };
  }
  const version = prof.engine_program_version as string;
  // Progress counts from the athlete's last restart of THIS program.
  const restartAt = restartAtFor(prof?.engine_restarts, version);
  const athleteAge = typeof prof?.age === "number" && prof.age > 0 ? prof.age : null;
  const athleteGoal = typeof prof?.engine_goal === "string" && prof.engine_goal.trim() !== ""
    // The WHOLE goal (2026-11-23): this read the first 500 characters, and the
    // coach's additions are appended at the end, so the newest text was the
    // part the sequencer never saw. goalForPrompt keeps the end if it must cut.
    ? goalForPrompt(prof.engine_goal)
    : null;
  const { data: program } = await supa
    .from("engine_programs").select("days_per_week, name, description").eq("id", version).maybeSingle();
  const maxDays = (program?.days_per_week as number) ?? 5;

  // 3b) How far the athlete has progressed. program_day_number == the catalog
  // day_number; scope by program_version (a switch resets to that program's own
  // progress). What matters is the furthest SEQUENCE position reached ->
  // which days come next. Curated programs (hyrox/vo2) map NON-monotonic
  // catalog days, so "next" must be walked in program_sequence_order, never
  // by catalog day number.
  const doneRowsAll = (engine.sessions as Array<{ program_version: string | null; program_day_number: number | null; sequence_position: number | null; created_at: string }>)
    .filter((r) => r.program_version === version && r.program_day_number != null);
  const doneRows = sinceRestart(doneRowsAll, restartAt);
  const completedDays = new Set<number>((doneRows ?? []).map((r) => r.program_day_number as number));
  const highestCompleted = completedDays.size ? Math.max(...completedDays) : 0;
  const currentDay = highestCompleted + 1;

  // Full position<->catalog-day mapping for this program, in sequence order.
  // month is program-scoped (engine_program_mapping.month, NOT NULL since the
  // 20260418 backfill) — it drives the availability pool below.
  const { data: mapAll } = await supa
    .from("engine_program_mapping")
    .select("engine_workout_day_number, program_sequence_order, month")
    .eq("engine_program_id", version)
    .order("program_sequence_order", { ascending: true });
  const mapping = (mapAll ?? []).map((m) => ({
    day: m.engine_workout_day_number as number,
    seq: m.program_sequence_order as number,
    month: (m.month as number) ?? 1,
  }));

  // Furthest SEQUENCE position completed. sessions.sequence_position is the
  // exact record (sequence-identity migration); the catalog-day scan is the
  // fallback for rows written before it — earliest occurrence, which for
  // repeat programs (vo2max/hyrox schedule one catalog day at several
  // positions) deliberately under-credits rather than over-credits.
  let maxCompletedSeq = 0;
  for (const r of doneRows ?? []) {
    const seq = r.sequence_position as number | null;
    if (seq != null && seq > maxCompletedSeq) maxCompletedSeq = seq;
  }
  const seqRecorded = (doneRows ?? []).some((r) => r.sequence_position != null);
  if (!seqRecorded) {
    const credited = new Set<number>();
    for (const m of mapping) {
      if (completedDays.has(m.day) && !credited.has(m.day)) {
        credited.add(m.day);
        if (m.seq > maxCompletedSeq) maxCompletedSeq = m.seq;
      }
    }
  }

  // 3c) The next maxDays positions = the mapping rows AFTER that sequence
  // position, in sequence order — kept as {seq, day} pairs: seq is the
  // position identity (what overrides key on), day is the catalog content
  // reference (what TT pinning and phase read).
  // The athlete's pointer is a FLOOR: after a cadence switch (engine-switch)
  // they land mid-program with no sessions in the new program, and the next
  // block must start where they landed, not at position 1 (which the gate
  // would then hold in month one).
  const pointer = typeof prof?.engine_current_day === "number" ? prof.engine_current_day : 0;
  const floorSeq = Math.max(maxCompletedSeq, pointer - 1);
  let blockPairs = mapping.filter((m) => m.seq > floorSeq).slice(0, maxDays);
  // Fallback for a program with no mapping rows: consecutive positions
  // (identity assumption — only plain-catalog setups reach this).
  if (blockPairs.length === 0) {
    blockPairs = Array.from({ length: maxDays }, (_, i) => ({ seq: currentDay + i, day: currentDay + i, month: 1 }));
  }

  // 3d) Position-month of the block (for the gate, the preview payload and
  // the persisted override's `phase` column — position-month, never paid
  // months). A program with no mapping rows yields null.
  const blockMonth = mapping.length > 0
    ? Math.max(1, ...blockPairs.map((p) => mapping.find((m) => m.seq === p.seq)?.month ?? 1))
    : 1;
  const gateMonth: number | null = mapping.length > 0
    ? (mapping.find((m) => m.seq === blockPairs[0]?.seq)?.month ?? blockMonth)
    : null;

  // 3e) THE GATE (founder decision 2026-11-10): month one is the fixed
  // assessment month for everyone; the sequencer's first block is the first
  // block of month two. Positional: the first position to generate must lie
  // in month 2+. Runs after four cheap reads (profile, program, sessions,
  // mapping) and BEFORE anything else, so an athlete who cannot open costs
  // nothing more. A program with no mapping rows is a data error → skip.
  const gate = sequencerGate(gateMonth);
  if (!gate.ok) {
    console.log(`[run-resequence] user=${userId} skip (gate): ${gate.reason}`);
    return { status: "skipped", reason: gate.reason, currentDay, next_block_month: gateMonth };
  }
  console.log(`[run-resequence] user=${userId} gate open: ${gate.reason}`);

  // 4a) Catalog day -> day_type for the whole authored catalog (720 rows,
  // two columns): serves TT pinning, the prescribed-slot baseline, and the
  // thin-data note.
  const { data: catalogTypes } = await supa
    .from("engine_workouts")
    .select("day_number, day_type")
    .eq("program_type", "main_5day");
  const typeByDay = new Map<number, string>(
    (catalogTypes ?? []).map((w) => [w.day_number as number, w.day_type as string]),
  );

  // 4b) Completed sessions per type, all modalities together — feeds the
  // readiness pool and the informational thin-data note (never the gate).
  const completedByType: Record<string, number> = {};
  for (const r of engine.sessions as Array<{ day_type: string | null }>) {
    if (r.day_type) completedByType[r.day_type] = (completedByType[r.day_type] ?? 0) + 1;
  }
  const monthOneTypes = mapping.filter((m) => m.month === 1).map((m) => typeByDay.get(m.day) ?? "").filter(Boolean);
  const thin = thinDataNote(completedByType, monthOneTypes);
  if (thin) console.log(`[run-resequence] user=${userId} ${thin}`);

  // 4c) Diagnosis + catalogue rows. The catalogue TEXT is formatted later,
  // after the readiness pool is known.
  const [conditioning, catalogueRows] = await Promise.all([
    loadCurves(supa).then((curves) => sequencerConditioning(supa, member, curves, { daysPerWeek: maxDays })),
    loadDayTypeCatalogue(supa),
  ]);
  const diagnosis = conditioning.text;
  if (!diagnosis) {
    console.log(`[run-resequence] user=${userId} skip: no conditioning diagnosis available`);
    return { status: "skipped", reason: "no conditioning diagnosis available" };
  }

  // 5) Readiness pool — replaces the month gate. A type is available once
  // every prerequisite has been COMPLETED twice, counted across all
  // modalities, any ratio (engine-readiness.ts). Types without prerequisites
  // are always available; time_trial always. Prerequisites are the only
  // reveal control — there is no novelty budget.
  const readinessRows = catalogueRows.map((r) => ({ id: r.id, class: r.class, prerequisites: r.prerequisites ?? [] }));
  const allowedDayTypes = computeReadyDayTypes(readinessRows, completedByType);
  const notReady = readinessRows
    .filter((r) => !allowedDayTypes.has(r.id))
    .map((r) => `${r.id} needs ${missingPrerequisites(r, completedByType).join(", ")}`);
  console.log(`[run-resequence] user=${userId} ready=[${[...allowedDayTypes].sort().join(",")}] not-ready: ${notReady.join(" | ") || "none"}`);


  // 6) Pin month-boundary time trials (left as the catalog TT; AI fills the
  // rest). Day-typing is per catalog day; pinning is per POSITION, so a
  // repeated TT catalog day pins every position it occupies in the window.
  const ttPositions = blockPairs.filter((p) => typeByDay.get(p.day) === "time_trial").map((p) => p.seq);
  const aiPairs = blockPairs.filter((p) => typeByDay.get(p.day) !== "time_trial");
  const aiPositions = aiPairs.map((p) => p.seq);
  const daysToGenerate = aiPositions.length;
  if (daysToGenerate === 0) {
    console.log(`[run-resequence] user=${userId} skip: block entirely pinned time trials`);
    return { status: "skipped", reason: "block is entirely pinned time trials", currentDay, pinned_time_trials: ttPositions };
  }

  // 5) Ask the AI to generate the non-pinned days of the block.
  const ttNote = ttPositions.length > 0
    ? `Note: a scheduled time trial (re-baseline) falls within this week and is handled separately.\n`
    : "";

  // Goal/emphasis context: the program's stated purpose plus its OWN curated
  // day-type for each slot the AI is filling. The curation IS the program's
  // intent; without it the AI optimises only for current conditioning and
  // specialty programs (hyrox/vo2) come out generic. The curated day-type is a
  // baseline, not a lock — the AI adapts block params to the athlete's signals
  // and may substitute the day-type when the data clearly warrants. Either way
  // the result still passes availability + envelope validation downstream.
  const programGoal = program?.name
    ? `PROGRAM: ${program.name}${program.description ? ` — ${program.description}` : ""}\n`
    : "";

  // Athlete context — pure enrichment. Either line absent leaves the prompt
  // byte-identical to the pre-feature prompt; the sequencer owes a goal-less,
  // age-less athlete exactly its old behavior. Goal text is athlete-authored
  // free text: it steers judgment only — day-types, envelopes, cadence, and
  // validation are unchanged fences around whatever it says.
  const athleteContextLines: string[] = [];
  if (athleteAge != null) athleteContextLines.push(`ATHLETE: age ${athleteAge}`);
  if (athleteGoal) {
    athleteContextLines.push(`ATHLETE'S STATED GOAL: "${athleteGoal}"`);
  }
  const athleteContext = athleteContextLines.length > 0 ? athleteContextLines.join("\n") + "\n" : "";
  // Day-types are keyed by CATALOG day; walk the {seq, day} pairs.
  const prescribedSlots = aiPairs
    .map((p, i) => `  day ${i + 1}: program prescribes "${typeByDay.get(p.day) ?? "unspecified"}"`)
    .join("\n");
  // The curated plan is the program's intent and its BALANCE of types — a
  // reference, not a lock (founder, 2026-11-11: holding the curated shape
  // "defeats the purpose of the sequencer"). The sequencer chooses the day;
  // the variety rules keep the balance.
  const prescribedNote = prescribedSlots
    ? `THE PROGRAM'S CURATED PLAN FOR THESE SLOTS (its intent and its balance of types):\n` +
      `${prescribedSlots}\n`
    : "";

  // ── Variety inputs: the previous block, the per-type caps, the never-done
  // ready types. The validator enforces the first two; the third is the
  // model's to honour and the log shows whether it does. ─────────────────
  // The previous block is what the athlete actually trained in the last
  // maxDays positions, whoever wrote it: the sequencer's override where one
  // exists, else the curated catalogue day (2026-11-17 — a curated 6 × 45 s
  // anaerobic was proposed again the day after it was done).
  const previousBlock: WeekRuleDay[] = [];
  const previousOrigin: string[] = [];
  if (maxCompletedSeq > 0) {
    const positions = Array.from({ length: Math.min(maxDays, maxCompletedSeq) }, (_, i) => maxCompletedSeq - i).reverse();
    // Days retired by an Engine reset belong to an earlier pass (2026-11-21): only those in force.
    const prevOvs = engine.dayOverrides.filter((o) => o.program_version === version && positions.includes(o.sequence_position as number));
    const ovByPos = new Map(prevOvs.map((o) => [o.sequence_position as number, o.engine_workout_id as string]));
    const catalogDayByPos = new Map(mapping.filter((m) => positions.includes(m.seq) && !ovByPos.has(m.seq)).map((m) => [m.seq, m.day]));
    const SEL = "id, program_type, day_number, day_type, block_1_params, block_2_params, block_3_params, block_4_params";
    const ovDays = engine.sequencedDays;
    // catalogue content is stored under main_5day for every program (variants map onto its day numbers)
    const { data: catDays } = catalogDayByPos.size
      ? await supa.from("engine_workouts").select(SEL).eq("program_type", "main_5day").in("day_number", [...catalogDayByPos.values()])
      : { data: [] };
    type W = { id: string; day_number: number; day_type: string; block_1_params: unknown; block_2_params: unknown; block_3_params: unknown; block_4_params: unknown };
    for (const pos of positions) {
      const ovId = ovByPos.get(pos);
      const w = ovId
        ? (ovDays as unknown as W[]).find((d) => d.id === ovId)
        : ((catDays ?? []) as W[]).find((d) => d.day_number === catalogDayByPos.get(pos));
      if (!w) continue;
      const blocks = [w.block_1_params, w.block_2_params, w.block_3_params, w.block_4_params]
        .filter((b): b is Record<string, unknown> => !!b && typeof b === "object");
      previousBlock.push({ day_type: w.day_type, blocks });
      previousOrigin.push(ovId ? "sequenced" : "curated");
    }
  }
  const curatedMonthTypes = mapping.filter((m) => m.month === blockMonth).map((m) => typeByDay.get(m.day) ?? "");
  const typeCap = typeCapsForBlock(curatedMonthTypes, daysToGenerate);
  const neverDone = [...allowedDayTypes].filter((t) => t !== "time_trial" && (completedByType[t] ?? 0) === 0).sort();

  const describeBlocks = (blocks: Record<string, unknown>[]) =>
    blocks.map((b) => {
      const parts: string[] = [];
      if (b.rounds != null) parts.push(`${b.rounds}×`);
      if (b.workDuration != null) parts.push(`${b.workDuration}s work`);
      if (b.restDuration != null) parts.push(`${b.restDuration}${typeof b.restDuration === "number" ? "s" : ""} rest`);
      if (b.paceRange != null) parts.push(`pace ${JSON.stringify(b.paceRange)}`);
      return parts.join(" ") || "{}";
    }).join(" | ");
  const varietyNote =
    (previousBlock.length > 0
      ? `PREVIOUS BLOCK — what the athlete actually trained last:\n` +
        previousBlock.map((d, i) => `  ${i + 1}. ${d.day_type} (${previousOrigin[i] ?? "curated"}): ${describeBlocks(d.blocks ?? [])}`).join("\n") + `\n`
      : "") +
    (typeCap.size > 0
      ? `PER-BLOCK CAP BY TYPE (share of the curated month): ` +
        [...typeCap.entries()].map(([t, c]) => `${t} ≤${c}`).join(", ") +
        `; any type not listed ≤1.\n`
      : "") +
    (neverDone.length > 0
      ? `READY BUT NEVER DONE: ${neverDone.join(", ")}\n`
      : "");

  // Gap #5 v1: the athlete's NON-Engine training load (program strength for
  // dual-product users, logged activities for roll-your-own athletes) —
  // advisory context for intensity/day-type judgment. "" when there is
  // nothing to report, leaving the prompt unchanged.
  const otherLoad = otherTrainingLoadFromRecord(R.recent_training.data, R.outside_training.data);
  // All Access (founder, 2026-11-12): the athlete's NEXT UNLOGGED week of AI
  // Programming, as load to balance this block against as a whole. "" for
  // Engine-only athletes.
  const programmingWeek = upcomingProgrammingWeekFromRecord(R.program.data, R.trained.data);
  // "Tell your coach" notes (founder, 2026-11-12): what the athlete asked
  // for, in their words. Shapes type choice, dose and intensity within the
  // readiness pool; never the day count. Spent after this block is applied.
  const coachNotes = savedRequestsBlock(R.saved_requests.data, "engine");

  // The catalogue the model sees is pre-filtered to the availability pool —
  // it cannot propose a day-type it was never shown (the validator enforces
  // the same set as the second fence).
  // "can reach" lines are computed on the athlete's primary machine's curve:
  // the same pace fraction is a different effort on a rower and an Echo.
  const catalogueText = formatDayTypeCatalogue(
    catalogueRows.filter((r) => allowedDayTypes.has(r.id)),
    { reaches: (row) => formatReaches(row, conditioning.primaryCurve) },
  );

  // The standing read the chat coach also works from (written now if it is
  // missing or out of date). Without one the sequencer works as it did.
  const ensured = await ensureEngineAssessment(supa, member);
  const assessmentText = ensured ? `${renderEngineAssessment(ensured.assessment)}\n\n` : "";
  console.log(`[run-resequence] user=${userId} assessment=${ensured ? ensured.source : "none"}`);

  const userContent =
    assessmentText +
    `${diagnosis}\n\n` +
    (otherLoad ? `${otherLoad}\n\n` : "") +
    (programmingWeek ? `${programmingWeek}\n` : "") +
    (coachNotes.text ? `${coachNotes.text}\n${SAVED_REQUESTS_RULES_ENGINE}\n` : "") +
    programGoal +
    athleteContext +
    `PROGRAM MONTH: ${blockMonth} — the catalogue below contains exactly the day-types the program has ` +
    `made available through this month.\n` +
    `GENERATE THE NEXT ${daysToGenerate} ENGINE DAYS.\n` +
    prescribedNote +
    varietyNote +
    ttNote + `\n` +
    `${catalogueText}`;

  // Generous deadline: up to 5 days × 4 blocks of structured params is a big
  // generation, and this runs from a cron ahead of the athlete — latency is
  // worthless here. 2 × 150s + 3s backoff ≈ 303s, inside the ~400s edge wall.
  // No Haiku fallback: sequencing is a judgment seat — on failure we change
  // nothing (athlete keeps the curated day) and the next cron tick retries.
  // Sonnet 5.5 (founder decision 2026-11-11): the current Sonnet for the one
  // Engine seat that weighs the whole conditioning picture. Plain
  // system+messages, so none of the 5.x request restrictions apply here.
  const raw = await callClaude({
    apiKey: apiKey!,
    model: MODELS.sonnet5,
    system: SYSTEM_PROMPT,
    userContent,
    // Sonnet 5.5 thinks before it answers and the thinking counts against
    // max_tokens; a rich history can spend thousands before the JSON starts.
    // 4096 risked a truncated proposal (reads as "unparseable"). The reply
    // itself is ~1-2K; the rest is headroom for thinking.
    maxTokens: 16000,
    timeoutMs: 150_000,
    fallbackToHaiku: false,
  });

  const proposal = parseProposal(raw);
  if (!proposal) {
    console.error(`[run-resequence] user=${userId} UNPARSEABLE AI output; first 300 chars: ${raw.slice(0, 300)}`);
    return { status: "unparseable", error: "AI returned unparseable output", raw };
  }

  const result = validateProposal(proposal, catalogueRows, { allowedDayTypes, maxDays: daysToGenerate });
  // Block-level rules (rocket races A/B pairing; at most one assessment day).
  // A violation rejects the WHOLE block: dropping one day would break a pair.
  const weekErrors = validateWeekRules(
    result.accepted.map((d) => ({ day_type: d.day_type, blocks: d.blocks })),
    new Map(catalogueRows.map((r) => [r.id, r.class])),
    { previousBlock, typeCap },
  );
  if (weekErrors.length > 0) {
    result.errors.push(...weekErrors);
    result.accepted = [];
  }

  if (!dryRun && result.accepted.length === 0) {
    // Live run produced NOTHING — this must never be silent (a quiet cron
    // once hid exactly this for hours). The validator's rejections are the
    // whole story; put them in the log.
    console.error(
      `[run-resequence] user=${userId} ZERO days accepted on live run; validation errors: ${result.errors.join(" | ") || "(none — empty proposal)"}`,
    );
  }
  if (dryRun || result.accepted.length === 0) {
    return {
      status: "preview",
      dry_run: dryRun,
      persisted: 0,
      currentDay,
      month: blockMonth,
      allowed_day_types: Array.from(allowedDayTypes).sort(),
      not_ready: notReady,
      completed_by_type: completedByType,
      maxDays,
      days_to_generate: daysToGenerate,
      pinned_time_trials: ttPositions,
      ai_positions: aiPositions,
      summary: proposal.summary,
      diagnosis,
      proposed: proposal.days,
      accepted: result.accepted,
      validation_errors: result.errors,
      raw_ai_output: raw,
      ...(debug ? { prompt: userContent } : {}),
    };
  }

  // 6) Persist accepted days as engine_workouts rows + position overrides.
  const programType = `gen:${userId}`;
  const { data: lastGen } = await supa
    .from("engine_workouts")
    .select("day_number")
    .eq("program_type", programType)
    .order("day_number", { ascending: false }).limit(1).maybeSingle();
  let nextGenNumber = ((lastGen?.day_number as number) ?? 0) + 1;

  const placed: { position: number; day_type: string; reason: string }[] = [];
  const persistErrors: string[] = [];

  const accepted = result.accepted as ProposedDay[];
  for (let i = 0; i < accepted.length && i < aiPositions.length; i++) {
    const day = accepted[i];
    const position = aiPositions[i];
    try {
      const blocks = day.blocks;
      const { data: wrow, error: wErr } = await supa
        .from("engine_workouts")
        .insert({
          program_type: programType,
          day_number: nextGenNumber,
          day_type: day.day_type,
          // For gen rows this column records the block's PROGRAM MONTH (the
          // availability pool it was generated under), not the retired phase.
          phase: blockMonth,
          block_count: blocks.length,
          block_1_params: blocks[0] ?? null,
          block_2_params: blocks[1] ?? null,
          block_3_params: blocks[2] ?? null,
          block_4_params: blocks[3] ?? null,
          total_duration_minutes: estimateMinutes(blocks),
        })
        .select("id").single();
      if (wErr || !wrow) throw new Error(wErr?.message ?? "insert engine_workouts failed");

      // One LIVE override per position. Replace, not upsert (2026-11-21): the
      // uniqueness is now a partial index (live rows only) so a new day can sit
      // at a position that holds a day archived by an Engine reset, and a
      // partial index cannot be an ON CONFLICT target through the API.
      // Archived rows are never touched here.
      const { error: dErr } = await supa
        .from("engine_user_day_overrides")
        .delete()
        .eq("user_id", userId).eq("program_version", version).eq("sequence_position", position)
        .is("archived_at", null);
      if (dErr) throw new Error(dErr.message);
      const { error: oErr } = await supa
        .from("engine_user_day_overrides")
        .insert({ user_id: userId, program_version: version, sequence_position: position, engine_workout_id: wrow.id, reason: day.reason });
      if (oErr) throw new Error(oErr.message);

      placed.push({ position, day_type: day.day_type, reason: day.reason });
      nextGenNumber += 1;
    } catch (e) {
      persistErrors.push(`pos ${position} ${day.day_type}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  console.log(`[run-resequence] user=${userId} currentDay=${currentDay} month=${blockMonth} placed=${placed.length} errors=${result.errors.length + persistErrors.length}`);

  // The block is written with the athlete's notes in view: spend the
  // one-week ones for the Engine (standing notes stay).
  if (placed.length > 0 && coachNotes.ids.length > 0) await markNotesConsumed(supa, coachNotes.ids, "engine");

  return {
    status: "applied",
    currentDay,
    month: blockMonth,
    maxDays,
    summary: proposal.summary,
    persisted: placed.length,
    placed,
    pinned_time_trials: ttPositions,
    validation_errors: result.errors,
    persist_errors: persistErrors,
  };
}
