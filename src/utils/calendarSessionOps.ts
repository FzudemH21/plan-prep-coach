/**
 * Small pure helpers for the athlete calendar's session actions (useAthleteCalendarEditing).
 * They never change what they're given — the calendar's state is only ever replaced.
 */
import type { SupersetMapping } from '@/types/microcycle-planning';

/**
 * The supersets after a session of a day was removed (deleted or moved away): that session's
 * supersets are gone and the later sessions' supersets move down one place with their sessions
 * (supersets are stored by session index).
 */
export function supersetsAfterSessionRemoved(
  supersets: SupersetMapping,
  dayDate: string,
  removedIndex: number,
): SupersetMapping {
  const day = supersets[dayDate];
  if (!day) return { ...supersets };
  const nextDay: SupersetMapping[string] = {};
  Object.entries(day).forEach(([idxStr, value]) => {
    const idx = Number(idxStr);
    if (Number.isNaN(idx) || idx === removedIndex) return;
    nextDay[idx > removedIndex ? idx - 1 : idx] = value;
  });
  return { ...supersets, [dayDate]: nextDay };
}

/** Where sessions pasted onto a day start: after the last session that has exercises */
export function sessionIndexOffsetFor(
  exercises: { dayDate: string; sessionIndex: number }[],
  dayDate: string,
): number {
  let max = -1;
  for (const ex of exercises) if (ex.dayDate === dayDate && ex.sessionIndex > max) max = ex.sessionIndex;
  return max + 1;
}
