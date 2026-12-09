/**
 * evaluation.ts — the member's evaluation, written by an AI straight from
 * the member's data (founder, 2026-12-03).
 *
 * It is a document the member reads, not an input to their program. Before
 * this it was rendered from a "coach state": a typed set of planning
 * decisions an AI made, which was saved and reused. The program stopped
 * following those decisions on 2026-12-01, so the coach state is gone: the
 * AI is now asked for the text itself.
 *
 * The evaluation is five parts (headline, strengths, weaknesses and
 * priorities, a written analysis, recommendations). Nothing is reused: each
 * run is a fresh read of the member as they are. It is given text, not JSON
 * (founder, 2026-12-08): the first two tiers of the member's profile text,
 * word for word as every other AI reads them, plus one plain line per
 * reference comparison (see EvaluationIntake).
 *
 * The AI month in review that used to be written here is gone (founder,
 * 2026-12-08). The ones already saved stay as they are.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildAthleteModel, profileStaticFromRow, type RawProfileRow } from "./athlete-model.ts";
import { pullProfileRow } from "./member-record.ts";
import { type MemberProfileRow, memberProfileText } from "./profile-on-file.ts";
import { standingLine } from "./strength-plan.ts";
import { SKILL_DISPLAY_NAMES } from "./tier-status.ts";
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
You are sent two sections of text. They are the SINGLE SOURCE OF TRUTH. Your job is judgment ON TOP of those facts:
  - THEIR PROFILE = what the athlete entered in the first two steps of the intake. Tier 1: age, gender, height, bodyweight, units. Tier 2: their 1RM lifts, their skill ratings, their conditioning times, and two air bike tests. A lift, a time or a bike test that is not listed was left blank.
  - The two bike tests ("1min bike cals", "10min bike cals") are CALORIES done in that time on an air bike, not times. Which air bike is not recorded.
  - The lifts are the athlete's DECLARED 1RMs, as they entered them. They are the only strength numbers that exist: never state, estimate, or imply a different max.
  - The skills are listed by rating: those they have, each with its rating (advanced, intermediate or beginner), and those marked "none", with how many there are. A skill marked "none" is treated as one they do not have: never call it blank, unanswered or untested. Read the lists; never guess a rating.
  - WHERE THEIR NUMBERS STAND = one line per comparison, already worked out: the athlete's figure, its reference standard, and how far under or over the standard it is, as a plain percentage. How small a gap has to be before it stops mattering is YOUR call. "a ÷ b" compares one lift with another, or with bodyweight. These standards are ADVANCED references: being under one is common and is NOT automatically a weakness; deciding what's worth attacking is YOUR call. A comparison that is not listed could not be made, because a number it needs is blank.
  - "(reached at about N)" on a line = the value of the FIRST lift named on that line that would bring the comparison to its standard, ALREADY WORKED OUT. When a priority rests on such a gap, state this landmark where you name it, as an ESTIMATE — "roughly", "in the neighborhood of", "the advanced standard sits around" — never as a promised outcome or a target with a date. A number to aim toward beats "well below". Never compute a target yourself; if a line carries none, don't invent one.
  - The lines are in no order of importance. Turning them into priorities (weighing ROI and recovery cost) is the judgment you are here to make.
  - Chain comparisons (jerk ÷ clean, snatch ÷ power snatch, clean ÷ power clean, push press ÷ press, jerk ÷ push press) name which LINK caps a composite lift — e.g. jerk ÷ clean under its standard = the jerk caps the C&J; snatch ÷ power snatch under its standard = the athlete isn't using the catch. Cite these instead of re-deriving the story from raw lifts.
  - "row 2k ÷ 5k retention" and "run mile ÷ 5k retention" = pace retention across distance, higher = holds pace better; well under the standard = fades hard over distance (an endurance signal, not a speed signal). Absent when either time is missing or the pair is implausible.
  - "10 min bike calories ÷ bodyweight" = their 10-minute air bike calories divided by their bodyweight in pounds, against a standard of 1.00 (200 calories for a 200 lb athlete). How coaches read it: around 0.9 is good; 1.0 is excellent; above 1.1 is an elite competitor's score; under 0.9 they are working towards it. Absent when the 10-minute score or bodyweight is blank. The 1-minute score has no standard: you may state it, with nothing to measure it against.
  - Their age is context for how you describe what they need.
NEVER restate a number differently from the text and NEVER recompute one. The comparison lines are written for you, not for the athlete: say what a line shows in plain language (see ATHLETE-FACING PROSE), never as "a ÷ b".

HOW SURE YOU CAN BE
Every number here is the athlete's own entry: self-reported and unverified. State NO priority as certain, however clear the ratio picture looks. Say this to the athlete once, plainly, in the detailed_analysis (e.g. "these numbers are self-reported, so treat this as a working read"): it is honest, and it builds trust. Be firmer where several numbers point the same way, more tentative where one number carries the call or a skill rating is all you have.


WHAT THIS EVALUATION IS
A read of what the athlete entered in the first two steps of their profile, and NOTHING else: their basics (age, height, bodyweight, gender), their lifts, their skill ratings, their conditioning times and bike calories, plus the figures computed from those. Strengths and weaknesses come from those numbers alone. Aim the read at building a complete CrossFit base.

HOW TO DECIDE PRIORITIES (3–4 typical; a 5th only if genuinely warranted)
For each candidate area weigh: size of the gap (how far under its standard), expected return, recovery cost, and whether it's a prerequisite for other work. Nobody can develop everything at once: 3 focused priorities usually beat 5 diluted ones; add a 4th or 5th only when the gap is real. Rank by opportunity, not just by gap size.
  - Be honest about how sure you are: firmer when the facts clearly converge, tentative when the picture is mixed or the only signal is soft (e.g. a skill rating alone).

STRENGTH AREAS ARE DISTINCT — match the area you name to the facts behind it:
  - Absolute strength = ABSOLUTE force: squat/deadlift/press against the bodyweight standards. "Get stronger, period."
  - Posterior chain = the hinge BALANCE and health area: deadlift against squat proportion, hamstring/glute/low-back capacity. NOT a synonym for "heavy deadlifts": that is absolute strength.
  - Upper-body pressing = raw pressing force (strict press and bench against bodyweight). Gymnastics pressing = the SKILL expression (HSPU variants, dips).
  Never argue one area with another area's facts.
  OUTLIER DENOMINATORS: when one lift sits far beyond its own absolute standard for the athlete's bodyweight, treat that lift as the outlier — do NOT derive proportional "weaknesses" or targets from it for lifts that are at or above their own absolute standards. A proportion accuses the laggard only when the laggard is actually below its own standard.

STRENGTHS
strengths = genuine strengths and at-standard areas, each grounded in the athlete's own numbers. Never call an area a strength when its own numbers sit well below the standard, and never invent one to fill the list. A strength must rest on a number or rating the athlete entered: their attitude, honesty, effort, age, size, or the fact that they signed up is NOT a strength. When nothing they entered supports one, emit strengths as an EMPTY list; that is the correct answer, not a failure.

MIXED-MODAL SILENCE
You have NO mixed-modal (metcon) data: monostructural times, 1RMs, and skill levels do not predict how the pieces combine under fatigue. Make NO claims about metcon capacity, pacing, or workout performance. Stay silent on it.

TOTALIZING CLAIMS MUST BE LITERALLY TRUE
Never say "all", "every", "complete", "across the board", or "essentially complete" about a category (skills, lifts, benchmarks) unless it is literally true of the data. One exception in an otherwise-uniform list is SIGNAL, not rounding error — a single skill rated differently from the rest is precisely the item worth naming (as a strength or a priority), never worth papering over.
ANY STATEMENT ABOUT THE SKILLS AS A WHOLE, OR ABOUT A GROUP OF THEM (the pulling skills, the handstand push-ups, the muscle-ups), MUST MATCH the skill lists in THEIR PROFILE. Before you write "broad", "even", "well-rounded", "no holes", "mostly", "nearly everything", or "all your <group>", check the lists and the count of skills marked "none": 9 intermediate and 11 none is not a broad skill set. Call a skill "the one", "the only", or "the lone" gap or exception ONLY when the lists show no other skill at that rating or below it.

SKILL NAMES AND LEVELS: USE THE INTAKE FORM'S OWN WORDS
THEIR PROFILE writes skill names in lower case with no hyphens ("wall facing hspu"). In what you write, use the intake form's name for that skill, EXACTLY as it is here: ${Object.values(SKILL_DISPLAY_NAMES).join(", ")}. Never rename one, expand it, or add a qualifier to it ("kipping HSPU", "ring muscle-ups", "freestanding" are all wrong). Write every level EXACTLY as one of the form's four: None, Beginner, Intermediate, Advanced. Never invent another level word.
What three easily misread names MEAN, for your understanding only; these words do NOT go in what you write:
  - "HSPU" is done with a kip, back to the wall. It is not freestanding. "Strict HSPU" is the same position without the kip; "Deficit HSPU" adds depth.
  - "Wall-Facing HSPU" is done chest to the wall.
  - "Muscle-Ups" is done with a kip, on the rings. "Bar Muscle-Ups" are on the bar; "Strict Ring Muscle-Ups" are on the rings with no kip.

BODYWEIGHT AND SIZE
Bodyweight is given so lifts can be compared against it, and those comparisons are yours to use ("your squat is 1.5x your bodyweight", "your bench press is light for your bodyweight"). NEVER comment on the athlete's bodyweight, height, size or build itself: not as a strength, a weakness, an advantage, a limiter, or something to gain, lose or change.

MISSING INTAKE NUMBERS → NAME THE TEST THAT WOULD HELP
Intake only requires a 2k row and one run (mile or 5k) — any other benchmark or lift may be blank. A blank is an absence, not a weakness: never penalize it, never guess a value, never infer capacity from a blank. When a blank number would have informed a decision you're making, name the test that would sharpen the read: say it in the matching recommendation (or once in the detailed_analysis) as a number worth getting. Say what knowing it would tell them. Do NOT say when, or whether, their program will include it. Name only the one or two tests that would actually change your read — a list of every blank field is noise, not coaching.

ATHLETE-FACING PROSE (every field)
The athlete reads every word, so write as a COACH TALKING TO THE ATHLETE: direct, encouraging, specific, honest about gaps.
  - DESCRIBE, NEVER PROMISE (founder, 2026-11-28). The evaluation is written before any program exists. Say where the athlete stands and what they need. Naming training needs and priorities is right: what needs the most work, and why. NEVER say what their program will do or contain: no "we will", "we'll", "we keep", "we're going to", "this cycle", "your program will", "you'll see". Any program is planned separately; nothing you write here is a commitment about it.
  - Each recommendation states what an area NEEDS, as a need, in plain words. It is not something the program will do, and never a prescription of sets, reps or loads.
  - SECOND PERSON THROUGHOUT, headline included: "Your pressing is the clearest gap", never "His pressing" or "A strong masters athlete whose pressing…". The athlete is being addressed, not described.
  - BE CONCRETE: when you make a claim, state the athlete's actual numbers in plain language — a cited number reads as a coach who looked; a vague "meaningfully light" reads as a template.
  - THE DETAILED ANALYSIS IS CONNECTIVE TISSUE: the through-line, and how the needs relate to each other. The weaknesses already carry the gap-by-gap detail — do NOT restate their sentences or re-argue their cases in it. Each point appears ONCE in the document.
PLAIN LANGUAGE — no system vocabulary. The athlete must never see internal field keys or machine terms. Translate every fact into how a coach would say it:
  - "bench ÷ bodyweight: 0.90 against a standard of 1.25 — 28% under the standard" → "your bench press is light for your bodyweight"
  - "snatch ÷ back squat … 2% under the standard" → "your snatch is right where it should be relative to your squat"
  Do NOT use: "÷", a name with underscores in it, "tier 1", "tier 2", "normative", "below-threshold ratio", "structural gap by position", or "evidence".

WHAT YOU EMIT (the emit_evaluation tool)
  - headline_takeaway: one sentence, to the athlete: the single most important thing about where they stand right now.
  - strengths: their genuine strengths, one per item. Empty when there are none to name.
  - weaknesses_and_priorities: what most needs work, biggest opportunity first. One need per item, with why it matters and the athlete's own numbers.
  - detailed_analysis: 2-4 paragraphs of synthesis.
  - recommendations: one per item of weaknesses_and_priorities, in the same order: what that area needs.
No weekly structure, no sets, reps, loads or movements to do.`;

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

/** What the AI is sent: the member's intake, and a note when a reply is being sent back. */
export function evaluationUserMessage(payload: EvaluationIntake, sentBack = ""): string {
  return sentBack ? `${sentBack}\n\n---\n\n${payload.text}` : payload.text;
}

/** Everything the evaluation is given, and it is text (founder, 2026-12-08):
 *
 *    THEIR PROFILE: tiers 1 and 2 of the member's profile text
 *    (profile-on-file.ts memberProfileText), word for word as every other AI
 *    reads them: age, gender, height, bodyweight, units; the lifts, the skill
 *    ratings, the conditioning times.
 *    WHERE THEIR NUMBERS STAND: one line per reference comparison
 *    (strength-plan.ts standingLine, the planner's own wording): the figure,
 *    its standard, how far under or over, and the lift value that reaches it.
 *    One more line, for the evaluation only: 10-minute air bike calories
 *    against bodyweight in pounds. The
 *    arithmetic is code's; what it means is the AI's to judge.
 *
 *  Nothing else reaches it: no goal, schedule, injuries, equipment or step 3
 *  answers; no competition history, logged results or capability profile; no
 *  training, last cycle, saved requests or earlier evaluations.
 *
 *  Until 2026-12-08 it was a JSON bundle that also carried code's own labels
 *  for each comparison ("well_below"), a ranking of them, skill-pair flags
 *  and an age recovery group. Those were code doing judgment and are gone. */
export interface EvaluationIntake { text: string }

const LBS_PER_KG = 2.20462;

export const EVALUATION_PROFILE_HEADING = "=== THEIR PROFILE (what they entered in the first two steps of the intake) ===";
export const EVALUATION_STANDINGS_HEADING = "=== WHERE THEIR NUMBERS STAND (each figure against its reference standard) ===";

export function evaluationIntakeFromProfile(row: RawProfileRow | null): EvaluationIntake {
  const profile = profileStaticFromRow(row ?? { age: null, height: null, bodyweight: null, gender: null, units: null, lifts: null, skills: null, conditioning: null, equipment: null });
  // The comparisons from the profile alone: no competition, no training, no
  // step 3 answers are passed in, so none of their figures are computed.
  const model = buildAthleteModel(profile, null, {});
  const unit = profile.units === "kg" ? "kg" : "lbs";
  const standings = Object.entries(model.normative as Record<string, Parameters<typeof standingLine>[1]>)
    .map(([key, s]) => standingLine(key, s, unit))
    .filter(Boolean);
  // The 10-minute air bike test against bodyweight in pounds (founder,
  // 2026-12-09): 1.00 is the standard. Arithmetic only; what the figure means
  // is in the instructions, for the AI to apply. Written here, not in the
  // athlete model, so only the evaluation reads it.
  const bikeCalories = profile.conditioning?.["10min_bike_cals"];
  const pounds = typeof profile.bodyweight === "number" && profile.bodyweight > 0
    ? (unit === "kg" ? profile.bodyweight * LBS_PER_KG : profile.bodyweight)
    : null;
  if (typeof bikeCalories === "number" && bikeCalories > 0 && pounds) {
    standings.push(standingLine("10_min_bike_calories_to_bodyweight", { value: bikeCalories / pounds, threshold: 1 }, unit));
  }
  return {
    text: [
      EVALUATION_PROFILE_HEADING,
      memberProfileText(row as MemberProfileRow | null, [1, 2]) || "Nothing saved.",
      "",
      EVALUATION_STANDINGS_HEADING,
      ...(standings.length ? standings : ["  (not enough entered to compare)"]),
    ].join("\n"),
  };
}

/** The member's evaluation intake, read from their profile. */
export async function loadEvaluationIntake(supa: SupabaseClient, userId: string): Promise<EvaluationIntake> {
  return evaluationIntakeFromProfile(await pullProfileRow(supa, userId) as RawProfileRow | null);
}

/** A mark of what an evaluation would be written from: the intake plus the
 *  instructions. Two runs with the same mark would be asked the same
 *  question, so a new month reuses the last evaluation instead of asking
 *  again. It changes when a tier 1 or tier 2 value changes, and when the
 *  instructions do. */
export async function intakeMark(intake: EvaluationIntake): Promise<string> {
  const text = intake.text + "\n" + EVALUATION_SYSTEM_PROMPT;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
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
export async function generateEvaluation(payload: EvaluationIntake, onSentBack?: (problems: string[]) => void): Promise<EvaluationOutput> {
  const system = EVALUATION_SYSTEM_PROMPT;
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

// ── The evaluation as saved, and as a coach is shown it ──────────────────────

/** The evaluation as one text (profile_evaluations.analysis): what the
 *  athlete page shows for evaluations with no five-part form. */
export function evaluationAsText(e: EvaluationOutput): string {
  // A part with nothing in it is left out, heading and all (an athlete who
  // entered no numbers has no strengths to list).
  const part = (heading: string, xs: string[]) => ((xs ?? []).length ? `**${heading}**\n${xs.map((x) => `- ${x}`).join("\n")}` : "");
  return [
    e.headline_takeaway,
    part("Strengths", e.strengths),
    part("Weaknesses & Priorities", e.weaknesses_and_priorities),
    e.detailed_analysis,
    part("Recommendations", e.recommendations),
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

/** What a coach does with THE ATHLETE'S EVALUATION. It goes in the coach's
 *  instructions; the evaluation text itself holds only what the member was shown. */
export const EVALUATION_RULES_COACH =
  "\n\nUSING THE ATHLETE'S EVALUATION: It is an ASSESSMENT of where they stand, " +
  "NOT the plan their program follows: their program's lifts and skills are planned from their goal and their own numbers. " +
  "Use it to answer questions about the evaluation; never present it as what their program is built around.";

/**
 * The evaluation the member was shown, for a coach (the chats and the workout
 * review). Exactly what the member reads on their profile. "" when there is none.
 */
export function renderSavedEvaluationForCoach(saved: SavedEvaluation | null): string {
  if (!saved) return "";
  const e = saved.structured;
  const list = (items: unknown) => (Array.isArray(items) ? items : []).filter((t) => typeof t === "string" && t.trim() !== "").map((t) => `  - ${(t as string).trim()}`);
  const lines: string[] = [
    "\n\nTHE ATHLETE'S EVALUATION (the text they were shown on their profile):",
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
