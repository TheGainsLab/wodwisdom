/**
 * What the coach's profile card (src/components/ProfileUpdateCard.tsx) shows
 * for an equipment change — pure, tested in tests/profileCardLines.test.ts.
 * Added 2026-11-23 with the card's session-length and equipment fields.
 */

/** Shown as the "old" session length when none is saved: the program is built
 *  to 60 minutes in that case, and the profile's slider shows 60. */
export const DEFAULT_SESSION_LENGTH_SHOWN = 60;

export interface EquipmentChangeLine {
  key: string;
  was: 'Have' | "Don't have";
  now: 'Have' | "Don't have";
}

/**
 * One line per equipment item the card names, in the order: marked as have,
 * then marked as don't have. `was` is read the way the profile page reads the
 * stored record: only an explicit false is "don't have".
 */
export function equipmentChangeLines(
  current: Record<string, unknown> | null | undefined,
  have: string[] | undefined,
  dontHave: string[] | undefined,
): EquipmentChangeLine[] {
  const was = (key: string) => (current?.[key] === false ? "Don't have" : 'Have') as EquipmentChangeLine['was'];
  return [
    ...(have ?? []).map(key => ({ key, was: was(key), now: 'Have' as const })),
    ...(dontHave ?? []).map(key => ({ key, was: was(key), now: "Don't have" as const })),
  ];
}

/** One "old → new" line for a number on the card (2026-12-01): a lift max, a
 *  skill rating, a conditioning benchmark or bodyweight. */
export interface NumberChangeLine { key: string; label: string; was: string; now: string }

const SHORT: Record<string, string> = { hspu: 'HSPU', ghd: 'GHD', '1k': '1k', '2k': '2k', '5k': '5k', cals: 'cals' };
/** Pure: a profile key as words ("back_squat" → "Back squat"). */
export function profileFieldLabel(key: string): string {
  const words = key.split('_').map(w => SHORT[w] ?? w);
  const text = words.join(' ').replace('1min', '1-min').replace('10min', '10-min');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The lines for the numbers a card changes, in the order: lifts, skills,
 * benchmarks, bodyweight. `was` is what is stored now, or "not set".
 */
export function numberChangeLines(
  current: {
    lifts?: Record<string, unknown> | null; skills?: Record<string, unknown> | null;
    conditioning?: Record<string, unknown> | null; bodyweight?: number | null; units?: string | null;
  },
  proposal: {
    lifts?: Record<string, number>; skills?: Record<string, string>;
    conditioning?: Record<string, string | number>; bodyweight?: number;
  },
): NumberChangeLine[] {
  const unit = current.units === 'kg' ? 'kg' : 'lbs';
  const stored = (v: unknown, suffix = '') => (v == null || v === '' || v === 0 ? 'not set' : `${v}${suffix}`);
  const lines: NumberChangeLine[] = [];
  for (const [k, v] of Object.entries(proposal.lifts ?? {})) {
    lines.push({ key: `lift-${k}`, label: `${profileFieldLabel(k)} max`, was: stored(current.lifts?.[k], ` ${unit}`), now: `${v} ${unit}` });
  }
  for (const [k, v] of Object.entries(proposal.skills ?? {})) {
    lines.push({ key: `skill-${k}`, label: profileFieldLabel(k), was: stored(current.skills?.[k]), now: String(v) });
  }
  for (const [k, v] of Object.entries(proposal.conditioning ?? {})) {
    lines.push({ key: `cond-${k}`, label: profileFieldLabel(k), was: stored(current.conditioning?.[k]), now: String(v) });
  }
  if (proposal.bodyweight != null) {
    lines.push({ key: 'bodyweight', label: 'Bodyweight', was: stored(current.bodyweight, ` ${unit}`), now: `${proposal.bodyweight} ${unit}` });
  }
  return lines;
}
