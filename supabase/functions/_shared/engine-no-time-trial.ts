/**
 * engine-no-time-trial.ts: what a member is told when they ask how to pace a
 * day and have no time trial for the machine and unit they picked.
 *
 * Founder, 2026-12-14. Two new members pressed "Pace this" on Day 3 with no
 * time trial on record and the coach paced the day for them as if a target
 * existed. A target is the time-trial pace scaled to the day; with no time
 * trial there is nothing to scale. The answer is now fixed text, written and
 * approved line by line, and the day page shows it without asking the AI.
 * It encourages the time trial and never refuses to help: the member can
 * still train today, by feel.
 *
 * One file for the app and the coach: the day page shows these words, and the
 * coach is given the same effort lines. Pure and import-free, so the app
 * (src/) can import it.
 */

/**
 * How each kind of day should feel, for a member pacing without a target.
 * Every line was approved by the founder (2026-12-14). No numbers: a number
 * here would be a guess. A time trial has no line: it is the thing missing.
 */
export const ENGINE_EFFORT_LINES: Record<string, string> = {
  endurance: "an easy, steady effort you could hold a full conversation at, start to finish.",
  polarized: "easy and conversational throughout. Make each short burst a true max effort, then recover at that same easy, conversational pace.",
  flux: "easy and conversational on the base. Lift to a firm, controlled push on each surge, then return to that same easy, conversational pace.",
  flux_stages: "easy and conversational on the base. The surges increase in intensity each round, with no rest: after each one you go straight back to that same easy, conversational pace. The final surge should feel hard.",
  threshold: "comfortably hard: a pace you could hold for the whole piece but couldn't chat through.",
  interval: "hard but consistent: aim for the same effort on every round. It's better to start a little slow and build than to start too fast and collapse.",
  max_aerobic_power: "very hard and even. You should be breathing heavily by the end of each piece and ready to go again after the rest.",
  ascending: "start moderate and make each round faster than the last. The goal is to keep increasing: if you miss a round, push on and go harder on the next one anyway.",
  rocket_races_a: "hard and even. The aim is the same output on every round.",
  rocket_races_b: "the same effort as Rocket Races A, held with less rest.",
  devour: "a strong, steady pace as the work gets longer each round. Challenge yourself, but put consistency first: it's better to start conservatively and build than to come out too hot and collapse.",
  ascending_devour: "start moderately and increase a bit each round. Be careful: the pace and the length of the work both go up as you go.",
  descending_devour: "a strong, steady effort. The rests shrink each round, so pick the hardest pace you can maintain on little rest.",
  anaerobic: "every effort all-out. Use the full rest so each one is as fast as the first.",
  hybrid_anaerobic: "very hard on every effort. The rests are short, so expect to slow a little and keep pushing.",
  hybrid_aerobic: "hard and controlled. The rests are short, so choose an effort you can repeat without fading.",
  atomic: "the short efforts flat out with full recovery, then the longer intervals hard but repeatable.",
  afterburner: "the opening bursts flat out, the steady piece firm but controlled, then finish hard on the closing intervals.",
  towers: "build gradually through the opening pieces, hold a firm steady effort in the middle, then finish hard on the short intervals.",
  infinity: "start controlled and let the effort build through each part. The final piece is the hardest of the day.",
  synthesis: "the short efforts flat out, the longer pieces firm and steady. Nothing gets a full recovery, so pace the steady pieces honestly.",
};

/** A time trial in force: the machine it was done on and the unit it was scored in. */
export interface TrialOnRecord { modality: string; units: string | null }

/**
 * Which of the three cases a member is in, for the machine and unit picked:
 *   "none"           no time trial on any machine;
 *   "other_unit"     a time trial on this machine, in another unit;
 *   "other_machine"  a time trial, but only on another machine.
 * null when they HAVE a time trial on this machine in this unit.
 * `trials` is every time trial in force, newest first.
 */
export type NoTrialCase =
  | { kind: "none" }
  | { kind: "other_unit"; units: string }
  | { kind: "other_machine"; modality: string };

export function noTrialCase(trials: TrialOnRecord[], modality: string, units: string): NoTrialCase | null {
  if (trials.some((t) => t.modality === modality && t.units === units)) return null;
  if (trials.length === 0) return { kind: "none" };
  const sameMachine = trials.find((t) => t.modality === modality && t.units);
  if (sameMachine) return { kind: "other_unit", units: sameMachine.units! };
  return { kind: "other_machine", modality: trials[0].modality };
}

/**
 * The answer to "How should I pace this?" with no time trial, in the approved
 * words. Names are the app's own: `machine` and `otherMachine` as the picker
 * shows them ("C2 Rowing Erg"), units in lower case ("watts", "calories").
 * `trialDay` is the time-trial day of the month the member is in.
 * `dayType` adds the pace-by-feel line; a kind with no line adds none.
 */
export function noTimeTrialAnswer(opts: {
  which: NoTrialCase;
  machine: string;
  units: string;
  otherMachine?: string;
  otherUnits?: string;
  trialDay: number | null;
  dayType: string | null;
}): string {
  const { which, machine, units } = opts;
  let lead: string;
  if (which.kind === "none") {
    lead =
      "You haven't recorded a time trial yet. A time trial lets us give you a personalized target for every session. " +
      `It's a 10-minute effort${opts.trialDay != null ? ` on Day ${opts.trialDay}` : ""}, and your result sets your pace from then on, so we suggest starting there.`;
  } else if (which.kind === "other_machine") {
    const other = opts.otherMachine ?? "other machine";
    const a = /^[aeiou]/i.test(other) ? "an" : "a";
    lead =
      `You haven't recorded a time trial on the ${machine} yet. Your ${other} time trial is on record, but each machine measures output differently, ` +
      `so ${a} ${other} pace doesn't translate reliably to the ${machine}. A 10-minute time trial on the ${machine} lets us give you a personalized target here.`;
  } else {
    const other = opts.otherUnits ?? which.units;
    lead =
      `You haven't recorded a time trial on the ${machine} in ${units} yet. Your ${machine} time trial is on record in ${other}, ` +
      `and a pace in one unit doesn't convert reliably to the other. A 10-minute time trial in ${units} lets us give you a personalized target here, ` +
      `or you can switch today's session back to ${other}.`;
  }
  const feel = opts.dayType ? ENGINE_EFFORT_LINES[opts.dayType] : undefined;
  return feel ? `${lead}\n\nIf you'd rather train today, pace it by feel: ${feel}` : lead;
}

/** What the "Pace today by feel" button asks the coach. */
export const PACE_BY_FEEL_QUESTION = "I'd rather train today. How should I pace this session by feel?";

/** The effort lines as text for the coach: the same words the day page shows. */
export function effortLinesText(nameOf: (id: string) => string): string {
  return [
    "HOW EACH KIND OF DAY SHOULD FEEL (for a member with no time trial on the machine and unit they are using, who has no personal target; these are the app's own words):",
    ...Object.entries(ENGINE_EFFORT_LINES).map(([id, line]) => `- ${nameOf(id)}: ${line}`),
  ].join("\n");
}
