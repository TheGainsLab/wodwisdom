/**
 * Where a program day stands: which blocks are logged, which are left, and
 * one line per logged block for the "Day complete" card. Pure.
 */
import { blockFullyLogged, isLoggableBlock, type SavedBlockSnapshot } from '../components/blockLog';
import type { ProgramBlockV2 } from '../pages/ProgramDetailPage';
import { loggedOneLine } from './loggedBlockSummary';

const LABEL: Record<string, string> = {
  skills: 'Skills', strength: 'Strength', accessory: 'Accessory', metcon: 'Metcon', cardio: 'Cardio',
};
const ordinal = (n: number) => {
  const t = n % 100;
  return `${n}${t >= 11 && t <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
};

export interface DayProgress {
  /** Blocks that can be logged on this day. */
  total: number;
  logged: Array<{ label: string; line: string }>;
  /** Labels of the blocks still to log, in page order. */
  left: string[];
  complete: boolean;
}

export function dayProgress(
  blocks: readonly ProgramBlockV2[],
  isSaved: (sortOrder: number) => boolean,
  snapshot: (sortOrder: number) => SavedBlockSnapshot | null,
  units: 'lbs' | 'kg',
): DayProgress {
  const loggable = [...blocks].filter((b) => isLoggableBlock(b.block_type)).sort((a, b) => a.sort_order - b.sort_order);
  const logged: DayProgress['logged'] = [];
  const left: string[] = [];
  for (const b of loggable) {
    const label = LABEL[b.block_type] ?? b.block_type;
    const snap = snapshot(b.sort_order);
    if (isSaved(b.sort_order) && snap && blockFullyLogged(b, snap)) {
      const line = loggedOneLine(snap, units);
      const pct = snap.percentile != null ? `${ordinal(snap.percentile)} percentile` : '';
      logged.push({ label, line: [line, pct].filter(Boolean).join(' · ') });
    } else {
      left.push(label);
    }
  }
  return { total: loggable.length, logged, left, complete: loggable.length > 0 && left.length === 0 };
}
