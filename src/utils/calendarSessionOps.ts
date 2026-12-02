/**
 * Small helpers for the athlete calendar's session actions (useAthleteCalendarEditing).
 * The state helpers never change what they're given — the calendar's state is only ever replaced.
 */
import type { SupersetMapping } from '@/types/microcycle-planning';
import { dayIntensityFromSessions } from '@/utils/dayIntensity';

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

/**
 * Where sessions pasted onto a day go: after all of the day's sessions — also after empty ones the
 * coach made something of (a name, notes or sections), so pasting never fills those. An untouched
 * empty session at the end of the day ("Session 2", nothing in it — e.g. a plan day's placeholder)
 * is taken instead: left in front of the pasted one, the athlete app would show it as an empty session.
 */
export function pasteStartIndex(day: {
  dayDate: string;
  /** The day's session count (daySplitStates, else the training day's) */
  sessionCount: number;
  exercises: { dayDate: string; sessionIndex: number }[];
  sections: { dayDate: string; sessionIndex: number }[];
  sessionNames?: string[];
  sessionNotes?: string[];
}): number {
  const filled = sessionIndexOffsetFor(day.exercises, day.dayDate);
  let start = Math.max(day.sessionCount, filled);
  while (start > filled) {
    const i = start - 1;
    const name = day.sessionNames?.[i];
    const untouched = !day.sections.some(s => s.dayDate === day.dayDate && s.sessionIndex === i)
      && (!name || name === `Session ${i + 1}`)
      && !day.sessionNotes?.[i];
    if (!untouched) break;
    start = i;
  }
  return start;
}

// ── A session's own settings in the browser ──
// The session view keeps a session's settings (shown columns, notes, sections, supersets, intensity)
// under keys by date and session number — "<prefix>@<plan>@<mesocycle>_<date>_<n>" in the athlete
// calendar. When sessions move, their settings have to move with them. Only this plan's keys
// (its scope) are touched — never the wizard's or another plan's settings for the same dates.

const SESSION_SETTING_PREFIXES = ['workoutSessions_', 'sessionIntensity_', 'workoutSections_', 'workoutSupersets_'];
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function settingKeysOf(scope: string, dayDate: string, sessionIndex: number): { key: string; prefix: string; mesocycleId: string }[] {
  const re = new RegExp(`^(${SESSION_SETTING_PREFIXES.map(escapeRe).join('|')})@${escapeRe(scope)}@(.*)_${escapeRe(dayDate)}_${sessionIndex}$`);
  const found: { key: string; prefix: string; mesocycleId: string }[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      const m = key ? re.exec(key) : null;
      if (key && m) found.push({ key, prefix: m[1], mesocycleId: m[2] });
    }
  } catch { /* storage blocked */ }
  return found;
}

function moveSettings(scope: string, from: { dayDate: string; sessionIndex: number }, to: { dayDate: string; sessionIndex: number; mesocycleId?: string }, keepSource: boolean) {
  try {
    for (const { key, prefix, mesocycleId } of settingKeysOf(scope, from.dayDate, from.sessionIndex)) {
      const value = localStorage.getItem(key);
      const target = `${prefix}@${scope}@${to.mesocycleId || mesocycleId}_${to.dayDate}_${to.sessionIndex}`;
      if (value !== null) localStorage.setItem(target, value);
      if (!keepSource && target !== key) localStorage.removeItem(key);
    }
  } catch { /* storage full / blocked — settings only */ }
}

function removeSettings(scope: string, dayDate: string, sessionIndex: number) {
  try {
    for (const { key } of settingKeysOf(scope, dayDate, sessionIndex)) localStorage.removeItem(key);
  } catch { /* blocked */ }
}

/** A session was deleted (or moved away): its settings go, the later sessions' settings move down with them */
export function sessionSettingsAfterRemoval(scope: string, dayDate: string, removedIndex: number, sessionCountBefore: number) {
  removeSettings(scope, dayDate, removedIndex);
  for (let i = removedIndex + 1; i < Math.max(sessionCountBefore, removedIndex + 1) + 1; i++) {
    moveSettings(scope, { dayDate, sessionIndex: i }, { dayDate, sessionIndex: i - 1 }, false);
  }
}

/** A session was copied or moved to another place: its settings go there too */
export function copySessionSettings(scope: string, from: { dayDate: string; sessionIndex: number }, to: { dayDate: string; sessionIndex: number; mesocycleId?: string }) {
  moveSettings(scope, from, to, true);
}

/** Days cleared: their sessions' settings go (a new session there must not get them) */
export function clearSessionSettings(scope: string, dayDates: string[], sessionCount = 12) {
  dayDates.forEach(d => { for (let i = 0; i < sessionCount; i++) removeSettings(scope, d, i); });
}

// ── Session logs follow their sessions ──
// A log (started / finished workout) is linked to its session by "<plan>-<date>-<n>" (its session_id).

export interface SessionMove {
  sourceDate: string; sourceIndex: number; destDate: string; destIndex: number;
  /** The moved session's name — the app copy is only moved while it still has that session there */
  sessionName?: string;
}

/**
 * Where a session log's link goes when a session is moved to another day (the move puts it at
 * destIndex there): the moved session's logs go with it (to its new date), the source day's later
 * sessions' logs move up one place, and a log still sitting at or after destIndex on the new day —
 * left by a session removed earlier — is unlinked (the moved session takes that place).
 * null: the link stays as it is.
 */
export function sessionLogLinkAfterMove(sessionId: string, mv: SessionMove): { sessionId: string; date?: string } | 'unlink' | null {
  if (!sessionId || sessionId.includes('~removed-') || mv.sourceDate === mv.destDate) return null;
  const m = /^(.+)-(\d{4}-\d{2}-\d{2})-(\d+)$/.exec(sessionId);
  if (!m) return null;
  const [, plan, date, idxStr] = m;
  const idx = Number(idxStr);
  if (date === mv.sourceDate && idx === mv.sourceIndex) return { sessionId: `${plan}-${mv.destDate}-${mv.destIndex}`, date: mv.destDate };
  if (date === mv.sourceDate && idx > mv.sourceIndex) return { sessionId: `${plan}-${date}-${idx - 1}` };
  if (date === mv.destDate && idx >= mv.destIndex) return 'unlink';
  return null;
}

/**
 * The athlete app's copy of the days after sessions were moved in the desktop calendar: each moved
 * session goes to its new place with what the app holds of it (its intensity, notes, exercises added
 * in the phone app). The plan sync keeps those values by date and place — without this they stayed
 * on the old day and the session that took that place got them. Both days' intensities follow the
 * sessions (same rule as moves in the phone apps). A move the copy doesn't match (its session isn't
 * there, e.g. already moved) is left out.
 */
export function appCopyAfterMoves<S extends { name?: string; intensity?: string | null }>(
  rows: Array<{ date: string; intensity?: string | null; sessions: S[] }>,
  moves: SessionMove[],
): Array<{ date: string; intensity?: string | null; sessions: S[] }> {
  const byDate = new Map(rows.map(r => [r.date, { ...r, sessions: [...(r.sessions ?? [])] }]));
  for (const mv of moves) {
    if (mv.sourceDate === mv.destDate) continue;
    const src = byDate.get(mv.sourceDate);
    const session = src?.sessions[mv.sourceIndex];
    if (!src || !session) continue;
    if (mv.sessionName && session.name && session.name !== mv.sessionName) continue;
    const srcDay = src.intensity ?? null;
    let dst = byDate.get(mv.destDate);
    if (!dst) { dst = { date: mv.destDate, intensity: null, sessions: [] }; byDate.set(mv.destDate, dst); }
    const dstDay = dst.intensity ?? null;
    const dstHadSessions = dst.sessions.length > 0;
    src.sessions.splice(mv.sourceIndex, 1);
    dst.sessions.splice(Math.min(mv.destIndex, dst.sessions.length), 0, { ...session, intensity: session.intensity ?? srcDay ?? undefined });
    src.intensity = dayIntensityFromSessions(src.sessions.map(s => ({ intensity: s.intensity, dayFallback: srcDay })), srcDay);
    dst.intensity = dayIntensityFromSessions([
      ...dst.sessions.map(s => ({ intensity: s.intensity, dayFallback: dstDay })),
      // The receiving day never gets easier
      ...(dstHadSessions && dstDay ? [{ intensity: dstDay }] : []),
    ], dstDay);
  }
  return [...byDate.values()];
}
