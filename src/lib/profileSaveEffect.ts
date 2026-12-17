/**
 * What a profile save changes for a member whose program is already running
 * (2026-11-24). The server works it out and sends it with the save
 * (supabase/functions/_shared/profile-save.ts, 2026-12-17); this page shows
 * it. It used to be worked out here from two reads of the database.
 */

/** The notes, grouped by the Step 3 card each one sits under. */
export interface SaveEffectNotes { schedule: string[]; equipment: string[]; coach: string[] }

export const NO_SAVE_EFFECT: SaveEffectNotes = { schedule: [], equipment: [], coach: [] };
