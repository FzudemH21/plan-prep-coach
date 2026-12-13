/**
 * useCoachActivityFeed
 *
 * Fetches the last 7 days of activity across all connected athletes:
 *   - Session completions (athlete_session_logs.completed_at)
 *   - Daily check-in submissions (athlete_daily_checkins.created_at)
 *   - Anamnesis forms filled in through a form link (athlete_anamneses.form_submitted_at) —
 *     also for athletes without the app
 *   - Athlete comments, which stay with the session (no chat message): session feedback
 *     (athlete_session_logs.comment) and exercise comments (athlete_session_logs.exercise_comments)
 *
 * "Unread" state is tracked per-item via a set of read IDs: in this browser (localStorage) and,
 * shared by the coach's devices, in coach_settings (`activityReadIds`) — "Mark all as read" on the
 * desktop also clears the bell on the phone. Items are unread by default; clicking one or pressing
 * "Mark all as read" adds their IDs. The sets only ever grow (a union of both), so no device can
 * undo another's reads; the shared list keeps the items of the feed window only.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '@/lib/supabase';
import type { AthleteConnection } from '@/hooks/useAthleteConnections';
import { parseExerciseComments, selectWithOptionalColumns, shortQuote } from '@/utils/sessionComments';
import { readCoachSetting, updateCoachSetting } from '@/lib/coachSettings';

const READ_IDS_KEY = 'ppc-coach-activity-read-ids';
const SHARED_READ_IDS = 'activityReadIds';
const FEED_WINDOW_DAYS = 7;

export type FeedItemType = 'session_complete' | 'checkin' | 'anamnesis_submitted' | 'session_feedback' | 'exercise_comment';
export type FeedFlag = 'illness' | 'low_wellness' | 'pain';

export interface FeedItem {
  id: string;
  type: FeedItemType;
  connectionId: string;
  athleteName: string;
  athleteLocalId: string;
  /** ISO timestamp used for sorting */
  timestamp: string;
  description: string;
  flag?: FeedFlag;
  /** yyyy-MM-dd — only set for session_complete items, used for direct navigation */
  date?: string;
  /** session_id from athlete_session_logs — set for session items (complete, feedback, comments) */
  sessionId?: string;
  /** Session name — opens the session in the calendar */
  sessionName?: string;
}

function loadReadIds(): Set<string> {
  try {
    const stored = localStorage.getItem(READ_IDS_KEY);
    return new Set(stored ? (JSON.parse(stored) as string[]) : []);
  } catch {
    return new Set<string>();
  }
}

function saveReadIds(ids: Set<string>): void {
  localStorage.setItem(READ_IDS_KEY, JSON.stringify([...ids]));
}

const READ_EVENT = 'ppc-activity-items-read';

/** Where an item opens: the athlete profile tab it belongs to (session items: that session in the calendar) */
const TAB_FOR: Record<FeedItemType, string> = {
  anamnesis_submitted: 'anamnesis',
  session_complete: 'calendar',
  session_feedback: 'calendar',
  exercise_comment: 'calendar',
  checkin: 'monitoring',
};
export function feedItemNavState(item: FeedItem) {
  return {
    openAthleteId: item.athleteLocalId,
    defaultTab: TAB_FOR[item.type],
    ...(item.date ? { defaultCalendarDate: item.date, defaultCalendarSessionName: item.sessionName } : {}),
  };
}

/** The bell's id of an athlete comment: session feedback (by session log) or an exercise comment */
export const feedbackFeedId = (sessionLogId: string) => `fb-${sessionLogId}`;
export const exerciseCommentFeedId = (commentId: string) => `exc-${commentId}`;

/**
 * Marks bell items read from outside the bell (e.g. the coach replied to the comment): in this
 * browser, on the coach's other devices (shared list) and in every open bell at once.
 */
export function markActivityItemsRead(ids: string[]): void {
  if (ids.length === 0) return;
  try {
    const next = loadReadIds();
    ids.forEach(id => next.add(id));
    saveReadIds(next);
  } catch { /* storage blocked — the shared list still gets them */ }
  void updateCoachSetting<string[]>(SHARED_READ_IDS, current =>
    [...new Set([...(Array.isArray(current) ? current : []), ...ids])].slice(-1000),
  ).catch(() => { /* stays on this device */ });
  window.dispatchEvent(new CustomEvent<string[]>(READ_EVENT, { detail: ids }));
}

function wellnessComposite(scores: (number | null)[]): number | null {
  const valid = scores.filter((s): s is number => s !== null);
  return valid.length === 5 ? valid.reduce((a, b) => a + b, 0) / 5 : null;
}

/**
 * isMine: in an organization with several coaches only the coach's own athletes notify them
 * (hooks/useMyAthletes) — the others' items are left out of the list and the count.
 */
export function useCoachActivityFeed(connections: AthleteConnection[], isMine?: (athleteLocalId: string) => boolean) {
  const [allItems, setItems] = useState<FeedItem[]>([]);
  const items = useMemo(
    () => (isMine ? allItems.filter((item) => isMine(item.athleteLocalId)) : allItems),
    [allItems, isMine],
  );
  // Loading until the first fetch is done (when there is something to fetch) — lists show a spinner, not "nothing here"
  const [loading, setLoading] = useState(true);
  const [readIds, setReadIds] = useState<Set<string>>(loadReadIds);

  const connectedIds = connections
    .filter((c) => c.connectedAt)
    .map((c) => c.id);

  const connMap = new Map(connections.map((c) => [c.id, c]));

  const load = useCallback(async () => {
    setLoading(true);

    const windowStart = new Date(
      Date.now() - FEED_WINDOW_DAYS * 24 * 60 * 60 * 1000
    ).toISOString();

    // Only the coach's own records are readable (row-level security); fails quietly before the
    // form-link migration is run
    const anamnesesRes = await supabase
      .from('athlete_anamneses')
      .select('id, athlete_local_id, form_submitted_at, athlete_profile_answers')
      .gte('form_submitted_at', windowStart)
      .order('form_submitted_at', { ascending: false });

    // Sessions completed in the window, and sessions started in it (exercise comments are written
    // during the workout). exercise_comments / started_by need their migrations — without them the
    // query is retried without those columns.
    const sessionsQuery = (columns: string) => supabase
      .from('athlete_session_logs')
      .select(columns)
      .in('athlete_connection_id', connectedIds)
      .or(`completed_at.gte.${windowStart},created_at.gte.${windowStart}`)
      .order('completed_at', { ascending: false });
    const sessionBase = 'id, athlete_connection_id, session_id, session_name, date, created_at, completed_at, borg_rating, duration_seconds, comment';
    const loadSessions = () => selectWithOptionalColumns(sessionsQuery, sessionBase, ['started_by', 'exercise_comments']);

    const [sessionsRes, checkinsRes] = connectedIds.length === 0 ? [{ data: [] }, { data: [] }] : await Promise.all([
      loadSessions(),

      supabase
        .from('athlete_daily_checkins')
        .select(
          'id, athlete_connection_id, date, created_at, has_illness, illness_nrs, has_pain, wellness_fatigue, wellness_sleep, wellness_soreness, wellness_stress, wellness_mood'
        )
        .in('athlete_connection_id', connectedIds)
        .gte('created_at', windowStart)
        .order('created_at', { ascending: false }),
    ]);

    const feed: FeedItem[] = [];

    for (const row of (sessionsRes.data ?? []) as unknown as Array<Record<string, unknown>>) {
      const conn = connMap.get(row.athlete_connection_id as string);
      if (!conn) continue;

      // Exercise comments the athlete wrote (not those the coach typed in while logging)
      for (const c of parseExerciseComments(row.exercise_comments)) {
        if (c.author === 'coach' || c.createdAt < windowStart) continue;
        feed.push({
          id: `exc-${c.id}`,
          type: 'exercise_comment',
          connectionId: conn.id,
          athleteName: conn.athleteName,
          athleteLocalId: conn.athleteLocalId,
          timestamp: c.createdAt,
          description: `Commented on ${c.exerciseName}: “${shortQuote(c.text)}”`,
          date: row.date as string,
          sessionId: row.session_id as string,
          sessionName: row.session_name as string,
        });
      }

      if (!row.completed_at) continue;
      // When it was logged, not when it was done: a session logged afterwards has an earlier
      // finish time, but must still reach the coach as new (at its place at the top)
      const loggedAt = new Date(Math.max(
        new Date(row.completed_at as string).getTime(),
        new Date(row.created_at as string).getTime() || 0,
      )).toISOString();
      if (loggedAt < windowStart) continue;

      // Session feedback — when the athlete logged it themselves (the coach typed it in otherwise)
      if (typeof row.comment === 'string' && row.comment.trim() && row.started_by !== 'coach') {
        feed.push({
          id: `fb-${row.id as string}`,
          type: 'session_feedback',
          connectionId: conn.id,
          athleteName: conn.athleteName,
          athleteLocalId: conn.athleteLocalId,
          timestamp: loggedAt,
          description: `Left feedback on "${row.session_name as string}": “${shortQuote(row.comment)}”`,
          date: row.date as string,
          sessionId: row.session_id as string,
          sessionName: row.session_name as string,
        });
      }

      const rpe = row.borg_rating != null ? ` · RPE ${row.borg_rating}` : '';
      const dur =
        row.duration_seconds != null
          ? ` · ${Math.round((row.duration_seconds as number) / 60)} min`
          : '';

      feed.push({
        id: `sess-${row.id as string}`,
        type: 'session_complete',
        connectionId: conn.id,
        athleteName: conn.athleteName,
        athleteLocalId: conn.athleteLocalId,
        timestamp: loggedAt,
        description: `Completed "${row.session_name as string}"${dur}${rpe}`,
        date: row.date as string,
        sessionId: row.session_id as string,
        sessionName: row.session_name as string,
      });
    }

    for (const row of checkinsRes.data ?? []) {
      const conn = connMap.get(row.athlete_connection_id as string);
      if (!conn) continue;

      let flag: FeedFlag | undefined;
      if (row.has_illness) {
        flag = 'illness';
      } else {
        const composite = wellnessComposite([
          row.wellness_fatigue as number | null,
          row.wellness_sleep as number | null,
          row.wellness_soreness as number | null,
          row.wellness_stress as number | null,
          row.wellness_mood as number | null,
        ]);
        if (composite !== null && composite < 2.5) {
          flag = 'low_wellness';
        } else if (row.has_pain) {
          flag = 'pain';
        }
      }

      const flagLabel = flag === 'illness'
        ? ' — illness reported'
        : flag === 'low_wellness'
        ? ' — low wellness'
        : flag === 'pain'
        ? ' — pain reported'
        : '';

      feed.push({
        id: `ci-${row.id as string}`,
        type: 'checkin',
        connectionId: conn.id,
        athleteName: conn.athleteName,
        athleteLocalId: conn.athleteLocalId,
        timestamp: row.created_at as string,
        description: `Submitted daily check-in${flagLabel}`,
        flag,
      });
    }

    for (const row of (anamnesesRes.error ? [] : anamnesesRes.data ?? []) as Array<Record<string, unknown>>) {
      const answers = (row.athlete_profile_answers ?? {}) as { firstName?: string; lastName?: string };
      const conn = connections.find(c => c.athleteLocalId === row.athlete_local_id);
      feed.push({
        id: `anam-${row.id as string}`,
        type: 'anamnesis_submitted',
        connectionId: conn?.id ?? '',
        athleteName: [answers.firstName, answers.lastName].filter(Boolean).join(' ') || conn?.athleteName || 'Athlete',
        athleteLocalId: row.athlete_local_id as string,
        timestamp: row.form_submitted_at as string,
        description: 'Filled in the anamnesis form',
      });
    }

    feed.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    setItems(feed);
    setLoading(false);
  }, [connectedIds.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    load();
  }, [load]);

  // Reads made on the coach's other devices (shared list) — on start and whenever this app comes
  // back to the front
  useEffect(() => {
    let cancelled = false;
    const pull = () => {
      readCoachSetting<string[]>(SHARED_READ_IDS).then(shared => {
        if (cancelled || !Array.isArray(shared) || shared.length === 0) return;
        setReadIds(prev => {
          if (shared.every(id => prev.has(id))) return prev;
          const next = new Set([...prev, ...shared]);
          saveReadIds(next);
          return next;
        });
      }).catch(() => { /* stays as it is on this device */ });
    };
    pull();
    const onVisible = () => { if (document.visibilityState === 'visible') pull(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', pull);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', pull);
    };
  }, []);

  // Items marked read elsewhere in the app (a reply to the comment)
  useEffect(() => {
    const onRead = (e: Event) => {
      const ids = (e as CustomEvent<string[]>).detail ?? [];
      setReadIds(prev => (ids.every(id => prev.has(id)) ? prev : new Set([...prev, ...ids])));
    };
    window.addEventListener(READ_EVENT, onRead);
    return () => window.removeEventListener(READ_EVENT, onRead);
  }, []);

  /** Adds read ids to the shared list (union with what is there; keeps only items still in the feed) */
  const shareReads = useCallback((added: string[]) => {
    if (added.length === 0) return;
    const inFeed = new Set(allItems.map(item => item.id));
    void updateCoachSetting<string[]>(SHARED_READ_IDS, current => {
      const union = [...new Set([...(Array.isArray(current) ? current : []), ...added])];
      // Older items are no longer shown — drop their ids (only when the feed is loaded)
      const kept = inFeed.size > 0 ? union.filter(id => inFeed.has(id) || added.includes(id)) : union;
      return kept.slice(-1000);
    }).catch(() => { /* stays on this device */ });
  }, [allItems]);

  const markItemRead = useCallback((id: string) => {
    setReadIds(prev => {
      const next = new Set(prev);
      next.add(id);
      saveReadIds(next);
      return next;
    });
    shareReads([id]);
    // The bell and the start page show the same feed — both drop the dot at once
    window.dispatchEvent(new CustomEvent<string[]>(READ_EVENT, { detail: [id] }));
  }, [shareReads]);

  /** Mark every currently visible item as read (used by "Mark all as read" + onClose). */
  const markSeen = useCallback(() => {
    setReadIds(prev => {
      const next = new Set(prev);
      items.forEach(item => next.add(item.id));
      saveReadIds(next);
      return next;
    });
    shareReads(items.map(item => item.id));
    window.dispatchEvent(new CustomEvent<string[]>(READ_EVENT, { detail: items.map(item => item.id) }));
  }, [items, shareReads]);

  const unseenCount = items.filter(item => !readIds.has(item.id)).length;

  return { items, loading, unseenCount, markSeen, markItemRead, readIds };
}
