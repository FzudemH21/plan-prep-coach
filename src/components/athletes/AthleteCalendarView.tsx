import { getNameColumnId, useCustomLibraries } from '@/contexts/CustomLibrariesContext';
import { parseMeasuredNumber } from '@/utils/latestParameterValue';
import { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { addDays, format, startOfWeek, endOfWeek, addWeeks, subWeeks, eachDayOfInterval, isSameMonth, isWithinInterval } from 'date-fns';
import { parseDateStr } from '@/utils/dateUtils';
import { useCalendarGrid, groupDaysIntoWeeks, type CalendarViewMode as ViewMode } from '@/hooks/useCalendarGrid';
import type { SessionSection } from '@/types/microcycle-planning';
import { DragDropContext, DropResult } from '@hello-pangea/dnd';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ChevronLeft, ChevronRight, Trash2, Calendar, LayoutGrid, Columns, ClipboardList, Bot, Loader2, Lock, Hand } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { Athlete, AthleteCalendarAssignment } from '@/types/athlete';
import { AssignProgramDialog } from './AssignProgramDialog';
import { PlanReviewDialog } from './PlanReviewDialog';
import { useTrainingPrograms, TrainingProgram } from '@/hooks/useTrainingPrograms';
import { useAthletes } from '@/hooks/useAthletes';
import { useToolboxData } from '@/hooks/useToolboxData';
import { useAthleteCalendarEditing } from '@/hooks/useAthleteCalendarEditing';
import { useCalendarEvents, CalendarEvent, eventEndDate } from '@/hooks/useCalendarEvents';
import { namespaceProgramForMerge } from '@/utils/assignmentMerge';
import { anchorOfPackedProgram, buildPackedDateMap, firstSelectedMicrocycleDay, packedDateMapFromRanges, programMicrocycleRanges, remapProgramDates } from '@/utils/assignmentPacking';
import { flushAssignmentPlan, onAssignmentPlansChanged, persistAssignmentPlan, refreshAssignmentPlans, removeAssignmentPlan, useAssignmentPlansReady } from '@/utils/assignmentPlanStore';
import { lockAthlete, useAthleteEditSession, useAthleteLockHolders } from '@/lib/athleteLock';
import { ReadOnlyGuard } from '@/components/programs/PlannerGate';
import { useOrgCoaches } from '@/hooks/useOrgCoaches';
import { isRestIntensity } from '@/utils/intensityScale';
import { getExerciseVisibility, SESSION_META_CHANGED_EVENT, type SessionVisibilityData, readSessionMeta, writeSessionMeta } from '@/utils/parameterVisibility';
import {
  shiftExerciseDates,
  shiftDailyIntensityDates,
  shiftSessionSectionDates,
  shiftSupersetDates,
  shiftTrainingDaysDates,
  shiftDaySplitStatesDates,
} from '@/utils/dateShifting';
import { useAthleteConnections } from '@/hooks/useAthleteConnections';
import { syncAthleteSchedule, patchScheduleEvents, AthleteFormulaData } from '@/utils/athleteScheduleSync';
import { nextAppMoveToAdopt, sessionLogLinkAfterMove, type AppSessionRef, type SessionMove } from '@/utils/calendarSessionOps';
import { findSessionLog } from '@/utils/sessionLogMatch';
import { epley1RM } from '@/hooks/useExerciseMetrics';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { AthleteCalendarWeekRow } from './AthleteCalendarWeekRow';
import { AthleteCalendarDay, AthleteCalendarSession } from './AthleteCalendarDayCell';
import { WorkoutSessionSheet } from '@/components/microcycle-planning/WorkoutSessionSheet';
import { SessionLibraryPickerDialog } from '@/components/session-library/SessionLibraryPickerDialog';
import type { SessionLibraryEntry } from '@/types/sessionLibrary';
import { CompletedSessionSheet, CoachSessionLog } from './CompletedSessionSheet';
import { MasterPlannerGrid } from '@/components/microcycle-planning/MasterPlannerGrid';
import { WizardAIAssistant, FocusedSessionContext, ApplySuggestion } from '@/components/wizard/WizardAIAssistant';
import { useRAGRetrieval } from '@/hooks/useRAGRetrieval';
import { useCoachMemory } from '@/hooks/useCoachMemory';
import { useGlobalAIContext } from '@/hooks/useGlobalAIContext';
import { useParametersDataV2 } from '@/hooks/useParametersDataV2';
import { useAthleteAIContext } from '@/hooks/useAthleteAIContext';
import { useAnamnesisAIContext } from '@/hooks/useAnamnesisAIContext';
import { IntensityLevel } from '@/types/training';
import { cn } from '@/lib/utils';
import { fetchCoachRemarks, parseExerciseComments, remarksAsText, selectWithOptionalColumns } from '@/utils/sessionComments';
import type { SessionFeedbackEntry } from '@/hooks/useAthleteAIContext';
import { UnfinishedSessionDialog } from '@/components/workout/UnfinishedSessionDialog';
import { useDataScope } from '@/hooks/useDataScope';
import { useMyAthletes } from '@/hooks/useMyAthletes';
import { assignmentTestsEvents, enrichEventsForSync } from '@/utils/assignmentEvents';
import { useAppointments } from '@/hooks/useAppointments';
import { AppointmentDialog } from '@/components/appointments/AppointmentDialog';
import type { Appointment } from '@/utils/appointments';

interface AthleteCalendarViewProps {
  athlete: Athlete;
  /** If supplied, the calendar will jump to show this date's week on mount / when the value changes. */
  initialDate?: string; // yyyy-MM-dd
  /** If supplied, the calendar will auto-open the session sheet for the given date + sessionName. */
  autoOpenSession?: { date: string; sessionName?: string };
  /** Called once after autoOpenSession has been consumed, so the parent can clear it. */
  onAutoOpenHandled?: () => void;
  /** False while the calendar tab is hidden (it stays mounted) — becoming visible reloads the
   *  athlete's schedule and session logs, with the loading overlay */
  isActive?: boolean;
}

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function AthleteCalendarView({ athlete, initialDate, autoOpenSession, onAutoOpenHandled, isActive = true }: AthleteCalendarViewProps) {
  const [currentDate, setCurrentDate] = useState(() =>
    initialDate ? new Date(initialDate + 'T12:00:00') : new Date()
  );

  // Jump whenever the caller changes initialDate (e.g. coach clicked a chat reference)
  useEffect(() => {
    if (initialDate) setCurrentDate(new Date(initialDate + 'T12:00:00'));
  }, [initialDate]);

  // Track which autoOpenSession we've already handled so we don't re-open on re-renders
  const autoOpenHandledRef = useRef<string | null>(null);
  // Once handled, the parent clears the request — then the same session can be requested again
  useEffect(() => { if (!autoOpenSession) autoOpenHandledRef.current = null; }, [autoOpenSession]);

  const [viewMode, setViewMode] = useState<ViewMode>('4week');
  const [showAssignDialog, setShowAssignDialog] = useState(false);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [deleteAssignment, setDeleteAssignment] = useState<AthleteCalendarAssignment | null>(null);
  const [reviewAssignment, setReviewAssignment] = useState<AthleteCalendarAssignment | null>(null);
  const [sessionSheetOpen, setSessionSheetOpen] = useState(false);
  const [selectedSessionInfo, setSelectedSessionInfo] = useState<{
    dayDate: string;
    sessionIndex: number;
    assignmentId: string;
  } | null>(null);
  /** The Master Planner's "Add Exercise": the session opens with the exercise library for this section */
  const [addExerciseSectionId, setAddExerciseSectionId] = useState<string | null>(null);

  // Live athlete_schedule data — reflects any session rearrangements the athlete made
  // AND any mobile-coach-app param edits. Keyed by date string.
  interface LiveScheduleExercise {
    id: string;
    /** Stable library exercise ID — fallback lookup key when the distribution id has changed. */
    exerciseLibraryId?: string;
    plannedParams?: Record<string, string | number>;
    visibleParams?: string[];
    /** Exercise-level notes edited on mobile. */
    notes?: string;
    /** Section-level notes (stored per-exercise so they survive plan syncs). */
    sectionId?: string;
    sectionNotes?: string;
    /** True when this exercise was added via the mobile coach app (not in the plan). */
    mobileAdded?: boolean;
    mobileEdited?: boolean;
    // Fields needed to render mobile-added exercises on desktop:
    name?: string;
    order?: number;
    isCircuit?: boolean;
    methodKey?: string;
    plannedSets?: number;
    sectionName?: string;
    sectionOrder?: number;
    /** Section order changed in the mobile coach app — taken over by the plan here */
    sectionOrderFromApp?: boolean;
    supersetId?: string;
    circuitRounds?: string;
    circuitExercises?: unknown[];
  }
  interface LiveScheduleSession {
    id: string;
    sessionName: string;
    exerciseCount: number;
    intensity: string | null;
    /** Session-level notes edited on mobile. */
    notes?: string;
    /** All exercises from athlete_schedule — includes mobile-edited and mobile-added. */
    exercises: LiveScheduleExercise[];
    /** Moved to this day in the athlete app or the coach phone app (the plan takes the move over) */
    movedInApp?: boolean;
    /** The day it was planned on before the move */
    originalDate?: string;
  }
  interface LiveScheduleEntry {
    rowId: string;
    /** Day-level intensity from the athlete_schedule row (editable on mobile). */
    rowIntensity?: string | null;
    sessions: LiveScheduleSession[];
  }
  const [liveScheduleMap, setLiveScheduleMap] = useState<Map<string, LiveScheduleEntry>>(new Map());
  // Assigned plans: in step with Supabase before anything is opened (assignmentPlanStore)
  const plansReady = useAssignmentPlansReady();
  // First load of athlete_schedule done — the loading overlay waits for it
  const [liveScheduleLoaded, setLiveScheduleLoaded] = useState(false);
  // Bumped to reload athlete_schedule (calendar tab shown again)
  const [liveScheduleVersion, setLiveScheduleVersion] = useState(0);

  /** Reload the athlete_schedule rows of a date range into liveScheduleMap; dates in the range
   *  without a row are dropped (e.g. rows of a deleted program) */
  const refreshLiveScheduleRange = useCallback(async (connectionId: string, dates: string[]) => {
    if (dates.length === 0) return;
    const sorted = [...dates].sort();
    const from = sorted[0];
    const to = sorted[sorted.length - 1];
    const { data } = await supabase
      .from('athlete_schedule')
      .select('id, date, sessions, intensity')
      .eq('athlete_connection_id', connectionId)
      .gte('date', from)
      .lte('date', to);
    if (!data) return;
    type RawSession = {
      id: string; name: string; exerciseCount: number; intensity?: string; notes?: string;
      exercises?: LiveScheduleExercise[]; mobileRearranged?: boolean; originalDate?: string;
    };
    setLiveScheduleMap(prev => {
      const next = new Map(prev);
      for (const date of prev.keys()) if (date >= from && date <= to) next.delete(date);
      (data as Record<string, unknown>[]).forEach(row => {
        next.set(row.date as string, {
          rowId: row.id as string,
          rowIntensity: row.intensity as string | null,
          sessions: ((row.sessions as RawSession[]) ?? []).map(s => ({
            id: s.id,
            sessionName: s.name,
            exerciseCount: s.exerciseCount ?? 0,
            intensity: s.intensity ?? null,
            notes: s.notes,
            exercises: (s.exercises ?? []) as LiveScheduleExercise[],
            ...(s.mobileRearranged ? { movedInApp: true, ...(s.originalDate ? { originalDate: s.originalDate } : {}) } : {}),
          })),
        });
      });
      return next;
    });
  }, []);

  // Completed session logs — keyed by session_id = "${date}-${sessionIndex}"
  const [sessionLogs, setSessionLogs] = useState<Map<string, CoachSessionLog>>(new Map());
  const [sessionLogsLoaded, setSessionLogsLoaded] = useState(false);
  const [completedSheetOpen, setCompletedSheetOpen] = useState(false);
  const [selectedCompletedLog, setSelectedCompletedLog] = useState<CoachSessionLog | null>(null);
  // Started, unfinished session the coach is closing / resetting (UnfinishedSessionDialog)
  const [unfinishedLogId, setUnfinishedLogId] = useState<string | null>(null);
  
  // Master planner state
  const [selectedDayOfWeek, setSelectedDayOfWeek] = useState<number>(1); // 1=Monday
  const [masterWeeksToDisplay, setMasterWeeksToDisplay] = useState(4);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string | null>(null);
  
  // Ref-based drag end timestamp for SYNCHRONOUS click suppression
  // State was too slow - React re-render happens AFTER onClick fires
  const lastDragEndRef = useRef<number>(0);
  
  // Global click suppression: swallow the very next click after any drag
  const suppressNextClickRef = useRef(false);
  const suppressNextClickTimeoutRef = useRef<number | null>(null);

  // Prevent spamming the user with repeated "sync failed" toasts — show at most once per mount
  const syncErrorShownRef = useRef(false);

  // Track which assignment IDs have already received a load-time sync so we don't repeat it
  const loadSyncedRef = useRef<Set<string>>(new Set());

  // Cached athlete formula data (e1RM + biometrics + perf params) built once per athlete
  // at load-sync time and reused by every subsequent auto-sync so we don't hit Supabase
  // on every keystroke.  Cleared when the athlete changes (component re-mount).
  const athleteFormulaDataRef = useRef<AthleteFormulaData | null>(null);

  // Mutex that prevents concurrent syncAthleteSchedule calls.
  // Without this, the auto-sync effect fires 6+ times simultaneously (once per
  // connectionsLoading toggle caused by Supabase auth-lock contention).
  // Each concurrent sync does DELETE-then-UPSERT; interleaving makes a later
  // DELETE wipe rows that an earlier UPSERT just wrote, leaving the DB empty.
  const syncInProgressRef = useRef(false);
  // A sync requested while another one runs is queued: when the running one finishes, the
  // auto-sync runs again with the latest state (e.g. the tests of a program just assigned —
  // before, the skipped sync was simply lost until the next edit).
  const resyncRequestedRef = useRef(false);
  const [resyncTick, setResyncTick] = useState(0);
  // Sessions moved here and not yet synced: the next sync moves the app's copy first (what the app
  // keeps of a session — intensity, notes, phone-added exercises — goes along, see appCopyAfterMoves)
  const pendingAppMovesRef = useRef<SessionMove[]>([]);
  const finishSync = useCallback(() => {
    syncInProgressRef.current = false;
    if (resyncRequestedRef.current) {
      resyncRequestedRef.current = false;
      setResyncTick(t => t + 1);
    }
  }, []);
  // Session settings (e.g. parameter visibility) live in their own storage keys, not in the editing
  // state — when they change, run the sync so the athlete app gets them
  useEffect(() => {
    const onMetaChanged = () => {
      if (syncInProgressRef.current) { resyncRequestedRef.current = true; return; }
      setResyncTick(t => t + 1);
    };
    window.addEventListener(SESSION_META_CHANGED_EVENT, onMetaChanged);
    return () => window.removeEventListener(SESSION_META_CHANGED_EVENT, onMetaChanged);
  }, []);

  // Bumped after session logs are re-linked so the calendar reloads them
  const [sessionLogsVersion, setSessionLogsVersion] = useState(0);

  // Dates explicitly cleared by the coach this session.
  // The poll effect and realtime subscription both use this to prevent re-populating
  // liveScheduleMap with stale Supabase rows during the window between the optimistic
  // delete and the actual Supabase DELETE completing.
  const clearedDatesRef = useRef<Set<string>>(new Set());
  
  // Install global capture-phase click listener to swallow post-drag clicks
  useEffect(() => {
    const handler = (event: MouseEvent) => {
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener('click', handler, true); // Capture phase
    return () => {
      window.removeEventListener('click', handler, true);
      if (suppressNextClickTimeoutRef.current) {
        clearTimeout(suppressNextClickTimeoutRef.current);
      }
    };
  }, []);

  const { user } = useAuth();
  // The account holding the athletes (the organization's for members, lib/dataScope)
  const { dataId: athletesId } = useDataScope('athletes');
  // Several coaches: only the athlete's assigned coaches reply in the chat (hooks/useMyAthletes)
  const { canWrite: canWriteTo } = useMyAthletes();
  const { programs, getProgram } = useTrainingPrograms();
  const athleteData = useAthletes();
  const { data: toolboxData } = useToolboxData();
  const { toast } = useToast();
  const { getConnectionForAthlete, loading: connectionsLoading } = useAthleteConnections();
  const { addEvent: addCalendarEvent, addEvents: addCalendarEvents, deleteEvent: deleteCalendarEvent, deleteEventsWhere: deleteCalendarEventsWhere, getEventsForAthlete, getEventsForDate } = useCalendarEvents();

  // Shared calendar grid date range — must be declared early so effects below can use it
  const { dateRange: calendarDateRange } = useCalendarGrid(currentDate, viewMode);

  // AI assistant state
  const [aiOpenTrigger, setAiOpenTrigger] = useState(0);
  const [focusedSessionCtx, setFocusedSessionCtx] = useState<FocusedSessionContext | undefined>(undefined);

  // AI context hooks
  const { retrieve: ragRetrieve } = useRAGRetrieval();
  const [ragContext, setRagContext] = useState('');
  const globalAIContext = useGlobalAIContext();
  const { coachMemoryContext } = useCoachMemory();
  const { data: parametersData } = useParametersDataV2();

  /** Enrich calendar events with the unit from the parameter database so the
   *  athlete app can display "Goal: 10.5 s" rather than just "Goal: 10.5". */
  const enrichEvents = useCallback((events: ReturnType<typeof getEventsForAthlete>) =>
    enrichEventsForSync(events, parametersData?.parameters),
  [parametersData]);

  // ── Helper: build AthleteFormulaData for formula pre-computation ─────────────────
  // Queries exercise_param_tags + athlete_session_logs to compute the e1RM for each
  // exercise the athlete has logged, plus biometrics and performance parameter values.
  // This mirrors the logic inside handleAssignProgram and is extracted here so it can
  // be reused by both the load-sync and the auto-sync (cached via athleteFormulaDataRef).
  const buildAthleteFormulaData = useCallback(async (): Promise<AthleteFormulaData> => {
    // ── Biometrics ────────────────────────────────────────────────────────────
    const biometricsById = new Map<string, { name: string; value: number }>();
    for (const def of athleteData.biometricDefinitions) {
      if (def.type !== 'quantitative') continue;
      const bioEntry = athleteData.getAthleteBiometrics(athlete.id)
        .find(b => b.biometricDefinitionId === def.id);
      if (!bioEntry || bioEntry.values.length === 0) continue;
      const latest = [...bioEntry.values].sort(
        (a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime()
      )[0];
      const num = (parseMeasuredNumber(latest.value) ?? NaN);
      if (!isNaN(num)) biometricsById.set(def.id, { name: def.name, value: num });
    }

    // ── Performance parameters ────────────────────────────────────────────────
    const perfParamsById = new Map<string, { name: string; value: number }>();
    for (const pp of athleteData.getAthletePerformanceParameters(athlete.id)) {
      if (pp.values.length === 0) continue;
      const perfDef = parametersData?.parameters.find(p => p.id === pp.athleticismParameterId);
      if (!perfDef) continue;
      const latest = [...pp.values].sort(
        (a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime()
      )[0];
      const num = (parseMeasuredNumber(latest.value) ?? NaN);
      if (!isNaN(num)) perfParamsById.set(pp.athleticismParameterId, { name: perfDef.name, value: num });
    }

    // ── e1RM from exercise metrics ────────────────────────────────────────────
    const e1RMByExercise = new Map<string, number>();
    const formulaConnectionId = getConnectionForAthlete(athlete.id)?.id;
    if (formulaConnectionId && user) {
      const [paramTagResult, logsResult] = await Promise.all([
        supabase
          .from('exercise_param_tags')
          .select('exercise_name, weight_param, reps_param, rir_param')
          .eq('coach_user_id', athletesId ?? user.id),
        supabase
          .from('athlete_session_logs')
          .select('date, sets_logged')
          .eq('athlete_connection_id', formulaConnectionId)
          .not('completed_at', 'is', null)
          .order('date', { ascending: false }),
      ]);

      const paramTagMap = new Map<string, { weightParam: string; repsParam: string; rirParam?: string }>();
      for (const row of paramTagResult.data ?? []) {
        paramTagMap.set((row.exercise_name as string).toLowerCase(), {
          weightParam: row.weight_param as string,
          repsParam: row.reps_param as string,
          rirParam: (row.rir_param as string | null) ?? undefined,
        });
      }

      type RawSet = { setNumber: number; values: Record<string, string>; completed: boolean };
      type RawExLog = { exerciseName: string; isCircuit?: boolean; sets?: RawSet[] };

      for (const row of logsResult.data ?? []) {
        for (const exLog of (row.sets_logged as RawExLog[]) ?? []) {
          if (exLog.isCircuit) continue;
          const exNameLower = (exLog.exerciseName ?? '').toLowerCase();
          if (e1RMByExercise.has(exNameLower)) continue; // already have most recent
          const tags = paramTagMap.get(exNameLower);
          if (!tags) continue;
          let bestE1RM: number | null = null;
          for (const set of exLog.sets ?? []) {
            if (!set.completed) continue;
            const w = parseFloat(set.values?.[tags.weightParam] ?? '');
            const r = parseFloat(set.values?.[tags.repsParam] ?? '');
            if (isNaN(w) || isNaN(r) || w <= 0 || r <= 0) continue;
            const rir = tags.rirParam ? parseFloat(set.values?.[tags.rirParam] ?? '0') : 0;
            const est = epley1RM(w, r, isNaN(rir) ? 0 : rir);
            if (bestE1RM === null || est > bestE1RM) bestE1RM = est;
          }
          if (bestE1RM !== null) e1RMByExercise.set(exNameLower, bestE1RM);
        }
      }
    }

    return { e1RMByExercise, biometricsById, perfParamsById };
  }, [athlete.id, athleteData, parametersData, getConnectionForAthlete, user, athletesId]);

  // Sort newest-first so the default selection is always the most recently assigned program.
  // Without this, assignments[0] is the oldest (insertion order), so the desktop would load
  // an old desktop-assigned program with a localStorage key and load-sync it — overwriting
  // the athlete_schedule rows that the mobile assign-flow just wrote.
  const assignments = useMemo(() => {
    return athleteData.getAthleteCalendarAssignments(athlete.id)
      .slice()
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [athleteData, athlete.id]);

  // Auto-open a specific session when `autoOpenSession` prop is set (e.g. coach clicked reference chip)
  useEffect(() => {
    if (!autoOpenSession) return;
    const key = `${autoOpenSession.date}::${autoOpenSession.sessionName ?? ''}`;
    if (autoOpenHandledRef.current === key) return;
    if (assignments.length === 0) return; // wait for assignments to load
    if (!sessionLogsLoaded) return; // wait for session logs so we can decide which sheet to open

    const { date, sessionName } = autoOpenSession;

    // Find the assignment that covers this date
    const assignment = assignments.find((a) => date >= a.startDate && date <= a.endDate);
    if (!assignment) return;

    // Find session index: prefer live schedule map, fall back to 0
    let sessionIndex = 0;
    const liveEntry = liveScheduleMap.get(date);
    if (liveEntry && sessionName) {
      const idx = liveEntry.sessions.findIndex((s) => s.sessionName === sessionName);
      if (idx >= 0) sessionIndex = idx;
    }

    autoOpenHandledRef.current = key;
    onAutoOpenHandled?.();
    setSelectedAssignmentId(assignment.id);

    // Prefer the completed session log if it exists (athlete has logged this session)
    // session_id format = "${assignment.id}-${date}-${sessionIndex}" (matches athleteScheduleSync)
    const logKey = `${assignment.id}-${date}-${sessionIndex}`;
    const completedLog = findSessionLog(sessionLogs, { id: logKey, name: sessionName }, date);
    if (completedLog) {
      setSelectedCompletedLog(completedLog);
      setCompletedSheetOpen(true);
    } else {
      setSelectedSessionInfo({ dayDate: date, sessionIndex, assignmentId: assignment.id });
      setSessionSheetOpen(true);
    }
  }, [autoOpenSession, assignments, liveScheduleMap, sessionLogs, sessionLogsLoaded, onAutoOpenHandled]);

  // Load live athlete_schedule from Supabase to reflect any session rearrangements.
  // Re-fetches whenever the athlete changes or connections finish loading.
  // Re-fetches whenever the athlete changes, connections finish loading, or the visible
  // date range changes. Scoped to calendarDateRange (typically 28 days for 4-week view)
  // instead of a fixed 150-day window so the payload stays small. Results are merged
  // into the existing map (not replaced) so navigating months doesn't flash empty.
  useEffect(() => {
    const connection = getConnectionForAthlete(athlete.id);
    if (!connection || connectionsLoading) return;
    if (calendarDateRange.length === 0) return;

    const from = format(calendarDateRange[0], 'yyyy-MM-dd');
    const to   = format(calendarDateRange[calendarDateRange.length - 1], 'yyyy-MM-dd');

    supabase
      .from('athlete_schedule')
      .select('id, date, sessions, intensity')
      .eq('athlete_connection_id', connection.id)
      .gte('date', from)
      .lte('date', to)
      .then(({ data }) => {
        if (!data) { setLiveScheduleLoaded(true); return; }
        // Cast broadly — we capture all fields that mobile coach can edit.
        type RawSession = {
          id: string; name: string; exerciseCount: number; intensity?: string; notes?: string;
          exercises?: LiveScheduleExercise[]; mobileRearranged?: boolean; originalDate?: string;
        };
        setLiveScheduleMap(prev => {
          const next = new Map(prev);
          data.forEach((row: Record<string, unknown>) => {
            const dateStr = row.date as string;
            // Skip dates the coach explicitly cleared this session —
            // prevents a stale Supabase row from re-populating the map
            // before the DELETE has committed (race condition).
            if (clearedDatesRef.current.has(dateStr)) return;
            const rawSessions = (row.sessions as RawSession[]) ?? [];
            next.set(dateStr, {
              rowId: row.id as string,
              rowIntensity: row.intensity as string | null,
              sessions: rawSessions.map(s => ({
                id: s.id,
                sessionName: s.name,
                exerciseCount: s.exerciseCount ?? 0,
                intensity: s.intensity ?? null,
                notes: s.notes,
                exercises: (s.exercises ?? []) as LiveScheduleExercise[],
                ...(s.mobileRearranged ? { movedInApp: true, ...(s.originalDate ? { originalDate: s.originalDate } : {}) } : {}),
              })),
            });
          });
          return next;
        });
        setLiveScheduleLoaded(true);
      }, (err: unknown) => {
        // A failed request must not keep the loading overlay up forever
        console.error('[calendar] athlete schedule load failed', err);
        setLiveScheduleLoaded(true);
      });
  }, [athlete.id, connectionsLoading, getConnectionForAthlete, calendarDateRange, liveScheduleVersion]);

  // Editing hook — must be declared before any useEffect that references editing in
  // its dependency array, AND before useAthleteAIContext which references editing.exerciseDistribution.
  // The plans are loaded from Supabase first (assignmentPlanStore) — until then no assignment is
  // opened, so the calendar never starts from (or syncs) a stale or missing local copy
  const editing = useAthleteCalendarEditing(plansReady ? selectedAssignmentId : null, assignments);

  // Sections reordered in the mobile coach app: the plan takes the order over, so the desktop shows
  // it too and the next sync keeps it (before, the next desktop sync put the old order back)
  const applySectionOrderFromApp = editing.applySectionOrderFromApp;
  useEffect(() => {
    if (editing.isInitializing || !selectedAssignmentId) return;
    const planDates = new Set(editing.trainingDays.map(td => td.date));
    for (const [date, entry] of liveScheduleMap) {
      if (!planDates.has(date)) continue;
      entry.sessions.forEach((session, sIdx) => {
        const exs = session.exercises ?? [];
        if (!exs.some(ex => ex.sectionOrderFromApp)) return;
        const ranks = new Map<string, number>();
        for (const ex of exs) {
          if (ex.sectionId && ex.sectionOrder !== undefined && !ranks.has(ex.sectionId)) ranks.set(ex.sectionId, ex.sectionOrder);
        }
        if (ranks.size < 2) return;
        applySectionOrderFromApp(date, sIdx, [...ranks.keys()].sort((a, b) => ranks.get(a)! - ranks.get(b)!));
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveScheduleMap, editing.isInitializing, selectedAssignmentId, applySectionOrderFromApp]);

  // Another coach changed a plan of this athlete (live refresh), or a save of this tab was refused
  // because they had saved first: the calendar shows their version (assignmentPlanStore)
  const planIdsRef = useRef<Set<string>>(new Set());
  planIdsRef.current = new Set(assignments.map(a => a.id));
  const openPlanRef = useRef<{ id: string | null; reload: (discardPending: boolean) => boolean }>({ id: null, reload: () => false });
  openPlanRef.current = { id: selectedAssignmentId, reload: editing.reloadOpenAssignment };
  useEffect(() => onAssignmentPlansChanged(({ ids, conflict }) => {
    const mine = ids.filter(id => planIdsRef.current.has(id));
    if (mine.length === 0) return;
    setAssignmentDataCache(prev => {
      const next = { ...prev };
      mine.forEach(id => {
        try {
          const raw = localStorage.getItem(`athlete-assignment-${id}`);
          if (raw) next[id] = JSON.parse(raw);
        } catch { /* keeps the copy shown */ }
      });
      return next;
    });
    const open = openPlanRef.current;
    if (open.id && mine.includes(open.id)) open.reload(conflict);
    // Their changes reached the athlete app too
    setLiveScheduleVersion(v => v + 1);
    if (conflict) {
      toast({
        title: 'Another coach changed this plan meanwhile',
        description: 'Their latest version is shown now — your last change was not saved. Please make it again.',
        variant: 'destructive',
        duration: 12000,
      });
    }
  }), [toast]);

  // ── Edit lock (lib/athleteLock, item 'calendar'): while a coach changes this calendar — from the
  // first change until 2 minutes after the last one, or until they leave it — the other coaches
  // look through it (view only); owners can take over. Without the SQL: no lock, and saves are
  // still never overwritten (assignmentPlanStore).
  const { isOwner } = useOrgCoaches();
  const lockHolders = useAthleteLockHolders(athlete.id, user?.id);
  // Who is editing as far as this tab knows: whoever took the lock from me (until the next check
  // says more) — and not the coach I just took over from (the next check no longer lists them)
  const [lockLostTo, setLockLostTo] = useState<string | null>(null);
  const [tookOverFrom, setTookOverFrom] = useState<string | null>(null);
  useEffect(() => { setTookOverFrom(null); setLockLostTo(null); }, [lockHolders]);
  const holderName = lockHolders.get('calendar') ?? null;
  const calendarEditor = (holderName && holderName !== tookOverFrom ? holderName : null) ?? lockLostTo;
  // Changing: from a save of this tab until 2 minutes after the last one
  const [changeTick, setChangeTick] = useState(0);
  const [changing, setChanging] = useState(false);
  // (a ref: a plan opened again resets lastSavedAt — that must not keep the lock forever)
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!editing.lastSavedAt && changeTick === 0) return;
    setChanging(true);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    idleTimerRef.current = setTimeout(() => setChanging(false), 2 * 60_000);
  }, [editing.lastSavedAt, changeTick]);
  useEffect(() => () => { if (idleTimerRef.current) clearTimeout(idleTimerRef.current); }, []);
  useEffect(() => {
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    setChanging(false);
    setChangeTick(0);
  }, [athlete.id]);
  const { lostTo } = useAthleteEditSession(athlete.id, 'calendar', changing && !calendarEditor);
  useEffect(() => {
    if (!lostTo) return;
    setLockLostTo(lostTo);
    setChanging(false);
    toast({
      title: `${lostTo} is editing this calendar`,
      description: "You can look through it — changes are possible again once they're done.",
      duration: 12000,
    });
    void refreshAssignmentPlans();
  }, [lostTo, toast]);
  // While another coach edits, their changes come in every 15 s; once they're done, at once
  const prevEditorRef = useRef<string | null>(null);
  useEffect(() => {
    const was = prevEditorRef.current;
    prevEditorRef.current = calendarEditor;
    if (!calendarEditor) {
      if (was) void refreshAssignmentPlans();
      return;
    }
    const timer = setInterval(() => { void refreshAssignmentPlans(); }, 15_000);
    return () => clearInterval(timer);
  }, [calendarEditor]);
  // The athlete app's copy (sessions, their notes, mobile edits) as other coaches change it: reloaded
  // every 30 s while the calendar is shown (15 s while another coach edits) and when the app comes
  // to the front — live updates alone didn't always arrive (e.g. another coach's session notes,
  // which change only the app copy, not the plan). Not while this tab is changing the calendar
  // itself (its own sync reloads the days it wrote).
  useEffect(() => {
    if (changing) return;
    const reload = () => { if (document.visibilityState === 'visible') setLiveScheduleVersion(v => v + 1); };
    const timer = setInterval(reload, calendarEditor ? 15_000 : 30_000);
    window.addEventListener('focus', reload);
    return () => { clearInterval(timer); window.removeEventListener('focus', reload); };
  }, [changing, calendarEditor]);

  const [takingOver, setTakingOver] = useState(false);
  const takeOverCalendar = async () => {
    setTakingOver(true);
    try {
      const r = await lockAthlete(athlete.id, 'calendar', true);
      if (!r.acquired) {
        toast({ title: 'Could not take over', description: 'Please try again in a moment.', variant: 'destructive' });
        return;
      }
      // Their latest version first, then it's mine to change
      await refreshAssignmentPlans();
      setTookOverFrom(holderName);
      setLockLostTo(null);
      setChangeTick(t => t + 1);
    } finally {
      setTakingOver(false);
    }
  };

  // An exercise renamed in its library while this plan wasn't open: the plan takes the current name
  // (the open plan follows renames directly). Waits for the libraries and the plan to be loaded.
  const { libraries: exerciseLibraries, isLoading: librariesLoading } = useCustomLibraries();
  const { syncExerciseNames } = editing;
  useEffect(() => {
    if (librariesLoading || editing.isInitializing || !selectedAssignmentId) return;
    const nameById = new Map<string, string>();
    exerciseLibraries.forEach(lib => {
      const nameColumnId = getNameColumnId(lib);
      if (!nameColumnId) return;
      lib.exercises.forEach(ex => {
        const name = ex.data?.[nameColumnId];
        if (typeof name === 'string' && name.trim() !== '') nameById.set(ex.id, name);
      });
    });
    syncExerciseNames(nameById);
  }, [librariesLoading, editing.isInitializing, selectedAssignmentId, exerciseLibraries, syncExerciseNames]);

  // When the master planner is active, load the FULL assignment date range into
  // liveScheduleMap so mobile-created plans (whose editing state has no exercises)
  // can show session names and counts across all weeks, not just the current window.
  useEffect(() => {
    if (viewMode !== 'master') return;
    if (!editing.selectedAssignment) return;
    const connection = getConnectionForAthlete(athlete.id);
    if (!connection || connectionsLoading) return;

    const from = editing.selectedAssignment.startDate.substring(0, 10);
    const to   = editing.selectedAssignment.endDate.substring(0, 10);

    supabase
      .from('athlete_schedule')
      .select('id, date, sessions, intensity')
      .eq('athlete_connection_id', connection.id)
      .gte('date', from)
      .lte('date', to)
      .then(({ data }) => {
        // Opened straight into the Master Planner: the calendar's own load (by visible dates) never
        // runs here — this one ends the loading overlay's wait
        setLiveScheduleLoaded(true);
        if (!data) return;
        type RawSession = {
          id: string; name: string; exerciseCount: number; intensity?: string; notes?: string;
          exercises?: LiveScheduleExercise[]; mobileRearranged?: boolean; originalDate?: string;
        };
        setLiveScheduleMap(prev => {
          const next = new Map(prev);
          (data as Record<string, unknown>[]).forEach(row => {
            const dateStr = row.date as string;
            if (clearedDatesRef.current.has(dateStr)) return;
            const rawSessions = (row.sessions as RawSession[]) ?? [];
            next.set(dateStr, {
              rowId: row.id as string,
              rowIntensity: row.intensity as string | null,
              sessions: rawSessions.map(s => ({
                id: s.id,
                sessionName: s.name,
                exerciseCount: s.exerciseCount ?? 0,
                intensity: s.intensity ?? null,
                notes: s.notes,
                exercises: (s.exercises ?? []) as LiveScheduleExercise[],
                ...(s.mobileRearranged ? { movedInApp: true, ...(s.originalDate ? { originalDate: s.originalDate } : {}) } : {}),
              })),
            });
          });
          return next;
        });
      }, (err: unknown) => {
        console.error('[calendar] athlete schedule load failed (Master Planner)', err);
        setLiveScheduleLoaded(true);
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode, editing.selectedAssignment?.id, athlete.id, connectionsLoading, getConnectionForAthlete]);

  // The Master Planner of an athlete without any program: nothing of the app to wait for
  useEffect(() => {
    if (viewMode !== 'master' || assignments.length > 0) return;
    setLiveScheduleLoaded(true);
    setSessionLogsLoaded(true);
  }, [viewMode, assignments.length]);

  // Realtime subscription — update liveScheduleMap whenever athlete_schedule rows change
  // so desktop reflects mobile coach saves without needing a page reload.
  useEffect(() => {
    const connection = getConnectionForAthlete(athlete.id);
    if (!connection || connectionsLoading) return;

    // Helper: build a LiveScheduleEntry from a raw Supabase row.
    const buildLiveEntry = (row: Record<string, unknown>): LiveScheduleEntry => {
      type RawSession = {
        id: string; name: string; exerciseCount: number; intensity?: string; notes?: string;
        exercises?: LiveScheduleExercise[]; mobileRearranged?: boolean; originalDate?: string;
      };
      const rawSessions = (row.sessions as RawSession[]) ?? [];
      return {
        rowId: row.id as string,
        rowIntensity: row.intensity as string | null,
        sessions: rawSessions.map(s => ({
          id: s.id,
          sessionName: s.name,
          exerciseCount: s.exerciseCount ?? 0,
          intensity: s.intensity ?? null,
          notes: s.notes,
          exercises: (s.exercises ?? []) as LiveScheduleExercise[],
          ...(s.mobileRearranged ? { movedInApp: true, ...(s.originalDate ? { originalDate: s.originalDate } : {}) } : {}),
        })),
      };
    };

    const channel = supabase
      .channel(`athlete_schedule_live_${connection.id}`)
      .on(
        'postgres_changes' as any,
        {
          // Listen to both UPDATE (mobile coach save) and INSERT (post auto-sync upsert)
          event: '*',
          schema: 'public',
          table: 'athlete_schedule',
          filter: `athlete_connection_id=eq.${connection.id}`,
        },
        (payload: { eventType: string; new: Record<string, unknown>; old?: Record<string, unknown> }) => {
          if (payload.eventType === 'DELETE') {
            // A deleted row (assignment deleted, day cleared, re-sync) must not keep showing its
            // sessions — the payload carries only the row id, so match on that
            const deletedId = payload.old?.id as string | undefined;
            if (!deletedId) return;
            setLiveScheduleMap(prev => {
              let hit = false;
              const next = new Map(prev);
              prev.forEach((entry, date) => { if (entry.rowId === deletedId) { next.delete(date); hit = true; } });
              return hit ? next : prev;
            });
            return;
          }
          const row = payload.new;
          const dateStr = row.date as string;
          // Skip dates the coach explicitly cleared this session — prevents
          // an auto-sync UPSERT event for a neighbouring date from accidentally
          // re-adding a cleared date if Supabase batches inserts together, and
          // prevents the cleared row's own INSERT from re-populating the map
          // before the subsequent DELETE settles.
          if (clearedDatesRef.current.has(dateStr)) return;
          const entry = buildLiveEntry(row);
          setLiveScheduleMap(prev => {
            const next = new Map(prev);
            next.set(dateStr, entry);
            return next;
          });
        }
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [athlete.id, connectionsLoading, getConnectionForAthlete]);

  // RAG retrieval — re-query when athlete changes
  useEffect(() => {
    const sports = [...(athlete.sports ?? []), ...(!athlete.sports && athlete.sport ? [athlete.sport] : [])];
    const query = sports.length > 0
      ? `athlete training ${sports.join(' ')} session design performance monitoring`
      : 'athlete training session design performance monitoring';
    ragRetrieve(query).then(setRagContext);
  }, [ragRetrieve, athlete.id]);

  // Always-current snapshot of the editing hook's output. Updated every render so async
  // callbacks (e.g. buildAthleteFormulaData().then) can read fresh state instead of the
  // stale closure captured when the effect originally ran.
  const latestEditingRef = useRef(editing);
  latestEditingRef.current = editing;

  // Show a loading overlay while athlete data or plan data is still being fetched.
  // Also covers the brief window between athlete switch (selectedAssignmentId reset to null)
  // and the initialization effect picking the first assignment.
  // With an app connection it also waits for the athlete's schedule and session logs, so sessions
  // show as logged / in progress as soon as the overlay is gone (before, they switched a few seconds later)
  const hasAppConnection = !!getConnectionForAthlete(athlete.id);
  // The app's schedule and session logs only add status (done / in progress) — when a request hangs
  // (e.g. a stuck connection), the calendar shows after 8 s anyway and fills in when they arrive.
  // Before, the overlay could stay up forever ("Loading calendar..." after switching profile tabs).
  const waitingForAppData = hasAppConnection && (!sessionLogsLoaded || !liveScheduleLoaded);
  const [appDataWaitOver, setAppDataWaitOver] = useState(false);
  useEffect(() => {
    if (!waitingForAppData) { setAppDataWaitOver(false); return; }
    const t = setTimeout(() => {
      console.warn('[calendar] app data still loading after 8 s — showing the calendar anyway', { sessionLogsLoaded, liveScheduleLoaded });
      setAppDataWaitOver(true);
    }, 8000);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingForAppData]);
  const isCalendarLoading =
    !plansReady ||
    athleteData.isLoading ||
    editing.isInitializing ||
    (assignments.length > 0 && selectedAssignmentId === null) ||
    connectionsLoading ||
    (waitingForAppData && !appDataWaitOver);
  // Still loading after 15 s: what it waits for — in the console (F12), for the next time it happens
  useEffect(() => {
    if (!isCalendarLoading) return;
    const t = setTimeout(() => {
      console.warn('[calendar] still loading after 15 s', {
        plansReady, athletesLoading: athleteData.isLoading, planInitializing: editing.isInitializing,
        noAssignmentSelected: assignments.length > 0 && selectedAssignmentId === null,
        connectionsLoading, sessionLogsLoaded, liveScheduleLoaded,
      });
    }, 15000);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCalendarLoading]);

  // The calendar tab shown again (it stays mounted while hidden): reload schedule + session logs so
  // it never shows an outdated state — the overlay is up until both are back
  const wasActiveRef = useRef(isActive);
  useEffect(() => {
    const becameActive = isActive && !wasActiveRef.current;
    wasActiveRef.current = isActive;
    if (!becameActive || !getConnectionForAthlete(athlete.id)) return;
    setSessionLogsLoaded(false);
    setLiveScheduleLoaded(false);
    setSessionLogsVersion(v => v + 1);
    setLiveScheduleVersion(v => v + 1);
  }, [isActive, athlete.id, getConnectionForAthlete]);

  // Session logs written while the calendar is open (athlete finishes / comments) — reload them
  useEffect(() => {
    const connection = getConnectionForAthlete(athlete.id);
    if (!connection) return;
    const channel = supabase
      .channel(`session_logs_live_${connection.id}`)
      .on(
        'postgres_changes' as any,
        { event: '*', schema: 'public', table: 'athlete_session_logs', filter: `athlete_connection_id=eq.${connection.id}` },
        () => setSessionLogsVersion(v => v + 1),
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [athlete.id, getConnectionForAthlete]);

  // A desktop edit (move / delete / add a session): the days it changed show the plan, not the app
  // copy — the copy wins on its days, so a moved session stayed visible on its old day until the
  // sync and the reload after it were through. Runs before the browser paints (no flash) and only
  // for the days whose session count changed, so mobile edits on other days stay visible.
  const prevSplitRef = useRef<{ id: string | null; states: Record<string, number> } | null>(null);
  useLayoutEffect(() => {
    const cur = editing.daySplitStates;
    const prev = prevSplitRef.current;
    prevSplitRef.current = { id: selectedAssignmentId, states: cur };
    if (!prev || prev.id !== selectedAssignmentId || editing.isInitializing || editing.isMobileCreated) return;
    const changed = [...new Set([...Object.keys(prev.states), ...Object.keys(cur)])]
      .filter(d => (prev.states[d] ?? 0) !== (cur[d] ?? 0));
    if (changed.length === 0) return;
    setLiveScheduleMap(p => {
      let hit = false;
      const next = new Map(p);
      changed.forEach(d => { if (next.delete(d)) hit = true; });
      return hit ? next : p;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing.daySplitStates, selectedAssignmentId]);

  // Notes saved on the desktop (session window, master planner) → straight into the athlete app's
  // copy, where every coach's calendar reads them from (and the athlete sees them). Before, session
  // notes only stayed in this browser and never reached the app, and the app's older notes came
  // back on the next opening. Holds the sync lock, so a sync running at that moment can't put the
  // old notes back; a sync after it keeps them. A session not in the app yet gets them with its
  // first sync (this plan's stored session note, the plan's section notes).
  type AppScheduleSession = { notes?: string; exercises?: Array<{ sectionId?: string; sectionNotes?: string } & Record<string, unknown>> } & Record<string, unknown>;
  const saveNotesToApp = useCallback((dayDate: string, sessionIndex: number, notes: { session?: string; sections?: Record<string, string> }) => {
    // A change of the calendar: holds its edit lock like any other
    setChangeTick(t => t + 1);
    const connection = getConnectionForAthlete(athlete.id);
    if (!connection) return;
    let tries = 0;
    const run = async (): Promise<void> => {
      if (syncInProgressRef.current) {
        if (++tries <= 60) setTimeout(() => { void run(); }, 500);
        return;
      }
      syncInProgressRef.current = true;
      try {
        const { data: row, error } = await supabase.from('athlete_schedule').select('id, sessions')
          .eq('athlete_connection_id', connection.id).eq('date', dayDate).maybeSingle();
        if (error || !row) return;
        const sessions = [...(((row as { sessions: AppScheduleSession[] | null }).sessions) ?? [])];
        const session = sessions[sessionIndex];
        if (!session) return;
        sessions[sessionIndex] = {
          ...session,
          ...(notes.session !== undefined ? { notes: notes.session.trim() || undefined } : {}),
          exercises: (session.exercises ?? []).map(ex =>
            ex.sectionId && notes.sections && ex.sectionId in notes.sections
              ? { ...ex, sectionNotes: notes.sections[ex.sectionId].trim() || undefined }
              : ex),
        };
        const { error: saveError } = await supabase.from('athlete_schedule').update({ sessions }).eq('id', (row as { id: string }).id);
        if (saveError) {
          console.error('[notes] not saved to the athlete app:', saveError.message);
          toast({ title: 'Notes not sent to the athlete app', description: 'Please try again.', variant: 'destructive' });
          return;
        }
        await refreshLiveScheduleRange(connection.id, [dayDate]);
      } catch (e) {
        console.error('[notes] not saved to the athlete app:', e);
      } finally {
        finishSync();
      }
    };
    void run();
  }, [athlete.id, getConnectionForAthlete, refreshLiveScheduleRange, finishSync, toast]);

  // Master planner: a session's notes — stored for this plan (key with its id, read by the sync)
  // and sent to the app copy
  const handleSessionNotesChange = useCallback((dayDate: string, sessionIndex: number, comment: string) => {
    const mesoId = editing.trainingDays.find(td => td.date === dayDate)?.mesocycleId;
    if (mesoId && selectedAssignmentId) {
      const meta = readSessionMeta(mesoId, dayDate, sessionIndex, selectedAssignmentId);
      writeSessionMeta(mesoId, dayDate, sessionIndex, { ...meta, comments: comment }, selectedAssignmentId);
    }
    // In the plan (every coach sees it, also for an athlete without the app) and in the app copy
    editing.setSessionNote(dayDate, sessionIndex, comment);
    saveNotesToApp(dayDate, sessionIndex, { session: comment });
  }, [editing.trainingDays, editing.setSessionNote, selectedAssignmentId, saveNotesToApp]);
  // Master planner: a section's notes — in the plan and in the app copy
  const handleSectionNotesChange = useCallback((sectionId: string, comment: string) => {
    editing.handleSectionCommentChange(sectionId, comment);
    const section = editing.sessionSections.find(sec => sec.id === sectionId);
    if (section) saveNotesToApp(section.dayDate, section.sessionIndex, { sections: { [sectionId]: comment } });
  }, [editing.handleSectionCommentChange, editing.sessionSections, saveNotesToApp]);
  // A session's notes as the app copy has them (undefined: the app has no copy of the day / session)
  // — else as the plan has them (athlete without the app; undefined: the plan has none for the day)
  const sessionNoteOf = useCallback((dayDate: string, sessionIndex: number): string | undefined => {
    const session = liveScheduleMap.get(dayDate)?.sessions[sessionIndex];
    if (session) return session.notes ?? '';
    const planNotes = editing.trainingDays.find(td => td.date === dayDate)?.sessionNotes;
    return planNotes ? (planNotes[sessionIndex] ?? '') : undefined;
  }, [liveScheduleMap, editing.trainingDays]);

  // Auto-sync to athlete_schedule whenever the editing hook persists a change to localStorage.
  // This ensures manually-added sessions and exercises appear in the athlete app without
  // requiring a full plan re-assignment.
  useEffect(() => {
    if (!editing.lastSavedAt || !selectedAssignmentId) return;
    // Skip if the desktop has no exercise data to contribute.
    // Exception: if the coach has manually added sessions (some daySplitStates > 0), allow the
    // sync so that new sessions reach the mobile app and persist across navigation.
    const hasManualSessions = Object.values(editing.daySplitStates).some(v => v > 0);
    // Guard A: mobile-created flag — set when initializeFromAssignment runs (no localStorage key).
    // While exercises are still empty AND no sessions were manually added, refuse to sync.
    if (editing.isMobileCreated && editing.exerciseDistribution.length === 0 && !hasManualSessions) return;
    // Guard B: also skip if exercises are empty, no localStorage key exists, and no manual sessions.
    if (
      editing.exerciseDistribution.length === 0 &&
      !hasManualSessions &&
      !localStorage.getItem(`athlete-assignment-${selectedAssignmentId}`)
    ) return;
    // Guard C: skip if exercises are empty but training days exist — corrupted/partial snapshot.
    // Exception: manual sessions (daySplitStates > 0) are a valid reason to sync with no exercises.
    if (editing.exerciseDistribution.length === 0 && editing.trainingDays.length > 0 && !hasManualSessions) return;
    const connection = getConnectionForAthlete(athlete.id);
    if (!connection) {
      // Distinguish: connections still loading vs. athlete has no invite link
      if (!connectionsLoading) {
        console.warn('[autoSync] no connection found for athlete', athlete.id,
          '— schedule sync skipped. Open the athlete profile → Invite tab and create an invite link to enable app sync.');
      }
      return;
    }
    const assignment = editing.selectedAssignment;
    if (!assignment) return;
    // Mutex: skip if another sync is already running. The concurrent fires are all
    // triggered by the same editing state, so the one that proceeds syncs the correct data.
    if (syncInProgressRef.current) {
      console.log('[autoSync] deferred — sync already in progress');
      resyncRequestedRef.current = true;
      return;
    }
    syncInProgressRef.current = true;
    // The plan's days — reloaded from the athlete app after the sync (days it no longer has go)
    const syncedDates = editing.trainingDays.map(td => td.date);
    const ed = editing;
    const appMoves = pendingAppMovesRef.current.slice();
    // The plan is saved first: when another coach had saved it meanwhile, this copy is refused
    // (their version is loaded) — and must not reach the athlete app either
    flushAssignmentPlan(assignment.id).then(saved => {
      if (!saved) {
        // Their version replaced this one — its moves are gone with it
        pendingAppMovesRef.current = pendingAppMovesRef.current.slice(appMoves.length);
        return;
      }
      return syncAthleteSchedule(
        connection.id,
        assignment,
        ed.trainingDays,
        ed.exerciseDistribution,
        assignment.programName ?? 'Training Plan',
        ed.parameterValues,
        ed.sessionSections,
        toolboxData?.entries,
        ed.supersets,
        ed.sessionIntensities,
        enrichEvents(getEventsForAthlete(athlete.id)),
        // Pass cached formula data so formula-computed params (e.g. Weight = Intensity * e1RM)
        // are re-evaluated on every auto-save rather than only at assign time.
        athleteFormulaDataRef.current ?? undefined,
        appMoves,
      ).then(() => {
        pendingAppMovesRef.current = pendingAppMovesRef.current.slice(appMoves.length);
        return refreshLiveScheduleRange(connection.id, syncedDates);
      });
    }).catch(e => {
      console.error('[autoSync] ✗ sync failed:', e);
      // Show a toast once per mount so the coach knows something is wrong
      if (!syncErrorShownRef.current) {
        syncErrorShownRef.current = true;
        toast({
          title: 'Athlete schedule sync failed',
          description: e?.message ?? 'Check the browser console (F12) for details.',
          variant: 'destructive',
        });
      }
    }).finally(finishSync);
  // Re-run when a save completes, when connections finish loading (so a save that was
  // deferred due to "connections still loading" gets retried), or when a sync that was
  // deferred behind a running one is due.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing.lastSavedAt, connectionsLoading, resyncTick]);

  // Re-sync to athlete_schedule once per assignment when data finishes loading.
  // This ensures stale Supabase records (written before a code fix) are refreshed
  // even when the coach makes no edits that would trigger the auto-save path.
  useEffect(() => {
    if (!selectedAssignmentId) return;
    if (editing.isInitializing) return;
    if (!editing.selectedAssignment || editing.trainingDays.length === 0) return;
    if (connectionsLoading) return;
    if (loadSyncedRef.current.has(selectedAssignmentId)) return;

    // Skip if there is no localStorage snapshot for this assignment.
    // Assignments created on mobile never write a desktop localStorage entry,
    // so `initializeFromAssignment` is used and exerciseDistribution is empty.
    // Syncing an empty payload would DELETE the Supabase rows the mobile
    // assign-flow wrote, making the training calendar appear blank on next open.
    if (!localStorage.getItem(`athlete-assignment-${selectedAssignmentId}`)) return;

    // Skip if the snapshot exists but exerciseDistribution is empty while training
    // days are present — indicates a corrupted/partial snapshot. Exception: allow the
    // load-sync when the coach has manually added sessions (some daySplitStates > 0).
    if (editing.exerciseDistribution.length === 0 && editing.trainingDays.length > 0 &&
      !Object.values(editing.daySplitStates).some(v => v > 0)) return;

    const connection = getConnectionForAthlete(athlete.id);
    if (!connection) return;

    // If parameterValues is empty but the assignment has periodization-sourced
    // exercises, avoid overwriting correct Supabase data (written by the
    // assign-time sync) with an empty payload. Try to recover from the wizard's
    // active localStorage key first; skip entirely if recovery also fails.
    let loadSyncParamValues: typeof editing.parameterValues = editing.parameterValues;
    const hasPeriodizationExercises = editing.exerciseDistribution.some(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (ex) => (ex as any).parameterSource !== 'toolbox'
    );
    if (hasPeriodizationExercises && Object.keys(loadSyncParamValues).length === 0) {
      try {
        const localPvStr = localStorage.getItem('parameterValues');
        if (localPvStr) {
          const localPv = JSON.parse(localPvStr);
          if (localPv && Object.keys(localPv).length > 0) {
            // Only apply live wizard parameterValues when the wizard is showing the SAME
            // program that was assigned. All programs use generic "meso-1"/"meso-2" keys,
            // so mesocycle-ID intersection alone is not a reliable guard — it would always
            // match and contaminate the stored snapshot with values from a different program.
            const activeProgramId = localStorage.getItem('activeProgramId');
            const isSameProgram = activeProgramId && editing.selectedAssignment?.programId &&
              activeProgramId === editing.selectedAssignment.programId;
            if (isSameProgram) {
              loadSyncParamValues = localPv as typeof editing.parameterValues;
            }
          }
        }
      } catch {
        // ignore
      }

      if (Object.keys(loadSyncParamValues).length === 0) {
        return;
      }
    }

    // Mutex: if an auto-sync is already running, skip and let it complete.
    // Don't add to loadSyncedRef so this fires again on the next dep change (a
    // connectionsLoading toggle), by which time the auto-sync should be done.
    if (syncInProgressRef.current) {
      console.log('[loadSync] skipped — sync in progress, will retry');
      return;
    }
    syncInProgressRef.current = true;
    loadSyncedRef.current.add(selectedAssignmentId);

    // Build athlete formula data (e1RM, biometrics, perf params) once per load so
    // isCalculated formula params (e.g. Weight = Intensity * e1RM) are pre-computed.
    // Cache the result in athleteFormulaDataRef so subsequent auto-syncs can reuse it
    // without hitting Supabase again on every keystroke.
    buildAthleteFormulaData().then(formulaData => {
      athleteFormulaDataRef.current = formulaData;
      console.log(`[loadSync] formula data built: e1RM for ${formulaData.e1RMByExercise.size} exercise(s)`);
      // Use latestEditingRef.current instead of the stale closure. The formula build
      // takes two Supabase round-trips; during that time the user may add sessions,
      // so the closure's editing.trainingDays would be stale and would overwrite the
      // correct Supabase data that the autoSync already wrote.
      const e = latestEditingRef.current;
      syncAthleteSchedule(
        connection.id,
        e.selectedAssignment!,
        e.trainingDays,
        e.exerciseDistribution,
        e.selectedAssignment?.programName ?? 'Training Plan',
        loadSyncParamValues,
        e.sessionSections,
        toolboxData?.entries,
        e.supersets,
        e.sessionIntensities,
        enrichEvents(getEventsForAthlete(athlete.id)),
        formulaData,
      ).catch(err => console.error('[loadSync] ✗ sync failed:', err))
        .finally(finishSync);
    }).catch(e => {
      // Formula data build failed — still sync without it (formula cols stay as "Auto")
      console.warn('[loadSync] formula data build failed, syncing without it:', e);
      const ed = latestEditingRef.current;
      syncAthleteSchedule(
        connection.id,
        ed.selectedAssignment!,
        ed.trainingDays,
        ed.exerciseDistribution,
        ed.selectedAssignment?.programName ?? 'Training Plan',
        loadSyncParamValues,
        ed.sessionSections,
        toolboxData?.entries,
        ed.supersets,
        ed.sessionIntensities,
        enrichEvents(getEventsForAthlete(athlete.id)),
      ).catch(e2 => console.error('[loadSync] ✗ sync failed:', e2))
        .finally(finishSync);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAssignmentId, editing.isInitializing, editing.trainingDays.length, connectionsLoading]);

  // Wrappers that save the event AND immediately patch the athlete_schedule row so
  // the athlete app sees the new test/event without a full plan re-sync.
  const handleAddCalendarEvent = useCallback(async (
    athleteId: string,
    eventPayload: Omit<import('@/hooks/useCalendarEvents').CalendarEvent, 'id'>,
  ) => {
    const newEvent = await addCalendarEvent(athleteId, eventPayload);
    const connection = getConnectionForAthlete(athlete.id);
    if (!connection) return;
    // Every day of the event (rest days get a row of their own)
    await patchScheduleEvents(connection.id, { upsert: enrichEvents([newEvent]) })
      .catch(e => console.error('[calendar] event → app schedule failed', e));
  }, [addCalendarEvent, getConnectionForAthlete, athlete.id, enrichEvents]);

  const handleDeleteCalendarEvent = useCallback(async (athleteId: string, eventId: string) => {
    // Find the event to get its date before deleting
    const allEvents = getEventsForAthlete(athleteId);
    const ev = allEvents.find(e => e.id === eventId);
    await deleteCalendarEvent(athleteId, eventId);

    if (!ev) return;
    const connection = getConnectionForAthlete(athlete.id);
    if (!connection) return;
    await patchScheduleEvents(connection.id, { remove: [ev] })
      .catch(e => console.error('[calendar] event removal → app schedule failed', e));
  }, [deleteCalendarEvent, getConnectionForAthlete, getEventsForAthlete, athlete.id]);

  // Athlete-specific AI context
  // Anamnesis (answers, notes, AI summary) — the calendar assistant takes health status into account too
  const anamnesisAIContext = useAnamnesisAIContext(athlete.id);
  // Recent session feedback for the AI: athlete feedback, exercise comments, coach remarks (8 weeks)
  const [sessionFeedback, setSessionFeedback] = useState<SessionFeedbackEntry[]>([]);
  useEffect(() => {
    const connection = getConnectionForAthlete(athlete.id);
    if (!connection) { setSessionFeedback([]); return; }
    let cancelled = false;
    const since = format(new Date(Date.now() - 56 * 86400000), 'yyyy-MM-dd');
    const query = (columns: string) => supabase
      .from('athlete_session_logs')
      .select(columns)
      .eq('athlete_connection_id', connection.id)
      .not('completed_at', 'is', null)
      .gte('date', since)
      .order('date', { ascending: false });
    (async () => {
      const res = await selectWithOptionalColumns(query, 'id, date, session_name, borg_rating, comment', ['started_by', 'exercise_comments']);
      const rows = (res.data ?? []) as unknown as Array<Record<string, unknown>>;
      const remarks = await fetchCoachRemarks(rows.map(r => r.id as string));
      if (cancelled) return;
      setSessionFeedback(rows.map(r => ({
        date: r.date as string,
        sessionName: (r.session_name as string) ?? 'Session',
        borg: (r.borg_rating as number | null) ?? null,
        feedback: typeof r.comment === 'string' && r.comment.trim() ? r.comment.trim() : undefined,
        exerciseComments: parseExerciseComments(r.exercise_comments).map(c => ({ exerciseName: c.exerciseName, text: c.text, byCoach: c.author === 'coach' })),
        coachRemark: (() => { const rm = remarks.get(r.id as string); return rm ? remarksAsText(rm) : undefined; })(),
      })).filter(f => f.feedback || f.exerciseComments.length > 0 || f.coachRemark));
    })();
    return () => { cancelled = true; };
  }, [athlete.id, getConnectionForAthlete, completedSheetOpen]);

  const athleteAIContext = useAthleteAIContext({
    athlete,
    sessionFeedback,
    performanceParameters: athleteData.athletePerformanceParameters.filter(p => p.athleteId === athlete.id),
    assignments,
    calendarEvents: getEventsForAthlete(athlete.id),
    programs,
    parametersData: parametersData ?? null,
    exerciseDistribution: editing.exerciseDistribution,
  });

  // AI apply handler — intensity changes can be applied directly; session-level
  // actions should be triggered from within the session sheet
  const handleAIApply = useCallback((action: ApplySuggestion) => {
    if (action.type === 'set_day_intensity') {
      editing.handleDayIntensityChange(action.dayDate, action.intensity as IntensityLevel);
    } else if (action.type === 'set_session_intensity') {
      editing.handleSessionIntensityChange(action.dayDate, action.sessionIndex, action.intensity as IntensityLevel);
    } else if (action.type === 'set_exercise_params') {
      // Apply parameter overrides (sets/reps/intensity/etc.) directly from the calendar.
      // handleParameterChange persists to parameterValues so the change is visible
      // when the session sheet opens, enabling bulk changes across many sessions.
      Object.entries(action.params).forEach(([paramName, value]) => {
        editing.handleParameterChange(
          action.dayDate,
          action.sessionIndex,
          action.methodId,
          '',
          paramName,
          value,
        );
      });
    } else if (action.type === 'set_exercise_param_override') {
      // Per-exercise overrides: update parameterOverrides on the specific ExerciseDistribution entry
      editing.setExerciseDistribution(prev =>
        prev.map(ex => {
          const match = action.entries.find(
            e => e.exerciseId === ex.exerciseId && e.dayDate === ex.dayDate && e.sessionIndex === ex.sessionIndex
          );
          if (!match) return ex;
          return { ...ex, parameterOverrides: { ...(ex.parameterOverrides ?? {}), ...match.params } };
        })
      );
      const names = [...new Set(action.entries.map(e => e.exerciseName))];
      const count = action.entries.length;
      toast({ title: `Per-exercise overrides applied`, description: `${names.join(', ')} — ${count} slot${count !== 1 ? 's' : ''} updated` });
    } else {
      toast({
        title: 'Open the session to apply',
        description: 'Click on a session first, then use the AI assistant from within it for this type of change.',
      });
    }
  }, [editing, toast]);

  // Store a map of assignment ID -> stored program data for quick lookups
  const [assignmentDataCache, setAssignmentDataCache] = useState<Record<string, any>>({});
  
  // Load assignment data from localStorage for all assignments
  useEffect(() => {
    if (assignments.length === 0) {
      if (Object.keys(assignmentDataCache).length > 0) {
        setAssignmentDataCache({});
      }
      return;
    }
    
    const cache: Record<string, any> = {};
    let hasNewData = false;

    if (!plansReady) return;
    assignments.forEach(assignment => {
      // Check if already cached
      if (assignmentDataCache[assignment.id]) {
        cache[assignment.id] = assignmentDataCache[assignment.id];
        return;
      }

      // New assignment ID not yet in cache — mark as new regardless of localStorage
      hasNewData = true;

      const storageKey = `athlete-assignment-${assignment.id}`;
      try {
        const savedData = localStorage.getItem(storageKey);
        if (savedData) {
          cache[assignment.id] = JSON.parse(savedData);
        }
      } catch (e) {
        // Ignore parse errors
      }
    });

    // Only update if we found new data
    if (hasNewData || Object.keys(cache).length !== Object.keys(assignmentDataCache).length) {
      setAssignmentDataCache(cache);
    }
  }, [assignments, plansReady]); // intentionally exclude assignmentDataCache to prevent infinite loop

  // Reset selected assignment whenever the viewed athlete changes so stale plan
  // data from the previous athlete never bleeds through.
  useEffect(() => {
    setSelectedAssignmentId(null);
    // The previous athlete's app days must go too: the schedule fetch MERGES into this map, so
    // their sessions stayed on every day the new athlete has no row of her own (e.g. another
    // athlete's Monday session shown — and then saved — in this athlete's plan)
    setLiveScheduleMap(new Map());
    clearedDatesRef.current = new Set();
  }, [athlete.id]);

  // Initialize selected assignment when assignments change
  useEffect(() => {
    if (assignments.length > 0 && !selectedAssignmentId) {
      setSelectedAssignmentId(assignments[0].id);
    }
  }, [assignments, selectedAssignmentId]);

  /**
   * Session logs (started / finished) are linked to a session by "${assignmentId}-${date}-${index}".
   * When sessions are removed, unlink their logs — kept as history, but renamed so a session that
   * later takes the same date/position doesn't inherit "In progress" / "Done". When one session of
   * a day is removed, the logs of the sessions after it move up one position with them.
   * `fromIndexByDate`: new sessions are about to be created from that position on (program merged
   * in, session added) — any log still sitting there belongs to a session removed earlier.
   */
  const unlinkSessionLogs = useCallback(async (
    dates: string[],
    removedIndex?: number,
    fromIndexByDate?: Record<string, number>,
  ) => {
    const connection = getConnectionForAthlete(athlete.id);
    if (!connection || dates.length === 0) return;
    const { data, error } = await supabase
      .from('athlete_session_logs')
      .select('id, date, session_id')
      .eq('athlete_connection_id', connection.id)
      .in('date', dates);
    if (error || !data || data.length === 0) return;
    const stamp = Date.now().toString(36);
    const updates: Array<{ id: string; session_id: string; order: number }> = [];
    for (const row of data) {
      const sid = row.session_id as string | null;
      if (!sid || sid.includes('~removed-')) continue;
      const m = sid.match(/^(.*)-(\d+)$/);
      const idx = m ? Number(m[2]) : -1;
      if (fromIndexByDate) {
        const from = fromIndexByDate[row.date as string];
        if (from !== undefined && m && idx >= from) {
          updates.push({ id: row.id as string, session_id: `${sid}~removed-${stamp}`, order: -1 });
        }
        continue;
      }
      if (removedIndex === undefined || idx === removedIndex) {
        updates.push({ id: row.id as string, session_id: `${sid}~removed-${stamp}`, order: -1 });
      } else if (m && idx > removedIndex) {
        updates.push({ id: row.id as string, session_id: `${m[1]}-${idx - 1}`, order: idx });
      }
    }
    // Unlink first, then move later sessions up in position order
    updates.sort((a, b) => a.order - b.order);
    for (const u of updates) {
      const { error: updErr } = await supabase
        .from('athlete_session_logs')
        .update({ session_id: u.session_id })
        .eq('id', u.id);
      if (updErr) console.warn('[unlinkSessionLogs] could not update log', u.id, updErr.message);
    }
    if (updates.length > 0) setSessionLogsVersion(v => v + 1);
  }, [getConnectionForAthlete, athlete.id]);

  /**
   * A session moved to another day: its logs (started / finished workout — RPE, duration, sets) go
   * with it. Before, they stayed on the old date and place, so the session that took that place
   * showed them (two swapped sessions showed each other's RPE). See sessionLogLinkAfterMove.
   */
  const moveSessionLogs = useCallback(async (mv: SessionMove) => {
    // Shown at once …
    setSessionLogs(prev => {
      let changed = false;
      const next = new Map<string, CoachSessionLog>();
      prev.forEach((log, id) => {
        const link = sessionLogLinkAfterMove(id, mv);
        if (!link) { next.set(id, log); return; }
        changed = true;
        if (link === 'unlink') return;
        next.set(link.sessionId, { ...log, session_id: link.sessionId, date: link.date ?? log.date });
      });
      return changed ? next : prev;
    });
    // … and saved
    const connection = getConnectionForAthlete(athlete.id);
    if (!connection) return;
    const { data, error } = await supabase
      .from('athlete_session_logs')
      .select('id, date, session_id')
      .eq('athlete_connection_id', connection.id)
      .or(`date.in.(${mv.sourceDate},${mv.destDate}),session_id.like.*-${mv.sourceDate}-*,session_id.like.*-${mv.destDate}-*`);
    if (error || !data || data.length === 0) return;
    const stamp = Date.now().toString(36);
    const unlinks: Array<{ id: string; session_id: string }> = [];
    const moves: Array<{ id: string; session_id: string; date?: string }> = [];
    for (const row of data as Array<{ id: string; session_id: string | null }>) {
      const link = row.session_id ? sessionLogLinkAfterMove(row.session_id, mv) : null;
      if (link === 'unlink') unlinks.push({ id: row.id, session_id: `${row.session_id}~removed-${stamp}` });
      else if (link) moves.push({ id: row.id, session_id: link.sessionId, ...(link.date ? { date: link.date } : {}) });
    }
    for (const { id, ...patch } of [...unlinks, ...moves]) {
      const { error: updErr } = await supabase.from('athlete_session_logs').update(patch).eq('id', id);
      if (updErr) console.warn('[moveSessionLogs] could not update log', id, updErr.message);
    }
    if (unlinks.length + moves.length > 0) setSessionLogsVersion(v => v + 1);
  }, [getConnectionForAthlete, athlete.id]);

  // Wrapper: clear day in editing state AND patch assignmentDataCache so non-selected
  // assignment rendering (cache path) immediately reflects the cleared state.
  // Optimistic wrapper: remove the session from liveScheduleMap immediately so
  // the calendar reflects the deletion without waiting for autoSync → realtime.
  const handleDeleteSession = useCallback((dayDate: string, sessionIndex: number) => {
    // Check if this will be the last session — if so, mark the day as cleared
    // to prevent the poll/realtime from re-populating liveScheduleMap before
    // the auto-sync DELETE reaches Supabase.
    const currentSessions = editing.daySplitStates[dayDate] ?? 1;
    const willClearDay = currentSessions <= 1;
    if (willClearDay) {
      clearedDatesRef.current.add(dayDate);
      // Allow the cleared-date guard to expire after 10 seconds so the day
      // can be re-populated if the coach adds a session again.
      setTimeout(() => { clearedDatesRef.current.delete(dayDate); }, 10000);
    }
    setLiveScheduleMap(prev => {
      const entry = prev.get(dayDate);
      if (!entry) return prev;
      const newSessions = entry.sessions.filter((_, idx) => idx !== sessionIndex);
      const next = new Map(prev);
      // Fully remove the entry when the last session is deleted so the day
      // doesn't remain in the map with an empty sessions array (which would
      // keep the "liveEntry !== undefined" override firing in rendering).
      if (newSessions.length === 0) {
        next.delete(dayDate);
      } else {
        next.set(dayDate, { ...entry, sessions: newSessions });
      }
      return next;
    });
    // For the last session, also delete the Supabase row directly so
    // mobile-created assignments (which skip auto-sync) are cleaned up.
    if (willClearDay) {
      const connection = getConnectionForAthlete(athlete.id);
      if (connection) {
        supabase
          .from('athlete_schedule')
          .delete()
          .eq('athlete_connection_id', connection.id)
          .eq('date', dayDate)
          .then(() => { /* ignore result — liveScheduleMap already cleared optimistically */ });
      }
    }
    editing.handleDeleteSession(dayDate, sessionIndex);
    void unlinkSessionLogs([dayDate], sessionIndex);
  }, [editing, getConnectionForAthlete, athlete.id, unlinkSessionLogs]);

  const handleClearDay = useCallback((dayDate: string) => {
    // Logged sessions on this day stay in the athlete's history but are unlinked (below), so
    // a session placed here later doesn't show as "In progress" / "Done".
    // Mark as cleared immediately so the poll/realtime guards kick in before
    // any async Supabase operation completes.
    clearedDatesRef.current.add(dayDate);
    setTimeout(() => { clearedDatesRef.current.delete(dayDate); }, 10000);

    editing.handleClearDay(dayDate);
    if (!selectedAssignmentId) return;
    setAssignmentDataCache(prev => {
      const current = prev[selectedAssignmentId];
      if (!current) return prev;
      return {
        ...prev,
        [selectedAssignmentId]: {
          ...current,
          daySplitStates: { ...(current.daySplitStates || {}), [dayDate]: 0 },
          trainingDays: (current.trainingDays || []).map((d: any) =>
            d.date === dayDate
              ? { ...d, sessions: 0, sessionNames: [], testNames: [], eventNames: [], isTestDay: false, isEventDay: false, intensity: 'off', isTrainingDay: false }
              : d
          ),
          exerciseDistribution: (current.exerciseDistribution || []).filter((ex: any) => ex.dayDate !== dayDate),
          sessionSections: (current.sessionSections || []).filter((s: any) => s.dayDate !== dayDate),
        },
      };
    });
    // Remove from liveScheduleMap immediately so the calendar reflects the clear
    // before auto-sync or Supabase realtime catches up.
    setLiveScheduleMap(prev => {
      const next = new Map(prev);
      next.delete(dayDate);
      return next;
    });
    // Also delete the Supabase row directly — mobile-created assignments skip
    // auto-sync entirely, so without this the row would never be cleaned up and
    // would reappear via the realtime subscription on the next mutation.
    const connection = getConnectionForAthlete(athlete.id);
    if (connection) {
      supabase
        .from('athlete_schedule')
        .delete()
        .eq('athlete_connection_id', connection.id)
        .eq('date', dayDate)
        .then(() => { /* ignore result — liveScheduleMap already cleared optimistically */ });
    }
    void unlinkSessionLogs([dayDate]);
    toast({ title: 'Day cleared' });
  }, [editing.handleClearDay, selectedAssignmentId, getConnectionForAthlete, athlete.id, toast, unlinkSessionLogs]);

  // Wrapper: clear week in editing state AND patch assignmentDataCache.
  const handleClearWeek = useCallback((weekStartDate: string) => {
    const [cy, cm, cd] = weekStartDate.split('-').map(Number);
    const startDateVal = new Date(cy, cm - 1, cd);
    const weekDates: string[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(startDateVal);
      d.setDate(d.getDate() + i);
      weekDates.push(format(d, 'yyyy-MM-dd'));
    }

    // Logged sessions stay in the athlete's history but are unlinked (below)
    const clearableDates = weekDates;

    // Atomic bulk clear — avoids the stale-closure bug that occurs when handleClearDay is
    // called in a loop.
    editing.handleClearDays(clearableDates);

    // Mark all clearable dates as cleared immediately so the poll/realtime guards
    // prevent stale Supabase rows from re-populating liveScheduleMap.
    clearableDates.forEach(date => {
      clearedDatesRef.current.add(date);
      setTimeout(() => { clearedDatesRef.current.delete(date); }, 10000);
    });

    if (!selectedAssignmentId) return;
    setAssignmentDataCache(prev => {
      const current = prev[selectedAssignmentId];
      if (!current) return prev;
      const clearedSplitStates = { ...(current.daySplitStates || {}) };
      clearableDates.forEach(date => { clearedSplitStates[date] = 0; });
      return {
        ...prev,
        [selectedAssignmentId]: {
          ...current,
          daySplitStates: clearedSplitStates,
          trainingDays: (current.trainingDays || []).map((d: any) =>
            clearableDates.includes(d.date)
              ? { ...d, sessions: 0, sessionNames: [], testNames: [], eventNames: [], isTestDay: false, isEventDay: false, intensity: 'off', isTrainingDay: false }
              : d
          ),
          exerciseDistribution: (current.exerciseDistribution || []).filter((ex: any) => !clearableDates.includes(ex.dayDate)),
          sessionSections: (current.sessionSections || []).filter((s: any) => !clearableDates.includes(s.dayDate)),
        },
      };
    });
    // Remove cleared dates from liveScheduleMap immediately.
    setLiveScheduleMap(prev => {
      const next = new Map(prev);
      clearableDates.forEach(date => next.delete(date));
      return next;
    });
    // Delete Supabase rows directly — needed for mobile-created assignments that skip auto-sync.
    const connection = getConnectionForAthlete(athlete.id);
    if (connection && clearableDates.length > 0) {
      supabase
        .from('athlete_schedule')
        .delete()
        .eq('athlete_connection_id', connection.id)
        .in('date', clearableDates)
        .then(() => { /* ignore result — liveScheduleMap already cleared optimistically */ });
    }
    void unlinkSessionLogs(clearableDates);
    toast({ title: 'Week cleared' });
  }, [editing.handleClearDays, selectedAssignmentId, toast, getConnectionForAthlete, athlete.id, unlinkSessionLogs]);

  // ── Clear day / week — one confirmation for both, optionally with the tests & events ─────────
  const [clearRequest, setClearRequest] = useState<{ kind: 'day' | 'week'; start: string; dates: string[] } | null>(null);
  const [clearEventsToo, setClearEventsToo] = useState(true);
  const requestClearDay = useCallback((dayDate: string) => {
    setClearEventsToo(true);
    setClearRequest({ kind: 'day', start: dayDate, dates: [dayDate] });
  }, []);
  const requestClearWeek = useCallback((weekStartDate: string) => {
    const start = new Date(weekStartDate + 'T12:00:00');
    const dates = Array.from({ length: 7 }, (_, i) => format(new Date(start.getTime() + i * 86400000), 'yyyy-MM-dd'));
    setClearEventsToo(true);
    setClearRequest({ kind: 'week', start: weekStartDate, dates });
  }, []);
  const clearRequestEvents = useMemo(
    // An event over several days goes only when all its days are cleared
    () => (clearRequest ? getEventsForAthlete(athlete.id).filter(e => clearRequest.dates.includes(e.date) && clearRequest.dates.includes(eventEndDate(e))) : []),
    [clearRequest, getEventsForAthlete, athlete.id],
  );
  const confirmClear = useCallback(async () => {
    if (!clearRequest) return;
    const { kind, start, dates } = clearRequest;
    const removeEvents = clearEventsToo && clearRequestEvents.length > 0;
    setClearRequest(null);
    if (kind === 'day') handleClearDay(start); else handleClearWeek(start);
    if (!removeEvents) return;
    const dateSet = new Set(dates);
    await deleteCalendarEventsWhere(athlete.id, e => dateSet.has(e.date));
    // The athlete app reads tests/events from the schedule rows — empty them on rows that remain
    const connection = getConnectionForAthlete(athlete.id);
    if (connection) {
      await supabase
        .from('athlete_schedule')
        .update({ events: [] })
        .eq('athlete_connection_id', connection.id)
        .in('date', dates);
    }
    toast({ title: `Removed ${clearRequestEvents.length} test${clearRequestEvents.length === 1 ? '' : 's'}/event${clearRequestEvents.length === 1 ? '' : 's'}` });
  }, [clearRequest, clearEventsToo, clearRequestEvents, handleClearDay, handleClearWeek, deleteCalendarEventsWhere, athlete.id, getConnectionForAthlete, toast]);


  // Build mesocycle from assignment for MasterPlannerGrid
  // All of the assignment's mesocycles — the Master Planner resolves each day's own mesocycle
  // (merged programs add mesocycles of their own)
  const mesocyclesFromAssignment = useMemo(() => {
    if (!editing.selectedAssignment) return [];
    return (editing.selectedAssignment.assignedMesocycles || []).map(meso => ({
      id: meso.id,
      name: meso.name,
      weeks: meso.weeks,
      sessionsPerWeek: meso.sessionsPerWeek,
      sessionLength: meso.sessionLength,
      startDate: parseDateStr(meso.startDate),
      endDate: parseDateStr(meso.endDate),
      duration: meso.duration,
      intensity: meso.intensity as any,
      microcycles: (meso.microcycles || []).map(m => ({
        id: m.id,
        name: m.name,
        duration: m.duration,
        intensity: m.intensity as any,
      })),
      trainingMethods: [],
      trainingQualities: meso.trainingQualities,
      allocatedSubGoals: meso.allocatedSubGoals,
    }));
  }, [editing.selectedAssignment]);

  const currentMesocycleFromAssignment = useMemo(() => {
    if (!editing.selectedAssignment) return undefined;
    
    const meso = (editing.selectedAssignment.assignedMesocycles || [])[0];
    if (!meso) return undefined;
    
    return {
      id: meso.id,
      name: meso.name,
      weeks: meso.weeks,
      sessionsPerWeek: meso.sessionsPerWeek,
      sessionLength: meso.sessionLength,
      startDate: parseDateStr(meso.startDate),
      endDate: parseDateStr(meso.endDate),
      duration: meso.duration,
      intensity: meso.intensity as any,
      microcycles: (meso.microcycles || []).map(m => ({
        id: m.id,
        name: m.name,
        duration: m.duration,
        intensity: m.intensity as any,
      })),
      trainingMethods: [],
      trainingQualities: meso.trainingQualities,
      allocatedSubGoals: meso.allocatedSubGoals,
    };
  }, [editing.selectedAssignment]);

  // ── Desktop changes show at once ──
  // Both views take a day's sessions from the athlete app's copy (athlete_schedule) — it carries what
  // the athlete or the coach app changed. But a session added, deleted, renamed or pasted here only
  // reaches that copy after save → sync → reload, a few seconds later. A day the coach changed here
  // shows the desktop's own sessions until the app's copy agrees again (at most 20 s).
  const isDesktopPlan = selectedAssignmentId !== null && !editing.isMobileCreated;
  /** Per date: the desktop's session structure (count, names, exercises per session) */
  const editingDaySignatures = useMemo(() => {
    const sigs = new Map<string, string>();
    if (!isDesktopPlan) return sigs;
    const counts = new Map<string, number[]>();
    for (const ex of editing.exerciseDistribution) {
      const list = counts.get(ex.dayDate) ?? [];
      list[ex.sessionIndex] = (list[ex.sessionIndex] ?? 0) + 1;
      counts.set(ex.dayDate, list);
    }
    const tdByDate = new Map(editing.trainingDays.map(td => [td.date, td]));
    const dates = new Set([...Object.keys(editing.daySplitStates), ...tdByDate.keys(), ...counts.keys()]);
    dates.forEach(date => {
      sigs.set(date, JSON.stringify([
        editing.daySplitStates[date] ?? null,
        tdByDate.get(date)?.sessionNames ?? null,
        counts.get(date) ?? null,
      ]));
    });
    return sigs;
  }, [isDesktopPlan, editing.exerciseDistribution, editing.trainingDays, editing.daySplitStates]);
  const [locallyChangedDates, setLocallyChangedDates] = useState<Map<string, number>>(new Map());
  const prevDaySignaturesRef = useRef<{ assignmentId: string | null; sigs: Map<string, string> } | null>(null);
  useEffect(() => {
    const prev = prevDaySignaturesRef.current;
    prevDaySignaturesRef.current = { assignmentId: selectedAssignmentId, sigs: editingDaySignatures };
    // The plan being loaded (or another plan picked) is no change of the coach's
    if (!prev || prev.assignmentId !== selectedAssignmentId || editing.isInitializing || prev.sigs.size === 0) return;
    const changed: string[] = [];
    editingDaySignatures.forEach((sig, date) => { if (prev.sigs.get(date) !== sig) changed.push(date); });
    prev.sigs.forEach((_, date) => { if (!editingDaySignatures.has(date)) changed.push(date); });
    if (changed.length === 0) return;
    const now = Date.now();
    setLocallyChangedDates(p => { const next = new Map(p); changed.forEach(d => next.set(d, now)); return next; });
  }, [editingDaySignatures, selectedAssignmentId, editing.isInitializing]);
  // Back to the app's copy once it has caught up (same sessions and names), or after 20 s at the latest
  useEffect(() => {
    if (locallyChangedDates.size === 0) return;
    const tdByDate = new Map(editing.trainingDays.map(td => [td.date, td]));
    const caughtUp = (date: string) => {
      const live = liveScheduleMap.get(date);
      const count = editing.daySplitStates[date] ?? tdByDate.get(date)?.sessions ?? 0;
      const names = tdByDate.get(date)?.sessionNames ?? [];
      // The app drops empty sessions at the end of a day — compare what it keeps
      const kept = Array.from({ length: count }, (_, i) => i);
      while (kept.length > 0 && !editing.exerciseDistribution.some(ex => ex.dayDate === date && ex.sessionIndex === kept[kept.length - 1])) kept.pop();
      if (!live) return kept.length === 0;
      return live.sessions.length === kept.length
        && kept.every(i => (live.sessions[i]?.sessionName ?? '') === (names[i] || `Session ${i + 1}`));
    };
    const now = Date.now();
    const stillPending = new Map([...locallyChangedDates].filter(([date, at]) => now - at < 20000 && !caughtUp(date)));
    if (stillPending.size !== locallyChangedDates.size) { setLocallyChangedDates(stillPending); return; }
    const t = setTimeout(() => setLocallyChangedDates(p => new Map([...p].filter(([, at]) => Date.now() - at < 20000))), 20500);
    return () => clearTimeout(t);
  }, [locallyChangedDates, liveScheduleMap, editing.trainingDays, editing.daySplitStates, editing.exerciseDistribution]);
  // Values edited in the coach phone app become the plan's own values of the exercise, so the
  // Master Planner, the session view and the athlete app show the same (each edit taken over once —
  // a later desktop edit of the exercise isn't overwritten by the same phone edit again)
  const adoptedAppEditsRef = useRef<Set<string>>(new Set());
  const adoptAppEdits = editing.adoptAppEdits;
  useEffect(() => {
    if (!isDesktopPlan || editing.isInitializing) return;
    const edits: Array<{ exerciseId: string; dayDate: string; values: Record<string, string | number>; notes?: string }> = [];
    liveScheduleMap.forEach((entry, date) => {
      entry.sessions.forEach(session => (session.exercises ?? []).forEach(lx => {
        if (!lx.mobileEdited || lx.mobileAdded || !lx.id) return;
        const values = lx.plannedParams ?? {};
        if (Object.keys(values).length === 0 && lx.notes === undefined) return;
        const key = `${selectedAssignmentId}|${lx.id}|${JSON.stringify(Object.entries(values).sort(([a], [b]) => a.localeCompare(b)))}|${lx.notes ?? ''}`;
        if (adoptedAppEditsRef.current.has(key)) return;
        adoptedAppEditsRef.current.add(key);
        edits.push({ exerciseId: lx.id, dayDate: date, values, notes: lx.notes });
      }));
    });
    if (edits.length > 0) adoptAppEdits(edits);
  }, [liveScheduleMap, isDesktopPlan, editing.isInitializing, selectedAssignmentId, adoptAppEdits]);

  // Sessions moved in the athlete app (or the coach phone app): the plan moves them too — the same as
  // a drag here, so their content, intensity, settings and logs go with them. Before, only the app's
  // copy changed and this calendar showed the moved session's name with the content and intensity of
  // the session planned at that place. One move per render (the plan state changes with each one).
  const adoptedAppMovesRef = useRef<Set<string>>(new Set());
  // The log moves of several taken-over moves run one after the other (each reads the links the one before wrote)
  const appMoveLogsChainRef = useRef<Promise<void>>(Promise.resolve());
  const handleMoveSessionInPlan = editing.handleMoveSession;
  useEffect(() => {
    if (!isDesktopPlan || editing.isInitializing || !liveScheduleLoaded || !selectedAssignmentId) return;
    if (pendingAppMovesRef.current.length > 0 || syncInProgressRef.current) return;
    if (adoptedAppMovesRef.current.size >= 50) return; // safety net — never loop
    const plan = new Map<string, string[]>();
    const tdByDate = new Map(editing.trainingDays.map(td => [td.date, td]));
    const dates = new Set([...Object.keys(editing.daySplitStates), ...tdByDate.keys()]);
    dates.forEach(date => {
      const n = editing.daySplitStates[date] ?? 0;
      plan.set(date, Array.from({ length: n }, (_, i) => tdByDate.get(date)?.sessionNames?.[i] || `Session ${i + 1}`));
    });
    const app = new Map<string, AppSessionRef[]>();
    liveScheduleMap.forEach((entry, date) => app.set(date, entry.sessions.map(sv => ({
      name: sv.sessionName, movedInApp: sv.movedInApp, originalDate: sv.originalDate,
    }))));
    const mv = nextAppMoveToAdopt(plan, app, new Set(locallyChangedDates.keys()));
    if (!mv) return;
    const key = `${selectedAssignmentId}|${mv.sourceDate}|${mv.sourceIndex}|${mv.destDate}|${mv.sessionName}`;
    if (adoptedAppMovesRef.current.has(key)) return;
    adoptedAppMovesRef.current.add(key);
    // The athlete's logs of it (and of the source day's later sessions) follow, as with a drag here
    const logMove: SessionMove = { ...mv, destIndex: editing.daySplitStates[mv.destDate] || 0 };
    appMoveLogsChainRef.current = appMoveLogsChainRef.current.then(() => moveSessionLogs(logMove)).catch(() => undefined);
    handleMoveSessionInPlan(mv.sourceDate, mv.sourceIndex, mv.destDate, { silent: true });
    toast({
      title: 'Move from the app taken over',
      description: `${mv.sessionName} → ${format(new Date(`${mv.destDate}T12:00:00`), 'EEE, d MMM')}`,
    });
  }, [isDesktopPlan, editing.isInitializing, liveScheduleLoaded, selectedAssignmentId, editing.trainingDays, editing.daySplitStates,
    liveScheduleMap, locallyChangedDates, moveSessionLogs, handleMoveSessionInPlan, toast]);

  /** The desktop's sessions count for this day (recently changed here) */
  const showsDesktopSessions = useCallback((date: string) => isDesktopPlan && locallyChangedDates.has(date), [isDesktopPlan, locallyChangedDates]);
  /** Desktop sessions after the app's last one that have no exercises (the app leaves them out) —
   *  still shown here, so the coach can fill a session whose sections were all deleted */
  const trailingEmptyDesktopSessions = useCallback((date: string, appSessionCount: number): number[] => {
    if (!isDesktopPlan) return [];
    const count = editing.daySplitStates[date] ?? 0;
    const result: number[] = [];
    for (let i = appSessionCount; i < count; i++) {
      if (editing.exerciseDistribution.some(ex => ex.dayDate === date && ex.sessionIndex === i)) return [];
      result.push(i);
    }
    return result;
  }, [isDesktopPlan, editing.daySplitStates, editing.exerciseDistribution]);

  // Calendar days for the master planner — fills in empty days between the first and last
  // data dates so every consecutive week column shows up, then overlays live schedule data.
  const masterPlannerCalendarDays = useMemo(() => {
    if (viewMode !== 'master') return editing.allAssignmentDays;

    const baseDays = editing.allAssignmentDays;
    if (baseDays.length === 0) return baseDays;

    // Build a lookup keyed by date string
    const existingDays = new Map(baseDays.map(d => [d.dateString, d]));

    // Derive the full range from the first and last dates that already have data,
    // then create empty placeholder entries for any date in between that is missing.
    const sortedKeys = [...existingDays.keys()].sort();
    const firstDate = new Date(sortedKeys[0] + 'T12:00:00');
    const lastDate  = new Date(sortedKeys[sortedKeys.length - 1] + 'T12:00:00');

    const fullRangeDays = eachDayOfInterval({ start: firstDate, end: lastDate }).map(date => {
      const dateString = format(date, 'yyyy-MM-dd');
      if (existingDays.has(dateString)) return existingDays.get(dateString)!;
      const trainingDay = editing.trainingDays.find(td => td.date === dateString);
      return { date, dateString, isCurrentMonth: true, trainingDay, sessions: [], totalExercises: 0 };
    });

    // The desktop's sessions carry the session ids the logs are stored under
    const withLogIds = (sessions: typeof baseDays[number]['sessions'], date: string) => sessions.map(s => ({
      ...s,
      id: `${selectedAssignmentId}-${date}-${s.sessionIndex}`,
    }));

    return fullRangeDays.map(day => {
      // Changed here a moment ago: the desktop's own sessions until the app's copy has caught up
      if (showsDesktopSessions(day.dateString)) return { ...day, sessions: withLogIds(day.sessions, day.dateString) };
      const liveEntry = liveScheduleMap.get(day.dateString);
      // A day is "explicitly cleared" only when the coach cleared it in this session
      // AND the assignment is a desktop plan (isMobileCreated=false). For mobile plans
      // all daySplitStates are 0 by default — those zeros don't mean the day is cleared.
      const isExplicitlyCleared =
        selectedAssignmentId !== null &&
        !editing.isMobileCreated &&
        editing.daySplitStates[day.dateString] === 0;

      if (liveEntry !== undefined && !isExplicitlyCleared) {
        // Guard: if the live entry has no sessions but the editing state does, the live
        // entry is stale (e.g. mid-sync during the DELETE→UPSERT window or a transient
        // realtime payload with null sessions). Fall back to editing state so the session
        // doesn't visually disappear while the sync completes.
        if (liveEntry.sessions.length === 0 && day.sessions.length > 0) {
          return day;
        }
        const emptyTail = trailingEmptyDesktopSessions(day.dateString, liveEntry.sessions.length);
        return {
          ...day,
          sessions: [
            ...liveEntry.sessions.map((s, idx) => {
              const editingSession = day.sessions.find(ds => ds.sessionIndex === idx);
              return {
                id: s.id,
                sessionIndex: idx,
                sessionName: s.sessionName,
                exercises: editingSession?.exercises ?? [],
                methods: [...new Set((editingSession?.exercises ?? []).map(e => e.methodId))],
                sessionIntensity: (s.intensity ?? editingSession?.sessionIntensity) as IntensityLevel | undefined,
              };
            }),
            ...withLogIds(day.sessions.filter(s => emptyTail.includes(s.sessionIndex)), day.dateString),
          ],
        };
      }
      return day;
    });
  }, [viewMode, editing.allAssignmentDays, editing.trainingDays, liveScheduleMap, selectedAssignmentId, editing.isMobileCreated, editing.daySplitStates, showsDesktopSessions, trailingEmptyDesktopSessions]);

  // Session logs of a window around the visible weeks (8 weeks before and after) — scrolling a few
  // weeks needs no new load, and what was loaded stays: before, every scroll replaced the logs with
  // those of the new weeks only, so finished sessions showed as not done until the load came back.
  // A realtime change (sessionLogsVersion) reloads the current window. Keyed by session_id.
  const sessionLogWindowRef = useRef<{ athleteId: string; from: string; to: string; version: number } | null>(null);
  useEffect(() => {
    // Another athlete: nothing of the previous one's logs stays
    setSessionLogs(new Map());
    sessionLogWindowRef.current = null;
  }, [athlete.id]);
  // The dates whose logs are needed: the visible calendar — in the Master Planner (no calendar dates)
  // the whole program shown there. Before, opening the Master Planner straight away loaded no logs:
  // finished sessions didn't show as done and the loading overlay waited its full 8 s.
  const selectedStart = editing.selectedAssignment?.startDate?.substring(0, 10);
  const selectedEnd = editing.selectedAssignment?.endDate?.substring(0, 10);
  const logDateRange = useMemo((): Date[] => {
    if (viewMode !== 'master') return calendarDateRange;
    if (!selectedStart || !selectedEnd) return [];
    return [parseDateStr(selectedStart), parseDateStr(selectedEnd)];
  }, [viewMode, calendarDateRange, selectedStart, selectedEnd]);
  useEffect(() => {
    const connection = getConnectionForAthlete(athlete.id);
    if (!connection || logDateRange.length === 0) return;
    let cancelled = false;

    const visibleFrom = format(logDateRange[0], 'yyyy-MM-dd');
    const visibleTo   = format(logDateRange[logDateRange.length - 1], 'yyyy-MM-dd');
    const loaded = sessionLogWindowRef.current;
    if (loaded && loaded.athleteId === athlete.id && loaded.version === sessionLogsVersion
      && loaded.from <= visibleFrom && loaded.to >= visibleTo) {
      setSessionLogsLoaded(true);
      return;
    }
    const from = format(addDays(logDateRange[0], -56), 'yyyy-MM-dd');
    const to   = format(addDays(logDateRange[logDateRange.length - 1], 56), 'yyyy-MM-dd');

    const baseColumns = 'id, date, session_id, session_name, started_at, borg_rating, duration_seconds, completed_at, comment, sets_logged';
    const query = (columns: string) => supabase
      .from('athlete_session_logs')
      .select(columns)
      .eq('athlete_connection_id', connection.id)
      .not('started_at', 'is', null)
      .gte('date', from)
      .lte('date', to);
    // paused_at (pause / resume), started_by and exercise_comments (session comments) — a column whose
    // migration hasn't been run is left out on its own (the others still load)
    selectWithOptionalColumns(query, baseColumns, ['paused_at', 'started_by', 'exercise_comments', 'closed_by_coach_at'])
      .then(res => {
        const data = res.data as unknown as CoachSessionLog[] | null;
        if (cancelled) return;
        // Also on a failed load — the loading overlay must not wait forever
        if (!data) { setSessionLogsLoaded(true); return; }
        const map = new Map<string, CoachSessionLog>();
        // Comments written during an earlier, unfinished attempt of the same session (workout
        // restarted) are shown with the session too
        const commentsBySession = new Map<string, unknown[]>();
        for (const row of data) {
          if (!row.session_id) continue;
          const list = commentsBySession.get(row.session_id) ?? [];
          if (Array.isArray(row.exercise_comments)) list.push(...row.exercise_comments);
          commentsBySession.set(row.session_id, list);
          const existing = map.get(row.session_id);
          // A completed log wins over an unfinished one
          if (!existing || (!existing.completed_at && row.completed_at) || (!!existing.completed_at === !!row.completed_at)) {
            map.set(row.session_id as string, row as CoachSessionLog);
          }
        }
        map.forEach((log, sessionId) => {
          const all = commentsBySession.get(sessionId) ?? [];
          const seen = new Set<string>();
          const unique = all.filter(c => {
            const id = (c as { id?: string })?.id;
            if (!id || seen.has(id)) return !id;
            seen.add(id);
            return true;
          });
          if (unique.length > 0) map.set(sessionId, { ...log, exercise_comments: unique });
        });
        // Merge: this window's logs replace what was loaded for its dates, the rest stays
        setSessionLogs(prev => {
          const next = new Map<string, CoachSessionLog>();
          prev.forEach((log, id) => { if (!(log.date >= from && log.date <= to)) next.set(id, log); });
          map.forEach((log, id) => next.set(id, log));
          return next;
        });
        sessionLogWindowRef.current = { athleteId: athlete.id, from, to, version: sessionLogsVersion };
        setSessionLogsLoaded(true);
      }, (err: unknown) => {
        console.error('[calendar] session logs load failed', err);
        if (!cancelled) setSessionLogsLoaded(true);
      });

    return () => { cancelled = true; };
  }, [athlete.id, getConnectionForAthlete, logDateRange, sessionLogsVersion]);

  const handleCompletedSessionClick = useCallback((log: CoachSessionLog) => {
    setSelectedCompletedLog(log);
    setCompletedSheetOpen(true);
  }, []);

  // For mobile-created assignments (no localStorage data), derive per-day intensities
  // from the program's planned dailyIntensityData, shifted to the assignment's start date.
  // This gives meaningful intensity colours even when athlete_schedule.intensity is null
  // (old syncs that pre-date the intensity-merge fix in CoachMobileAssignProgramPage).
  const programIntensityMap = useMemo(() => {
    if (!editing.isMobileCreated) return null;
    const assignment = editing.selectedAssignment;
    if (!assignment?.programId) return null;
    const program = getProgram(assignment.programId);
    if (!program?.dailyIntensityData?.length) return null;
    const origDate = parseDateStr(assignment.originalStartDate ?? assignment.startDate);
    const newDate = parseDateStr(assignment.startDate);
    const shifted = shiftDailyIntensityDates(program.dailyIntensityData, origDate, newDate);
    const map = new Map<string, string>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    shifted.forEach((di: any) => { if (di.date && di.intensity) map.set(di.date, di.intensity); });
    return map;
  }, [editing.isMobileCreated, editing.selectedAssignment, getProgram]);

  // Calculate calendar days based on view mode (for calendar view)
  // IMPORTANT: For the currently selected assignment, read from live editing state
  // to ensure immediate visual feedback after paste/copy operations
  const calendarDays = useMemo((): AthleteCalendarDay[] => {
    if (viewMode === 'master') return [];

    // ── Build lookup Maps once (O(n) setup) so each day uses O(1) lookups ──────
    // Previously each day did O(n) .filter/.find scans through all exercises/trainingDays/etc.
    // With 90 visible days × 500+ exercises that was ~45k iterations per render.

    const liveExsByDate = new Map<string, typeof editing.exerciseDistribution>();
    for (const ex of editing.exerciseDistribution) {
      const key = (ex as any).dayDate as string;
      if (key) {
        if (!liveExsByDate.has(key)) liveExsByDate.set(key, []);
        liveExsByDate.get(key)!.push(ex);
      }
    }

    const liveTdByDate = new Map<string, any>();
    for (const td of editing.trainingDays) {
      if ((td as any).date) liveTdByDate.set((td as any).date, td);
    }

    const liveDiByDate = new Map<string, any>();
    for (const d of editing.dailyIntensityData) {
      if ((d as any).date) liveDiByDate.set((d as any).date, d);
    }

    // Maps for each cached (non-selected) assignment
    const cachedMapsById = new Map<string, {
      exsByDate: Map<string, any[]>;
      tdByDate: Map<string, any>;
      diByDate: Map<string, any>;
    }>();
    for (const [assignId, cachedData] of Object.entries(assignmentDataCache)) {
      const exsByDate = new Map<string, any[]>();
      for (const ex of ((cachedData as any)?.exerciseDistribution ?? [])) {
        const key = ex.dayDate as string;
        if (key) {
          if (!exsByDate.has(key)) exsByDate.set(key, []);
          exsByDate.get(key)!.push(ex);
        }
      }
      const tdByDate = new Map<string, any>();
      for (const td of ((cachedData as any)?.trainingDays ?? [])) {
        if (td.date) tdByDate.set(td.date, td);
      }
      const diByDate = new Map<string, any>();
      for (const d of ((cachedData as any)?.dailyIntensity ?? [])) {
        if (d.date) diByDate.set(d.date, d);
      }
      cachedMapsById.set(assignId, { exsByDate, tdByDate, diByDate });
    }

    // Hoist per-assignment lookups that are constant across all days
    const selectedAssignment = assignments.find(a => a.id === selectedAssignmentId);
    // A session added on a day outside every plan is stored in the plan the coach had open, but
    // that plan's dates stay as they are — such days count as the plan's too (otherwise only a
    // coach with that same plan open saw them, e.g. not another coach of the athlete)
    const sessionDatesOf = (cachedData: any): Set<string> => {
      const dates = new Set<string>();
      for (const ex of (cachedData?.exerciseDistribution ?? [])) if (ex?.dayDate) dates.add(ex.dayDate);
      for (const [d, n] of Object.entries(cachedData?.daySplitStates ?? {})) if ((n as number) > 0) dates.add(d);
      for (const td of (cachedData?.trainingDays ?? [])) if (td?.date && (td.sessions ?? 0) > 0) dates.add(td.date);
      // A day cleared in the plan (0 sessions) has none
      for (const [d, n] of Object.entries(cachedData?.daySplitStates ?? {})) if (n === 0 && !(cachedData?.exerciseDistribution ?? []).some((ex: any) => ex?.dayDate === d)) dates.delete(d);
      return dates;
    };
    const assignmentBounds = assignments.map(a => ({
      assignment: a,
      start: parseDateStr(a.startDate),
      end: parseDateStr(a.endDate),
      sessionDates: sessionDatesOf(assignmentDataCache[a.id]),
    }));

    return calendarDateRange.map(date => {
      const dateString = format(date, 'yyyy-MM-dd');

      // Extract session data for this specific day
      const sessions: AthleteCalendarSession[] = [];
      let assignmentId: string | undefined;
      let programName: string | undefined;
      let usedLiveEditingState = false;

      // CRITICAL FIX: Check live editing state FIRST for the selected assignment
      // This allows pasted content to display even on dates OUTSIDE the original assignment range
      if (selectedAssignmentId) {
        const liveExercises = liveExsByDate.get(dateString) ?? [];
        const liveSplitState = editing.daySplitStates[dateString];
        const liveTrainingDay = liveTdByDate.get(dateString);

        const hasLiveExercises = liveExercises.length > 0;
        const hasLiveSessions = liveSplitState !== undefined && liveSplitState > 0;
        // CRITICAL: If liveSplitState is defined (even as 0), the editing hook has authoritative state
        const hasExplicitEditingState = liveSplitState !== undefined || liveTrainingDay !== undefined;
        const hasLiveData = hasLiveExercises || hasLiveSessions;

        if (hasLiveData || hasExplicitEditingState) {
          if (hasExplicitEditingState || hasLiveExercises || hasLiveSessions) {
            usedLiveEditingState = true;
          }
          assignmentId = selectedAssignmentId;
          programName = selectedAssignment?.programName;

          // Get day intensity from live dailyIntensity data, fall back to trainingDays intensity
          let dayIntensity: IntensityLevel = liveTrainingDay?.intensity || '5';
          const liveDayIntensity = liveDiByDate.get(dateString);
          if (liveDayIntensity?.intensity) {
            dayIntensity = liveDayIntensity.intensity as IntensityLevel;
          }

          // FIX: Use actual splitState value - 0 means cleared day.
          // Fall back to liveTrainingDay.sessions when daySplitStates hasn't been initialised yet.
          const numSessions = liveSplitState ?? liveTrainingDay?.sessions ?? 0;
          // Suppress ghost sessions: if dailyIntensityData says 'off' and there are no
          // actual exercises, the day is a rest day – regardless of what daySplitStates
          // says (can be corrupted to 1 by the fallback merge path).
          const effectiveNumSessions = isRestIntensity(dayIntensity) && !hasLiveExercises ? 0 : numSessions;
          if (effectiveNumSessions > 0 || hasLiveExercises) {
            const sessionCount = effectiveNumSessions > 0 ? effectiveNumSessions : 1;
            for (let sessionIdx = 0; sessionIdx < sessionCount; sessionIdx++) {
              const sessionId = `${selectedAssignmentId}-${dateString}-${sessionIdx}`;
              const sessionName = liveTrainingDay?.sessionNames?.[sessionIdx] || `Session ${sessionIdx + 1}`;
              const exerciseCount = liveExercises.filter(
                (ex: any) => ex.sessionIndex === sessionIdx
              ).length;

              const perSessionKey = `${dateString}-${sessionIdx}`;
              const sessionIntensity = editing.sessionIntensities?.[perSessionKey] ?? dayIntensity;

              sessions.push({
                id: sessionId,
                sessionIndex: sessionIdx,
                sessionName,
                exerciseCount,
                intensity: sessionIntensity,
                assignmentId: selectedAssignmentId,
              });
            }
          }
        }
      }

      // Always render cached assignments for non-selected assignments.
      // The live editing path above only handles selectedAssignmentId.
      // Skip selectedAssignmentId here only if live editing already handled it —
      // otherwise (usedLiveEditingState=false) it still needs to run through this path.
      {
        const dayAssignments = assignmentBounds.filter(({ assignment, start, end, sessionDates }) => {
          if (assignment.id === selectedAssignmentId && usedLiveEditingState) return false;
          return isWithinInterval(date, { start, end }) || sessionDates.has(dateString);
        });

        dayAssignments.forEach(({ assignment }) => {
          assignmentId = assignment.id;
          programName = assignment.programName;

          const isEditingAssignment = assignment.id === selectedAssignmentId;

          if (isEditingAssignment) {
            // Use live editing state for immediate updates
            const liveExercises = liveExsByDate.get(dateString) ?? [];
            const liveSplitState = editing.daySplitStates[dateString];
            const liveTrainingDay = liveTdByDate.get(dateString);

            let dayIntensity: IntensityLevel = liveTrainingDay?.intensity || '5';
            const liveDayIntensity = liveDiByDate.get(dateString);
            if (liveDayIntensity?.intensity) {
              dayIntensity = liveDayIntensity.intensity as IntensityLevel;
            }

            const hasExercises = liveExercises.length > 0;
            const numSessions = liveSplitState ?? liveTrainingDay?.sessions ?? 0;
            const isTrainingDay = hasExercises || numSessions > 0;

            if (isTrainingDay) {
              const sessionCount = numSessions > 0 ? numSessions : 1;
              for (let sessionIdx = 0; sessionIdx < sessionCount; sessionIdx++) {
                const sessionId = `${assignment.id}-${dateString}-${sessionIdx}`;
                const sessionName = liveTrainingDay?.sessionNames?.[sessionIdx] || `Session ${sessionIdx + 1}`;
                const exerciseCount = liveExercises.filter(
                  (ex: any) => ex.sessionIndex === sessionIdx
                ).length;

                const perSessionKey = `${dateString}-${sessionIdx}`;
                const sessionIntensity = editing.sessionIntensities?.[perSessionKey] ?? dayIntensity;

                sessions.push({
                  id: sessionId,
                  sessionIndex: sessionIdx,
                  sessionName,
                  exerciseCount,
                  intensity: sessionIntensity,
                  assignmentId: assignment.id,
                });
              }
            }
          } else {
            // Use cache for other (non-editing) assignments
            const cachedData = assignmentDataCache[assignment.id];
            const cm = cachedMapsById.get(assignment.id);
            const trainingDay = cm?.tdByDate.get(dateString);
            const numSessions = cachedData?.daySplitStates?.[dateString] ?? trainingDay?.sessions ?? 1;

            let dayIntensity: IntensityLevel = '5';
            if (cachedData?.dailyIntensity) {
              const storedDayIntensity = cm?.diByDate.get(dateString);
              if (storedDayIntensity?.intensity) {
                dayIntensity = storedDayIntensity.intensity as IntensityLevel;
              }
            }

            const dayExercises = cm?.exsByDate.get(dateString);
            const hasExercises = (dayExercises?.length ?? 0) > 0;
            const splitState = cachedData?.daySplitStates?.[dateString];
            const isTrainingDay = hasExercises || trainingDay?.isTrainingDay || (splitState !== undefined && splitState > 0);

            if (isTrainingDay) {
              for (let sessionIdx = 0; sessionIdx < numSessions; sessionIdx++) {
                const sessionId = `${assignment.id}-${dateString}-${sessionIdx}`;
                const sessionName = trainingDay?.sessionNames?.[sessionIdx] || `Session ${sessionIdx + 1}`;
                let exerciseCount = 0;
                if (dayExercises) {
                  exerciseCount = dayExercises.filter(
                    (ex: any) => ex.sessionIndex === sessionIdx
                  ).length;
                }

                let sessionIntensity = dayIntensity;
                if (trainingDay?.mesocycleId && cachedData?.parameterValues) {
                  const sessionIntensityKey = `sessionIntensity_${trainingDay.mesocycleId}_${dateString}_${sessionIdx}`;
                  if (cachedData.parameterValues[sessionIntensityKey]) {
                    sessionIntensity = cachedData.parameterValues[sessionIntensityKey] as IntensityLevel;
                  }
                }

                sessions.push({
                  id: sessionId,
                  sessionIndex: sessionIdx,
                  sessionName,
                  exerciseCount,
                  intensity: sessionIntensity,
                  assignmentId: assignment.id,
                });
              }
            }
          }
        });
      }

      // Compute day-level intensity for the overview square.
      // Priority: editing state > live Supabase > program planned intensity > default.
      // Editing state wins so that intensity changes the coach makes on desktop are
      // reflected immediately, before the async Supabase sync completes.
      let dayIntensityForSquare: IntensityLevel = '5';
      if (selectedAssignmentId) {
        const liveDayIntensity = liveDiByDate.get(dateString);
        const liveTrainingDay = liveTdByDate.get(dateString);
        const liveRowIntensity = liveScheduleMap.get(dateString)?.rowIntensity;
        if (liveDayIntensity?.intensity) {
          // Editing hook state wins — gives immediate feedback on intensity edits.
          dayIntensityForSquare = liveDayIntensity.intensity as IntensityLevel;
        } else if (liveRowIntensity) {
          // Fall back to Supabase for days not covered by the editing hook.
          dayIntensityForSquare = liveRowIntensity as IntensityLevel;
        } else if (programIntensityMap?.get(dateString)) {
          // Mobile-created assignment: use planned intensity from the program.
          dayIntensityForSquare = programIntensityMap.get(dateString) as IntensityLevel;
        } else if (liveTrainingDay?.intensity) {
          dayIntensityForSquare = liveTrainingDay.intensity;
        }
      }

      // Override sessions with live athlete_schedule data so the coach sees
      // the exact sessions the mobile assign-flow wrote to Supabase.
      // Guard: assignmentId must be set — prevents stale rows from old programs
      // from appearing on dates that no current assignment covers.
      // Guard: skip if the editing state explicitly cleared this day (daySplitStates === 0).
      // When a week is cleared, editing state is updated synchronously, but liveScheduleMap
      // may still carry the old entry for one render cycle (e.g. if selectedAssignmentId was
      // null when handleClearWeek tried to clear it, or if a realtime event re-populated it).
      // Trusting the editing state prevents ghost sessions from appearing after a clear.
      const liveEntry = liveScheduleMap.get(dateString);
      // Only treat a day as "explicitly cleared" when the editing hook has a real
      // localStorage snapshot (isMobileCreated=false). When isMobileCreated=true,
      // initializeFromAssignment set all daySplitStates to 0 as a default — those
      // zeros don't mean the coach cleared the day; liveScheduleMap must still show.
      const isExplicitlyCleared = selectedAssignmentId !== null &&
        !editing.isMobileCreated &&
        editing.daySplitStates[dateString] === 0;
      // Changed here a moment ago: the desktop's own sessions until the app's copy has caught up
      const showDesktopSessions = assignmentId === selectedAssignmentId && showsDesktopSessions(dateString);
      if (liveEntry !== undefined && assignmentId && !isExplicitlyCleared && !showDesktopSessions) {
        // Empty desktop sessions after the app's last one (the app leaves them out) stay visible here
        const emptyTail = assignmentId === selectedAssignmentId
          ? trailingEmptyDesktopSessions(dateString, liveEntry.sessions.length)
          : [];
        const desktopTail = sessions.filter(s => emptyTail.includes(s.sessionIndex));
        sessions.length = 0;
        liveEntry.sessions.forEach((s, idx) => {
          // Editing hook's per-session intensity wins for immediate feedback;
          // fall back to Supabase value, then the day-level intensity.
          const perSessionKey = `${dateString}-${idx}`;
          const editedIntensity = editing.sessionIntensities?.[perSessionKey];
          sessions.push({
            id: s.id,
            sessionIndex: idx,
            sessionName: s.sessionName,
            exerciseCount: s.exerciseCount,
            intensity: (editedIntensity ?? s.intensity ?? dayIntensityForSquare) as IntensityLevel,
            assignmentId: assignmentId ?? '',
          });
        });
        sessions.push(...desktopTail);
      }

      return {
        date,
        dateString,
        isCurrentMonth: isSameMonth(date, currentDate),
        sessions,
        assignmentId,
        programName,
        intensity: dayIntensityForSquare,
        calendarEvents: getEventsForDate(athlete.id, dateString),
      };
    });
  }, [calendarDateRange, viewMode, assignments, assignmentDataCache, selectedAssignmentId, editing.exerciseDistribution, editing.daySplitStates, editing.trainingDays, editing.dailyIntensityData, editing.sessionIntensities, getEventsForDate, athlete.id, liveScheduleMap, programIntensityMap, showsDesktopSessions, trailingEmptyDesktopSessions]);

  // Appointments (personal training, physiotherapy, …) of the athlete, per day
  const { appointments, saveAppointments } = useAppointments(athlete.id);
  const [appointmentDialog, setAppointmentDialog] = useState<
    { open: boolean; initial: Appointment | null; date?: string; sessionName?: string }
  >({ open: false, initial: null });
  const daysWithAppointments = useMemo(() => {
    if (appointments.length === 0) return calendarDays;
    const byDate = new Map<string, Appointment[]>();
    appointments.forEach(a => byDate.set(a.date, [...(byDate.get(a.date) ?? []), a]));
    byDate.forEach(list => list.sort((a, b) => (a.startTime ?? '').localeCompare(b.startTime ?? '')));
    return calendarDays.map(d => (byDate.has(d.dateString) ? { ...d, appointments: byDate.get(d.dateString) } : d));
  }, [calendarDays, appointments]);
  const sessionNamesOn = useCallback(
    (date: string) => calendarDays.find(d => d.dateString === date)?.sessions.map(s => s.sessionName) ?? [],
    [calendarDays],
  );
  const handleAddAppointment = useCallback((date: string, sessionName?: string) =>
    setAppointmentDialog({ open: true, initial: null, date, sessionName }), []);
  const handleAppointmentClick = useCallback((a: Appointment) =>
    setAppointmentDialog({ open: true, initial: a }), []);

  // Group days into weeks
  const weeks = useMemo(() => groupDaysIntoWeeks(daysWithAppointments), [daysWithAppointments]);

  // Calculate date range display
  const dateRangeDisplay = useMemo(() => {
    if (viewMode === 'master' && editing.selectedAssignment) {
      return `${format(parseDateStr(editing.selectedAssignment.startDate), 'MMM d')} - ${format(parseDateStr(editing.selectedAssignment.endDate), 'MMM d, yyyy')}`;
    }
    if (calendarDays.length === 0) return '';
    const firstDay = calendarDays[0].date;
    const lastDay = calendarDays[calendarDays.length - 1].date;
    return `${format(firstDay, 'MMM d')} - ${format(lastDay, 'MMM d, yyyy')}`;
  }, [calendarDays, viewMode, editing.selectedAssignment]);

  const handlePrevious = () => {
    setCurrentDate(prev => subWeeks(prev, 1));
  };

  const handleNext = () => {
    setCurrentDate(prev => addWeeks(prev, 1));
  };

  const handleToday = () => {
    setCurrentDate(new Date());
  };

  const handleDayClick = (date: Date) => {
    setSelectedDate(date);
    setShowAssignDialog(true);
  };

  // Session library picker: the day the chosen session goes to
  const [libraryPickDate, setLibraryPickDate] = useState<string | null>(null);
  const handleAddFromLibrary = (entry: SessionLibraryEntry) => {
    if (!libraryPickDate || !selectedAssignmentId) return;
    const newIdx = editing.handleAddSessionFromLibrary(libraryPickDate, entry);
    // A log left at this position by a removed session must not attach to the new one
    void unlinkSessionLogs([libraryPickDate], undefined, { [libraryPickDate]: newIdx });
    setLibraryPickDate(null);
  };

  const handleAddSession = (date: Date) => {
    const dateString = format(date, 'yyyy-MM-dd');
    if (!selectedAssignmentId) return;

    // New session index = current count before the increment.
    // daySplitStates[day] is 0 for off-days, undefined for days outside the
    // plan range, and ≥1 for plan days — all normalised to 0 via ?? 0.
    const newSessionIndex = editing.daySplitStates[dateString] ?? 0;

    // Increment the session count in the editing state FIRST so the
    // calendar display shows the new session immediately.
    editing.handleAddSession(dateString);
    // A log left at this position by a removed session must not attach to the new one
    void unlinkSessionLogs([dateString], undefined, { [dateString]: newSessionIndex });

    // Open the WorkoutSessionSheet for the newly created (empty) session.
    setSelectedSessionInfo({
      dayDate: dateString,
      sessionIndex: newSessionIndex,
      assignmentId: selectedAssignmentId,
    });
    setSessionSheetOpen(true);
  };

  const handleSessionClick = useCallback((dayDate: string, sessionIndex: number, assignmentId: string) => {
    // FINAL SAFETY NET: Reject clicks within 600ms of last drag end
    if (Date.now() - lastDragEndRef.current < 600) {
      return;
    }

    // Use the provided assignmentId directly (no guessing)
    if (assignmentId) {
      // Set the selected assignment BEFORE opening the sheet
      setSelectedAssignmentId(assignmentId);
    }
    
    setSelectedSessionInfo({
      dayDate,
      sessionIndex,
      assignmentId,
    });
    setSessionSheetOpen(true);
  }, []);

  // Handle drag start - arm click suppression immediately
  const handleSessionDragStart = useCallback(() => {
    suppressNextClickRef.current = true;
  }, []);

  // Handle session drag-and-drop between days
  const handleSessionDragEnd = useCallback((result: DropResult) => {
    // CRITICAL: Set drag end timestamp IMMEDIATELY at the top (synchronous via ref)
    // This ensures onClick handlers see it BEFORE React re-renders
    lastDragEndRef.current = Date.now();
    
    // Arm global click suppression and set auto-reset timeout
    suppressNextClickRef.current = true;
    if (suppressNextClickTimeoutRef.current) {
      clearTimeout(suppressNextClickTimeoutRef.current);
    }
    suppressNextClickTimeoutRef.current = window.setTimeout(() => {
      suppressNextClickRef.current = false;
    }, 800);
    
    if (!result.destination) {
      return;
    }

    const sourceDayDate = result.source.droppableId;
    const destDayDate = result.destination.droppableId;

    // Parse session index from draggableId
    // Format: "assignmentId-YYYY-MM-DD-sessionIndex"
    const draggableId = result.draggableId;
    const parts = draggableId.split('-');
    // Last part is the session index
    const sourceSessionIndex = parseInt(parts[parts.length - 1], 10);

    // Same day - no move needed (could add reordering later)
    if (sourceDayDate === destDayDate) {
      return;
    }
    
    // Validate parsed index
    if (isNaN(sourceSessionIndex)) {
      console.error('[handleSessionDragEnd] Could not parse session index from draggableId:', draggableId);
      return;
    }
    
    // Everything of the session goes along — to the place the hook gives it (after the day's
    // sessions): its logs (RPE, duration, sets) and the app's copy of it (with the next sync)
    if ((editing.daySplitStates[sourceDayDate] || 0) > sourceSessionIndex) {
      const move: SessionMove = {
        sourceDate: sourceDayDate,
        sourceIndex: sourceSessionIndex,
        destDate: destDayDate,
        destIndex: editing.daySplitStates[destDayDate] || 0,
        sessionName: editing.trainingDays.find(td => td.date === sourceDayDate)?.sessionNames?.[sourceSessionIndex]
          ?? `Session ${sourceSessionIndex + 1}`,
      };
      pendingAppMovesRef.current = [...pendingAppMovesRef.current, move];
      void moveSessionLogs(move);
    }
    // Appointments linked to the session move along with it
    const movedName = calendarDays.find(d => d.dateString === sourceDayDate)?.sessions
      .find(s => s.sessionIndex === sourceSessionIndex)?.sessionName;
    const linked = movedName
      ? appointments.filter(a => a.date === sourceDayDate && a.sessionName === movedName && a.status === 'planned')
      : [];
    if (linked.length > 0) {
      saveAppointments(linked.map(a => ({ ...a, date: destDayDate }))).catch(err =>
        toast({ title: 'Appointment not moved', description: err instanceof Error ? err.message : undefined, variant: 'destructive' }));
    }
    // Use the hook's handler for moving sessions (which also toasts)
    editing.handleMoveSession(sourceDayDate, sourceSessionIndex, destDayDate);
  }, [editing, moveSessionLogs, calendarDays, appointments, saveAppointments, toast]);

  const handleAssignProgram = useCallback(async (assignment: Omit<AthleteCalendarAssignment, 'id' | 'createdAt'>) => {
    // When an assignment is already active, merge program sessions into it instead of
    // creating a separate assignment. This keeps all sessions equal regardless of origin.
    const mergeIntoExisting = !!selectedAssignmentId;

    // Create the assignment record only when there is no existing assignment to merge into
    const newAssignment = mergeIntoExisting
      ? null
      : await athleteData.createCalendarAssignment(athlete.id, assignment);

    // Process program workout data with shifted dates
    if ((mergeIntoExisting || newAssignment) && assignment.programId) {
      // Read directly from localStorage to ensure we get latest data (bypasses stale React state)
      let program: TrainingProgram | null = null;
      try {
        const stored = localStorage.getItem('trainingPrograms');
        if (stored) {
          const parsed = JSON.parse(stored);
          program = parsed.programs?.find((p: TrainingProgram) => p.id === assignment.programId) || null;
        }
      } catch (e) {
        console.error('[handleAssignProgram] Error reading program from localStorage:', e);
      }
      
      // Fallback to hook's getProgram if localStorage read fails
      if (!program) {
        program = getProgram(assignment.programId);
      }

      // Always prefer the wizard's live parameterValues over the program's saved snapshot.
      // The snapshot may contain stale template keys (e.g. Tempo, Organization) from an old
      // template load that was later discarded. The live wizard state reflects the current plan.
      // Validate by matching at least one mesocycle ID to prevent cross-program contamination.
      if (program) {
        try {
          const localPvStr = localStorage.getItem('parameterValues');
          if (localPvStr) {
            const localPv = JSON.parse(localPvStr) as Record<string, unknown>;
            if (localPv && Object.keys(localPv).length > 0) {
              // Extract mesocycle IDs from the program's stored mesocycle structure
              const mesoData = Array.isArray(program.mesocycleData)
                ? program.mesocycleData
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                : (program.mesocycleData as any)?.mesocycles;
              const programMesoIds = new Set<string>(
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                Array.isArray(mesoData) ? mesoData.map((m: any) => m.id).filter(Boolean) : []
              );
              // Only when the wizard has THIS program open - every program uses "meso-1", ... so a
              // mesocycle-id match alone would take another program's values
              const isOpenInWizard = localStorage.getItem('activeProgramId') === program.id;
              const hasMatch = isOpenInWizard && (programMesoIds.size === 0 ||
                Object.keys(localPv).some(k => programMesoIds.has(k)));
              if (hasMatch) {
                program = { ...program, parameterValues: localPv };
              }
            }
          }
        } catch {
          // ignore — fall through with empty parameterValues
        }
      }

      if (program) {
        // Carry each exercise's parameter visibility (set in the wizard's session sheet / Master
        // Planner) on the exercise itself - it's stored under the program's own dates and
        // mesocycle ids, which no longer match once the plan is moved into the athlete's calendar
        {
          const sourceProgram = program;
          const programSessionMeta = (key: string): SessionVisibilityData | null => {
            try {
              const live = localStorage.getItem('activeProgramId') === sourceProgram.id ? localStorage.getItem(key) : null;
              const raw = live ?? sourceProgram.extraSessionState?.[key] ?? null;
              return raw ? JSON.parse(raw) as SessionVisibilityData : null;
            } catch { return null; }
          };
          const programMesoByDate = new Map<string, string>(
            (sourceProgram.trainingDays ?? [])
              .filter((td: { date?: string; mesocycleId?: string }) => td.date && td.mesocycleId)
              .map((td: { date: string; mesocycleId: string }) => [td.date, td.mesocycleId])
          );
          const exercisesWithVisibility = (sourceProgram.exerciseDistribution ?? []).map(ex => {
            const mesoId = programMesoByDate.get(ex.dayDate);
            if (!mesoId) return ex;
            const meta = programSessionMeta(`workoutSessions_${mesoId}_${ex.dayDate}_${ex.sessionIndex ?? 0}`);
            if (!meta) return ex;
            const visibility = getExerciseVisibility(meta, ex.id || ex.exerciseId);
            return Object.keys(visibility).length > 0 ? { ...ex, parameterVisibility: visibility } : ex;
          });
          program = { ...sourceProgram, exerciseDistribution: exercisesWithVisibility };
        }

        // Each session's own intensity: stored under the program's dates and mesocycle ids (or live
        // when the program is open in the planner). Read here and moved with the dates below —
        // before, assigning dropped them and every session took its day's intensity.
        const programSessionIntensities = new Map<string, string>(); // "programDate|sessionIndex" → intensity
        {
          const sourceProgram = program;
          const isOpenInPlanner = localStorage.getItem('activeProgramId') === sourceProgram.id;
          const read = (key: string) =>
            (isOpenInPlanner ? localStorage.getItem(key) : null) ?? sourceProgram.extraSessionState?.[key] ?? null;
          (sourceProgram.trainingDays ?? []).forEach((td: { date?: string; mesocycleId?: string; sessions?: number; sessionNames?: string[] }) => {
            if (!td.date || !td.mesocycleId) return;
            const count = Math.max(sourceProgram.daySplitStates?.[td.date] ?? 0, td.sessions ?? 0, td.sessionNames?.length ?? 0, 1);
            for (let si = 0; si < count; si++) {
              const value = read(`sessionIntensity_${td.mesocycleId}_${td.date}_${si}`);
              if (value) programSessionIntensities.set(`${td.date}|${si}`, value);
            }
          });
        }

        // Selected microcycles are assigned back to back (e.g. weeks 2 + 4: week 2 starts on the
        // assignment date, week 4 right after it) - pack them on the program's timeline first
        // Always applied when microcycles are known: it also drops the unselected ones, so the plan
        // is anchored at the first SELECTED day (assigning only week 3 must start week 3 on the
        // assignment date, not two weeks later)
        // From the program's microcycle structure (all days, empty ones too); the training days
        // only when the program has no structure
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const microRanges = programMicrocycleRanges(program as any);
        const structureMap = microRanges.length > 0
          ? packedDateMapFromRanges(microRanges, assignment.selectedMicrocycleIds || [])
          : null;
        const packedDateMap = structureMap ?? buildPackedDateMap(program.trainingDays ?? [], assignment.selectedMicrocycleIds || []);
        if (packedDateMap) {
          program = remapProgramDates(program, packedDateMap);
        }

        // "Day 1" of the assigned part — the same rule the assign dialog aligns the weekday with
        // (anchorOfPackedProgram), so the shift is always whole weeks
        // Day 1 = first day of the first selected microcycle (as the dialog showed it)
        const anchorDay = assignment.programDay1
          ?? (structureMap ? firstSelectedMicrocycleDay(microRanges, assignment.selectedMicrocycleIds || []) : null)
          ?? anchorOfPackedProgram(program, assignment.selectedMesocycleIds || []);
        let originalStartDate: Date | null = anchorDay ? new Date(anchorDay + 'T12:00:00') : null;

        // If still no valid date, show error and cleanup
        if (!originalStartDate) {
          console.error('[handleAssignProgram] Could not determine original start date');
          if (newAssignment) await athleteData.deleteCalendarAssignment(newAssignment.id);
          toast({
            title: "Assignment failed",
            description: "Could not determine the program's start date. Please ensure the program has valid training data.",
            variant: "destructive",
          });
          return;
        }
        
        // Normalize both dates to UTC midnight for accurate day-based shifting
        // This prevents timezone-related off-by-one errors
        const normalizedOriginalStart = new Date(Date.UTC(
          originalStartDate.getFullYear(),
          originalStartDate.getMonth(),
          originalStartDate.getDate()
        ));
        
        const assignmentDate = parseDateStr(assignment.startDate);
        const normalizedNewStart = new Date(Date.UTC(
          assignmentDate.getFullYear(),
          assignmentDate.getMonth(),
          assignmentDate.getDate()
        ));

        const dayOffset = (normalizedNewStart.getTime() - normalizedOriginalStart.getTime()) / 86400000;

        // Session intensities under the athlete's dates ("date-sessionIndex", as the calendar keeps
        // them): same packing of the selected microcycles and the same shift as everything else
        const assignedSessionIntensities: Record<string, IntensityLevel> = {};
        programSessionIntensities.forEach((intensity, key) => {
          const [programDate, sessionIndex] = key.split('|');
          const packed = packedDateMap ? packedDateMap.get(programDate) : programDate;
          if (!packed) return; // a microcycle that wasn't selected
          const date = format(addDays(new Date(`${packed}T12:00:00`), Math.round(dayOffset)), 'yyyy-MM-dd');
          assignedSessionIntensities[`${date}-${sessionIndex}`] = intensity as IntensityLevel;
        });

        try {
          // Shift all program data to match the new start date using normalized dates
          const shiftedExercises = program.exerciseDistribution
            ? shiftExerciseDates(program.exerciseDistribution, normalizedOriginalStart, normalizedNewStart)
            : [];
          
          // Get daily intensity data - try program object first, then global localStorage key
          let sourceDailyIntensity = program.dailyIntensityData;
          if (!sourceDailyIntensity || sourceDailyIntensity.length === 0) {
            try {
              const globalIntensity = localStorage.getItem('dailyIntensityData');
              if (globalIntensity) {
                sourceDailyIntensity = JSON.parse(globalIntensity);
              }
            } catch (e) {
              // ignore
            }
          }
            
          const shiftedDailyIntensity = sourceDailyIntensity
            ? shiftDailyIntensityDates(sourceDailyIntensity, normalizedOriginalStart, normalizedNewStart)
            : [];
            
          const shiftedSections: SessionSection[] = program.sessionSections
            ? Array.isArray(program.sessionSections)
              ? shiftSessionSectionDates(program.sessionSections, normalizedOriginalStart, normalizedNewStart)
              : program.sessionSections as unknown as SessionSection[]
            : [];
            
          const shiftedSupersets = program.supersets
            ? shiftSupersetDates(program.supersets as any, normalizedOriginalStart, normalizedNewStart)
            : {};
            
          const shiftedTrainingDays = program.trainingDays
            ? shiftTrainingDaysDates(program.trainingDays, normalizedOriginalStart, normalizedNewStart)
            : [];
            
          // Derive split states with three-tier fallback:
          // 1. program.daySplitStates (most accurate — includes multi-session days)
          // 2. program.trainingDays (has per-day intensity; off days → 0 sessions)
          // 3. program.dailyIntensityData (per-day intensity from the loading wave)
          const sourceSplitStates: Record<string, number> =
            program.daySplitStates && Object.keys(program.daySplitStates).length > 0
              ? program.daySplitStates
              : (program.trainingDays ?? []).length > 0
                ? (program.trainingDays!).reduce<Record<string, number>>((acc, day) => {
                    acc[day.date] = day.sessions ?? (day.intensity === '0' ? 0 : 1);
                    return acc;
                  }, {})
                : (program.dailyIntensityData ?? []).reduce<Record<string, number>>((acc, di) => {
                    acc[di.date] = di.intensity === '0' ? 0 : 1;
                    return acc;
                  }, {});

          const shiftedDaySplitStates = shiftDaySplitStatesDates(
            sourceSplitStates,
            normalizedOriginalStart,
            normalizedNewStart
          );

          // Build validDates by filtering shiftedTrainingDays by selected
          // mesocycle/microcycle IDs. Training days carry mesocycleId and
          // microcycleId AND are shifted with the same offset as exercises —
          // so their dates are the reliable source of truth for which dates
          // belong to the selected mesos/micros.
          //
          // The previous approach (building validDates from assignedMesocycles
          // startDate/endDate) was wrong because assignedMesocycles dates are
          // recalculated to start from the assignment date, while exercises are
          // shifted relative to the FULL program's earliest date. This caused a
          // date mismatch for partial meso/micro selections.
          const selectedMesoIds = new Set(assignment.selectedMesocycleIds || []);
          const selectedMicroIds = new Set(assignment.selectedMicrocycleIds || []);

          // A training day passes the filter when:
          // - it has a mesocycleId that is in selectedMesoIds, OR it has no
          //   mesocycleId (old data — include unconditionally to stay safe)
          // - same rule for microcycleId
          let filteredTrainingDays = shiftedTrainingDays.filter(td => {
            const mesoOk = !td.mesocycleId || selectedMesoIds.size === 0 || selectedMesoIds.has(td.mesocycleId);
            const microOk = !td.microcycleId || selectedMicroIds.size === 0 || selectedMicroIds.has(td.microcycleId);
            return mesoOk && microOk;
          });

          // ID mismatch guard: if the filter emptied the list but the program has
          // training days, the stored mesocycle IDs don't match the selected ones
          // (e.g. plan re-saved after mesocycle structure was regenerated). Fall
          // back to all shifted training days so the calendar is never blank.
          if (filteredTrainingDays.length === 0 && shiftedTrainingDays.length > 0) {
            filteredTrainingDays = shiftedTrainingDays;
          }

          // Build validDates from the filtered training days.
          let validDates = new Set<string>(filteredTrainingDays.map((td: any) => td.date));

          // Fallback for old programs whose training days carry no meso/micro IDs:
          // derive valid dates from the recalculated assignedMesocycles date ranges.
          // This path may be slightly off for partial selections but avoids data loss.
          if (validDates.size === 0 && (assignment.assignedMesocycles || []).length > 0) {
            assignment.assignedMesocycles.forEach(meso => {
              const mesoStart = parseDateStr(meso.startDate);
              const mesoEnd = parseDateStr(meso.endDate);
              eachDayOfInterval({ start: mesoStart, end: mesoEnd }).forEach(day => {
                validDates.add(format(day, 'yyyy-MM-dd'));
              });
            });
          }

          // Filter all shifted data to validDates.
          // If validDates is still empty, skip filtering (include everything).
          const filteredExercises = validDates.size > 0
            ? shiftedExercises.filter(ex => validDates.has(ex.dayDate))
            : shiftedExercises;
          const filteredSections = validDates.size > 0
            ? shiftedSections.filter(s => validDates.has(s.dayDate))
            : shiftedSections;
          const filteredSupersets = validDates.size > 0
            ? Object.fromEntries(Object.entries(shiftedSupersets).filter(([d]) => validDates.has(d)))
            : shiftedSupersets;
          let filteredDailyIntensity = validDates.size > 0
            ? shiftedDailyIntensity.filter(di => validDates.has(di.date))
            : shiftedDailyIntensity;
          const filteredDaySplitStates = validDates.size > 0
            ? Object.fromEntries(Object.entries(shiftedDaySplitStates).filter(([d]) => validDates.has(d)))
            : shiftedDaySplitStates;

          // Fallback: if the program had no daySplitStates or trainingDays stored,
          // build them from the assignment's already-shifted mesocycles so the
          // calendar can always display sessions for a non-selected assignment
          // via the cache rendering path (which relies on these fields).
          let finalDaySplitStates = filteredDaySplitStates;
          let finalTrainingDays = filteredTrainingDays;

          // If training days are still empty but shifted daily intensity data is
          // available, build them from that. This covers plans where only
          // dailyIntensityData was saved (skipped microcycle planning step).
          if (finalTrainingDays.length === 0 && shiftedDailyIntensity.length > 0) {
            finalTrainingDays = shiftedDailyIntensity.map((di: any) => ({
              date: di.date,
              dayOfWeek: new Date(di.date + 'T12:00:00').getDay(),
              dayName: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(di.date + 'T12:00:00').getDay()],
              mesocycleId: di.mesocycleId,
              microcycleId: di.microcycleId,
              isTestDay: false,
              isEventDay: false,
              isTrainingDay: di.intensity !== '0',
              intensity: di.intensity,
              sessions: di.intensity === '0' ? 0 : 1,
              sessionNames: di.intensity === '0' ? [] : ['Session 1'],
            }));
            // Sync split states from this derived training days list
            if (Object.keys(finalDaySplitStates).length === 0) {
              finalDaySplitStates = finalTrainingDays.reduce<Record<string, number>>((acc, td: any) => {
                acc[td.date] = td.sessions;
                return acc;
              }, {});
            }
          }

          if (Object.keys(finalDaySplitStates).length === 0 && assignment.assignedMesocycles?.length > 0) {
            const splitStates: Record<string, number> = {};
            const trainingDaysList: any[] = [];

            // Build a lookup from shiftedDailyIntensity for per-day overrides
            const dailyIntensityLookup = new Map<string, string>();
            shiftedDailyIntensity.forEach((di: any) => {
              if (di.date && di.intensity) dailyIntensityLookup.set(di.date, di.intensity);
            });

            assignment.assignedMesocycles.forEach(meso => {
              const mesoStart = parseDateStr(meso.startDate);
              const mesoEnd = parseDateStr(meso.endDate);
              const allDays = eachDayOfInterval({ start: mesoStart, end: mesoEnd });
              let microOffset = 0;
              (meso.microcycles || []).forEach(micro => {
                const microIntensity = (micro.intensity || meso.intensity || '5') as string;
                for (let i = 0; i < micro.duration; i++) {
                  const day = allDays[microOffset + i];
                  if (!day) continue;
                  const dateString = format(day, 'yyyy-MM-dd');
                  // Per-day intensity overrides microcycle intensity
                  const intensity = dailyIntensityLookup.get(dateString) || microIntensity;
                  const numSessions = intensity === '0' ? 0 : 1;
                  splitStates[dateString] = numSessions;
                  trainingDaysList.push({
                    date: dateString,
                    dayOfWeek: day.getDay(),
                    dayName: format(day, 'EEEE'),
                    mesocycleId: meso.id,
                    microcycleId: micro.id,
                    isTestDay: false,
                    isEventDay: false,
                    isTrainingDay: intensity !== '0',
                    intensity,
                    sessions: numSessions,
                    sessionNames: numSessions > 0 ? ['Session 1'] : [],
                  });
                }
                microOffset += micro.duration;
              });
            });

            finalDaySplitStates = splitStates;
            if (finalTrainingDays.length === 0) {
              finalTrainingDays = trainingDaysList;
            }
          }

          // SYNC: build filteredDailyIntensity from finalTrainingDays if it came out empty.
          // This covers the common case where program.dailyIntensityData was absent or its
          // dates didn't overlap with validDates (e.g. the plan was saved before step 2).
          if (filteredDailyIntensity.length === 0 && finalTrainingDays.length > 0) {
            filteredDailyIntensity = finalTrainingDays.map((td: any) => ({
              date: td.date,
              intensity: td.intensity,
              mesocycleId: td.mesocycleId,
              microcycleId: td.microcycleId,
            })) as typeof filteredDailyIntensity;
          }

          // CLAMP: off-intensity days must have 0 sessions.
          // Guard: never zero out a date that was explicitly set to >0 sessions in the
          // program's own daySplitStates — those represent deliberate coach decisions and
          // the dailyIntensityData may be stale (e.g. saved before loading-wave was done).
          const programmedSessionDates = new Set(
            Object.entries(filteredDaySplitStates)
              .filter(([, count]) => (count as number) > 0)
              .map(([date]) => date)
          );
          filteredDailyIntensity.forEach((di: any) => {
            if (di.intensity === '0' && !programmedSessionDates.has(di.date)) {
              finalDaySplitStates[di.date] = 0;
            }
          });
          // Sync finalTrainingDays to match clamped intensity
          finalTrainingDays = finalTrainingDays.map((td: any) => {
            const di = filteredDailyIntensity.find((d: any) => d.date === td.date);
            if (di && di.intensity !== td.intensity) {
              const isOff = di.intensity === '0';
              if (isOff && programmedSessionDates.has(td.date)) return td;
              return {
                ...td,
                intensity: di.intensity,
                sessions: isOff ? 0 : (td.sessions || 1),
                sessionNames: isOff ? [] : (td.sessionNames?.length ? td.sessionNames : ['Session 1']),
                isTrainingDay: !isOff,
              };
            }
            return td;
          });

          // No empty sessions: a day gets as many sessions as it has sessions WITH exercises (the
          // program's days carry a default "Session 1" even without any exercise — it showed up as
          // an empty session in the calendar and in the athlete app)
          {
            const sessionsWithExercises = new Map<string, number>();
            for (const ex of filteredExercises as Array<{ dayDate: string; sessionIndex?: number }>) {
              const n = (ex.sessionIndex ?? 0) + 1;
              sessionsWithExercises.set(ex.dayDate, Math.max(sessionsWithExercises.get(ex.dayDate) ?? 0, n));
            }
            const dates = new Set<string>([
              ...Object.keys(finalDaySplitStates),
              ...finalTrainingDays.map((td: { date: string }) => td.date),
            ]);
            const nextSplit: Record<string, number> = {};
            dates.forEach(d => { nextSplit[d] = sessionsWithExercises.get(d) ?? 0; });
            finalDaySplitStates = nextSplit;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            finalTrainingDays = finalTrainingDays.map((td: any) => {
              const n = sessionsWithExercises.get(td.date) ?? 0;
              return {
                ...td,
                sessions: n,
                sessionNames: Array.from({ length: n }, (_, i) => td.sessionNames?.[i] ?? `Session ${i + 1}`),
                isTrainingDay: n > 0,
              };
            });
          }

          // Transfer tests & events to calendarEvents (one entry per scheduled date).
          // Returns the athlete's full event list INCLUDING the ones just added — the sync must
          // get this list: getEventsForAthlete() still returns the pre-assign snapshot here, so
          // syncing with it sent the previous assignment's tests to the app, not the new ones.
          // The assignment these tests/events belong to (deleting it removes them again)
          const eventsAssignmentId = newAssignment?.id ?? selectedAssignmentId ?? undefined;
          const transferTestsEvents = async (): Promise<CalendarEvent[]> => {
            const existingEvents = getEventsForAthlete(athlete.id);
            try {
              // The plan's tests and events the athlete doesn't have yet (utils/assignmentEvents —
              // the coach mobile app assigns them the same way)
              const toAdd = assignmentTestsEvents(assignment, existingEvents, parametersData?.parameters, eventsAssignmentId);
              const added = toAdd.length > 0 ? await addCalendarEvents(athlete.id, toAdd) : [];
              return [...existingEvents, ...added];
            } catch (evtError) {
              console.error('[handleAssignProgram] Error transferring tests/events:', evtError);
              return existingEvents;
            }
          };

          // Reuse the formula data cached by the load-sync (built when this athlete's
          // calendar was first loaded). Only re-fetch if the cache is empty, which happens
          // when the user assigns a plan without having opened the calendar first.
          const athleteFormulaData: AthleteFormulaData =
            athleteFormulaDataRef.current ?? await buildAthleteFormulaData();
          athleteFormulaDataRef.current = athleteFormulaData;

          // Tests/events first, so the athlete schedule sync below includes them
          const athleteEventsForSync = await transferTestsEvents();

          if (mergeIntoExisting) {
            // MERGE PATH: add program sessions into the current active assignment.
            // The program's mesocycles/microcycles get ids of their own inside this assignment
            // (every program uses "meso-1", "micro-1-1", …) and are recorded on the assignment —
            // otherwise the merged program's values overwrite the earlier program's and its days
            // can't be mapped to a mesocycle/week (no planned values in the athlete app).
            const existingAssignment = assignments.find(a => a.id === selectedAssignmentId);
            const merged = namespaceProgramForMerge({
              trainingDays: finalTrainingDays,
              dailyIntensity: filteredDailyIntensity,
              parameterValues: (program.parameterValues || {}) as Record<string, unknown>,
              programMesocycles: assignment.assignedMesocycles || [],
              tag: Date.now().toString(36),
            });
            // The merged sessions are new: logs left at their positions by removed sessions
            // must not attach to them (same offset rule as mergeSessionData)
            const mergeFromIndex: Record<string, number> = {};
            new Set<string>([
              ...filteredExercises.map(ex => ex.dayDate),
              ...finalTrainingDays.map((td: { date: string }) => td.date),
            ]).forEach(dayDate => {
              const existing = editing.exerciseDistribution.filter(ex => ex.dayDate === dayDate);
              mergeFromIndex[dayDate] = existing.length > 0 ? Math.max(...existing.map(ex => ex.sessionIndex)) + 1 : 0;
            });
            void unlinkSessionLogs(Object.keys(mergeFromIndex), undefined, mergeFromIndex);

            editing.mergeSessionData(
              filteredExercises,
              filteredSections,
              filteredSupersets,
              merged.trainingDays,
              finalDaySplitStates,
              merged.dailyIntensity,
              merged.parameterValues,
            );
            // Their own session intensities, at the merged sessions' places
            editing.mergeSessionIntensities(Object.fromEntries(
              Object.entries(assignedSessionIntensities).map(([key, intensity]) => {
                const sep = key.lastIndexOf('-');
                const date = key.slice(0, sep);
                return [`${date}-${Number(key.slice(sep + 1)) + (mergeFromIndex[date] ?? 0)}`, intensity];
              }),
            ));
            // Record the merged mesocycles and widen the date range so the calendar renders them
            if (selectedAssignmentId) {
              const newStartIso = assignment.startDate;
              const allDates = finalTrainingDays.map((td: any) => td.date).sort();
              const newEndDate = allDates.length > 0
                ? new Date(allDates[allDates.length - 1] + 'T12:00:00').toISOString()
                : assignment.startDate;
              const updatedStart = existingAssignment
                ? (new Date(existingAssignment.startDate) < new Date(newStartIso) ? existingAssignment.startDate : newStartIso)
                : newStartIso;
              const updatedEnd = existingAssignment && existingAssignment.endDate
                ? (new Date(existingAssignment.endDate) > new Date(newEndDate) ? existingAssignment.endDate : newEndDate)
                : newEndDate;
              await athleteData.updateCalendarAssignment(selectedAssignmentId, {
                startDate: updatedStart,
                endDate: updatedEnd,
                assignedMesocycles: [...(existingAssignment?.assignedMesocycles ?? []), ...merged.mesocycles],
              });
            }
            // No separate sync here: mergeSessionData changes the editing state → auto-save →
            // the auto-sync sends the WHOLE assignment (both programs, their tests/events) to the
            // athlete app. A partial sync of only the merged days raced with it and replaced
            // shared days with the new program's sessions alone.

            // Keep the stored snapshot's parameter values complete until the auto-save rewrites it
            if (selectedAssignmentId) {
              const mergeStorageKey = `athlete-assignment-${selectedAssignmentId}`;
              const existingSnapshot = localStorage.getItem(mergeStorageKey);
              if (existingSnapshot) {
                try {
                  const parsed = JSON.parse(existingSnapshot);
                  persistAssignmentPlan(mergeStorageKey, JSON.stringify({
                    ...parsed,
                    parameterValues: { ...(parsed.parameterValues ?? {}), ...merged.parameterValues },
                  }));
                } catch {
                  // ignore — snapshot update is best-effort
                }
              }
            }
          } else if (newAssignment) {
            // CREATE PATH: save to new assignment key and switch to it.
            // Guard: newAssignment.id must be defined — if it's undefined the key becomes
            // "athlete-assignment-undefined" which collides across all assignments and
            // accumulates stale data from multiple programs.
            if (!newAssignment.id) {
              console.error('[handleAssignProgram] newAssignment.id is undefined — skipping localStorage write to prevent key collision');
            } else {
            const storageKey = `athlete-assignment-${newAssignment.id}`;
            const dataToSave = {
              exerciseDistribution: filteredExercises,
              sessionSections: filteredSections,
              supersets: filteredSupersets,
              parameterValues: program.parameterValues || {},
              dailyIntensity: filteredDailyIntensity,
              trainingDays: finalTrainingDays,
              daySplitStates: finalDaySplitStates,
              sessionIntensities: assignedSessionIntensities,
              copiedFromProgram: program.id,
              copiedAt: new Date().toISOString(),
            };

            persistAssignmentPlan(storageKey, JSON.stringify(dataToSave));

            // Sync to athlete_schedule so the athlete app can read sessions.
            // Use React state first; fall back to a direct Supabase query if connections
            // haven't finished loading yet (avoids the race condition on first render).
            let createConnectionId = getConnectionForAthlete(athlete.id)?.id;
            if (!createConnectionId && user) {
              const { data: connRow } = await supabase
                .from('athlete_connections')
                .select('id')
                .eq('athlete_local_id', athlete.id)
                .eq('coach_user_id', athletesId ?? user.id)
                .maybeSingle();
              createConnectionId = connRow?.id;
            }
            if (createConnectionId) {
              syncAthleteSchedule(
                createConnectionId,
                newAssignment,
                dataToSave.trainingDays,
                dataToSave.exerciseDistribution,
                program.name ?? (program as { wizardData?: { planName?: string } }).wizardData?.planName ?? 'Training Plan',
                dataToSave.parameterValues || {},
                dataToSave.sessionSections,
                toolboxData?.entries,
                dataToSave.supersets,
                assignedSessionIntensities,
                enrichEvents(athleteEventsForSync),
                athleteFormulaData,
              )
                // The calendar shows athlete_schedule rows over the plan where they exist — reload
                // the new plan's dates so rows left by an earlier program can't hide its sessions
                .then(() => refreshLiveScheduleRange(createConnectionId!, dataToSave.trainingDays.map((td: { date: string }) => td.date)))
                .catch(e => console.error('[ASSIGN] ✗ athlete schedule sync failed:', e));
            } else {
              console.warn('[ASSIGN] create: no connection found for athlete', athlete.id,
                '— schedule not synced. Create an invite link for this athlete to enable app sync.');
            }

            // Update cache immediately
            setAssignmentDataCache(prev => ({
              ...prev,
              [newAssignment.id]: dataToSave,
            }));

            // Auto-select the new assignment so its editing state loads immediately
            setSelectedAssignmentId(newAssignment.id);
            } // end else (newAssignment.id defined)
          }
        } catch (shiftError) {
          console.error('[handleAssignProgram] Error shifting dates:', shiftError);
          if (newAssignment) {
            athleteData.deleteCalendarAssignment(newAssignment.id);
          }
          toast({
            title: "Assignment failed",
            description: "An error occurred while processing the program data. Please try again.",
            variant: "destructive",
          });
          return;
        }
      }
    }

    setShowAssignDialog(false);
    setSelectedDate(null);
  }, [athlete.id, athleteData, getProgram, addCalendarEvent, getEventsForAthlete, selectedAssignmentId, editing.mergeSessionData, editing.exerciseDistribution, assignments, unlinkSessionLogs, user, athletesId, refreshLiveScheduleRange]);

  const handleDeleteAssignment = async () => {
    if (!deleteAssignment) return;
    const assignmentToDelete = deleteAssignment;
    setDeleteAssignment(null);

    // Every date this assignment covers: its recorded mesocycles, its date range (widened when
    // programs were merged into it) and the days stored in its snapshot
    const coveredDates = new Set<string>();
    const addRange = (startIso?: string, endIso?: string) => {
      if (!startIso || !endIso) return;
      const start = new Date(startIso.slice(0, 10) + 'T12:00:00');
      const end = new Date(endIso.slice(0, 10) + 'T12:00:00');
      if (isNaN(start.getTime()) || isNaN(end.getTime())) return;
      for (let d = new Date(start); d <= end; d = new Date(d.getTime() + 86400000)) {
        coveredDates.add(d.toISOString().slice(0, 10));
      }
    };
    for (const meso of assignmentToDelete.assignedMesocycles) addRange(meso.startDate, meso.endDate);
    addRange(assignmentToDelete.startDate, assignmentToDelete.endDate);
    try {
      const snapshot = JSON.parse(localStorage.getItem(`athlete-assignment-${assignmentToDelete.id}`) ?? 'null');
      (snapshot?.trainingDays ?? []).forEach((td: { date?: string }) => { if (td.date) coveredDates.add(td.date); });
    } catch { /* ignore */ }

    // Remove from assignments list
    athleteData.deleteCalendarAssignment(assignmentToDelete.id);

    // Clean up localStorage entry for this assignment
    removeAssignmentPlan(assignmentToDelete.id);

    // If this was the selected assignment, deselect it
    if (selectedAssignmentId === assignmentToDelete.id) {
      setSelectedAssignmentId(null);
    }

    // Logged sessions stay in the athlete's history but are unlinked from these dates
    void unlinkSessionLogs([...coveredDates]);

    // The calendar must not keep showing the deleted rows' sessions until a reload (they used to
    // hide the sessions of a program assigned afterwards on the same dates)
    coveredDates.forEach(date => {
      clearedDatesRef.current.add(date);
      setTimeout(() => { clearedDatesRef.current.delete(date); }, 10000);
    });
    setLiveScheduleMap(prev => {
      const next = new Map(prev);
      coveredDates.forEach(date => next.delete(date));
      return next;
    });

    // Tests/events that came with this assignment go with it: tagged ones, and (older data
    // without the tag) the reviewed tests/events of the assignment on their scheduled dates
    const assignedKeys = new Set<string>();
    (assignmentToDelete.reviewedSubGoals ?? []).forEach(sg =>
      sg.scheduledDates.forEach(d => assignedKeys.add(`test|${sg.testMethod}|${d.substring(0, 10)}`)));
    (assignmentToDelete.reviewedEvents ?? []).forEach(evt =>
      evt.scheduledDates.forEach(d => assignedKeys.add(`event|${evt.name}|${d.substring(0, 10)}`)));
    void deleteCalendarEventsWhere(athlete.id, e =>
      e.assignmentId === assignmentToDelete.id ||
      (!e.assignmentId && assignedKeys.has(`${e.type}|${e.title}|${e.date}`)));

    // Delete athlete_schedule rows for every date covered by this assignment
    const connection = getConnectionForAthlete(athlete.id);
    if (connection) {
      const datesToDelete = [...coveredDates];
      if (datesToDelete.length > 0) {
        const BATCH = 200;
        for (let i = 0; i < datesToDelete.length; i += BATCH) {
          const batch = datesToDelete.slice(i, i + BATCH);
          const { error } = await supabase
            .from('athlete_schedule')
            .delete()
            .eq('athlete_connection_id', connection.id)
            .in('date', batch);
          if (error) {
            console.error('[deleteAssignment] ✗ failed to remove schedule rows:', error.message);
          }
        }
      }
    }
  };

  const handleDeleteAssignmentById = (assignmentId: string) => {
    const assignment = assignments.find(a => a.id === assignmentId);
    if (assignment) {
      setDeleteAssignment(assignment);
    }
  };

  const handleViewModeChange = (mode: string) => {
    if (mode) {
      setViewMode(mode as ViewMode);
    }
  };

  const weekDayHeaders = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  const isMasterMode = viewMode === 'master';

  return (
    <div className="space-y-4">
      {calendarEditor && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/80 px-4 py-2.5">
          <div className="flex items-center gap-2 text-sm min-w-0">
            <Lock className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0">
              <span className="font-medium">{calendarEditor} is editing this calendar.</span>
              <span className="text-muted-foreground"> You can look through it — changes are possible once they're done.</span>
            </span>
          </div>
          {isOwner && (
            <Button size="sm" variant="outline" className="gap-1.5" disabled={takingOver}
              title={`${calendarEditor}'s changes so far are kept`}
              onClick={() => void takeOverCalendar()}>
              {takingOver ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Hand className="h-3.5 w-3.5" />}
              Take over editing
            </Button>
          )}
        </div>
      )}
      <ReadOnlyGuard active={!!calendarEditor} glimpseBypass={false} className="space-y-4">
      <Card>
        <CardHeader className="pb-4">
          {/* Navigation and Controls Row */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            {/* Left: Title with Calendar Icon */}
            <div className="flex items-center gap-2 min-w-0 shrink">
              <Calendar className="h-5 w-5 text-primary shrink-0" />
              <span className="text-base font-semibold whitespace-nowrap">Athlete Calendar</span>
              <span className="text-sm text-muted-foreground ml-1 truncate">
                {dateRangeDisplay}
              </span>
            </div>

            {/* Center/Right: Controls */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {/* View Mode Toggle (Calendar vs Master Planner) */}
              <ToggleGroup type="single" value={isMasterMode ? 'master' : 'calendar'} onValueChange={(v) => {
                if (v === 'master') {
                  setViewMode('master');
                } else if (v === 'calendar') {
                  setViewMode('4week');
                }
              }}>
                <ToggleGroupItem value="calendar" aria-label="Calendar view" className="h-8 px-3 gap-1.5" data-nav>
                  <LayoutGrid className="h-4 w-4" />
                  <span className="text-xs">Calendar</span>
                </ToggleGroupItem>
                <ToggleGroupItem value="master" aria-label="Master Planner view" className="h-8 px-3 gap-1.5" data-nav>
                  <Columns className="h-4 w-4" />
                  <span className="text-xs">Master Planner</span>
                </ToggleGroupItem>
              </ToggleGroup>

              {/* Review Plan — visible when selected assignment has ended */}
              {(() => {
                const sel = editing.selectedAssignment;
                if (!sel) return null;
                const ended = parseDateStr(sel.endDate) < new Date();
                if (!ended) return null;
                const hasReview =
                  sel.outcomeRating != null ||
                  sel.outcomeGoalAchievement != null ||
                  sel.outcomeLoadTolerance != null ||
                  (sel.outcomeNotes ?? '').trim().length > 0;
                return (
                  <Button
                    variant={hasReview ? 'default' : 'outline'}
                    size="sm"
                    className="h-8 gap-1.5"
                    onClick={() => setReviewAssignment(sel)}
                  >
                    <ClipboardList className="h-4 w-4" />
                    {hasReview ? 'Edit Review' : 'Review Plan'}
                  </Button>
                );
              })()}

              {/* Master Planner specific controls */}
              {isMasterMode && (
                <>
                  {/* Weeks-per-view toggle */}
                  <div className="flex items-center gap-1 bg-muted rounded-lg p-1">
                    {([1, 2, 4] as const).map(w => (
                      <Button
                        key={w}
                        variant={masterWeeksToDisplay === w ? 'default' : 'ghost'}
                        size="sm"
                        onClick={() => setMasterWeeksToDisplay(w)}
                        data-nav
                        className="h-7 px-3 text-xs"
                      >
                        {w}W
                      </Button>
                    ))}
                  </div>

                  {/* Day of Week Selector */}
                  <Select 
                    value={selectedDayOfWeek.toString()} 
                    onValueChange={(v) => setSelectedDayOfWeek(parseInt(v))}
                  >
                    <SelectTrigger className="w-32 h-8" data-nav>
                      <SelectValue placeholder="Select Day" />
                    </SelectTrigger>
                    <SelectContent className="z-[200] bg-background border" data-nav>
                      {DAY_NAMES.map((day, idx) => (
                        <SelectItem key={idx} value={(idx + 1).toString()}>{day}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {/* Assignment Selector (if multiple) */}
                  {assignments.length > 1 && (
                    <Select 
                      value={selectedAssignmentId || ''} 
                      onValueChange={setSelectedAssignmentId}
                    >
                      <SelectTrigger className="w-40 h-8" data-nav>
                        <SelectValue placeholder="Select Program" />
                      </SelectTrigger>
                      <SelectContent data-nav>
                        {assignments.map(a => (
                          <SelectItem key={a.id} value={a.id}>{a.programName}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </>
              )}

              {/* Calendar view controls */}
              {!isMasterMode && (
                <>
                  {/* Navigation */}
                  <Button variant="outline" size="icon" onClick={handlePrevious}>
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <Button variant="outline" size="sm" onClick={handleToday} data-nav>
                    Today
                  </Button>
                  <Button variant="outline" size="icon" onClick={handleNext}>
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </>
              )}

              {/* AI Assistant button */}
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5"
                onClick={() => {
                  setFocusedSessionCtx(undefined);
                  setAiOpenTrigger(prev => prev + 1);
                }}
              >
                <Bot className="h-4 w-4" />
                <span className="text-xs">AI Assistant</span>
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="overflow-x-auto relative">
          {isCalendarLoading && (
            <div className="absolute inset-0 bg-background/70 backdrop-blur-sm flex items-center justify-center z-10 rounded-b-lg min-h-[200px]">
              <div className="flex flex-col items-center gap-3 text-muted-foreground">
                <Loader2 className="h-8 w-8 animate-spin" />
                <span className="text-sm">Loading calendar...</span>
              </div>
            </div>
          )}
          {isMasterMode ? (
            // Master Planner Grid
            assignments.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-64 text-muted-foreground">
                <Calendar className="h-12 w-12 mb-4 opacity-50" />
                <p>No programs assigned yet.</p>
                <p className="text-sm">Assign a program to view the Master Planner.</p>
              </div>
            ) : !editing.selectedAssignment ? (
              <div className="flex items-center justify-center h-64 text-muted-foreground">
                Select a program to view
              </div>
            ) : (
              <MasterPlannerGrid
                mesocycles={mesocyclesFromAssignment}
                sessionMetaScope={selectedAssignmentId ?? undefined}
                calendarDays={masterPlannerCalendarDays}
                selectedDayOfWeek={selectedDayOfWeek}
                onSessionClick={(dayDate, sessionIndex) => {
                  if (selectedAssignmentId) {
                    setSelectedSessionInfo({
                      dayDate,
                      sessionIndex,
                      assignmentId: selectedAssignmentId,
                    });
                    setSessionSheetOpen(true);
                  }
                }}
                dailyIntensityData={editing.dailyIntensityData}
                parameterValues={editing.parameterValues}
                currentMesocycle={currentMesocycleFromAssignment}
                trainingDays={editing.trainingDays}
                toolboxData={toolboxData}
                weeksToDisplay={masterWeeksToDisplay}
                onWeeksToDisplayChange={setMasterWeeksToDisplay}
                onParameterChange={editing.handleParameterChange}
                onParameterChanges={editing.handleParameterChanges}
                onExerciseOverridesReset={editing.handleExerciseOverridesReset}
                sessionSections={editing.sessionSections}
                supersets={editing.supersets}
                onSessionNameChange={editing.handleSessionNameChange}
                onSessionCommentChange={handleSessionNotesChange}
                onSectionCommentChange={handleSectionNotesChange}
                sessionNoteOf={sessionNoteOf}
                onExerciseNotesChange={editing.handleExerciseNotesChange}
                onExerciseEachSideChange={editing.handleExerciseEachSideChange}
                onExerciseSessionSlotChange={editing.handleExerciseSessionSlotChange}
                onExerciseVisibilityChange={editing.handleExerciseVisibilityChange}
                onSupersetRestChange={editing.handleSupersetRestChange}
                onDayIntensityChange={editing.handleDayIntensityChange}
                onSessionIntensityChange={editing.handleSessionIntensityChange}
                onSectionReorder={editing.handleSectionReorder}
                onExerciseReorder={editing.handleExerciseReorder}
                onAddSectionToSession={editing.handleAddSectionToSession}
                onAddExerciseToSection={(dayDate, sessionIndex, sectionId) => {
                  if (!selectedAssignmentId) return;
                  setSelectedSessionInfo({ dayDate, sessionIndex, assignmentId: selectedAssignmentId });
                  setAddExerciseSectionId(sectionId);
                  setSessionSheetOpen(true);
                }}
                onCopyExercise={editing.handleCopyExercise}
                onPasteExercise={editing.handlePasteExercise}
                copiedExercise={editing.copiedExercise}
                onExerciseDuplicate={editing.handleExerciseDuplicate}
                onExerciseDelete={editing.handleExerciseDelete}
                onToggleSuperset={editing.handleToggleSuperset}
                onSectionDuplicate={editing.handleSectionDuplicate}
                onSectionDelete={editing.handleSectionDelete}
                onCopySession={editing.handleCopySession}
                onDeleteSession={handleDeleteSession}
                onPasteSession={editing.handlePasteSession}
                copiedSession={editing.copiedSession}
                onCopyDay={editing.handleCopyDay}
                onClearDay={requestClearDay}
                onPasteDay={editing.handlePasteDay}
                copiedDay={editing.copiedDay}
                onAddSession={(dayDate: string) => {
                  const newIdx = editing.daySplitStates[dayDate] ?? 0;
                  editing.handleAddSession(dayDate);
                  void unlinkSessionLogs([dayDate], undefined, { [dayDate]: newIdx });
                }}
                allExerciseDistribution={editing.exerciseDistribution}
                onExerciseChange={editing.handleExerciseChange}
                selectedAthleteId={athlete.id}
                athleteConnectionId={getConnectionForAthlete(athlete.id)?.id}
                athletePerformanceParameters={athleteData.athletePerformanceParameters.filter(
                  p => p.athleteId === athlete.id
                )}
                sessionLogs={sessionLogs}
                onCompletedSessionClick={handleCompletedSessionClick}
              />
            )
          ) : (
            // Calendar View
            <div className="min-w-[756px]">
              {/* Day Headers */}
              <div className="grid grid-cols-7 gap-1.5 mb-3">
                {weekDayHeaders.map(day => (
                  <div
                    key={day}
                    className="text-center text-sm font-medium text-muted-foreground py-2"
                  >
                    {day}
                  </div>
                ))}
              </div>

              {/* Week Rows */}
              <DragDropContext onDragStart={handleSessionDragStart} onDragEnd={handleSessionDragEnd}>
                <div className="space-y-4">
                  {weeks.map((week, idx) => (
                    <AthleteCalendarWeekRow
                      key={`week-${idx}`}
                      week={week}
                      weekIdx={idx}
                      onSessionClick={handleSessionClick}
                      onDayClick={handleDayClick}
                      onAddSession={handleAddSession}
                      onAddSessionFromLibrary={selectedAssignmentId ? (date: Date) => setLibraryPickDate(format(date, 'yyyy-MM-dd')) : undefined}
                      onDeleteAssignment={handleDeleteAssignmentById}
                      // Week operations
                      copiedWeek={editing.copiedWeek}
                      onCopyWeek={editing.handleCopyWeek}
                      onClearWeek={requestClearWeek}
                      onPasteWeek={editing.handlePasteWeek}
                      // Day operations
                      copiedDay={editing.copiedDay}
                      onCopyDay={editing.handleCopyDay}
                      onClearDay={requestClearDay}
                      onPasteDay={editing.handlePasteDay}
                      // Session operations
                      copiedSession={editing.copiedSession}
                      onCopySession={editing.handleCopySession}
                      onDeleteSession={handleDeleteSession}
                      onPasteSession={editing.handlePasteSession}
                      // Intensity editing
                      onIntensityChange={editing.handleDayIntensityChange}
                      // Ref-based drag end timestamp for click suppression
                      lastDragEndRef={lastDragEndRef}
                      // Athlete context for baseline auto-fill
                      athleteId={athlete.id}
                      athletePerformanceParameters={athleteData.athletePerformanceParameters.filter(
                        p => p.athleteId === athlete.id
                      )}
                      athleteBiometrics={athleteData.getAthleteBiometrics(athlete.id)}
                      onAddCalendarEvent={handleAddCalendarEvent}
                      onDeleteCalendarEvent={handleDeleteCalendarEvent}
                      sessionLogs={sessionLogs}
                      onCompletedSessionClick={handleCompletedSessionClick}
                      onUnfinishedSessionClick={(log) => setUnfinishedLogId(log.id)}
                      onAddAppointment={handleAddAppointment}
                      onAppointmentClick={handleAppointmentClick}
                    />
                  ))}
                </div>
              </DragDropContext>
            </div>
          )}
        </CardContent>
      </Card>


      {/* Completed Session Sheet */}
      <CompletedSessionSheet
        log={selectedCompletedLog}
        open={completedSheetOpen}
        onClose={() => { setCompletedSheetOpen(false); setSelectedCompletedLog(null); }}
        connectionId={getConnectionForAthlete(athlete.id)?.id}
        canReply={canWriteTo(athlete.id)}
        onTimingChanged={(change, moved) => {
          setSelectedCompletedLog(prev => (prev ? { ...prev, ...change } : prev));
          setSessionLogsVersion(v => v + 1);
          if (moved) setLiveScheduleVersion(v => v + 1);
        }}
        onAddToAthleteNotes={async (text) => {
          const current = athleteData.athletes.find(a => a.id === athlete.id) ?? athlete;
          const note = { id: `note-${Date.now()}`, text, timestamp: new Date().toISOString() };
          await athleteData.updateAthlete(athlete.id, { notesHistory: [note, ...(current.notesHistory ?? [])] });
        }}
      />

      {/* Close / reset an unfinished session */}
      <UnfinishedSessionDialog
        open={!!unfinishedLogId}
        logId={unfinishedLogId}
        connectionId={getConnectionForAthlete(athlete.id)?.id ?? null}
        onClose={() => setUnfinishedLogId(null)}
        onChanged={() => setSessionLogsVersion(v => v + 1)}
      />

      {/* Plan Review Dialog */}
      {reviewAssignment && (
        <PlanReviewDialog
          open={!!reviewAssignment}
          onOpenChange={(open) => { if (!open) setReviewAssignment(null); }}
          assignment={reviewAssignment}
          onSave={(updates) => {
            athleteData.updateCalendarAssignment(reviewAssignment.id, updates);
            setReviewAssignment(null);
          }}
        />
      )}

      {/* Assign Program Dialog */}
      <AlertDialog open={clearRequest !== null} onOpenChange={(open) => { if (!open) setClearRequest(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{clearRequest?.kind === 'week' ? 'Clear entire week?' : 'Clear day?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {clearRequest?.kind === 'week'
                ? `This deletes all sessions and resets every day of the week of ${clearRequest ? format(new Date(clearRequest.start + 'T12:00:00'), 'MMM d') : ''}.`
                : `This deletes all sessions of ${clearRequest ? format(new Date(clearRequest.start + 'T12:00:00'), 'EEE, MMM d') : ''}.`}
              {' '}This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {clearRequestEvents.length > 0 && (
            <label className="flex items-start gap-2 rounded-md border p-3 text-sm cursor-pointer">
              <Checkbox
                checked={clearEventsToo}
                onCheckedChange={(checked) => setClearEventsToo(checked === true)}
                className="mt-0.5"
              />
              <span>
                Also remove tests &amp; events ({clearRequestEvents.length})
                <span className="block text-xs text-muted-foreground">
                  {[...new Set(clearRequestEvents.map(e => e.title))].slice(0, 4).join(', ')}
                  {new Set(clearRequestEvents.map(e => e.title)).size > 4 ? ', …' : ''}
                </span>
              </span>
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { void confirmClear(); }}
            >
              {clearRequest?.kind === 'week' ? 'Clear week' : 'Clear day'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AppointmentDialog
        open={appointmentDialog.open}
        onOpenChange={open => setAppointmentDialog(d => ({ ...d, open }))}
        athleteId={athlete.id}
        initial={appointmentDialog.initial}
        defaultDate={appointmentDialog.date}
        defaultSessionName={appointmentDialog.sessionName}
        sessionNamesOn={sessionNamesOn}
      />

      <AssignProgramDialog
        open={showAssignDialog}
        onOpenChange={setShowAssignDialog}
        programs={programs}
        selectedDate={selectedDate || new Date()}
        onAssign={handleAssignProgram}
        athleteId={athlete.id}
        athletePerformanceParameters={athleteData.getAthletePerformanceParameters(athlete.id)}
      />

      {/* Delete Confirmation */}
      <AlertDialog open={!!deleteAssignment} onOpenChange={() => setDeleteAssignment(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Assignment</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to remove "{deleteAssignment?.programName}" from the calendar?
              This will not delete the original training program.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteAssignment}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <SessionLibraryPickerDialog
        open={libraryPickDate !== null}
        onOpenChange={(o) => { if (!o) setLibraryPickDate(null); }}
        dayLabel={libraryPickDate ? format(new Date(`${libraryPickDate}T12:00:00`), 'EEE, d MMM') : undefined}
        onPick={handleAddFromLibrary}
      />

      {/* Workout Session Sheet for viewing/editing sessions */}
      {selectedSessionInfo && selectedSessionInfo.dayDate && selectedSessionInfo.assignmentId !== undefined && (
        <WorkoutSessionSheet
          storageScope={selectedAssignmentId ?? undefined}
          isOpen={sessionSheetOpen}
          openLibraryForSectionId={addExerciseSectionId}
          onClose={() => {
            setSessionSheetOpen(false);
            setSelectedSessionInfo(null);
            setAddExerciseSectionId(null);
          }}
          dayDate={selectedSessionInfo.dayDate}
          sessionIndex={selectedSessionInfo.sessionIndex}
          totalSessionsOnDay={editing.daySplitStates[selectedSessionInfo.dayDate] || 1}
          exercises={editing.exerciseDistribution.filter(
            ex => ex.dayDate === selectedSessionInfo.dayDate && ex.sessionIndex === selectedSessionInfo.sessionIndex
          ).map(ex => ({
            ...ex,
            id: ex.id || `${ex.exerciseId}-${ex.dayDate}-${ex.sessionIndex}`,
          }))}
          mesocycleId={(() => {
            // Find the correct mesocycleId from trainingDays for this date
            const trainingDay = editing.trainingDays.find(td => td.date === selectedSessionInfo.dayDate);
            if (trainingDay?.mesocycleId) return trainingDay.mesocycleId;
            // Fallback to first mesocycle
            return editing.selectedAssignment?.assignedMesocycles[0]?.id || '';
          })()}
          microcycleIndex={(() => {
            // Find the correct microcycleIndex from trainingDays for this date
            const trainingDay = editing.trainingDays.find(td => td.date === selectedSessionInfo.dayDate);
            if (trainingDay?.mesocycleId && trainingDay?.microcycleId) {
              const meso = editing.selectedAssignment?.assignedMesocycles?.find(m => m.id === trainingDay.mesocycleId);
              if (meso) {
                const idx = (meso.microcycles || []).findIndex(mic => mic.id === trainingDay.microcycleId);
                if (idx >= 0) return idx;
              }
            }
            return 0;
          })()}
          microcycleDates={(() => {
            // Compute the date range of the microcycle containing this session.
            // WorkoutSessionSheet uses this to calculate the chronological session index
            // (i.e. which occurrence of a method within the microcycle this exercise is),
            // so it can look up the correct periodization-table parameters slot.
            const trainingDay = editing.trainingDays.find(td => td.date === selectedSessionInfo.dayDate);
            if (trainingDay?.mesocycleId && trainingDay?.microcycleId) {
              const meso = editing.selectedAssignment?.assignedMesocycles?.find(m => m.id === trainingDay.mesocycleId);
              if (meso) {
                // Count day-offset of this microcycle within the mesocycle
                let dayOffset = 0;
                let microDuration = 7;
                for (const mc of meso.microcycles || []) {
                  if (mc.id === trainingDay.microcycleId) {
                    microDuration = mc.duration;
                    break;
                  }
                  dayOffset += mc.duration;
                }
                // Build dates using noon-local anchoring to avoid DST off-by-one.
                // meso.startDate may be 'yyyy-MM-dd' or a full ISO string — normalise first.
                const mesoDateStr = meso.startDate.length > 10
                  ? format(parseDateStr(meso.startDate), 'yyyy-MM-dd')
                  : meso.startDate;
                const [my, mm, md] = mesoDateStr.split('-').map(Number);
                const mesoStart = new Date(my, mm - 1, md, 12, 0, 0);
                return Array.from({ length: microDuration }, (_, i) => {
                  const d = new Date(mesoStart.getTime() + (dayOffset + i) * 86400000);
                  return format(d, 'yyyy-MM-dd');
                });
              }
            }
            // Fallback: return all training day dates (covers the whole assignment)
            return editing.trainingDays.map(td => td.date);
          })()}
          parameterValues={editing.parameterValues}
          onSaveParameters={(mesocycleId, microcycleIndex, methodId, sessionIndex, exerciseId, parameters) => {
            // Derive which params should be visible in the athlete app grid (showInGridByDefault only)
            const baseMethodKey = methodId.includes('::') ? methodId.split('::')[0] : methodId;
            const visibleParamNames = (toolboxData?.entries ?? [])
              .filter(e => {
                const key = e.subCategory ? `${e.category} - ${e.subCategory}` : e.category;
                return key === baseMethodKey && e.showInGridByDefault && !e.isFrequencyParameter && !e.isSetParameter && !e.isRestParameter;
              })
              .map(e => e.parameterName);
            editing.handleExerciseParameterSave(
              selectedSessionInfo.dayDate,
              sessionIndex,
              exerciseId,
              parameters,
              visibleParamNames,
            );
          }}
          dailyIntensityData={editing.dailyIntensityData}
          sessionNameFromState={(() => {
            const trainingDay = editing.trainingDays.find(td => td.date === selectedSessionInfo.dayDate);
            return trainingDay?.sessionNames?.[selectedSessionInfo.sessionIndex] || `Session ${selectedSessionInfo.sessionIndex + 1}`;
          })()}
          onRenameSession={editing.handleSessionNameChange}
          onIntensityChange={editing.handleDayIntensityChange}
          onSessionIntensityChange={editing.handleSessionIntensityChange}
          sessionSections={editing.sessionSections}
          supersets={editing.supersets}
          onSectionsChange={(sections) => editing.setSessionSections(sections)}
          onNotesSaved={(notes) => {
            editing.setSessionNote(selectedSessionInfo.dayDate, selectedSessionInfo.sessionIndex, notes.session);
            saveNotesToApp(selectedSessionInfo.dayDate, selectedSessionInfo.sessionIndex, notes);
          }}
          planSessionNote={(() => {
            const planNotes = editing.trainingDays.find(td => td.date === selectedSessionInfo.dayDate)?.sessionNotes;
            return planNotes ? (planNotes[selectedSessionInfo.sessionIndex] ?? '') : undefined;
          })()}
          onSupersetsChange={(s) => editing.setSupersets(s)}
          toolboxData={toolboxData}
          allExerciseDistribution={editing.exerciseDistribution.map(ex => ({
            ...ex,
            id: ex.id || `${ex.exerciseId}-${ex.dayDate}-${ex.sessionIndex}`,
          }))}
          onDistributionChange={(distribution) => {
            editing.setExerciseDistribution(distribution as any);
          }}
          useExternalIntensityOnly={true}
          isAdHocSession={true}
          athleteConnectionId={getConnectionForAthlete(athlete.id)?.id}
          selectedAthleteId={athlete.id}
          athletePerformanceParameters={athleteData.getAthletePerformanceParameters(athlete.id)}
          liveScheduleEntry={liveScheduleMap.get(selectedSessionInfo.dayDate)}
          editedSessionIntensity={
            editing.sessionIntensities?.[`${selectedSessionInfo.dayDate}-${selectedSessionInfo.sessionIndex}`] ?? undefined
          }
          onOpenAIAssistant={(ctx: FocusedSessionContext) => {
            setFocusedSessionCtx(ctx);
            setAiOpenTrigger(prev => prev + 1);
          }}
        />
      )}

      {/* AI Assistant — athlete calendar context */}
      <WizardAIAssistant
        stepLabel="Athlete Calendar"
        wizardContext={athleteAIContext}
        globalContext={globalAIContext}
        ragContext={ragContext || undefined}
        coachMemoryContext={coachMemoryContext || undefined}
        anamnesisContext={anamnesisAIContext || undefined}
        focusedSessionContext={focusedSessionCtx}
        forceOpen={aiOpenTrigger}
        assistantRole={`You are reviewing the training calendar and current status for athlete "${athlete.firstName ?? ''} ${athlete.lastName ?? ''}".
Help the coach with: training load management, session design, exercise selection, intensity progression, upcoming test preparation, program structure analysis, and any sports science questions related to this athlete's training.
You can also help with database management (parameters, exercises, toolbox) and program planning.
When the coach opens the AI from within a session card, the "Currently Viewing" section above shows the exact session — use that context to give session-specific advice.`}
        onApplySuggestion={handleAIApply}
      />
      </ReadOnlyGuard>
    </div>
  );
}
