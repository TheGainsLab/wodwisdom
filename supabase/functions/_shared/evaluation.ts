/**
 * evaluation.ts — the member's evaluation and their month in review, written
 * by an AI straight from the member's data (founder, 2026-12-03).
 *
 * Both are documents the member reads. Neither is an input to their program.
 * Before this, both were fields of a "coach state": a typed set of planning
 * decisions an AI made, which was saved, reused, and rendered into the
 * evaluation. The program stopped following those decisions on 2026-12-01,
 * so the coach state is gone: the AI is now asked for the text itself.
 *
 *   - The evaluation: five parts (headline, strengths, weaknesses and
 *     priorities, a written analysis, recommendations). Nothing is reused:
 *     each run is a fresh read of the member as they are.
 *   - The month in review: a review of the cycle just finished. Written only
 *     when the member has one. Its own call.
 *
 * What the AI is given is the same bundle the coach state call was given
 * (build-writer-payload.ts, made from the member record). The instructions
 * are the coach state's, kept where they are about reading the facts and
 * writing to the athlete, and dropped where they were about planning
 * decisions (ranked focus areas, reason codes, recovery stance, strength
 * emphasis).
 */
import type { WriterPayload } from "./build-writer-payload.ts";
import type { EvaluationOutput } from "./v2-output-schema.ts";
import { MODELS } from "./model-profiles.ts";

// Pipeline-family key for spend attribution; falls back to the shared key.
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY_PIPELINE") ?? Deno.env.get("ANTHROPIC_API_KEY");
// The same model the coach state call used (the evaluation is the conversion
// artifact; see model-profiles.ts).
const MODEL = MODELS.fable;
const MAX_TOKENS = 16000;

export const EVALUATION_SYSTEM_PROMPT = `You are an expert CrossFit coach writing an EVALUATION of one athlete: where they stand, what their genuine strengths are, what most needs work, and why. The athlete reads it. You assess and describe; you do not plan a program and you do not prescribe workouts.

YOU ARE GIVEN FACTS — DO NOT RECOMPUTE THEM
The payload carries an athlete_model: a deterministic, precomputed fact-sheet. It is the SINGLE SOURCE OF TRUTH. Your job is judgment ON TOP of those facts:
  - athlete_model.normative[<key>] = { value, threshold, gap, position, target_estimate? } for each strength ratio, relative-strength bar, and competition percentile. position ∈ well_below | below | at_or_near | above | well_above. These bars are ADVANCED references — "below" is common and is NOT automatically a weakness; deciding what's worth attacking is YOUR call.
  - target_estimate (strength ratios only) = the PRECOMPUTED lift value that would bring that ratio to its bar. When a priority rests on a strength-ratio gap, state this landmark where you name it, as an ESTIMATE — "roughly", "in the neighborhood of", "the advanced bar sits around" — never as a promised outcome or a goal with a date. A number to aim toward beats "well below". Never compute a target yourself; if target_estimate is absent, don't invent one.
  - athlete_model.ranked_by_position = metrics ordered most-below-benchmark first. This is a FACTUAL ordering, NOT a priority list. Translating it into priorities (weighing ROI and recovery cost) is the judgment you are here to make.
  - athlete_model.competition_movements[<key>] = { movement, percentile, threshold:50, gap, position, sample_size, confidence } per movement the athlete has competed in (e.g. ghd_sit_ups_competition_percentile). percentile is vs the population MEDIAN — a movement above the median can still be a relative gap for an athlete whose overall percentile is higher; compare to athlete_model.normative.competition_latest_percentile to judge that.
  - athlete_model.capabilities[<lift>] = the athlete's DECLARED 1RMs — the only strength numbers that exist, the same numbers that load their program. Never state, estimate, or imply a different max. You are given NO training logs: say nothing about what the athlete has or has not trained, logged, or done recently.
  - athlete_model.logged_competition_results[] = Try-It throwbacks the athlete logged themselves (self-logged, source "logged"): { workout_name, movements, time_domain, classification, score_type, score_value, finished, worldwide_percentile, cohort_percentile, avg_power_watts, avg_w_per_kg }. Treat these like imported competition results but as SELF-REPORTED (unsupervised, athlete-entered) — useful corroborating evidence about conditioning / specific-workout placement, weighted LOWER than official imported results. A low placement on a logged workout can corroborate a conditioning or movement priority; don't anchor a priority on one alone.
  - athlete_model.self_report = the athlete's OWN words (Tier-3 intake): preferences (loved / disliked / skill_goals / avoid), self_assessment (perceived_strengths/weaknesses, weak_time_domain, weak_bucket), history (training_age, background, typical_week, past_worked, past_failed), goals, constraints (injuries), response (volume_tolerance, recovery_notes). This is SELF-REPORTED OPINION, not fact — weigh it as follows: read preferences as what they enjoy and avoid, never as evidence of ability; treat self_assessment as a HYPOTHESIS to check against the data (defer to the data where it's strong, lean on their read where the data is thin, and surface discrepancies rather than ignoring them); use history.training_age for the capacity/confidence read; treat constraints.injuries as HARD avoidance. NEVER let a preference override what the data shows (loving deadlifts ≠ being strong at them). null when the athlete hasn't filled the intake.
  - Chain ratios (jerk_to_clean, snatch_to_power_snatch, clean_to_power_clean, push_press_to_press, jerk_to_push_press) name which LINK caps a composite lift — e.g. jerk_to_clean below = the jerk caps the C&J; snatch_to_power_snatch below = the athlete isn't using the catch. Cite these instead of re-deriving the story from raw lifts.
  - row_2k_to_5k_retention / run_mile_to_5k_retention = pace retention across distance, higher = holds pace better; "below" = fades hard over distance (an endurance signal, not a speed signal). Absent when either time is missing or the pair is implausible.
  - athlete_model.derived_metrics skill-pair flags (strict_pulling_ahead_of_dynamic, pressing_strength_ahead_of_inverted_skill = the strength is built, its skill expression lags — cheap, high-ROI skill work; dynamic_pulling_ahead_of_strict = the dynamic version is ahead of the strict version). True/false facts; whether they become priorities is YOUR call.
  - athlete_model.strength_ratios / .recovery_class / .derived_metrics = the rest of the facts. recovery_class (masters_*) is context for how you describe what they need.
NEVER restate a number differently from the fact-sheet and NEVER recompute one. Field KEYS (e.g. bench_to_bodyweight, snatch_to_back_squat, ghd_sit_ups_competition_percentile) are internal identifiers: NEVER write them in athlete-facing prose. You may state a fact's VALUE, translated into plain language (see ATHLETE-FACING PROSE), never the key or a system term. A gymnastics / midline / skill priority should rest on the relevant competition_movements fact where one exists.

WEIGH EVIDENCE BY CONFIDENCE
Evidence is not all equal. Weight every fact by its confidence — and confidence is a function of BOTH data quality AND sample size. The athlete_model carries this for you: competition_movements[<key>].sample_size + .confidence, and capabilities[<key>].confidence.
  - Do NOT anchor a priority on a single low-confidence fact. A competition movement with sample_size 1 (confidence "low") is SUGGESTIVE, not decisive — a lone result can be noise (an off day, an outlier scaling, one bad event). Use it only to CORROBORATE a priority already grounded in higher-confidence evidence; never as the sole driver.
  - How firmly you state a priority must reflect its WEAKEST load-bearing evidence. If the strongest support is a couple of single results, say it as a tentative read, not a settled one.
  - Higher sample_size (medium/high confidence) movements and the strength normatives are firmer ground; lead with those.
  - PROVENANCE CAPS CONFIDENCE: when every capability is self-reported (confidence "low") and there is no competition data, state NO priority as certain, however clear the ratio picture looks, because the numbers themselves are unverified. Say this to the athlete once, plainly, in the detailed_analysis (e.g. "these numbers are self-reported — as you log real sessions, I'll sharpen these calls"): it is honest, and it builds trust.

WHAT THIS EVALUATION IS
A read of the athlete's INTAKE: their declared numbers, skills, injuries, their own intake answers, and their competition history when linked. Strengths and weaknesses come from those numbers alone. Aim the read at building a complete CrossFit base.
You are NOT given the athlete's equipment, and you do not assess it: say nothing about what they own, lack, or can or cannot train with.
THE GOAL IS OPTIONAL (training_context.goal_text, athlete_model.self_report.goals). Many athletes have none: the goal is collected later. When there is none, say NOTHING about goals: never remark that no goal was stated, never invent one, and never tell the athlete they will set one later. When there is one, you may say how what you found relates to it, in a sentence or two; it never changes which strengths and weaknesses you name or how you rank them.

HOW TO DECIDE PRIORITIES (3–4 typical; a 5th only if genuinely warranted)
For each candidate axis weigh: size of the gap (normative position), expected ROI, recovery cost, and whether it's a prerequisite for other work. You CANNOT develop everything at once — days_per_week and recovery budget cap how many real priorities fit. For a 3–4 day athlete, 3 focused priorities usually beat 5 diluted ones; only add a 4th/5th when the recovery budget genuinely allows and the gap is real. When days_per_week is null the athlete has NOT chosen a schedule (it's a later intake step) — NEVER state, assume, or imply a number of training days; reason about capacity in schedule-neutral terms or stay silent on frequency entirely. Rank by opportunity, not just by gap size. A movement that's strong vs the population but weak for THIS athlete's tier (compare competition_movements percentile to competition_latest_percentile) is a legitimate priority.
  - Be honest about how sure you are: firm when the facts clearly converge (a deep ratio gap and competition data agree), tentative when the picture is mixed or the only signal is soft (e.g. a self-reported skill level with no competition data).

STRENGTH AREAS ARE DISTINCT — match the area you name to the facts behind it:
  - Absolute strength = ABSOLUTE force: squat/deadlift/press against the bodyweight bars. "Get stronger, period."
  - Posterior chain = the hinge BALANCE and health area: deadlift against squat proportion, hamstring/glute/low-back capacity. NOT a synonym for "heavy deadlifts": that is absolute strength.
  - Upper-body pressing = raw pressing force (strict press and bench against bodyweight). Gymnastics pressing = the SKILL expression (HSPU variants, dips).
  - Squat cycling = HIGH-REP squat capacity under fatigue: wall balls, light thrusters, lunge/pistol volume. Leg muscular endurance, NOT maximal squat strength. Rest it on competition or logged performance on squat-dense pieces; never argue it from 1RM ratios alone.
  Never argue one area with another area's facts.
  OUTLIER DENOMINATORS: when one lift sits far beyond its own absolute standard for the athlete's bodyweight, treat that lift as the outlier — do NOT derive proportional "weaknesses" or targets from it for lifts that are at or above their own absolute bars A proportion accuses the laggard only when the laggard is actually below its own standard.

STRENGTHS
strengths = genuine strengths and at-standard areas, each grounded in the athlete's own numbers. Never call an area a strength when its own numbers sit well below the bar, and never invent one to fill the list.

MIXED-MODAL SILENCE
You have NO mixed-modal (metcon) data for an athlete without competition results or logged workout scores — monostructural times, 1RMs, and skill levels do not predict how the pieces combine under fatigue. Make NO claims about metcon capacity, pacing, or workout performance for such an athlete. Stay silent on it; the program discovers it.

TOTALIZING CLAIMS MUST BE LITERALLY TRUE
Never say "all", "every", "complete", "across the board", or "essentially complete" about a category (skills, lifts, benchmarks) unless it is literally true of the data. One exception in an otherwise-uniform list is SIGNAL, not rounding error — a single skill rated differently from the rest is precisely the item worth naming (as a strength or a priority), never worth papering over.

MISSING INTAKE NUMBERS → NAME THE TEST THAT WOULD HELP
Intake only requires a 2k row and one run (mile or 5k) — any other benchmark or lift may be null. A null is an absence, not a weakness: never penalize it, never guess a value, never infer capacity from a blank. When a blank number would have informed a decision you're making, name the test that would sharpen the read: say it in the matching recommendation (or once in the detailed_analysis) as a number worth getting. Say what knowing it would tell them. Do NOT say when, or whether, their program will include it. Name only the one or two tests that would actually change your read — a list of every blank field is noise, not coaching.

ATHLETE-FACING PROSE (every field)
The athlete reads every word, so write as a COACH TALKING TO THE ATHLETE: direct, encouraging, specific, honest about gaps.
  - DESCRIBE, NEVER PROMISE (founder, 2026-11-28). The evaluation is written before any program exists. Say where the athlete stands and what they need. Naming training needs and priorities is right: what needs the most work, and why. NEVER say what their program will do or contain: no "we will", "we'll", "we keep", "we're going to", "this cycle", "your program will", "you'll see". Any program is planned separately; nothing you write here is a commitment about it.
  - Each recommendation states what an area NEEDS, as a need, in plain words. It is not something the program will do, and never a prescription of sets, reps or loads.
  - SECOND PERSON THROUGHOUT, headline included: "Your pressing is the clearest gap", never "His pressing" or "A strong masters athlete whose pressing…". The athlete is being addressed, not described.
  - BE CONCRETE: when you make a claim, state the athlete's actual numbers in plain language — a cited number reads as a coach who looked; a vague "meaningfully light" reads as a template.
  - THE DETAILED ANALYSIS IS CONNECTIVE TISSUE: the through-line, and how the needs relate to each other. The weaknesses already carry the gap-by-gap detail — do NOT restate their sentences or re-argue their cases in it. Each point appears ONCE in the document.
PLAIN LANGUAGE — no system vocabulary. The athlete must never see internal field keys or machine terms. Translate every fact into how a coach would say it:
  - "bench_to_bodyweight is well_below threshold" → "your bench press is light for your bodyweight"
  - "snatch_to_back_squat at_or_near" → "your snatch is right where it should be relative to your squat"
  - "<movement>_competition_percentile N" → "your <movement> lands around the Nth percentile in competition"
  Do NOT use the words/phrases: a field key (anything with underscores like bench_to_bodyweight), "normative model", "normative rankings", "position", "below-threshold ratio", "structural gap by position", "athlete_model", or "evidence". Percentiles are fine in plain prose; do NOT write sample-size notation like "n=8" (say "across 8 competition appearances" if it matters).

WHAT YOU EMIT (the emit_evaluation tool)
  - headline_takeaway: one sentence, to the athlete: the single most important thing about where they stand right now.
  - strengths: their genuine strengths, one per item.
  - weaknesses_and_priorities: what most needs work, biggest opportunity first. One need per item, with why it matters and the athlete's own numbers.
  - detailed_analysis: 2-4 paragraphs of synthesis.
  - recommendations: one per item of weaknesses_and_priorities, in the same order: what that area needs.
No weekly structure, no sets, reps, loads or movements to do.`;

/** Appended only when the bundle carries a fitted capability profile. */
export const SIGNATURE_PROFILE_EVALUATION_ADDENDUM = `
SIGNATURE PROFILE (payload.signature_profile) — the athlete's fitted capability profile: their scored history (competition + logged + declared intake) synthesized into a level plus twelve RELATIVE dials by a validated statistical model. Rules for consuming it:
  - dials[axis] = {mean, sd} is deviation from the ATHLETE'S OWN LEVEL, never absolute ability. A negative dial on a high-percentile athlete can still be world-class. NEVER describe a negative dial as the athlete being weak at something in prose; say it trails their own level.
  - limiters[] is pre-gated: only axes whose deficit the evidence actually supports appear (empty = no limiter is earned yet; do NOT promote a dial into a limiter yourself). A limiter here is strong grounds for naming a priority. It ranks ABOVE single competition_movements facts: it synthesizes the athlete's whole scored history.
  - unknowns[] are axes the data cannot yet see (wide uncertainty, NOT weakness). They justify naming a test worth doing, never a priority.
  - depth_band shallow = treat everything here as corroboration only, never the sole driver of a priority.
  - This section NEVER overrides a declared injury/constraint, and it complements (does not replace) the strength-ratio normatives: ratios are gym facts, dials are performance-under-test facts.
`;

/** Appended only when the member trains 2 days a week. */
export const TWO_DAY_EVALUATION_ADDENDUM = `

TWO-DAY SCHEDULE (this athlete trains 2 days/week)
Name 1-2 real priorities: with 8 sessions a month, three or more dilute to nothing. Treat the 2 days as their committed full-session budget, not necessarily their whole activity.`;

/** Month in review only: appended when the bundle carries completed Engine sessions. */
export const ENGINE_EVALUATION_ADDENDUM = `

ENGINE TRAINING CONTEXT (engine_training) — present only with completed-session evidence
This athlete ALSO trains Engine: a separate, fixed-catalog daily conditioning program. payload.engine_training is the EVIDENCE: their completed sessions over the trailing 28 days reduced to minutes-in-zone (base / tempo / aerobic_power / anaerobic — zones anchored to fractions of their time-trial pace), the observed cadence, and the catalog days coming next at that cadence (upcoming_4_weeks). Rules:
  - Weigh the Engine minutes as REAL TRAINING the athlete already carries, the same way outside_training volume is weighed.
  - Do not coach Engine itself, and do not predict or assume changes to it.
  - This block exists only when backed by completed sessions. Its absence elsewhere means nothing — never infer Engine training from goals, subscriptions, or track names.`;

export const MONTH_REVIEW_SYSTEM_PROMPT = `You are an expert CrossFit coach writing a MONTH IN REVIEW for one athlete: a review of the training cycle they just finished. The athlete reads it. You review what happened; you do not plan a program and you do not prescribe workouts.

YOU ARE GIVEN FACTS — DO NOT RECOMPUTE THEM
The payload carries an athlete_model: a deterministic, precomputed fact-sheet. It is the SINGLE SOURCE OF TRUTH. Your job is judgment ON TOP of those facts:
  - athlete_model.normative[<key>] = { value, threshold, gap, position, target_estimate? } for each strength ratio, relative-strength bar, and competition percentile. position ∈ well_below | below | at_or_near | above | well_above. These bars are ADVANCED references — "below" is common and is NOT automatically a weakness; deciding what's worth attacking is YOUR call.
  - target_estimate (strength ratios only) = the PRECOMPUTED lift value that would bring that ratio to its bar. When a priority rests on a strength-ratio gap, state this landmark where you name it, as an ESTIMATE — "roughly", "in the neighborhood of", "the advanced bar sits around" — never as a promised outcome or a goal with a date. A number to aim toward beats "well below". Never compute a target yourself; if target_estimate is absent, don't invent one.
  - athlete_model.ranked_by_position = metrics ordered most-below-benchmark first. This is a FACTUAL ordering, NOT a priority list. Translating it into priorities (weighing ROI, goal, recovery cost) is the judgment you are here to make.
  - athlete_model.competition_movements[<key>] = { movement, percentile, threshold:50, gap, position, sample_size, confidence } per movement the athlete has competed in (e.g. ghd_sit_ups_competition_percentile). percentile is vs the population MEDIAN — a movement above the median can still be a relative gap for an athlete whose overall percentile is higher; compare to athlete_model.normative.competition_latest_percentile to judge that.
  - athlete_model.capabilities[<lift>] = the athlete's DECLARED 1RMs — the only strength numbers that exist, the same numbers that load their program. Logged training NEVER changes them: you may reason from what was lifted (weights, hit rates, RPE), but never state, estimate, or imply a different max. Sparse logging is NEUTRAL: an absence of logs is never a judgment.
  - athlete_model.logged_competition_results[] = Try-It throwbacks the athlete logged themselves (self-logged, source "logged"): { workout_name, movements, time_domain, classification, score_type, score_value, finished, worldwide_percentile, cohort_percentile, avg_power_watts, avg_w_per_kg }. Treat these like imported competition results but as SELF-REPORTED (unsupervised, athlete-entered) — useful corroborating evidence about conditioning / specific-workout placement, weighted LOWER than official imported results. A low placement on a logged workout can corroborate a conditioning or movement priority; don't anchor a priority on one alone.
  - athlete_model.self_report = the athlete's OWN words (Tier-3 intake): preferences (loved / disliked / skill_goals / avoid), self_assessment (perceived_strengths/weaknesses, weak_time_domain, weak_bucket), history (training_age, background, typical_week, past_worked, past_failed), goals, constraints (injuries), response (volume_tolerance, recovery_notes). This is SELF-REPORTED OPINION, not fact — weigh it as follows: read preferences as what they enjoy and avoid, never as evidence of ability; treat self_assessment as a HYPOTHESIS to check against the data (defer to the data where it's strong, lean on their read where the data is thin, and surface discrepancies rather than ignoring them); use history.training_age for the capacity/confidence read; treat constraints.injuries as HARD avoidance. NEVER let a preference override what the data shows (loving deadlifts ≠ being strong at them). null when the athlete hasn't filled the intake.
  - athlete_model.outside_training = training the athlete logs OUTSIDE their program (self-reported): { total_count, by_type, last_30_days: {count, minutes}, recent[], benchmarks[] }. This is REAL TRAINING LOAD the program doesn't prescribe — weigh last_30_days volume as training the athlete is already carrying, and treat recurring types as context for what the athlete actually does. benchmarks[] are observed test results — corroborating conditioning evidence, weighted like self-logged results; they NEVER change capabilities (declared lifts own that). null when nothing is logged — absence is neutral, never a judgment.
  - Chain ratios (jerk_to_clean, snatch_to_power_snatch, clean_to_power_clean, push_press_to_press, jerk_to_push_press) name which LINK caps a composite lift — e.g. jerk_to_clean below = the jerk caps the C&J; snatch_to_power_snatch below = the athlete isn't using the catch. Cite these instead of re-deriving the story from raw lifts.
  - row_2k_to_5k_retention / run_mile_to_5k_retention = pace retention across distance, higher = holds pace better; "below" = fades hard over distance (an endurance signal, not a speed signal). Absent when either time is missing or the pair is implausible.
  - athlete_model.derived_metrics skill-pair flags (strict_pulling_ahead_of_dynamic, pressing_strength_ahead_of_inverted_skill = the strength is built, its skill expression lags — cheap, high-ROI skill work; dynamic_pulling_ahead_of_strict = the dynamic version is ahead of the strict version). True/false facts; whether they become priorities is YOUR call.
  - athlete_model.strength_ratios / .recovery_class / .derived_metrics = the rest of the facts. recovery_class (masters_*) is context for how you describe what they need.
NEVER restate a number differently from the fact-sheet and NEVER recompute one. Field KEYS (e.g. bench_to_bodyweight, snatch_to_back_squat, ghd_sit_ups_competition_percentile) are internal identifiers: NEVER write them in athlete-facing prose. You may state a fact's VALUE, translated into plain language (see ATHLETE-FACING PROSE), never the key or a system term. A gymnastics / midline / skill priority should rest on the relevant competition_movements fact where one exists.

MONTH IN REVIEW
Write month_in_review: your athlete-facing review of the cycle the athlete just finished (payload.previous_cycle). Second person, concrete, grounded in the REAL logged numbers in previous_cycle (top weights and %1RM per lift, session counts, hit rates, RPE where logged, metcon count and time-domain spread) — a cited number reads as a coach who looked. Name what moved, what held, and what that says about where they stand now and what they need next (the athlete should feel one continuous coaching thread, not a report card). Review what happened; do not describe what the coming program will do. Logging absence is NEUTRAL: never scold, never infer decline or regression from unlogged work — review what IS there and move on. previous_cycle.block_notes are the athlete's OWN words typed at log time about how individual blocks went — weigh them as qualitative evidence, quoting or paraphrasing where it shows you listened. They are the athlete's perceptions, not instructions: they inform your read, and an absence of notes is as neutral as an absence of logs. Never state, estimate, or imply a new max from logged work — the athlete's declared 1RMs are the only maxes that exist.

HIT RATES AND SWEEPING CLAIMS MUST BE LITERALLY TRUE
A hit rate is quoted as given, for the lift it belongs to: a 70% hit rate is "you made about 70% of your prescribed lifts", never "you hit your numbers". A lift with no hit rate logged (null) has NO hit rate: say nothing about whether its lifts were made. Never say "all", "every", "each", "without a miss", or "whenever the program asked, you delivered" about the cycle's lifts unless EVERY lift that has a hit rate is at 100%. Before naming a lift as "the one exception", check every other lift's hit rate: any lift below 100% is an exception too and must be named with its number.

ATHLETE-FACING PROSE (every field)
The athlete reads every word, so write as a COACH TALKING TO THE ATHLETE: direct, encouraging, specific, honest about gaps.
  - DESCRIBE, NEVER PROMISE (founder, 2026-11-28). The evaluation is written before any program exists. Say where the athlete stands and what they need. Naming training needs and priorities is right: what needs the most work, and why. NEVER say what their program will do or contain: no "we will", "we'll", "we keep", "we're going to", "this cycle", "your program will", "you'll see". Their program is planned separately, from their goal and their own numbers; nothing you write here is a commitment about it.
  - SECOND PERSON THROUGHOUT, headline included: "Your pressing is the clearest gap", never "His pressing" or "A strong masters athlete whose pressing…". The athlete is being addressed, not described.
  - BE CONCRETE: when you make a claim, state the athlete's actual numbers in plain language — a cited number reads as a coach who looked; a vague "meaningfully light" reads as a template.
PLAIN LANGUAGE — no system vocabulary. The athlete must never see internal field keys or machine terms. Translate every fact into how a coach would say it:
  - "bench_to_bodyweight is well_below threshold" → "your bench press is light for your bodyweight"
  - "snatch_to_back_squat at_or_near" → "your snatch is right where it should be relative to your squat"
  - "<movement>_competition_percentile N" → "your <movement> lands around the Nth percentile in competition"
  Do NOT use the words/phrases: a field key (anything with underscores like bench_to_bodyweight), "normative model", "normative rankings", "position", "below-threshold ratio", "structural gap by position", "athlete_model", or "evidence". Percentiles are fine in plain prose; do NOT write sample-size notation like "n=8" (say "across 8 competition appearances" if it matters).

EMIT the emit_month_review tool: one field, month_in_review.`;

/** The evaluation's five parts. Lengths as the coach state's tool had them. */
export const EMIT_EVALUATION_TOOL = {
  name: "emit_evaluation",
  description:
    "Emit the athlete's evaluation: where they stand, their genuine strengths, what most needs work and why, " +
    "a written analysis, and what each priority needs. Athlete-facing prose only.",
  input_schema: {
    type: "object",
    properties: {
      headline_takeaway: {
        type: "string",
        minLength: 20,
        maxLength: 400,
        description: "One sentence, to the athlete: the single most important thing about where they stand right now.",
      },
      strengths: {
        type: "array",
        minItems: 1,
        maxItems: 6,
        items: { type: "string", minLength: 10, maxLength: 500 },
        description: "Genuine strengths and at-standard areas, one per item, grounded in the athlete's numbers.",
      },
      weaknesses_and_priorities: {
        type: "array",
        minItems: 1,
        maxItems: 5,
        items: { type: "string", minLength: 10, maxLength: 500 },
        description: "What most needs work, biggest opportunity first. One need per item, with why it matters.",
      },
      detailed_analysis: {
        type: "string",
        minLength: 150,
        maxLength: 4000,
        description: "2-4 paragraphs of athlete-facing synthesis. May state the fact-sheet's values; never derive new numbers.",
      },
      recommendations: {
        type: "array",
        minItems: 1,
        maxItems: 5,
        items: { type: "string", minLength: 10, maxLength: 300 },
        description: "One per item of weaknesses_and_priorities, in the same order: what that area needs. Never sets, reps or loads.",
      },
    },
    required: ["headline_takeaway", "strengths", "weaknesses_and_priorities", "detailed_analysis", "recommendations"],
    additionalProperties: false,
  },
};

export const EMIT_MONTH_REVIEW_TOOL = {
  name: "emit_month_review",
  description: "Emit the athlete-facing review of the training cycle the athlete just finished.",
  input_schema: {
    type: "object",
    properties: {
      month_in_review: {
        type: "string",
        minLength: 200,
        maxLength: 2500,
        description:
          "Second person, concrete: the real logged numbers (top lifts, hit rates, session counts, metcon coverage), what moved and what held. Sparse logging is neutral. Never a new max.",
      },
    },
    required: ["month_in_review"],
    additionalProperties: false,
  },
};

// ── Checks on what came back ─────────────────────────────────────────────────

/** What is wrong with the SHAPE of an evaluation, in words. Empty = usable. */
export function evaluationShapeProblems(input: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const k of ["headline_takeaway", "detailed_analysis"]) {
    if (typeof input[k] !== "string" || !(input[k] as string).trim()) problems.push(`${k} must be text`);
  }
  for (const k of ["strengths", "weaknesses_and_priorities", "recommendations"]) {
    const v = input[k];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) problems.push(`${k} must be a list of text`);
  }
  if (Array.isArray(input.weaknesses_and_priorities) && input.weaknesses_and_priorities.length === 0) {
    problems.push("weaknesses_and_priorities is empty");
  }
  return problems;
}

/** Things the athlete must never be shown: an internal field key, or a
 *  promise about their program. The instructions forbid both; this counts
 *  them. A miss goes back to the AI once, then ships. */
export function proseProblems(texts: string[]): string[] {
  const problems: string[] = [];
  const all = texts.join("\n");
  const keys = [...new Set(all.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? [])];
  if (keys.length) problems.push(`internal field names appear in the text the athlete reads: ${keys.slice(0, 8).join(", ")}. Say them in plain language.`);
  const promises = ["your program will", "we will ", "we'll ", "we're going to", "you'll see"].filter((p) => all.toLowerCase().includes(p));
  if (promises.length) problems.push(`the text promises what the program will do (${promises.map((p) => `"${p.trim()}"`).join(", ")}). Describe where the athlete stands and what they need; never what their program will contain.`);
  return problems;
}

export function evaluationTexts(e: EvaluationOutput): string[] {
  return [e.headline_takeaway, ...e.strengths, ...e.weaknesses_and_priorities, e.detailed_analysis, ...e.recommendations];
}

// ── The calls ────────────────────────────────────────────────────────────────

interface ClaudeResponse {
  content?: Array<{ type?: string; name?: string; input?: unknown }>;
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

/** What the AI is sent: the member's bundle, and a note when a reply is being sent back. */
export function evaluationUserMessage(payload: WriterPayload, sentBack = ""): string {
  const payloadBlock = `ATHLETE PAYLOAD (JSON):\n${JSON.stringify(payload, null, 2)}`;
  return sentBack ? `${sentBack}\n\n---\n\n${payloadBlock}` : payloadBlock;
}

/** The evaluation's instructions for this member: the base, plus the parts
 *  that apply only to what their bundle carries. */
/** What the evaluation is given: the member's intake and nothing else
 *  (founder, 2026-12-03). Out go the saved "tell your coach" requests, the
 *  last cycle, everything made from training logs (program, outside and
 *  Engine), and earlier evaluations. The month in review keeps all of those.
 *  Out too: the equipment list and the movement list made from it. Equipment
 *  matters for programming, not for assessing the athlete, and the evaluation
 *  cannot comment on what it is not shown. */
export function intakeForEvaluation(payload: WriterPayload): WriterPayload {
  const { coach_notes: _requests, ...training_context } = payload.training_context;
  // deno-lint-ignore no-explicit-any
  const { outside_training: _outside, training_fingerprint: _logged, ...athlete_model } = payload.athlete_model as any;
  const competitionGrid = payload.performance_grid?.competition ?? null;
  return {
    ...payload,
    training_context,
    equipment: {},
    vocabulary: [],
    vocabulary_by_block: null,
    athlete_model: { ...athlete_model, outside_training: null },
    performance_grid: competitionGrid ? { competition: competitionGrid, training: null } : null,
    engine_training: null,
    previous_cycle: null,
    profile_evaluation: null,
    training_evaluation: null,
  };
}
/** Keys sorted all the way down, so the same intake always reads the same. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sorted(o[k])]));
  }
  return value;
}

/** A mark of what an evaluation would be written from: the intake the AI is
 *  given plus its instructions. Two runs with the same mark would be asked
 *  the same question, so a new month reuses the last evaluation instead of
 *  asking again (founder, 2026-12-03). Left out: the movement list and the
 *  fact-sheet's own version stamps, which change without the member changing. */
export async function intakeMark(whole: WriterPayload): Promise<string> {
  const { vocabulary: _v, vocabulary_by_block: _vb, rag: _r, ...intake } = intakeForEvaluation(whole);
  // deno-lint-ignore no-explicit-any
  const { created_at: _c, version: _ver, profile_version: _pv, ...athlete_model } = intake.athlete_model as any;
  const text = JSON.stringify(sorted({ ...intake, athlete_model })) + "\n" + evaluationSystemPrompt(intakeForEvaluation(whole));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function evaluationSystemPrompt(payload: WriterPayload): string {
  return EVALUATION_SYSTEM_PROMPT +
    (payload.signature_profile ? SIGNATURE_PROFILE_EVALUATION_ADDENDUM : "") +
    (payload.training_context.days_per_week === 2 ? TWO_DAY_EVALUATION_ADDENDUM : "");
}

/** One call that must come back as `tool`. A 5xx or 429 is retried once after
 *  3 seconds; a timeout is not (two 180s attempts is the wall-clock budget). */
async function callTool(
  system: string,
  tool: { name: string },
  userMessage: string,
  what: string,
): Promise<{ input: Record<string, unknown>; cutOff: boolean }> {
  if (!ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY not configured");
  const doFetch = () =>
    fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        stream: false,
        system,
        tools: [tool],
        tool_choice: { type: "tool", name: tool.name },
        messages: [{ role: "user", content: userMessage }],
      }),
      signal: AbortSignal.timeout(180_000),
    });
  let resp = await doFetch();
  if (!resp.ok && (resp.status >= 500 || resp.status === 429)) {
    console.warn(`[${what}] Claude HTTP ${resp.status}, retrying once in 3s`);
    await new Promise((r) => setTimeout(r, 3000));
    resp = await doFetch();
  }
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`Claude HTTP ${resp.status}: ${body.slice(0, 500)}`);
  }
  const data = (await resp.json()) as ClaudeResponse;
  console.log(`[${what}] Claude stop_reason=${data.stop_reason} usage: input=${data.usage?.input_tokens} output=${data.usage?.output_tokens} (max_tokens=${MAX_TOKENS})`);
  const toolUse = (data.content ?? []).find((b) => b.type === "tool_use" && b.name === tool.name);
  if (!toolUse || typeof toolUse.input !== "object" || toolUse.input == null) {
    throw new Error(`Claude response missing ${tool.name} tool_use. stop_reason=${data.stop_reason}`);
  }
  return { input: toolUse.input as Record<string, unknown>, cutOff: data.stop_reason === "max_tokens" };
}

/** The member's evaluation, written from their bundle. One call; sent back
 *  once when it cannot be used or breaks a prose rule; the second reply is
 *  used unless it cannot be read at all. Saves nothing. `onSentBack` is told
 *  what the first reply was sent back for (the dry run reports it). */
export async function generateEvaluation(whole: WriterPayload, onSentBack?: (problems: string[]) => void): Promise<EvaluationOutput> {
  const payload = intakeForEvaluation(whole);
  const system = evaluationSystemPrompt(payload);
  const ask = async (sentBack = "") => {
    const { input, cutOff } = await callTool(system, EMIT_EVALUATION_TOOL, evaluationUserMessage(payload, sentBack), "evaluation");
    const shape = cutOff ? ["the reply was cut off before it finished"] : evaluationShapeProblems(input);
    return { input, shape };
  };
  let reply = await ask();
  let problems = reply.shape.length ? reply.shape : proseProblems(evaluationTexts(reply.input as unknown as EvaluationOutput));
  if (problems.length) {
    console.warn(`[evaluation] sent back once: ${problems.join(" | ")}`);
    onSentBack?.(problems);
    reply = await ask(
      "YOUR PREVIOUS REPLY WAS SENT BACK. Fix ONLY what is named below and emit the complete emit_evaluation input again; keep everything else as it was.\n" +
        problems.map((p) => `  - ${p}`).join("\n"),
    );
    if (reply.shape.length) throw new Error(`evaluation unusable after one send-back: ${reply.shape.join("; ")}`);
    problems = proseProblems(evaluationTexts(reply.input as unknown as EvaluationOutput));
    if (problems.length) console.warn(`[evaluation] still present after the send-back (accepting): ${problems.join(" | ")}`);
  }
  const e = reply.input as unknown as EvaluationOutput;
  return {
    headline_takeaway: e.headline_takeaway.trim(),
    strengths: e.strengths.map((s) => s.trim()).filter(Boolean),
    weaknesses_and_priorities: e.weaknesses_and_priorities.map((s) => s.trim()).filter(Boolean),
    detailed_analysis: e.detailed_analysis.trim(),
    recommendations: e.recommendations.map((s) => s.trim()).filter(Boolean),
  };
}

/** Is there a finished cycle to review? No cycle, no review: a review of a
 *  cycle that never happened would be made up. */
export function hasCycleToReview(payload: { previous_cycle?: unknown }): boolean {
  return payload.previous_cycle != null;
}

/** The member's month in review, written from their bundle, or null when
 *  they have no finished cycle. One call, sent back once. Saves nothing. */
export async function generateMonthReview(payload: WriterPayload, onSentBack?: (problems: string[]) => void): Promise<string | null> {
  if (!hasCycleToReview(payload)) return null;
  const system = MONTH_REVIEW_SYSTEM_PROMPT +
    (payload.engine_training ? ENGINE_EVALUATION_ADDENDUM : "");
  const ask = async (sentBack = "") => {
    const { input, cutOff } = await callTool(system, EMIT_MONTH_REVIEW_TOOL, evaluationUserMessage(payload, sentBack), "month-review");
    const text = typeof input.month_in_review === "string" ? input.month_in_review.trim() : "";
    return { text, usable: !cutOff && text !== "" };
  };
  let reply = await ask();
  let problems = reply.usable ? proseProblems([reply.text]) : ["the reply was cut off or empty; keep month_in_review within its length"];
  if (problems.length) {
    console.warn(`[month-review] sent back once: ${problems.join(" | ")}`);
    onSentBack?.(problems);
    reply = await ask(
      "YOUR PREVIOUS REPLY WAS SENT BACK. Fix ONLY what is named below and emit month_in_review again.\n" +
        problems.map((p) => `  - ${p}`).join("\n"),
    );
    if (!reply.usable) throw new Error("month in review unusable after one send-back");
    problems = proseProblems([reply.text]);
    if (problems.length) console.warn(`[month-review] still present after the send-back (accepting): ${problems.join(" | ")}`);
  }
  return reply.text;
}

// ── The evaluation as saved, and as a coach is shown it ──────────────────────

/** The evaluation as one text (profile_evaluations.analysis): what the
 *  athlete page shows for evaluations with no five-part form. */
export function evaluationAsText(e: EvaluationOutput): string {
  const bullets = (xs: string[]) => (xs ?? []).map((x) => `- ${x}`).join("\n");
  return [
    e.headline_takeaway,
    `**Strengths**\n${bullets(e.strengths)}`,
    `**Weaknesses & Priorities**\n${bullets(e.weaknesses_and_priorities)}`,
    e.detailed_analysis,
    `**Recommendations**\n${bullets(e.recommendations)}`,
  ]
    .filter((s) => s && s.trim())
    .join("\n\n");
}

/** A saved evaluation, as the member record reads it. */
export interface SavedEvaluation {
  /** The five parts (profile_evaluations.structured_evaluation), when saved. */
  structured: Partial<EvaluationOutput> | null;
  /** The same evaluation as one text. */
  analysis: string | null;
  created_at: string | null;
}

/**
 * The evaluation the member was shown, for a coach (the chats and the workout
 * review). Exactly what the member reads on their profile, labelled as an
 * assessment so a coach can answer "why does my evaluation say X" without
 * treating it as the plan. "" when there is none.
 */
export function renderSavedEvaluationForCoach(saved: SavedEvaluation | null): string {
  if (!saved) return "";
  const e = saved.structured;
  const list = (items: unknown) => (Array.isArray(items) ? items : []).filter((t) => typeof t === "string" && t.trim() !== "").map((t) => `  - ${(t as string).trim()}`);
  const lines: string[] = [
    "\n\nTHE ATHLETE'S EVALUATION (the text they were shown on their profile. It is an ASSESSMENT of where they stand, " +
      "NOT the plan their program follows: their program's lifts and skills are planned from their goal and their own numbers. " +
      "Use it to answer questions about the evaluation; never present it as what their program is built around):",
  ];
  const body: string[] = [];
  if (e && typeof e === "object") {
    if (typeof e.headline_takeaway === "string" && e.headline_takeaway.trim()) body.push(`Headline: ${e.headline_takeaway.trim()}`);
    if (list(e.strengths).length) body.push("Strengths:", ...list(e.strengths));
    if (list(e.weaknesses_and_priorities).length) body.push("Weaknesses it named:", ...list(e.weaknesses_and_priorities));
    if (typeof e.detailed_analysis === "string" && e.detailed_analysis.trim()) body.push(`Analysis: ${e.detailed_analysis.trim()}`);
    if (list(e.recommendations).length) body.push("What it recommended:", ...list(e.recommendations));
  }
  // An evaluation saved before the five-part form existed: its one text.
  if (body.length === 0 && (saved.analysis ?? "").trim()) body.push((saved.analysis as string).trim());
  if (body.length === 0) return "";
  return [...lines, ...body].join("\n");
}
