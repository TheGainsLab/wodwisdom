/**
 * program-day-lookup — the coach's lookup of written program days it was not
 * given in full (owner, 2026-12-17, decision D46 C).
 *
 * The coach's file holds one month of the program in full, the month the
 * member is in, and every other month as a line a week. Asked about a day
 * outside that month it could only say so. With this tool it reads the day:
 * the workout as written, whether it is trained and when, and what the
 * member logged on it. It reads; it saves nothing.
 *
 * One source: a day is found among the days of the member record, named as
 * every reader is given it (weekLabel); its workout is written by
 * v3DaysFromRows, the words of the file; what was logged is written by
 * evidenceFromRecord and evidenceDayParts, the words of the file's own
 * "what they did" section; "trained" is the one rule (trainedDayLogs).
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { trainedDayLogs } from "./day-trained-rule.ts";
import { type MemberRecord, pullDayBlocks, pullLogDetail } from "./member-record.ts";
import { evidenceDayParts, evidenceFromRecord } from "./program-evidence.ts";
import { runningWeek, weekLabel } from "./program-position-answer.ts";
import { BLOCK_COLUMNS, type BlockRow, MOVEMENT_COLUMNS, type MovementRow, v3DaysFromRows } from "./v3-workout-prose.ts";

export const READ_PROGRAM_DAYS_TOOL = "read_program_days";
/** The most days one lookup reads: a full week. */
export const LOOKUP_MAX_DAYS = 7;
/** The most lookups in one message. */
export const LOOKUPS_PER_MESSAGE = 2;

export function buildReadProgramDaysTool() {
  return {
    name: READ_PROGRAM_DAYS_TOOL,
    description:
      "Read written days of the athlete's program that are not given in full in their file: the workout as written, whether it is trained and when, and what they logged on it. " +
      "Use it when they ask about a day or a week of a month other than the one given in full (THE WHOLE PROGRAM lists every week). " +
      "Do not use it for a day already in their file. It reads only; nothing is changed. The athlete sees nothing from this call. " +
      `At most ${LOOKUP_MAX_DAYS} days in one call.`,
    input_schema: {
      type: "object",
      properties: {
        days: {
          type: "array",
          description: "The days to read. week is the week's number as THE WHOLE PROGRAM gives it (for 'Week 6 (Month 2, Week 2)', week is 6). Leave day out to read every written day of that week.",
          items: {
            type: "object",
            properties: { week: { type: "integer" }, day: { type: "integer" } },
            required: ["week"],
          },
        },
      },
      required: ["days"],
    },
  };
}

type Day = MemberRecord["sections"]["program"]["data"]["days"][number];

/** Pure: the written days a lookup names, in program order, and what it
 *  named that cannot be read, each said by name. */
export function lookedUpDays(all: Day[], raw: unknown): { days: Day[]; unread: string[]; cut: number } {
  const monthOf = (d: Day) => d.month_number ?? 1;
  const found: Day[] = [];
  const unread: string[] = [];
  const say = (line: string) => { if (!unread.includes(line)) unread.push(line); };
  for (const item of Array.isArray(raw) ? raw : []) {
    const week = Number((item as { week?: unknown } | null)?.week);
    const dayRaw = (item as { day?: unknown } | null)?.day;
    const day = dayRaw == null ? null : Number(dayRaw);
    if (!Number.isInteger(week) || (day != null && !Number.isInteger(day))) continue;
    const ofWeek = all.filter((d) => runningWeek(d) === week);
    if (ofWeek.length === 0) { say(`Week ${week}: there is no such week in their program.`); continue; }
    const name = weekLabel(monthOf(ofWeek[0]), ofWeek[0].week_num);
    const wanted = day == null ? ofWeek : ofWeek.filter((d) => d.day_num === day);
    if (wanted.length === 0) { say(`${name} Day ${day}: there is no such day in their program.`); continue; }
    const written = wanted.filter((d) => d.status !== "outline");
    if (written.length === 0) { say(`${name}${day == null ? "" : ` Day ${day}`}: not written yet, so there is no workout to read.`); continue; }
    for (const d of written) if (!found.some((f) => f.id === d.id)) found.push(d);
  }
  found.sort((a, b) => monthOf(a) - monthOf(b) || a.week_num - b.week_num || a.day_num - b.day_num);
  return { days: found.slice(0, LOOKUP_MAX_DAYS), unread, cut: Math.max(0, found.length - LOOKUP_MAX_DAYS) };
}

/** Pure: the answer to a lookup, from the days and what was read for them. */
export function lookupText(
  record: MemberRecord,
  picked: { days: Day[]; unread: string[]; cut: number },
  blocks: BlockRow[],
  movements: MovementRow[],
  detail: { blocks: unknown[]; entries: unknown[] },
): string {
  const monthOf = (d: Day) => d.month_number ?? 1;
  const trained = trainedDayLogs(record.sections.trained.data.logs, record.sections.trained.data.savedBlocks);
  const written = v3DaysFromRows(blocks, movements);
  const out: string[] = [];
  for (const d of picked.days) {
    const log = trained.get(d.id);
    const when = log ? `trained${log.workout_date ? ` ${String(log.workout_date).slice(0, 10)}` : ""}` : "not trained";
    const lines = [`=== ${weekLabel(monthOf(d), d.week_num)}, Day ${d.day_num} (${when}) ===`];
    lines.push(written.get(d.id) ?? (d.workout_text?.trim() || "(no workout is stored for this day)"));
    if (log) {
      // What they logged, by the file's own builder, for this one day.
      const one = { ...record, sections: { ...record.sections,
        program: { ...record.sections.program, data: { ...record.sections.program.data, days: [d] } },
        trained: { ...record.sections.trained, data: { ...record.sections.trained.data, blocks: detail.blocks, entries: detail.entries } },
      } } as MemberRecord;
      const ev = evidenceFromRecord(one, d.week_num + 1, monthOf(d))[0];
      const parts = ev && ev.status === "logged" ? evidenceDayParts(ev) : "";
      lines.push(`WHAT THEY LOGGED ON THIS DAY: ${parts || "(the day counts as trained; no set or result is stored in detail)"}`);
    }
    out.push(lines.join("\n"));
  }
  if (picked.cut > 0) out.push(`${picked.cut} more day${picked.cut === 1 ? " was" : "s were"} named and not read: at most ${LOOKUP_MAX_DAYS} days in one call.`);
  if (picked.unread.length) out.push(picked.unread.join("\n"));
  if (out.length === 0) return "No day was named. Name the days in days, each with its week as THE WHOLE PROGRAM gives it.";
  return out.join("\n\n") + "\n\nAnswer from what is above. Say nothing about having looked it up.";
}

/** The lookup: the named days are read and written out. Throws when a read fails. */
export async function readProgramDays(supa: SupabaseClient, record: MemberRecord, input: unknown): Promise<string> {
  const picked = lookedUpDays(record.sections.program.data.days, (input as { days?: unknown } | null)?.days);
  if (picked.days.length === 0) return lookupText(record, picked, [], [], { blocks: [], entries: [] });
  const ids = picked.days.map((d) => d.id);
  const trained = trainedDayLogs(record.sections.trained.data.logs, record.sections.trained.data.savedBlocks);
  const logIds = ids.map((id) => trained.get(id)?.id).filter((x): x is string => typeof x === "string");
  const [rows, detail] = await Promise.all([
    pullDayBlocks(supa, ids, BLOCK_COLUMNS, MOVEMENT_COLUMNS),
    logIds.length ? pullLogDetail(supa, logIds) : Promise.resolve({ blocks: [], entries: [] }),
  ]);
  return lookupText(record, picked, rows.blocks as unknown as BlockRow[], rows.movements as unknown as MovementRow[], detail);
}
