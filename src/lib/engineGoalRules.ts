/**
 * Pure rules for writes of the Engine goal on the Engine program switch.
 * What a goal save writes is decided by the server (profile-save). Kept free of the Supabase
 * client so they can be tested (tests/engineGoalRules.test.ts). 2026-11-23.
 */

/**
 * The Engine program switch (2026-11-23). The screen pre-fills its goal box
 * from the goal as it was when the screen opened, and used to write that text
 * back on every pick — over a goal changed since (on the profile, on the
 * dashboard, or by the coach's card). The goal is now written only when the
 * member edited the box in that screen.
 */
export function goalToSaveOnProgramPick(goalBox: string, editedHere: boolean): string | null {
  return editedHere && goalBox.trim() ? goalBox : null;
}
