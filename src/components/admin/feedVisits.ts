import type { TimelineEvent } from './timelineEvents';

// The Activity tab's rows, and how they are grouped into visits.

export interface FeedEvent extends TimelineEvent {
  user_id: string | null;
  user_name: string | null;
  user_email: string | null;
  /** The member's stage and sub-group now. Absent before the 2026-12-23 migration. */
  stage?: string | null;
  stage_group?: string | null;
}

export interface Visit { key: string; user_id: string | null; who: string; email: string | null; stage: string | null; stage_group: string | null; events: FeedEvent[] }

export const VISIT_GAP_MIN = 30;

/** Newest-first events into visits, newest visit first. An event joins the
 *  member's latest visit when it is within the gap of that visit's oldest
 *  event so far; an event with no member stands alone. */
export function groupIntoVisits(events: FeedEvent[]): Visit[] {
  const visits: Visit[] = [];
  const open = new Map<string, Visit>();
  const gapMs = VISIT_GAP_MIN * 60000;
  for (const ev of events) {
    const cur = ev.user_id ? open.get(ev.user_id) : undefined;
    const oldest = cur ? new Date(cur.events[cur.events.length - 1].event_at).getTime() : 0;
    if (cur && oldest - new Date(ev.event_at).getTime() <= gapMs) { cur.events.push(ev); continue; }
    const v: Visit = {
      key: `${ev.user_id ?? 'none'}-${ev.event_at}-${visits.length}`,
      user_id: ev.user_id, who: ev.user_name || ev.user_email || 'No account',
      email: ev.user_email, stage: ev.stage ?? null, stage_group: ev.stage_group ?? null, events: [ev],
    };
    visits.push(v);
    if (ev.user_id) open.set(ev.user_id, v);
  }
  return visits;
}
