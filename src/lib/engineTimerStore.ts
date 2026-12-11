/**
 * The Engine session timer, kept on the device so that leaving the page does
 * not lose it. The timer already runs off the wall clock (when it started, how
 * long it was paused), so those few numbers are all that has to survive.
 *
 * One timer at a time: starting a session on another day replaces it.
 * A leftover is dropped 30 minutes after the session's planned finish, or
 * 30 minutes after it was paused.
 */

const KEY = 'engine_timer_v1';
export const TIMER_KEEP_MS = 30 * 60 * 1000;

export interface SavedEngineTimer {
  userId: string;
  dayNumber: number;
  workoutId: string;
  modality: string;
  unit: string;
  /** Wall-clock ms when the session started (after the 3-2-1). */
  startedAt: number;
  /** Total ms spent paused before the current pause, if any. */
  pausedAccum: number;
  /** Wall-clock ms when the current pause began; null while running. */
  pausedAt: number | null;
  /** Planned length of the whole session, seconds. */
  totalSeconds: number;
  /** The targets the session is scored against, frozen at Start. */
  dayTargets: unknown;
}

/** Still worth keeping at `now`? */
export function timerIsFresh(t: SavedEngineTimer, now: number): boolean {
  if (t.pausedAt != null) return now - t.pausedAt <= TIMER_KEEP_MS;
  const plannedFinish = t.startedAt + t.pausedAccum + t.totalSeconds * 1000;
  return now - plannedFinish <= TIMER_KEEP_MS;
}

function looksRight(t: unknown): t is SavedEngineTimer {
  if (!t || typeof t !== 'object') return false;
  const o = t as Record<string, unknown>;
  return typeof o.userId === 'string' && typeof o.workoutId === 'string'
    && typeof o.modality === 'string' && typeof o.unit === 'string'
    && Number.isFinite(o.dayNumber) && Number.isFinite(o.startedAt)
    && Number.isFinite(o.pausedAccum) && Number.isFinite(o.totalSeconds)
    && (o.pausedAt === null || Number.isFinite(o.pausedAt));
}

/** This member's saved timer, or null. A stale or unreadable one is removed. */
export function readEngineTimer(userId: string, now: number = Date.now()): SavedEngineTimer | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const t: unknown = JSON.parse(raw);
    if (!looksRight(t) || !timerIsFresh(t, now)) {
      localStorage.removeItem(KEY);
      return null;
    }
    return t.userId === userId ? t : null;
  } catch {
    return null;
  }
}

export function saveEngineTimer(t: SavedEngineTimer): void {
  try { localStorage.setItem(KEY, JSON.stringify(t)); } catch { /* storage full or blocked: the timer still runs */ }
}

export function clearEngineTimer(): void {
  try { localStorage.removeItem(KEY); } catch { /* nothing to clear */ }
}
