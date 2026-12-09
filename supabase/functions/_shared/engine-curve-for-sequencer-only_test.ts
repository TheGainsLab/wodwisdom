// deno test supabase/functions/_shared/engine-curve-for-sequencer-only_test.ts --no-check --allow-all
//
// THE CURVE IS THE SEQUENCER'S, AND THERE IS NO ENGINE ASSESSMENT (founder,
// 2026-12-09: "the curve was created to feed the sequencer"; "the only source
// of info should be the member record").
//
// The Engine assessment was one AI's reading of the curve and the rolling
// averages, saved, and handed to the chat, the briefing and the sequencer,
// which were told to work from it. No member screen showed it.
//
//   1. the chat is given no Engine assessment and no curve;
//   2. the briefing is given no Engine assessment and no curve;
//   3. neither is told what to do with an assessment or a curve;
//   4. the sequencer is still given the curve, and no assessment;
//   5. no server code reads or writes a saved Engine assessment.
import { assert } from "https://deno.land/std@0.224.0/assert/mod.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

const read = (p: string) => Deno.readTextFile(new URL(p, import.meta.url));

/** An Engine member with sessions, a time trial, a stored curve and a saved
 *  assessment: everything the chat and the briefing used to be given. */
function member(): Any {
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const sessions = Array.from({ length: 8 }, (_, i) => ({
    id: `s${i}`, date: day(i * 2 + 1), created_at: `${day(i * 2 + 1)}T10:00:00Z`, program_version: "main_5day", sequence_position: 20 - i, program_day_number: 20 - i,
    day_type: i % 2 ? "interval" : "endurance", modality: "echo_bike", units: "cal", actual_pace: 12 + i * 0.1, target_pace: 12, total_output: 240, performance_ratio: 1.02,
    perceived_exertion: 7, average_heart_rate: null, peak_heart_rate: null, workout_data: { total_intervals: 1, total_work_time: 1200, total_rest_time: 0 },
    continuum_r: 0.9, continuum_effort_s: 1200, continuum_bout_s: 1200, continuum_sustain: 1.0, continuum_evidence: "floor",
  }));
  return {
    userId: "u",
    profile: {
      engine_program_version: "main_5day", engine_goal: "get fitter", engine_reset_at: null, engine_current_day: 21,
      engine_curve: { version: 2, as_of: day(1), awaiting_right_anchor: false, flags: ["GLYCOLYTIC_BELOW_BALANCED"], nodes: [{ seconds: 90, m: 0.88, conf: 2, state: "measured" }, { seconds: 600, m: 1.0, conf: 2, state: "measured" }] },
    },
    engine: {
      sessions,
      timeTrials: [{ modality: "echo_bike", units: "cal", date: day(30), created_at: `${day(30)}T10:00:00Z`, calculated_rpm: 13, total_output: 130, is_current: true }],
      pacing: [{ day_type: "interval", modality: "echo_bike", rolling_avg_ratio: 1.02, rolling_count: 4, last_5_ratios: [1.0, 1.02, 1.03, 1.02], learned_max_pace: 14 }],
      preferences: [], dayOverrides: [], dayOverridesRetired: [], sequencedDays: [], program: { programs: [{ id: "main_5day", name: "Year of the Engine", total_days: 720 }], days: [], daysAhead: [], dayTypes: [] },
      assessments: [{
        created_at: `${day(3)}T10:00:00Z`,
        basis: { sessions: 8, latest_trial_at: `${day(30)}T10:00:00Z`, goal: "get fitter", program: "main_5day", reset_at: "", builder_version: "v1.3" },
        assessment: { headline: "ZZ-HEADLINE your short efforts lag.", strengths: [], priorities: [{ rank: 1, focus: "1–2 min", evidence: "M 0.88", why: "ZZ-WHY it matters.", action: "ZZ-ACTION do hard repeats." }], retest: null, confidence: "medium", unknowns: "" },
      }],
    },
  };
}

/** What the chat and the briefing are given about the member's Engine: THEIR
 *  ENGINE of the member's text. */
async function coach(): Promise<string> {
  const { engineSectionText } = await import("./engine-section.ts");
  const m = member();
  return engineSectionText(m.profile, m.engine);
}

const GONE = [
  /ENGINE ASSESSMENT/, /ZZ-HEADLINE/, /ZZ-WHY/, /ZZ-ACTION/, /standing read/i,
  /CONDITIONING CURVE/, /GLYCOLYTIC_BELOW_BALANCED/, /slightly behind/, /\bposition:/, /balanced athlete/i, /\bFlags:/,
];

Deno.test("1. the chat is given no Engine assessment and no curve", async () => {
  const text = await coach();
  assert(text.includes("interval on echo bike: 4 sessions; last-five average 1.02"), "the fixture must produce the section, or this check proves nothing");
  for (const g of GONE) assert(!g.test(text), `the chat is still given ${g}`);
});

Deno.test("2. the briefing is given no Engine assessment and no curve", async () => {
  // The briefing reads the same section, through the member's text.
  const src = await read("../workout-review/index.ts");
  assert(src.includes(`memberTextFromRecord(record, { reader: "coach" })`) && src.includes("sectionsText(file, COACH_SECTIONS)"));
  for (const g of GONE) assert(!g.test(src), `the briefing still has ${g}`);
});

Deno.test("3. neither is told what to do with an assessment or a curve", async () => {
  const { ENGINE_SECTION_RULES, ENGINE_DAY_RULES } = await import("./engine-chat-context.ts");
  for (const rules of [ENGINE_SECTION_RULES, ENGINE_DAY_RULES]) {
    for (const g of [/ASSESSMENT/, /\bcurve\b/i, /\bflag/i]) assert(!g.test(rules), `the rules still speak of ${g}`);
  }
  // The chat's and the briefing's own files name neither.
  for (const f of ["../chat/index.ts", "../workout-review/index.ts", "./engine-chat-context.ts", "./engine-section.ts"]) {
    const src = await read(f);
    for (const g of [/engine-assessment/, /Engine assessment/, /refreshAssessment/, /loadCurves/, /engine_curve/]) assert(!g.test(src), `${f} still has ${g}`);
  }
});

Deno.test("4. the sequencer is still given the curve, and no assessment", async () => {
  const src = await read("./run-resequence.ts");
  assert(src.includes("sequencerConditioning(supa, member, curves"), "the sequencer's curve read is unchanged");
  for (const g of [/engine-assessment/, /ENGINE ASSESSMENT/, /ensureEngineAssessment/, /assessmentText/]) assert(!g.test(src), `the sequencer still has ${g}`);
  const cs = await read("./conditioning-state.ts");
  const seq = cs.slice(cs.indexOf("export async function sequencerConditioning("));
  assert(seq.includes("continuumBlock(supa, member, curves, { refresh: true })"), "the sequencer's text still starts from the curve");
});

Deno.test("5. no server code reads or writes a saved Engine assessment", async () => {
  const dir = new URL("..", import.meta.url);
  const found: string[] = [];
  async function walk(u: URL) {
    for await (const e of Deno.readDir(u)) {
      const child = new URL(e.name + (e.isDirectory ? "/" : ""), u);
      if (e.isDirectory) await walk(child);
      else if (e.name.endsWith(".ts") && !e.name.endsWith("_test.ts")) {
        const src = await Deno.readTextFile(child);
        if (/engine_assessments|engine-assessment\.ts|pullEngineAssessments/.test(src)) found.push(child.pathname.split("/functions/")[1]);
      }
    }
  }
  await walk(dir);
  assert(found.length === 0, `still names the saved assessment: ${found.join(", ")}`);
});
