/**
 * writer-rules — rule text every program writer reads, in ONE place.
 *
 * Founder, 2026-11-30: "we can't have multiple writers doing different
 * things." The week writer wrote the program from one set of rules, and a
 * change to it was written by another AI from another set, so a changed block
 * came out with loads, tags and names the original writer would not have
 * produced. The week writer (engine/pipeline.ts callWeekFill) and the block
 * writer (block-writer.ts) both read these.
 *
 * These are the exact sentences callWeekFill has always sent; moving them
 * here changes no prompt.
 */

export const WRITER_RULE_MOVEMENT_LIST =
  "- MOVEMENT LIST BY BLOCK: the payload's vocabulary_by_block gives, for each block type (warm-up, skills, strength, accessory, metcon), the movements we use in that block and how each is spelled. Use it for the block you are writing. It is a guide: you may use a movement that is not on it when it is the right choice.";

export const WRITER_RULE_BARBELL_MAX =
  "- Prescribed barbell weight ≤ athlete's 1RM for that lift, unless the block's notes mark it a 1RM attempt.";

export const WRITER_RULE_WORK =
  "- Every movement in strength / accessory / metcon / skills blocks must populate at least one of {sets, reps, weight, time_seconds, distance} > 0.";

export const WRITER_RULE_ON_BARBELL =
  "- EVERY movement that has a weight also carries on_barbell: true when the weight is loaded on a barbell, false for a fixed implement or a machine (dumbbell, kettlebell, wall ball, medicine ball, sandbag, vest, sled, machine). Barbell weights are rounded to loadable plates after you. Implement weights are kept EXACTLY, so write a size that exists — a 24 kg or 53 lb kettlebell, a 9 kg or 20 lb wall ball — never a barbell-style number for an implement.";
