import { supabase } from './supabase';

/**
 * "Tell your coach" notes (founder, 2026-11-12). The low-friction lever for
 * what an athlete wants more or less of, without touching the profile.
 * Written per week on the program page or saved from a Coach card; read by
 * the Engine sequencer, AI Programming generation and the Coach.
 *
 * The pages show and collect (2026-12-17). Every read and every change goes
 * through the coach-notes function, which answers with the member's notes as
 * they are to be shown: each with its chip ("next week", "until removed",
 * "used for Week 6"). How long a note lasts, and which week it was used for,
 * are the server's.
 */

export type NoteHorizon = 'next_week' | 'this_month' | 'until_removed';

/** One note as the server says to show it (coach-notes.ts NoteView). */
export interface CoachNote {
  id: string;
  text: string;
  horizon: NoteHorizon;
  program_id: string | null;
  /** The week it was typed under on the program page; null otherwise. */
  week_num: number | null;
  created_at: string;
  /** The chip beside the note. */
  label: string;
  /** Shown after the date under a finished week; "" when not used. */
  used_line: string;
}

async function call(body: Record<string, unknown>): Promise<CoachNote[]> {
  const { data, error } = await supabase.functions.invoke('coach-notes', { body });
  if (error) throw error;
  if (!data || data.error || !Array.isArray(data.notes)) throw new Error(data?.error || 'Could not save');
  return data.notes as CoachNote[];
}

/** Every unexpired note, newest first. */
export const loadCoachNotes = (): Promise<CoachNote[]> => call({ action: 'list' });

/** Saves a note; resolves with the member's notes as they now stand. */
export function addCoachNote(input: {
  text: string;
  horizon?: NoteHorizon;
  programId?: string | null;
  weekNum?: number | null;
  source?: 'program_page' | 'coach';
}): Promise<CoachNote[]> {
  if (!input.text.trim()) return Promise.reject(new Error('Empty note'));
  return call({
    action: 'add', text: input.text, horizon: input.horizon ?? 'next_week',
    program_id: input.programId ?? null, week_num: input.weekNum ?? null, source: input.source ?? 'program_page',
  });
}

export const setCoachNoteHorizon = (id: string, horizon: NoteHorizon): Promise<CoachNote[]> => call({ action: 'set_length', id, horizon });

export const deleteCoachNote = (id: string): Promise<CoachNote[]> => call({ action: 'remove', id });
