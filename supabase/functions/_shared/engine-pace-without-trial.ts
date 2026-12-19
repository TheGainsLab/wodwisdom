/**
 * engine-pace-without-trial.ts: "How should I pace this?" asked from an
 * Engine day page by a member with no time trial on the machine and unit
 * they picked.
 *
 * Owner, 2026-12-19. The answer is the app's own fixed text
 * (engine-no-time-trial.ts) and the AI is not asked. Which case the member is
 * in, the time-trial day they are pointed to and the words are all worked out
 * here, on the server, from their own record. The day page used to work all
 * three out in the browser.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { engineDayOnPage, timeTrialDayOfMonth, trialsInForce } from "./engine-chat-context.ts";
import { engineMachineLabel, engineUnitLabel } from "./engine-machine-names.ts";
import { noTimeTrialAnswer, noTrialCase } from "./engine-no-time-trial.ts";
import type { EngineDetailRows } from "./member-record.ts";

/** The one question this answers: the "Pace this" button's. */
export const PACE_THIS_QUESTION = "how should i pace this?";

export interface PaceWithoutTrial { answer: string; trialDay: number | null }

/**
 * The fixed answer, or null when the Coach should be asked: the member has a
 * time trial on this machine and unit, the day is itself a time trial (it is
 * all-out and needs no target), or the day is not in their program.
 * A read that fails throws: the caller asks the Coach, who is told the same
 * facts, rather than send a half-made answer.
 */
export async function paceWithoutTrial(
  supa: SupabaseClient,
  engine: EngineDetailRows,
  programVersion: string,
  position: number,
  modality: string,
  units: string,
): Promise<PaceWithoutTrial | null> {
  const page = await engineDayOnPage(supa, engine, programVersion, position);
  if (!page || page.workout.day_type === "time_trial") return null;
  const which = noTrialCase(trialsInForce(engine), modality, units);
  if (!which) return null;
  const trialDay = await timeTrialDayOfMonth(supa, engine, page.at.month);
  return {
    trialDay,
    answer: noTimeTrialAnswer({
      which,
      machine: engineMachineLabel(modality),
      units: engineUnitLabel(units),
      otherMachine: which.kind === "other_machine" ? engineMachineLabel(which.modality) : undefined,
      otherUnits: which.kind === "other_unit" ? engineUnitLabel(which.units) : undefined,
      trialDay,
      dayType: page.workout.day_type,
    }),
  };
}
