/**
 * Which log (started / finished workout) belongs to a session shown on a day.
 *
 * A log points to its session by id ("<plan>-<date>-<n>") and carries the day it was done on. The id
 * alone isn't enough: a session moved in a phone app keeps its id (with its old date) and is logged on
 * its new day, and a later plan sync renumbers the sessions by their place — the id then points to
 * whichever session took that place (two swapped sessions showed each other's RPE). So, among the logs
 * of this day:
 * 1. the one with the session's id and name;
 * 2. else one of the same plan with the session's name (the session's own place first);
 * 3. else the one with the session's id (a session renamed after it was logged).
 * Logs of another day never count, nor unlinked ones ("~removed-").
 */
export interface LogRef { date: string; sessionId: string | null; sessionName: string | null }

const ID_RE = /^(.+)-\d{4}-\d{2}-\d{2}-(\d+)$/;
const planOf = (id: string) => ID_RE.exec(id)?.[1] ?? null;
const placeOf = (id: string) => ID_RE.exec(id)?.[2] ?? null;

export function pickSessionLog<L>(
  logs: Iterable<L>,
  ref: (log: L) => LogRef,
  session: { id: string; name?: string | null },
  date: string,
): L | undefined {
  const day: L[] = [];
  for (const l of logs) {
    const r = ref(l);
    if (r.date === date && r.sessionId && !r.sessionId.includes('~removed-')) day.push(l);
  }
  if (day.length === 0) return undefined;
  const name = session.name?.trim() || null;
  const nameOf = (l: L) => ref(l).sessionName?.trim() || null;
  const exact = day.filter(l => ref(l).sessionId === session.id);
  const exactNamed = name ? exact.find(l => nameOf(l) === name) : undefined;
  if (exactNamed) return exactNamed;
  const plan = planOf(session.id);
  if (name && plan) {
    const byName = day.filter(l => nameOf(l) === name && planOf(ref(l).sessionId!) === plan);
    if (byName.length > 0) {
      const place = placeOf(session.id);
      return byName.find(l => placeOf(ref(l).sessionId!) === place) ?? byName[0];
    }
  }
  return exact[0];
}

/** The desktop calendar's logs (keyed by session id), grouped by day once per map */
type CoachLogLike = { date: string; session_id: string | null; session_name: string | null };
const byDayCache = new WeakMap<Map<string, CoachLogLike>, Map<string, CoachLogLike[]>>();
const coachRef = (l: CoachLogLike): LogRef => ({ date: l.date, sessionId: l.session_id, sessionName: l.session_name });

export function findSessionLog<L extends CoachLogLike>(
  logs: Map<string, L> | undefined,
  session: { id: string; name?: string | null },
  date: string,
): L | undefined {
  if (!logs || logs.size === 0) return undefined;
  let byDay = byDayCache.get(logs) as Map<string, L[]> | undefined;
  if (!byDay) {
    byDay = new Map<string, L[]>();
    logs.forEach(l => { const list = byDay!.get(l.date) ?? []; list.push(l); byDay!.set(l.date, list); });
    byDayCache.set(logs, byDay as Map<string, CoachLogLike[]>);
  }
  return pickSessionLog<L>(byDay.get(date) ?? [], coachRef, session, date);
}
