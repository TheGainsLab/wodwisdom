/**
 * writer-rules — rule text every program writer reads, in ONE place.
 *
 * Founder, 2026-11-30: "we can't have multiple writers doing different
 * things." The week writer wrote the program from one set of rules, and a
 * change to it was written by another AI from another set, so a changed block
 * came out with loads, tags and names the original writer would not have
 * produced. The week writer (engine/pipeline.ts callWeekFill) and the block
 * writer for changes (day-writer.ts) both read these.
 *
 * These are the exact sentences callWeekFill has always sent; moving them
 * here changes no prompt.
 */

export const WRITER_RULE_MOVEMENT_LIST =
  "- MOVEMENT LIST BY BLOCK: the movement list you are given says, for each block type (warm-up, skills, strength, accessory, metcon), the movements we use in that block and how each is spelled. Use it for the block you are writing. It is a guide: you may use a movement that is not on it when it is the right choice.";

/**
 * How a writer gives a load (owner, 2026-12-19, D98: the writers stop doing
 * arithmetic). Said to the week writer, the metcon composer and the change
 * writer in the same words. The weight itself is written by written-loads.ts.
 */
export const WRITER_RULE_LOADS = [
  "LOADS: YOU CHOOSE THE PERCENTAGE, THE APP WRITES THE WEIGHT",
  "  - A BARBELL movement never carries a weight from you. Give target_pct_1rm (the percentage you chose) and load_lift (the lift on the athlete's file whose max it is a percentage of), and set on_barbell true. The app multiplies the percentage by that max, rounds to loadable plates and writes the weight. load_lift may be left out only when the movement's own counts_toward is that lift.",
  "  - Never multiply a percentage by a max, never round a weight, and never write a load in block_notes, a scaling_note or a name. A weight you write on a barbell movement is not kept.",
  "  - A range is one number: \"@70-75%\" is target_pct_1rm 72.5.",
  "  - No max on file for the lift: still give load_lift and target_pct_1rm, and no weight. The app tells the member how to choose one.",
  "  - An EMPTY BARBELL (a technique touch, a warm-up set) has no weight, no load_lift and no percentage: put \"empty barbell\" in scaling_note.",
  "  - A FIXED IMPLEMENT (dumbbell, kettlebell, wall ball, medicine ball, sandbag, vest, sled, machine): set on_barbell false and write a size that exists in the weight field, in the athlete's unit. It is kept exactly as you write it. It is a choice of equipment: no percentage, no load_lift, and never a number worked out from a lift.",
].join("\n");

export const WRITER_RULE_BARBELL_MAX =
  "- A barbell percentage is at or under 100 of that lift's max, unless the block's notes mark it a 1RM attempt.";

export const WRITER_RULE_WORK =
  "- Every movement in strength / accessory / metcon / skills blocks must populate at least one of {sets, reps, weight, time_seconds, distance} > 0.";

export const WRITER_RULE_ON_BARBELL =
  "- EVERY loaded movement carries on_barbell: true when the load goes on a barbell, false for a fixed implement or a machine (dumbbell, kettlebell, wall ball, medicine ball, sandbag, vest, sled, machine). A barbell movement carries load_lift and target_pct_1rm and NO weight: the app works the weight out and writes it. An implement carries its weight, kept EXACTLY, so write a size that exists — a 24 kg or 53 lb kettlebell, a 9 kg or 20 lb wall ball — never a barbell-style number for an implement.";

/** Said after the time-allocation line, by the week writer and the change
 *  writer alike. */
export const WRITER_RULE_SKILL_CAPS_FIRST =
  "- PRECEDENCE: skill volume caps beat time-fill. When a block's minutes exceed what tier-appropriate skill volume supports, fill the remainder with monostructural work, rest structure, or low-skill movements — never more reps of a capped skill.";

/** What a writer prescribes when a lift has no max on file. */
export const EFFORT_NOTE = "No max on file for this lift: choose a weight you could do for 2 more reps.";

/**
 * How EVERY writer reads the member's file (member-record-text.ts): the planner's
 * week writer, the metcon composer, the rewriter and the change writer are
 * all sent these same lines (founder, 2026-12-01: "Why would anyone get
 * something that we're removing?").
 *
 * They replace, for all of them at once, three things:
 *   - the block headed as absolute restrictions that outranked every other
 *     rule (2026-11-23, written so an injury note is never ignored). It was
 *     also handed to the change writer, where it outranked the member's own
 *     request.
 *   - the block of plain facts from the athlete's file (missing maxes, no
 *     benchmarks, session length, missing equipment).
 *   - the "never program" list an AI made from the injury note. The writers
 *     read the member's own words instead.
 * What those were for is still said below: write around what the member said
 * about their body; do not use equipment they do not have; no invented load
 * or pace.
 *
 * No movement, body part or injury is named, here or anywhere an AI is told
 * about a member (founder, 2026-11-26). A test fails if one is added.
 */
export const HOW_TO_READ_THE_FILE = [
  "=== HOW TO READ THE MEMBER'S FILE ===",
  "- It is everything the member has told us and everything they have done. Read all of it. Add no injury, limit or restriction they did not state.",
  "- Their injury note and sign-up answers are in their own words. Write around what they said.",
  "- Equipment marked NO on their checklist is not used.",
  "- WHERE THEIR NUMBERS STAND sets their numbers against advanced reference standards. Being under one is common. Read the lines as facts to weigh.",
  `- A lift with no max on file gets no weight and no percentage: set rpe 8 and the note "${EFFORT_NOTE}"`,
  "- No conditioning benchmark on file: prescribe by effort. Do not invent a pace.",
  "- The session length is the whole session, warm-up to cool-down.",
  "- Their competition history, when it is there, is real results. Read it with their profile as evidence of what they do well and what they do not. Set no weight and no pace from its power figures.",
].join("\n");

/** The member's file and how to read it, as every writer is sent them. */
export function memberFileBlock(memberFile: string): string {
  return `=== THE MEMBER'S FILE ===\n${memberFile.trim()}\n\n${HOW_TO_READ_THE_FILE}`;
}
