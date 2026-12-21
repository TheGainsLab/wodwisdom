/**
 * program-evidence — what the athlete ACTUALLY DID in the prior weeks of
 * this program, for the week fill. Founder, 2026-11-13: the skeleton is a
 * hypothesis; each later week is written from the athlete's reaction. The
 * fill progresses from what was lifted, not what was planned; skipped days
 * and blocks are not progressed from; skip reasons are data.
 *
 * Pure, from the member record. Under monthly generation
 * nothing is logged yet when the weeks are written, so the block is ""
 * and the prompt is byte-identical to before; the weekly cron (PR 4) is
 * where this pays off.
 */

import { weekLabel } from "./program-position-answer.ts";
import { trainedDayLogs } from "./day-trained.ts";
import { movementWork, setsOfBlock, setWasDone } from "./logged-block-summary.ts";
import type { MemberRecord } from "./member-record.ts";

export interface EvidenceMovement {
  movement: string;
  /** The sets that were done, in the one summary's words
   *  (logged-block-summary.ts): "5×5 at 225 lbs · RPE 7", or each set in
   *  turn where they differ. "" when nothing was entered for them. */
  work: string;
  /** The weight written for the movement, with its unit, when a set was
   *  logged at a different weight. null when none was written or every set
   *  was done at it. */
  prescribed: string | null;
  skipped: boolean;
  skip_reason: string | null;
}

export interface EvidenceBlock {
  label: string;
  type: string | null;
  rpe: number | null;
  score: string | null;
  time_domain: string | null;
  notes: string | null;
  skipped: boolean;
  skip_reason: string | null;
  movements: EvidenceMovement[];
}

export interface EvidenceDay {
  /** The month the week is in. Not given: the first. */
  month?: number;
  week: number;
  day: number;
  status: "logged" | "not_done";
  date: string | null;
  /** The log this day's lines were read from (a trained day). */
  log_id?: string;
  blocks: EvidenceBlock[];
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Pure: what was logged on one day, block by block, as one line. */
export function evidenceDayParts(d: EvidenceDay): string {
  const parts: string[] = [];
  for (const b of d.blocks) {
    if (b.skipped) { parts.push(`${b.label} SKIPPED${b.skip_reason ? ` (${b.skip_reason})` : ""}`); continue; }
    const mv = b.movements.filter((m) => !m.skipped).map((m) =>
      [m.movement, m.work, m.prescribed ? `(prescribed ${m.prescribed})` : ""].filter(Boolean).join(" "));
    const skippedMv = b.movements.filter((m) => m.skipped).map((m) => `${m.movement} skipped${m.skip_reason ? ` (${m.skip_reason})` : ""}`);
    const head = [b.label + ":", ...mv, ...skippedMv].join(" ");
    const tail: string[] = [];
    if (b.score) tail.push(`result ${b.score}${b.time_domain ? ` (${b.time_domain})` : ""}`);
    if (b.rpe != null && mv.every((x) => !x.includes("RPE"))) tail.push(`RPE ${b.rpe}`);
    if (b.notes) tail.push(`"${b.notes}"`);
    parts.push(tail.length ? `${head} — ${tail.join(", ")}` : head);
  }
  return parts.join(" | ");
}

/** One line per logged day, one line per not-done day, then the layoff. */
export function summarizeEvidence(days: EvidenceDay[], now: Date = new Date()): string {
  if (days.length === 0) return "";
  const ordered = [...days].sort((a, b) => (a.month ?? 1) - (b.month ?? 1) || a.week - b.week || a.day - b.day);
  const lines: string[] = [];
  let lastDate: string | null = null;
  for (const d of ordered) {
    // A day is named as every reader is given it (weekLabel): the same
    // label in two months made the coach answer for the wrong day (2026-12-17).
    const name = `${weekLabel(d.month ?? 1, d.week)} Day ${d.day}`;
    if (d.status === "not_done") { lines.push(`  ${name}: NOT DONE`); continue; }
    if (d.date && (!lastDate || d.date > lastDate)) lastDate = d.date;
    lines.push(`  ${name} (${d.date ?? "date not on file"}): ${evidenceDayParts(d)}`);
  }
  const notDone = ordered.filter((d) => d.status === "not_done").length;
  const layoff = lastDate ? Math.floor((now.getTime() - new Date(lastDate).getTime()) / 864e5) : null;
  const footer = [
    notDone > 0 ? `${notDone} day${notDone === 1 ? "" : "s"} not done.` : "",
    layoff != null && layoff >= 7 ? `Last logged ${layoff} days ago.` : "",
  ].filter(Boolean).join(" ");
  return `${EVIDENCE_HEADING}:\n` + lines.join("\n") + (footer ? `\n  ${footer}` : "") + "\n";
}

/** The heading of the evidence, and the title of its section in the member's file. */
/** The same heading in the member's file, where the lines are one month's:
 *  the month THEIR PROGRAM gives ("that month"), not the whole program. The
 *  months before it are not in the file; the Coach reads a day of one with
 *  its lookup, and the builders are given the month before in its own sections. */
export const EVIDENCE_HEADING_MONTH = "WHAT THE ATHLETE ACTUALLY DID on the written days of that month (what was lifted and logged; skip reasons are in the athlete's own words)";
export const EVIDENCE_HEADING = "WHAT THE ATHLETE ACTUALLY DID in this program so far (what was lifted and logged; skip reasons are in the athlete's own words)";

/**
 * Pure: the athlete's logs for weeks < `uptoWeek` of ONE MONTH of their
 * program, as evidence, from the member record. A program holds every month
 * under one id and each month restarts at week 1, so the month is named:
 * without it earlier months' weeks came back labelled the same (2026-11-23).
 *
 * "Trained" is the shared rule (day-trained.ts): a log, in progress or
 * completed, in which a set was logged or a metcon result was given.
 */
export function evidenceFromRecord(record: MemberRecord, uptoWeek: number, monthNumber: number): EvidenceDay[] {
  const r = record.sections;
  const days = r.program.data.days.filter((d) => (d.month_number ?? 1) === monthNumber && d.week_num < uptoWeek);
  if (days.length === 0) return [];
  const logByDay = trainedDayLogs(r.trained.data.logs, r.trained.data.savedBlocks);
  const bySort = (a: { sort_order?: number | null }, b: { sort_order?: number | null }) => (a.sort_order ?? 0) - (b.sort_order ?? 0);
  const blocks = [...(r.trained.data.blocks as unknown as Array<B & { sort_order?: number | null }>)].sort(bySort);
  const entries = [...(r.trained.data.entries as unknown as Array<E & { sort_order?: number | null }>)].sort(bySort);

  type B = { id: string; log_id: string; block_type: string | null; block_label: string | null; score: string | null; time_domain: string | null; rpe: number | null; notes: string | null };
  type E = { log_id: string; block_id: string | null; block_label: string | null; movement: string; sets: number | null; reps: number | null; reps_completed: number | null; weight: number | null; weight_unit: string | null; prescribed_weight: number | null; prescribed_reps: number | null; rpe: number | null; completed: boolean | null; skip_reason: string | null; set_number?: number | null; hold_seconds?: number | null; distance?: number | null; distance_unit?: string | null; calories?: number | null };

  const out: EvidenceDay[] = [];
  for (const d of days) {
    const log = logByDay.get(d.id);
    if (!log) { out.push({ month: monthNumber, week: d.week_num, day: d.day_num, status: "not_done", date: null, blocks: [] }); continue; }
    const bs = ((blocks ?? []) as B[]).filter((b) => b.log_id === log.id);
    const es = ((entries ?? []) as E[]).filter((e) => e.log_id === log.id);
    const evBlocks: EvidenceBlock[] = bs.map((b) => {
      const mine = setsOfBlock(es, b);
      // Collapse per-set rows into one line per movement.
      const byMv = new Map<string, E[]>();
      for (const e of mine) byMv.set(e.movement, [...(byMv.get(e.movement) ?? []), e]);
      const movements: EvidenceMovement[] = [...byMv.entries()].map(([movement, rows]) => {
        const done = rows.filter(setWasDone);
        // The written weight is said when a set was logged at another weight.
        // Sets written at different weights are each said, in order.
        const off = done.filter((r) => r.prescribed_weight != null && r.weight != null && Math.abs(r.prescribed_weight - r.weight) >= 0.5);
        const written = [...new Set(off.map((r) => `${r1(r.prescribed_weight as number)}${r.weight_unit ? ` ${r.weight_unit}` : ""}`))];
        return {
          movement,
          work: movementWork(rows, ""),
          prescribed: written.length ? written.join(", ") : null,
          skipped: done.length === 0,
          skip_reason: done.length === 0 ? (rows.find((r) => r.skip_reason)?.skip_reason ?? null) : null,
        };
      });
      const allSkipped = movements.length > 0 && movements.every((m) => m.skipped);
      return {
        label: b.block_label ?? b.block_type ?? "Block",
        type: b.block_type,
        rpe: b.rpe,
        score: b.score,
        time_domain: b.time_domain,
        notes: b.notes,
        skipped: allSkipped,
        skip_reason: allSkipped ? (movements.find((m) => m.skip_reason)?.skip_reason ?? null) : null,
        movements,
      };
    });
    out.push({ month: monthNumber, week: d.week_num, day: d.day_num, status: "logged", date: log.workout_date, log_id: log.id, blocks: evBlocks });
  }
  return out;
}

/**
 * What the athlete did on every WRITTEN day of one month of their program,
 * for the member's file: the lines under EVIDENCE_HEADING, and the logs those
 * lines were read from (so the file's dated log does not list those logs a
 * second time, and lists every other log, D94).
 * "" when nothing on those days is logged.
 */
export function writtenDaysEvidence(record: MemberRecord, monthNumber: number, now: Date = new Date()): { text: string; logIds: string[] } {
  const written = record.sections.program.data.days.filter((d) => (d.month_number ?? 1) === monthNumber && d.status !== "outline");
  if (written.length === 0) return { text: "", logIds: [] };
  // Only the days they trained: which days are not trained is the file's own
  // section (WHICH DAYS THEY HAVE TRAINED), said there once.
  const days = evidenceFromRecord(record, Math.max(...written.map((d) => d.week_num)) + 1, monthNumber).filter((d) => d.status === "logged");
  if (days.length === 0) return { text: "", logIds: [] };
  // The lines under the heading, without the heading's indent.
  const text = summarizeEvidence(days, now).split("\n").slice(1).map((l) => l.replace(/^  /, "")).join("\n").trimEnd();
  return { text, logIds: days.map((d) => d.log_id).filter((id): id is string => !!id) };
}
