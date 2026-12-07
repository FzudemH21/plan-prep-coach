import { onExerciseRenamed, renameExerciseInValue } from '@/utils/exerciseRename';
import { withExerciseVisibility } from '@/utils/parameterVisibility';
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { persistAssignmentPlan } from '@/utils/assignmentPlanStore';
import { isRestIntensity } from '@/utils/intensityScale';
import { format, addDays, parseISO, eachDayOfInterval, differenceInCalendarDays } from 'date-fns';
import { AthleteCalendarAssignment, AssignedMesocycle } from '@/types/athlete';
import { ExerciseDistribution, SessionSection, SupersetMapping } from '@/types/microcycle-planning';
import { IntensityLevel } from '@/types/training';
import { TrainingDay } from '@/types/daily-intensity';
import { toggleSuperset, cleanupSupersetsOnExerciseDelete } from '@/utils/supersetUtils';
import { useToast } from '@/hooks/use-toast';
import type { SessionLibraryEntry } from '@/types/sessionLibrary';
import { dayIntensityFromSessions } from '@/utils/dayIntensity';
import { makeExerciseCopy, pasteExerciseInto } from '@/utils/exerciseCopy';
import {
  supersetsAfterSessionRemoved, pasteStartIndex,
  sessionSettingsAfterRemoval, copySessionSettings, clearSessionSettings,
} from '@/utils/calendarSessionOps';
import { notifySessionMetaChanged } from '@/utils/parameterVisibility';
import { withExerciseValueChanges } from '@/utils/exerciseValues';

/**
 * An exercise left over from a section that was deleted: it still points to a section its session
 * no longer has (the session view used to delete a section without its exercises). The Master
 * Planner doesn't show it, so copying a session or day leaves it out too — before, it came back on
 * every pasted day. Nothing is deleted here.
 */
function isLeftoverOfDeletedSection(ex: ExerciseDistribution, sessionSectionsOfItsSession: SessionSection[]): boolean {
  if (!ex.sectionId || sessionSectionsOfItsSession.length === 0) return false;
  return !sessionSectionsOfItsSession.some(s => s.id === ex.sectionId);
}

interface CopiedSession {
  exercises: ExerciseDistribution[];
  sections: SessionSection[];
  supersets: { [sectionId: string]: { [supersetId: string]: string[] } }; // Added for session paste
  sourceDate: string;
  sessionIndex: number;
  sessionName?: string;
  sessionNote?: string;
  sourceSessionIntensity?: IntensityLevel;
  // Metadata for creating complete days when pasting outside range
  sourceMesocycleId?: string;
  sourceMicrocycleId?: string;
  sourceIntensity?: IntensityLevel;
}

interface CopiedDay {
  exercises: ExerciseDistribution[];
  sections: SessionSection[];
  supersets: { [sessionIndex: number]: { [sectionId: string]: { [supersetId: string]: string[] } } };
  sourceDate: string;
  intensity?: IntensityLevel;
  /** The day's session names / notes / own intensities (by session index) — pasted along */
  sessionNames?: string[];
  sessionNotes?: string[];
  sessionIntensities?: Record<number, IntensityLevel>;
  splitState?: number;
  testNames?: string[];
  eventNames?: string[];
  // Metadata for creating complete days when pasting outside range
  sourceMesocycleId?: string;
  sourceMicrocycleId?: string;
}

interface CopiedWeek {
  exercises: ExerciseDistribution[];
  sections: SessionSection[];
  supersets: SupersetMapping;
  sessionStructure: Record<string, number[]>; // dayDate -> sessionIndices
  weekStartDate: string;
  trainingDays: TrainingDay[];
  /** The week's own session intensities ("date-sessionIndex") — pasted along */
  sessionIntensities?: Record<string, IntensityLevel>;
}

interface CalendarDay {
  date: Date;
  dateString: string;
  isCurrentMonth: boolean;
  trainingDay?: TrainingDay;
  sessions: {
    id: string;
    sessionIndex: number;
    sessionName: string;
    exercises: ExerciseDistribution[];
    methods: string[];
    sessionIntensity?: IntensityLevel;
  }[];
  totalExercises: number;
}

export function useAthleteCalendarEditing(selectedAssignmentId: string | null, assignments: AthleteCalendarAssignment[]) {
  const { toast } = useToast();

  // Editing state
  const [exerciseDistribution, setExerciseDistribution] = useState<ExerciseDistribution[]>([]);
  // An exercise renamed in its library: the open plan takes the new name too (saved by the auto-save)
  useEffect(() => onExerciseRenamed(({ exerciseId, newName }) => {
    setExerciseDistribution(prev => renameExerciseInValue(prev, exerciseId, newName));
  }), []);
  const [sessionSections, setSessionSections] = useState<SessionSection[]>([]);
  const [supersets, setSupersets] = useState<SupersetMapping>({});
  const [parameterValues, setParameterValues] = useState<Record<string, Record<number, Record<string, Record<number, Record<string, string | number>>>>>>({});
  const [dailyIntensityData, setDailyIntensityData] = useState<any[]>([]);
  const [trainingDays, setTrainingDays] = useState<TrainingDay[]>([]);
  const [daySplitStates, setDaySplitStates] = useState<Record<string, number>>({});
  // Per-session intensity storage for multi-session days (key: "dayDate-sessionIndex")
  const [sessionIntensities, setSessionIntensities] = useState<Record<string, IntensityLevel>>({});
  // Test/Event days - stored independently of trainingDays so any calendar day can have them
  const [testEventDays, setTestEventDays] = useState<Record<string, { testNames: string[]; eventNames: string[] }>>({});

  // Timestamp updated after each successful localStorage write — watchers use this to trigger Supabase sync
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  // Flag to prevent auto-save during initial load
  const [isInitializing, setIsInitializing] = useState(false);

  // True when the current assignment was loaded via initializeFromAssignment (no localStorage key),
  // meaning it was created on mobile. While this flag is set AND exerciseDistribution is empty,
  // the auto-save must NOT write to localStorage — doing so would cause the auto-sync to fire
  // and overwrite Supabase rows that the mobile assign-flow already wrote correctly.
  // Cleared when exercises are present (coach adds exercises on desktop) or when the assignment
  // is reloaded from a localStorage snapshot.
  const [isMobileCreated, setIsMobileCreated] = useState(false);

  // === CRITICAL REFS FOR STABILITY ===
  // These refs prevent the "flicker then disappear" bug caused by reload loops

  // Stable reference to assignments - prevents loadAssignmentForEditing from being recreated on every render
  const assignmentsRef = useRef(assignments);
  useEffect(() => { assignmentsRef.current = assignments; }, [assignments]);

  // Synchronous loading guard - prevents auto-save during load
  const loadingAssignmentIdRef = useRef<string | null>(null);

  // Tracks the last successfully loaded assignment - prevents re-loading the same assignment
  const lastLoadedAssignmentIdRef = useRef<string | null>(null);
  const loadedAssignmentIdRef = useRef<string | null>(null);

  // Robust auto-save fingerprint - full content comparison, not just counts
  const lastSavedStateRef = useRef<string>('');

  // Debounce timer for auto-save
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Pending save payload - used to flush on unmount before debounce fires
  const pendingSaveRef = useRef<{ payload: object; fingerprint: string; assignmentId: string } | null>(null);

  // Copy/paste state
  const [copiedSession, setCopiedSession] = useState<CopiedSession | null>(null);
  const [copiedDay, setCopiedDay] = useState<CopiedDay | null>(null);
  /** An exercise copied in the Master Planner — with the values it showed where it was copied */
  const [copiedExercise, setCopiedExercise] = useState<ExerciseDistribution | null>(null);
  const [copiedWeek, setCopiedWeek] = useState<CopiedWeek | null>(null);

  // Get selected assignment - use ref for stability in callbacks
  const selectedAssignment = useMemo(() => 
    assignments.find(a => a.id === selectedAssignmentId),
    [assignments, selectedAssignmentId]
  );

  // Build training days from assignment
  const buildTrainingDaysFromAssignment = useCallback((assignment: AthleteCalendarAssignment, storedDailyIntensity?: any[]): TrainingDay[] => {
    const days: TrainingDay[] = [];

    // Create a lookup map for stored daily intensity
    const intensityLookup = new Map<string, IntensityLevel>();
    if (storedDailyIntensity && storedDailyIntensity.length > 0) {
      storedDailyIntensity.forEach(di => {
        if (di.date && di.intensity) {
          intensityLookup.set(di.date, di.intensity as IntensityLevel);
        }
      });
    }

    assignment.assignedMesocycles.forEach((meso) => {
      const mesoStart = new Date(meso.startDate);
      const mesoEnd = new Date(meso.endDate);
      const allDays = eachDayOfInterval({ start: mesoStart, end: mesoEnd });

      let microOffset = 0;
      meso.microcycles.forEach((micro) => {
        for (let i = 0; i < micro.duration; i++) {
          const dayDate = allDays[microOffset + i];
          if (!dayDate) continue;

          const dateString = format(dayDate, 'yyyy-MM-dd');

          // Use stored day intensity if available, otherwise fall back to meso/micro intensity
          const storedIntensity = intensityLookup.get(dateString);
          const intensity: IntensityLevel = storedIntensity || (meso.intensity || micro.intensity || '5') as IntensityLevel;

          days.push({
            date: dateString,
            dayOfWeek: dayDate.getDay(),
            dayName: format(dayDate, 'EEEE'),
            mesocycleId: meso.id,
            microcycleId: micro.id,
            isTestDay: false,
            isEventDay: false,
            isTrainingDay: !isRestIntensity(intensity),
            intensity,
            sessions: isRestIntensity(intensity) ? 0 : 1,
            sessionNames: isRestIntensity(intensity) ? [] : ['Session 1'],
          });
        }
        microOffset += micro.duration;
      });
    });

    return days;
  }, []);

  // Initialize from assignment snapshot - MUST be defined before loadAssignmentForEditing
  const initializeFromAssignment = useCallback((assignment: AthleteCalendarAssignment) => {
    const days = buildTrainingDaysFromAssignment(assignment);
    setTrainingDays(days);
    setExerciseDistribution([]);
    setSessionSections([]);
    setSupersets({});
    setParameterValues({});
    setSessionIntensities({});
    setTestEventDays({});

    // Initialize all daySplitStates to 0 for mobile-created assignments.
    // buildTrainingDaysFromAssignment treats every day in a microcycle as a training
    // day, but the actual program only places sessions on specific days. Starting at 0
    // prevents ghost sessions from showing; liveScheduleMap (Supabase) provides the
    // authoritative session list via the liveEntry override in calendarDays.
    const splitStates: Record<string, number> = {};
    days.forEach(day => {
      splitStates[day.date] = 0;
    });
    setDaySplitStates(splitStates);

    // Build daily intensity
    const intensities = days.map(d => ({ date: d.date, intensity: d.intensity }));
    setDailyIntensityData(intensities);

    // Mark this assignment as mobile-created so the auto-save skips it while exercises are empty.
    setIsMobileCreated(true);

    // Set fingerprint for the initialized state.
    // CRITICAL: must include every key that the auto-save effect includes in savePayload,
    // otherwise the fingerprints differ and the auto-save fires with empty exercises —
    // triggering an auto-sync that clobbers Supabase rows written by the mobile assign-flow.
    const initFingerprint = JSON.stringify({
      exerciseDistribution: [],
      sessionSections: [],
      supersets: {},
      parameterValues: {},
      dailyIntensity: intensities,
      trainingDays: days,
      daySplitStates: splitStates,
      sessionIntensities: {},
      testEventDays: {},
    });
    lastSavedStateRef.current = initFingerprint;
  }, [buildTrainingDaysFromAssignment]);

  // Load assignment for editing - uses assignmentsRef to prevent recreation on every render
  const loadAssignmentForEditing = useCallback((assignmentId: string) => {
    // Use ref instead of closure to prevent callback recreation
    const assignment = assignmentsRef.current.find(a => a.id === assignmentId);
    if (!assignment) return;

    // CRITICAL: Prevent re-loading the same assignment (main fix for flicker/disappear)
    if (lastLoadedAssignmentIdRef.current === assignmentId) {
      return;
    }

    // CRITICAL: Set loading guard SYNCHRONOUSLY before any state updates
    // This prevents auto-save from overwriting data during load
    loadingAssignmentIdRef.current = assignmentId;
    loadedAssignmentIdRef.current = null; // Mark as not yet loaded
    setIsInitializing(true);
    // Reset lastSavedAt so a stale value from a previously-edited assignment in this
    // session cannot re-trigger the auto-sync with the new assignment's empty exercises.
    // Without this, switching from an edited assignment A to a mobile-created assignment B
    // keeps lastSavedAt non-null; any connectionsLoading toggle then fires the auto-sync
    // against B with exerciseDistribution=[] and deletes the Supabase data mobile wrote.
    setLastSavedAt(null);

    const storageKey = `athlete-assignment-${assignmentId}`;
    const savedData = localStorage.getItem(storageKey);

    if (savedData) {
      // Assignment loaded from desktop localStorage — not mobile-created
      setIsMobileCreated(false);
      try {
        const parsed = JSON.parse(savedData);
        const storedExercises = parsed.exerciseDistribution || [];
        const storedSections = Array.isArray(parsed.sessionSections) ? parsed.sessionSections : [];
        const storedSupersets = parsed.supersets || {};
        let storedParams = parsed.parameterValues || {};
        const storedDailyIntensity = parsed.dailyIntensity || [];
        const storedDaySplitStates = parsed.daySplitStates || {};
        const storedSessionIntensities = parsed.sessionIntensities || {};
        const storedTestEventDays = parsed.testEventDays || {};

        // Deep-merge the wizard's live parameterValues into the stored snapshot.
        // For each method key present in livePv, livePv wins (removes phantom params from
        // stale template loads). For method keys or microcycles only in the stored snapshot
        // (e.g. microcycle 2 that the wizard hasn't re-configured), the stored data is kept.
        // Validated by matching activeProgramId to the assignment's programId to prevent
        // cross-program contamination (all programs share generic "meso-1"/"meso-2" keys,
        // so mesocycle-ID intersection alone is not a reliable guard).
        try {
          const livePvStr = localStorage.getItem('parameterValues');
          if (livePvStr) {
            const livePv = JSON.parse(livePvStr) as Record<string, unknown>;
            if (livePv && typeof livePv === 'object' && !Array.isArray(livePv)) {
              // Only apply live wizard data when the wizard is showing the SAME program
              // that was assigned. If a different program is active, skip to prevent
              // overwriting the stored snapshot with unrelated param values.
              const activeProgramId = localStorage.getItem('activeProgramId');
              const isSameProgram = activeProgramId && assignment.programId &&
                activeProgramId === assignment.programId;
              if (isSameProgram) {
                const assignmentMesoIds = new Set(
                  (assignment.assignedMesocycles ?? []).map(m => m.id).filter(Boolean)
                );
                const liveKeys = Object.keys(livePv);
                const merged: Record<string, unknown> = { ...(storedParams as Record<string, unknown>) };
                for (const mesoId of liveKeys) {
                  // Skip live meso keys not present in the assignment's mesocycle list
                  if (assignmentMesoIds.size > 0 && !assignmentMesoIds.has(mesoId)) continue;
                  const liveMeso = livePv[mesoId] as Record<string, unknown> | undefined;
                  if (!liveMeso || typeof liveMeso !== 'object') continue;
                  const storedMeso = (merged[mesoId] as Record<string, unknown>) || {};
                  const mergedMeso: Record<string, unknown> = {};
                  const allMcKeys = new Set([
                    ...Object.keys(storedMeso),
                    ...Object.keys(liveMeso),
                  ]);
                  for (const mcKey of allMcKeys) {
                    const liveMc = liveMeso[mcKey] as Record<string, unknown> | undefined;
                    const storedMc = storedMeso[mcKey] as Record<string, unknown> | undefined;
                    if (!liveMc) {
                      // Microcycle not in livePv — keep stored data as-is
                      mergedMeso[mcKey] = storedMc;
                    } else {
                      // livePv wins per-method-key, but stored data fills in missing methods
                      mergedMeso[mcKey] = { ...(storedMc || {}), ...liveMc };
                    }
                  }
                  merged[mesoId] = mergedMeso;
                }
                storedParams = merged;
              }
            }
          }
        } catch {
          // ignore — fall back to stored snapshot
        }

        setExerciseDistribution(storedExercises);
        setSessionSections(storedSections);
        setSupersets(storedSupersets);
        setParameterValues(storedParams);
        setDailyIntensityData(storedDailyIntensity);
        setDaySplitStates(storedDaySplitStates);
        setSessionIntensities(storedSessionIntensities);
        setTestEventDays(storedTestEventDays);

        // Build training days using stored intensity data
        const rawDays: TrainingDay[] = parsed.trainingDays?.length > 0
          ? parsed.trainingDays
          : buildTrainingDaysFromAssignment(assignment, storedDailyIntensity);

        // Reconcile: any date present in daySplitStates with sessions > 0 but absent
        // from trainingDays was added via handleAddSession before the fix that also
        // appended to trainingDays. Without this, those sessions are visible in the
        // calendar but never included in the Supabase sync.
        const tdDates = new Set(rawDays.map((d: TrainingDay) => d.date));
        const extraDays: TrainingDay[] = [];
        for (const [date, count] of Object.entries(storedDaySplitStates)) {
          if ((count as number) > 0 && !tdDates.has(date)) {
            extraDays.push({
              date,
              sessions: count as number,
              sessionNames: Array.from({ length: count as number }, (_, i) => `Session ${i + 1}`),
              isTrainingDay: true,
              intensity: '5' as IntensityLevel,
            } as TrainingDay);
          }
        }
        const days = extraDays.length > 0 ? [...rawDays, ...extraDays] : rawDays;
        setTrainingDays(days);

        // Set the fingerprint to match loaded data so we don't immediately re-save
        const loadedFingerprint = JSON.stringify({
          exerciseDistribution: storedExercises,
          sessionSections: storedSections,
          supersets: storedSupersets,
          parameterValues: storedParams,
          dailyIntensity: storedDailyIntensity,
          trainingDays: days,
          daySplitStates: storedDaySplitStates,
          sessionIntensities: storedSessionIntensities,
          testEventDays: storedTestEventDays,
        });
        lastSavedStateRef.current = loadedFingerprint;
      } catch (e) {
        console.error('Failed to parse saved assignment data:', e);
        initializeFromAssignment(assignment);
      }
    } else {
      initializeFromAssignment(assignment);
    }

    // Mark loading complete after state updates are scheduled
    // Use queueMicrotask to ensure state updates are committed first
    queueMicrotask(() => {
      if (loadingAssignmentIdRef.current === assignmentId) {
        loadingAssignmentIdRef.current = null;
        loadedAssignmentIdRef.current = assignmentId;
        lastLoadedAssignmentIdRef.current = assignmentId; // Prevent future re-loads
        setIsInitializing(false);
      }
    });
  }, [buildTrainingDaysFromAssignment, initializeFromAssignment]);

  /**
   * The open plan again from this browser's stored copy — after another coach changed it
   * (assignmentPlanStore loaded their version). Not while a change of this tab is still waiting to
   * be saved (that save finds out itself), unless `discardPending`: this tab's save was refused,
   * so what it had waiting builds on the old version and must not be saved over theirs.
   */
  const reloadOpenAssignment = useCallback((discardPending: boolean): boolean => {
    if (!selectedAssignmentId || loadedAssignmentIdRef.current !== selectedAssignmentId) return false;
    if (discardPending) {
      if (saveTimeoutRef.current) { clearTimeout(saveTimeoutRef.current); saveTimeoutRef.current = null; }
      pendingSaveRef.current = null;
    } else if (pendingSaveRef.current) {
      return false;
    }
    lastLoadedAssignmentIdRef.current = null;
    loadAssignmentForEditing(selectedAssignmentId);
    return true;
  }, [selectedAssignmentId, loadAssignmentForEditing]);

  // Load when assignment changes; clear state when no assignment (e.g. new athlete with no plan)
  useEffect(() => {
    if (selectedAssignmentId) {
      loadAssignmentForEditing(selectedAssignmentId);
    } else {
      // Athlete has no assignment — clear stale plan data so the previous athlete's
      // sessions don't bleed through when viewing a new or unassigned athlete.
      setExerciseDistribution([]);
      setSessionSections([]);
      setSupersets({});
      setParameterValues({});
      setDailyIntensityData([]);
      setTrainingDays([]);
      setDaySplitStates({});
      setSessionIntensities({});
      setTestEventDays({});
      lastLoadedAssignmentIdRef.current = null;
      loadedAssignmentIdRef.current = null;
    }
  }, [selectedAssignmentId, loadAssignmentForEditing]);

  // Auto-save edits to localStorage with ROBUST fingerprinting and debounce
  useEffect(() => {
    // CRITICAL: Multiple guards to prevent overwriting data during load
    // 1. No assignment selected
    if (!selectedAssignmentId) return;
    // 2. Currently initializing (state flag)
    if (isInitializing) return;
    // 3. Currently loading this assignment (synchronous ref guard)
    if (loadingAssignmentIdRef.current !== null) return;
    // 4. This assignment hasn't been successfully loaded yet
    if (loadedAssignmentIdRef.current !== selectedAssignmentId) return;
    // 5. Mobile-created assignment with no exercises yet AND no manually-added sessions —
    // do NOT write to localStorage. Writing empty exerciseDistribution + all-zero daySplitStates
    // would cause the auto-sync to overwrite Supabase rows the mobile assign-flow already wrote.
    // Exception: if the coach has manually added a session (some daySplitStates > 0), allow the
    // save so the new session persists and syncs to the mobile app.
    if (isMobileCreated && exerciseDistribution.length === 0 && !Object.values(daySplitStates).some(v => v > 0)) return;

    // Build full save payload for accurate fingerprinting
    const savePayload = {
      exerciseDistribution,
      sessionSections,
      supersets,
      parameterValues,
      dailyIntensity: dailyIntensityData,
      trainingDays,
      daySplitStates,
      sessionIntensities,
      testEventDays,
    };

    // ROBUST FINGERPRINT: Full content comparison (not just counts)
    // This catches ALL changes including parameter values, intensities, and metadata
    const stateFingerprint = JSON.stringify(savePayload);

    if (stateFingerprint === lastSavedStateRef.current) {
      return; // Skip save if state hasn't changed at all
    }

    // Clear any pending save timeout
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }

    // Track pending save so flush-on-unmount can save it synchronously
    pendingSaveRef.current = { payload: savePayload, fingerprint: stateFingerprint, assignmentId: selectedAssignmentId };

    // DEBOUNCE: Wait 300ms before saving to prevent rapid-fire writes
    saveTimeoutRef.current = setTimeout(() => {
      // Re-check guards in case something changed during debounce
      if (loadingAssignmentIdRef.current !== null) return;
      if (loadedAssignmentIdRef.current !== selectedAssignmentId) return;

      const storageKey = `athlete-assignment-${selectedAssignmentId}`;
      const dataToSave = {
        ...savePayload,
        lastModified: new Date().toISOString(),
      };

      persistAssignmentPlan(storageKey, JSON.stringify(dataToSave));
      console.log('[autoSave] saved to localStorage:', storageKey, 'trainingDays.length:', savePayload.trainingDays.length);
      lastSavedStateRef.current = stateFingerprint;
      pendingSaveRef.current = null; // Clear pending after successful save
      setLastSavedAt(new Date().toISOString());
    }, 300);

    // Cleanup timeout on unmount or deps change
    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [
    selectedAssignmentId,
    isInitializing,
    isMobileCreated,
    exerciseDistribution,
    sessionSections,
    supersets,
    parameterValues,
    dailyIntensityData,
    trainingDays,
    daySplitStates,
    sessionIntensities,
    testEventDays,
  ]);

  // Flush-on-unmount: if a debounced save is pending when the component unmounts,
  // save synchronously so data is never lost (e.g. user adds test then navigates away
  // within the 300ms debounce window)
  useEffect(() => {
    return () => {
      const pending = pendingSaveRef.current;
      if (pending) {
        const storageKey = `athlete-assignment-${pending.assignmentId}`;
        persistAssignmentPlan(storageKey, JSON.stringify({
          ...pending.payload,
          lastModified: new Date().toISOString(),
        }));
        pendingSaveRef.current = null;
      }
    };
  }, []); // empty deps - only runs on unmount

  // === Session Management Handlers ===

  const handleAddSession = useCallback((dayDate: string) => {
    // ?? 0 (not ?? 1): an off-day has daySplitStates = 0, a day outside the
    // plan range has undefined — both should produce exactly 1 session after
    // the first add.  Using ?? 1 would make undefined days start at 2.
    setDaySplitStates(prev => {
      const currentSessions = prev[dayDate] ?? 0;
      return { ...prev, [dayDate]: currentSessions + 1 };
    });

    setTrainingDays(prev => {
      const exists = prev.some(day => day.date === dayDate);
      if (exists) {
        return prev.map(day => {
          if (day.date !== dayDate) return day;
          const sessions = (day.sessions || 0) + 1;
          const sessionNames = [...(day.sessionNames || [])];
          sessionNames.push(`Session ${sessions}`);
          // The new session starts without notes (none left over at its position)
          const sessionNotes = day.sessionNotes ? [...day.sessionNotes] : undefined;
          if (sessionNotes && sessionNotes.length >= sessions) sessionNotes[sessions - 1] = '';
          // A rest day ("0") gets a training intensity so the new session is visible in the
          // calendar (display logic hides rest days with no exercises)
          const intensity: IntensityLevel = isRestIntensity(day.intensity) ? '5' : day.intensity;
          return { ...day, sessions, sessionNames, ...(sessionNotes ? { sessionNotes } : {}), intensity, isTrainingDay: true };
        });
      }
      // Date is outside the original plan range (not in trainingDays).
      // Append a new entry so the sync picks it up and writes it to athlete_schedule.
      return [...prev, {
        date: dayDate,
        sessions: 1,
        sessionNames: ['Session 1'],
        isTrainingDay: true,
        intensity: '5' as IntensityLevel,
      } as TrainingDay];
    });

    // Mirror the intensity reset in dailyIntensityData so the display
    // correctly renders the newly-added session for formerly-off days.
    setDailyIntensityData(prev =>
      prev.map(di =>
        di.date === dayDate && isRestIntensity(di.intensity)
          ? { ...di, intensity: '5' as IntensityLevel }
          : di
      )
    );

    toast({ title: "Session added" });
  }, [toast]);

  const handleDeleteSession = useCallback((dayDate: string, sessionIndex: number) => {
    const currentSessions = daySplitStates[dayDate] ?? 1;

    let newExercises: ExerciseDistribution[];
    let newSections: SessionSection[];
    let newSupersetsVal: SupersetMapping;
    let newDaySplitStates: Record<string, number>;
    let newTrainingDays: TrainingDay[];
    let newDailyIntensityData: typeof dailyIntensityData;
    let newSessionIntensities: typeof sessionIntensities;

    if (currentSessions <= 1) {
      // Last session — clear the day and set intensity to 'off'
      newExercises = exerciseDistribution.filter(ex => ex.dayDate !== dayDate);
      newSections = sessionSections.filter(s => s.dayDate !== dayDate);
      newSupersetsVal = { ...supersets };
      delete newSupersetsVal[dayDate];
      newDaySplitStates = { ...daySplitStates, [dayDate]: 0 };
      newTrainingDays = trainingDays.map(day =>
        day.date === dayDate
          ? { ...day, sessions: 0, sessionNames: [], sessionNotes: undefined, intensity: 'off' as IntensityLevel }
          : day
      );
      newDailyIntensityData = dailyIntensityData.map(di =>
        di.date === dayDate ? { ...di, intensity: 'off' } : di
      );
      // Remove all session intensities for the cleared day
      newSessionIntensities = Object.fromEntries(
        Object.entries(sessionIntensities).filter(([k]) => !k.startsWith(`${dayDate}-`))
      ) as typeof sessionIntensities;
    } else {
      // Remove the target session; shift indices of later sessions down by 1
      newExercises = exerciseDistribution
        .filter(ex => !(ex.dayDate === dayDate && ex.sessionIndex === sessionIndex))
        .map(ex =>
          ex.dayDate === dayDate && ex.sessionIndex > sessionIndex
            ? { ...ex, sessionIndex: ex.sessionIndex - 1 }
            : ex
        );
      newSections = sessionSections
        .filter(s => !(s.dayDate === dayDate && s.sessionIndex === sessionIndex))
        .map(s =>
          s.dayDate === dayDate && s.sessionIndex > sessionIndex
            ? { ...s, sessionIndex: s.sessionIndex - 1 }
            : s
        );
      // The later sessions' supersets move down with them (they're stored by session index)
      newSupersetsVal = supersetsAfterSessionRemoved(supersets, dayDate, sessionIndex);
      newDaySplitStates = { ...daySplitStates, [dayDate]: currentSessions - 1 };
      // Fix: update the session count and remove the deleted session name
      newTrainingDays = trainingDays.map(day => {
        if (day.date !== dayDate) return day;
        const sessionNames = [...(day.sessionNames ?? [])];
        sessionNames.splice(sessionIndex, 1);
        const sessionNotes = day.sessionNotes ? [...day.sessionNotes] : undefined;
        sessionNotes?.splice(sessionIndex, 1);
        return { ...day, sessions: currentSessions - 1, sessionNames, ...(sessionNotes ? { sessionNotes } : {}) };
      });
      newDailyIntensityData = dailyIntensityData;
      // Shift session intensities: remove deleted, decrement indices above it
      newSessionIntensities = {} as typeof sessionIntensities;
      for (const [key, val] of Object.entries(sessionIntensities)) {
        if (!key.startsWith(`${dayDate}-`)) {
          (newSessionIntensities as Record<string, typeof val>)[key] = val;
          continue;
        }
        const idx = parseInt(key.slice(dayDate.length + 1));
        if (isNaN(idx) || idx === sessionIndex) continue; // skip deleted
        if (idx > sessionIndex) {
          (newSessionIntensities as Record<string, typeof val>)[`${dayDate}-${idx - 1}`] = val;
        } else {
          (newSessionIntensities as Record<string, typeof val>)[key] = val;
        }
      }
    }

    // The session's own settings (shown columns etc., stored by session number) follow the sessions
    if (selectedAssignmentId) {
      if (currentSessions <= 1) clearSessionSettings(selectedAssignmentId, [dayDate]);
      else sessionSettingsAfterRemoval(selectedAssignmentId, dayDate, sessionIndex, currentSessions);
      notifySessionMetaChanged();
    }

    // Apply React state
    setExerciseDistribution(newExercises);
    setSessionSections(newSections);
    setSupersets(newSupersetsVal);
    setDaySplitStates(newDaySplitStates);
    setTrainingDays(newTrainingDays);
    setDailyIntensityData(newDailyIntensityData);
    setSessionIntensities(newSessionIntensities);

    // IMMEDIATE localStorage write (bypass debounce) — prevents stale data on page refresh
    if (selectedAssignmentId) {
      const storageKey = `athlete-assignment-${selectedAssignmentId}`;
      const savePayload = {
        exerciseDistribution: newExercises,
        sessionSections: newSections,
        supersets: newSupersetsVal,
        parameterValues,
        dailyIntensity: newDailyIntensityData,
        trainingDays: newTrainingDays,
        daySplitStates: newDaySplitStates,
        sessionIntensities: newSessionIntensities,
        testEventDays,
        lastModified: new Date().toISOString(),
      };
      persistAssignmentPlan(storageKey, JSON.stringify(savePayload));
      lastSavedStateRef.current = JSON.stringify({
        exerciseDistribution: newExercises,
        sessionSections: newSections,
        supersets: newSupersetsVal,
        parameterValues,
        dailyIntensity: newDailyIntensityData,
        trainingDays: newTrainingDays,
        daySplitStates: newDaySplitStates,
        sessionIntensities: newSessionIntensities,
        testEventDays,
      });
      setLastSavedAt(new Date().toISOString());
    }

    toast({
      title: currentSessions <= 1 ? "Last session deleted" : "Session deleted",
      ...(currentSessions <= 1 ? { description: "Day intensity set to 'off'" } : {}),
    });
  }, [
    daySplitStates, exerciseDistribution, sessionSections, supersets,
    trainingDays, dailyIntensityData, parameterValues, sessionIntensities,
    testEventDays, selectedAssignmentId, toast,
  ]);

  // Move a session from one day to another (for drag-and-drop)
  const handleMoveSession = useCallback((
    sourceDayDate: string,
    sourceSessionIndex: number,
    destDayDate: string,
    /** silent: no "Session moved" toast (a move taken over from the phone apps) */
    opts: { silent?: boolean } = {},
  ) => {
    // Get source exercises for this session
    const sourceExercises = exerciseDistribution.filter(
      ex => ex.dayDate === sourceDayDate && ex.sessionIndex === sourceSessionIndex
    );

    // Calculate new session index at destination (add as new session at end)
    const destSessionCount = daySplitStates[destDayDate] || 0;
    const newSessionIndex = destSessionCount;

    // Update exercise distribution - move exercises to new day/session
    const newDistribution = exerciseDistribution.map(ex => {
      if (ex.dayDate === sourceDayDate && ex.sessionIndex === sourceSessionIndex) {
        return { ...ex, dayDate: destDayDate, sessionIndex: newSessionIndex };
      }
      // Adjust session indices for remaining sessions on source day
      if (ex.dayDate === sourceDayDate && ex.sessionIndex > sourceSessionIndex) {
        return { ...ex, sessionIndex: ex.sessionIndex - 1 };
      }
      return ex;
    });
    setExerciseDistribution(newDistribution);

    // Update session sections - move sections to new day/session
    const newSections = sessionSections.map(section => {
      if (section.dayDate === sourceDayDate && section.sessionIndex === sourceSessionIndex) {
        return { ...section, dayDate: destDayDate, sessionIndex: newSessionIndex };
      }
      // Adjust session indices for remaining sections on source day
      if (section.dayDate === sourceDayDate && section.sessionIndex > sourceSessionIndex) {
        return { ...section, sessionIndex: section.sessionIndex - 1 };
      }
      return section;
    });
    setSessionSections(newSections);

    // Update supersets - move supersets to new day/session (new objects — the current state is
    // never changed in place)
    const sourceSessionSupersets = supersets[sourceDayDate]?.[sourceSessionIndex];
    const newSupersets = supersetsAfterSessionRemoved(supersets, sourceDayDate, sourceSessionIndex);
    if (sourceSessionSupersets && Object.keys(sourceSessionSupersets).length > 0) {
      newSupersets[destDayDate] = { ...(newSupersets[destDayDate] ?? {}), [newSessionIndex]: sourceSessionSupersets };
    }
    setSupersets(newSupersets);

    // Day intensities follow the sessions (same rule as the phone apps): a day without sessions is
    // rest ("0"), otherwise it takes its hardest session's intensity. Sessions without an own
    // intensity count with their day's.
    const dayIntensityOf = (date: string): string | null =>
      dailyIntensityData.find(d => d.date === date)?.intensity ?? trainingDays.find(d => d.date === date)?.intensity ?? null;
    const srcDayIntensity = dayIntensityOf(sourceDayDate);
    const dstDayIntensity = dayIntensityOf(destDayDate);
    const srcCountBefore = daySplitStates[sourceDayDate] || 0;
    const remainingSrc = Array.from({ length: srcCountBefore }, (_, i) => i)
      .filter(i => i !== sourceSessionIndex)
      .map(i => ({ intensity: sessionIntensities[`${sourceDayDate}-${i}`] ?? null, dayFallback: srcDayIntensity }));
    const dstAfter = [
      ...Array.from({ length: daySplitStates[destDayDate] || 0 }, (_, i) =>
        ({ intensity: sessionIntensities[`${destDayDate}-${i}`] ?? null, dayFallback: dstDayIntensity })),
      { intensity: sessionIntensities[`${sourceDayDate}-${sourceSessionIndex}`] ?? null, dayFallback: srcDayIntensity },
      // The receiving day never gets easier: its previous day intensity counts too (if it had sessions)
      ...((daySplitStates[destDayDate] || 0) > 0 && dstDayIntensity ? [{ intensity: dstDayIntensity }] : []),
    ];
    const newSrcDayIntensity = dayIntensityFromSessions(remainingSrc, srcDayIntensity) as IntensityLevel | null;
    const newDstDayIntensity = dayIntensityFromSessions(dstAfter, dstDayIntensity ?? srcDayIntensity) as IntensityLevel | null;
    setDailyIntensityData(prev => {
      let next = prev.map(di => {
        if (di.date === sourceDayDate && newSrcDayIntensity) return { ...di, intensity: newSrcDayIntensity };
        if (di.date === destDayDate && newDstDayIntensity) return { ...di, intensity: newDstDayIntensity };
        return di;
      });
      if (newDstDayIntensity && !next.some(di => di.date === destDayDate)) {
        const srcEntry = prev.find(di => di.date === sourceDayDate);
        next = [...next, { ...(srcEntry ?? {}), date: destDayDate, intensity: newDstDayIntensity }];
      }
      return next;
    });

    // CRITICAL FIX: Move session intensity with the session
    // This preserves the original session's intensity instead of inheriting destination day intensity
    setSessionIntensities(prev => {
      const newIntensities = { ...prev };
      const sourceKey = `${sourceDayDate}-${sourceSessionIndex}`;
      const destKey = `${destDayDate}-${newSessionIndex}`;

      // Get the source day's default intensity for fallback
      const sourceDay = trainingDays.find(d => d.date === sourceDayDate);
      const sourceDayIntensity = dailyIntensityData.find(d => d.date === sourceDayDate)?.intensity || 
        sourceDay?.intensity || 
        '5';

      // Preserve the session's original intensity (or fall back to source day intensity)
      const movedIntensity = newIntensities[sourceKey] || sourceDayIntensity;

      // Set on destination
      newIntensities[destKey] = movedIntensity as IntensityLevel;

      // Remove from source
      delete newIntensities[sourceKey];

      // Shift remaining source day session intensities down
      const sourceCount = daySplitStates[sourceDayDate] || 0;
      for (let i = sourceSessionIndex + 1; i < sourceCount; i++) {
        const oldKey = `${sourceDayDate}-${i}`;
        const newKey = `${sourceDayDate}-${i - 1}`;
        if (newIntensities[oldKey] !== undefined) {
          newIntensities[newKey] = newIntensities[oldKey];
          delete newIntensities[oldKey];
        }
      }

      return newIntensities;
    });

    // The session's own settings (shown columns etc.) go along; the source day's later sessions' move down
    if (selectedAssignmentId) {
      const destMesocycleId = trainingDays.find(d => d.date === destDayDate)?.mesocycleId
        || trainingDays.find(d => d.date === sourceDayDate)?.mesocycleId;
      copySessionSettings(selectedAssignmentId,
        { dayDate: sourceDayDate, sessionIndex: sourceSessionIndex },
        { dayDate: destDayDate, sessionIndex: newSessionIndex, mesocycleId: destMesocycleId });
      sessionSettingsAfterRemoval(selectedAssignmentId, sourceDayDate, sourceSessionIndex, daySplitStates[sourceDayDate] || 0);
      notifySessionMetaChanged();
    }

    // Update daySplitStates
    setDaySplitStates(prev => {
      const newStates = { ...prev };

      // Decrement source day count
      if (newStates[sourceDayDate]) {
        newStates[sourceDayDate] = Math.max(0, newStates[sourceDayDate] - 1);
        if (newStates[sourceDayDate] === 0) {
          delete newStates[sourceDayDate];
        }
      }

      // Increment destination day count
      newStates[destDayDate] = (newStates[destDayDate] || 0) + 1;

      return newStates;
    });

    // Update session names in trainingDays
    const sourceDay = trainingDays.find(d => d.date === sourceDayDate);
    const movedSessionName = sourceDay?.sessionNames?.[sourceSessionIndex] || `Session ${sourceSessionIndex + 1}`;
    const movedSessionNote = sourceDay?.sessionNotes?.[sourceSessionIndex] || '';

    setTrainingDays(prev => {
      const updated = [...prev];

      // Update source day - remove the session name
      const sourceIdx = updated.findIndex(d => d.date === sourceDayDate);
      if (sourceIdx >= 0) {
        const newNames = [...(updated[sourceIdx].sessionNames || [])];
        newNames.splice(sourceSessionIndex, 1);
        // From the real session count (daySplitStates) — the day's own count could carry the
        // program's default "1" without a session, which left an empty session behind
        const srcRemaining = Math.max(0, (daySplitStates[sourceDayDate] || 0) - 1);
        const srcNotes = updated[sourceIdx].sessionNotes ? [...(updated[sourceIdx].sessionNotes ?? [])] : undefined;
        srcNotes?.splice(sourceSessionIndex, 1);
        updated[sourceIdx] = {
          ...updated[sourceIdx],
          sessionNames: newNames.slice(0, srcRemaining),
          ...(srcNotes ? { sessionNotes: srcNotes.slice(0, srcRemaining) } : {}),
          sessions: srcRemaining,
          isTrainingDay: srcRemaining > 0,
          ...(newSrcDayIntensity ? { intensity: newSrcDayIntensity } : {}),
        };
      }

      // Update destination day - add the session name
      const destIdx = updated.findIndex(d => d.date === destDayDate);
      if (destIdx >= 0) {
        const destCount = (daySplitStates[destDayDate] || 0) + 1;
        const newNames = [...(updated[destIdx].sessionNames || [])].slice(0, destCount - 1);
        newNames.push(movedSessionName);
        const destNotes = [...(updated[destIdx].sessionNotes || [])].slice(0, destCount - 1);
        while (destNotes.length < destCount - 1) destNotes.push('');
        destNotes.push(movedSessionNote);
        updated[destIdx] = {
          ...updated[destIdx],
          sessionNames: newNames,
          sessionNotes: destNotes.some(n => n) ? destNotes : undefined,
          sessions: destCount,
          isTrainingDay: true,
          ...(newDstDayIntensity ? { intensity: newDstDayIntensity } : {}),
        };
      } else {
        // Create new day entry if it doesn't exist
        // Parse with noon local time to avoid UTC midnight → previous-day shift
        const parsedDate = new Date(destDayDate + 'T12:00:00');
        updated.push({
          date: destDayDate,
          dayOfWeek: parsedDate.getDay(),
          dayName: parsedDate.toLocaleDateString('en-US', { weekday: 'long' }),
          mesocycleId: sourceDay?.mesocycleId || '',
          microcycleId: sourceDay?.microcycleId || '',
          isTestDay: false,
          isEventDay: false,
          isTrainingDay: true,
          intensity: newDstDayIntensity ?? sourceDay?.intensity ?? '5',
          sessions: 1,
          sessionNames: [movedSessionName],
          ...(movedSessionNote ? { sessionNotes: [movedSessionNote] } : {}),
        });
      }

      return updated;
    });

    if (!opts.silent) {
      toast({
        title: "Session moved",
        description: `Moved to ${new Date(destDayDate + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
      });
    }
  }, [exerciseDistribution, sessionSections, supersets, daySplitStates, trainingDays, dailyIntensityData, sessionIntensities, selectedAssignmentId, toast]);

  /** Where sessions pasted onto a day start (after its sessions; an untouched empty one at the end is taken) */
  const pasteStartOn = useCallback((targetDate: string) => {
    const td = trainingDays.find(d => d.date === targetDate);
    return pasteStartIndex({
      dayDate: targetDate,
      sessionCount: daySplitStates[targetDate] ?? td?.sessions ?? 0,
      exercises: exerciseDistribution,
      sections: sessionSections,
      sessionNames: td?.sessionNames,
      sessionNotes: td?.sessionNotes,
    });
  }, [trainingDays, daySplitStates, exerciseDistribution, sessionSections]);

  const handleCopySession = useCallback((dayDate: string, sessionIndex: number) => {
    const sessionSectionsForSession = sessionSections.filter(
      s => s.dayDate === dayDate && s.sessionIndex === sessionIndex
    );
    const sessionExercises = exerciseDistribution.filter(
      ex => ex.dayDate === dayDate && ex.sessionIndex === sessionIndex
    ).filter(ex => !isLeftoverOfDeletedSection(ex, sessionSectionsForSession));

    // Get supersets for this session
    const sessionSupersets = supersets[dayDate]?.[sessionIndex] || {};

    // Get metadata from source day for creating complete days when pasting outside range
    const sourceDay = trainingDays.find(d => d.date === dayDate);
    const dayIntensity = dailyIntensityData.find(d => d.date === dayDate);

    setCopiedSession({
      exercises: sessionExercises,
      sections: sessionSectionsForSession,
      supersets: sessionSupersets,
      sourceDate: dayDate,
      sessionIndex,
      sessionName: sourceDay?.sessionNames?.[sessionIndex] || `Session ${sessionIndex + 1}`,
      sessionNote: sourceDay?.sessionNotes?.[sessionIndex] || undefined,
      sourceSessionIntensity: sessionIntensities[`${dayDate}-${sessionIndex}`],
      sourceMesocycleId: sourceDay?.mesocycleId,
      sourceMicrocycleId: sourceDay?.microcycleId,
      sourceIntensity: dayIntensity?.intensity || sourceDay?.intensity,
    });

    toast({ title: "Session copied", description: `${sessionExercises.length} exercise(s) copied` });
  }, [exerciseDistribution, sessionSections, supersets, trainingDays, dailyIntensityData, sessionIntensities, toast]);

  /** Adds session intensities ("date-sessionIndex" → intensity), e.g. those of a program merged in */
  const mergeSessionIntensities = useCallback((intensities: Record<string, IntensityLevel>) => {
    if (Object.keys(intensities).length === 0) return;
    setSessionIntensities(prev => ({ ...prev, ...intensities }));
  }, []);

  /** Puts a session (a copied one or one from the session library) on a day at newSessionIndex */
  const insertSession = useCallback((targetDate: string, copiedSession: CopiedSession, newSessionIndex: number) => {
    // Calculate initial splitState for target day
    const currentSplitState = daySplitStates[targetDate] ?? 0;
    const newSplitState = Math.max(currentSplitState, newSessionIndex + 1);

    setDaySplitStates(prev => ({ ...prev, [targetDate]: newSplitState }));

    // Restore per-session intensity if the source had one
    if (copiedSession.sourceSessionIntensity) {
      setSessionIntensities(prev => ({
        ...prev,
        [`${targetDate}-${newSessionIndex}`]: copiedSession.sourceSessionIntensity!,
      }));
    }

    const sectionIdMapping = new Map<string, string>();
    copiedSession.sections.forEach(section => {
      sectionIdMapping.set(section.id, `section-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`);
    });

    const pastedSections = copiedSession.sections.map(section => ({
      ...section,
      id: sectionIdMapping.get(section.id)!,
      dayDate: targetDate,
      sessionIndex: newSessionIndex,
    }));

    const exerciseIdMapping = new Map<string, string>();
    const pastedExercises = copiedSession.exercises.map(ex => {
      const newId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      exerciseIdMapping.set(ex.id, newId);
      return {
        ...ex,
        id: newId,
        dayDate: targetDate,
        sessionIndex: newSessionIndex,
        sectionId: ex.sectionId ? sectionIdMapping.get(ex.sectionId) : undefined,
      };
    });

    setExerciseDistribution(prev => [...prev, ...pastedExercises]);
    setSessionSections(prev => [...prev, ...pastedSections]);

    // Remap and copy supersets for the pasted session
    setSupersets(prev => {
      const newSupersets = { ...prev };
      if (Object.keys(copiedSession.supersets).length > 0) {
        if (!newSupersets[targetDate]) {
          newSupersets[targetDate] = {};
        }
        newSupersets[targetDate][newSessionIndex] = {};

        Object.entries(copiedSession.supersets).forEach(([sectionKey, supersetMap]) => {
          const destSectionKey = sectionKey === '__unsectioned__'
            ? '__unsectioned__'
            : (sectionIdMapping.get(sectionKey) || sectionKey);
          newSupersets[targetDate][newSessionIndex][destSectionKey] = {};

          Object.entries(supersetMap).forEach(([supersetId, exerciseIds]) => {
            const mappedIds = exerciseIds.map(id => exerciseIdMapping.get(id)).filter(Boolean) as string[];
            if (mappedIds.length >= 2) {
              newSupersets[targetDate][newSessionIndex][destSectionKey][supersetId] = mappedIds;
            }
          });
        });
      }
      return newSupersets;
    });

    // FIX: Use merge logic to ensure target day exists (for pasting outside range)
    const targetDateObj = new Date(targetDate);
    const intensity = copiedSession.sourceIntensity || '5' as IntensityLevel;

    setTrainingDays(prev => {
      const updated = [...prev];
      const existingIdx = updated.findIndex(d => d.date === targetDate);

      if (existingIdx >= 0) {
        // Update existing day
        const existingDay = updated[existingIdx];
        const sessionNames = [...(existingDay.sessionNames || [])];
        while (sessionNames.length <= newSessionIndex) {
          sessionNames.push(`Session ${sessionNames.length + 1}`);
        }
        sessionNames[newSessionIndex] = copiedSession.sessionName || `Session ${newSessionIndex + 1}`;
        const sessionNotes = [...(existingDay.sessionNotes || [])];
        while (sessionNotes.length <= newSessionIndex) sessionNotes.push('');
        sessionNotes[newSessionIndex] = copiedSession.sessionNote || '';
        updated[existingIdx] = {
          ...existingDay,
          sessions: newSplitState,
          sessionNames,
          sessionNotes: sessionNotes.some(n => n) ? sessionNotes : undefined,
          isTrainingDay: true,
          intensity, // Apply copied intensity
        };
      } else {
        // Add new day entry with metadata from source session
        const sessionNames = Array.from({ length: newSplitState }, (_, i) => `Session ${i + 1}`);
        sessionNames[newSessionIndex] = copiedSession.sessionName || `Session ${newSessionIndex + 1}`;
        updated.push({
          date: targetDate,
          dayOfWeek: targetDateObj.getDay(),
          dayName: format(targetDateObj, 'EEEE'),
          mesocycleId: copiedSession.sourceMesocycleId || '',
          microcycleId: copiedSession.sourceMicrocycleId || '',
          isTrainingDay: true,
          isTestDay: false,
          isEventDay: false,
          intensity,
          sessions: newSplitState,
          sessionNames,
          ...(copiedSession.sessionNote ? {
            sessionNotes: Array.from({ length: newSplitState }, (_, i) => (i === newSessionIndex ? copiedSession.sessionNote ?? '' : '')),
          } : {}),
        } as TrainingDay);
      }

      return updated.sort((a, b) => a.date.localeCompare(b.date));
    });

    // Update dailyIntensityData with copied intensity
    setDailyIntensityData(prev => {
      const updated = [...prev];
      const existingIdx = updated.findIndex(di => di.date === targetDate);
      if (existingIdx >= 0) {
        // Update existing entry with copied intensity
        updated[existingIdx] = { ...updated[existingIdx], intensity };
        return updated;
      }
      return [...updated, { date: targetDate, intensity }].sort((a, b) => a.date.localeCompare(b.date));
    });

    // The session's own settings (shown columns etc.) come along
    if (selectedAssignmentId && (copiedSession.sourceDate !== targetDate || copiedSession.sessionIndex !== newSessionIndex)) {
      copySessionSettings(selectedAssignmentId,
        { dayDate: copiedSession.sourceDate, sessionIndex: copiedSession.sessionIndex },
        { dayDate: targetDate, sessionIndex: newSessionIndex });
      notifySessionMetaChanged();
    }
    // Copy parameterVisibility localStorage key from source to target so visible params are preserved
    try {
      if (copiedSession.sourceMesocycleId) {
        const srcKey = `workoutSessions_${copiedSession.sourceMesocycleId}_${copiedSession.sourceDate}_${copiedSession.sessionIndex}`;
        const storedVis = localStorage.getItem(srcKey);
        if (storedVis) {
          const tgtKey = `workoutSessions_${copiedSession.sourceMesocycleId}_${targetDate}_${newSessionIndex}`;
          localStorage.setItem(tgtKey, storedVis);
        }
      }
    } catch { /* ignore */ }
  }, [daySplitStates, selectedAssignmentId]);

  const handlePasteSession = useCallback((targetDate: string) => {
    if (!copiedSession) return;

    insertSession(targetDate, copiedSession, pasteStartOn(targetDate));

    toast({ title: "Session pasted", description: `${copiedSession.exercises.length} exercise(s) pasted` });
    setCopiedSession(null);
  }, [copiedSession, insertSession, pasteStartOn, toast]);

  /**
   * Adds a session from the session library to a day, as a new session after the existing ones.
   * Its exercises keep their own planned values (the library stores them per exercise; older
   * entries in parameterValues) — they are ad-hoc here, not linked to the plan's periodization
   * table. Returns the new session's index.
   */
  const handleAddSessionFromLibrary = useCallback((targetDate: string, entry: SessionLibraryEntry): number => {
    const dayIndexes = exerciseDistribution.filter(ex => ex.dayDate === targetDate).map(ex => ex.sessionIndex);
    const newSessionIndex = Math.max(
      daySplitStates[targetDate] ?? 0,
      dayIndexes.length > 0 ? Math.max(...dayIndexes) + 1 : 0,
    );
    const legacyParams = entry.parameterValues?.[entry.id]?.[0];
    const exercises: ExerciseDistribution[] = entry.exercises.map(ex => {
      // Stored as [methodId][sessionIndex][exerciseId] → { param: value } (one level deeper than the type says)
      const legacyForMethod = legacyParams?.[ex.methodId]?.[0] as unknown as Record<string, Record<string, string | number>> | undefined;
      const planned = {
        ...(legacyForMethod?.[ex.exerciseId] ?? {}),
        ...(ex.adhocPlannedParams ?? {}),
        ...(ex.parameterOverrides ?? {}),
      };
      return {
        ...ex,
        parameterSource: 'toolbox' as const,
        adhocPlannedParams: Object.keys(planned).length > 0 ? planned : ex.adhocPlannedParams,
      };
    });
    // Supersets: the library keeps them only as supersetId on the exercises
    const supersetMap: CopiedSession['supersets'] = {};
    exercises.forEach(ex => {
      if (!ex.supersetId) return;
      const sectionKey = ex.sectionId ?? '__unsectioned__';
      supersetMap[sectionKey] = supersetMap[sectionKey] ?? {};
      supersetMap[sectionKey][ex.supersetId] = [...(supersetMap[sectionKey][ex.supersetId] ?? []), ex.id];
    });
    const targetDay = trainingDays.find(d => d.date === targetDate);
    // Keep the day's intensity unless it is a rest day (legacy 'off' or Borg 0)
    const dayIntensity = targetDay?.intensity && !['off', '0'].includes(String(targetDay.intensity))
      ? targetDay.intensity
      : undefined;
    insertSession(targetDate, {
      exercises,
      sections: entry.sections,
      supersets: supersetMap,
      sourceDate: targetDate,
      sessionIndex: newSessionIndex,
      sessionName: entry.name,
      sourceMesocycleId: targetDay?.mesocycleId,
      sourceMicrocycleId: targetDay?.microcycleId,
      sourceIntensity: dayIntensity,
    }, newSessionIndex);
    toast({ title: 'Session added', description: `"${entry.name}" · ${exercises.length} exercise(s)` });
    return newSessionIndex;
  }, [exerciseDistribution, daySplitStates, trainingDays, insertSession, toast]);

  // === Day Management Handlers ===

  const handleCopyDay = useCallback((dayDate: string) => {
    const daySections = sessionSections.filter(s => s.dayDate === dayDate);
    const dayExercises = exerciseDistribution.filter(ex => ex.dayDate === dayDate).filter(ex =>
      !isLeftoverOfDeletedSection(ex, daySections.filter(s => s.sessionIndex === ex.sessionIndex)));
    const daySupersets = supersets[dayDate] || {};
    const day = trainingDays.find(d => d.date === dayDate);

    setCopiedDay({
      exercises: dayExercises,
      sections: daySections,
      supersets: daySupersets,
      sourceDate: dayDate,
      intensity: day?.intensity,
      sessionNames: day?.sessionNames,
      sessionNotes: day?.sessionNotes,
      sessionIntensities: Object.fromEntries(Object.entries(sessionIntensities)
        .filter(([k]) => k.startsWith(`${dayDate}-`))
        .map(([k, v]) => [Number(k.slice(dayDate.length + 1)), v])),
      splitState: daySplitStates[dayDate],
      testNames: day?.testNames,
      eventNames: day?.eventNames,
      // Metadata for creating complete days when pasting outside range
      sourceMesocycleId: day?.mesocycleId,
      sourceMicrocycleId: day?.microcycleId,
    });

    toast({ title: "Day copied", description: `${dayExercises.length} exercise(s) copied` });
  }, [exerciseDistribution, sessionSections, supersets, trainingDays, daySplitStates, sessionIntensities, toast]);

  const handleClearDay = useCallback((dayDate: string) => {
    if (selectedAssignmentId) { clearSessionSettings(selectedAssignmentId, [dayDate]); notifySessionMetaChanged(); }
    // Compute new state values for immediate save
    const newExercises = exerciseDistribution.filter(ex => ex.dayDate !== dayDate);
    const newSections = sessionSections.filter(s => s.dayDate !== dayDate);
    const newSupersets = { ...supersets };
    delete newSupersets[dayDate];
    const newDaySplitStates = { ...daySplitStates, [dayDate]: 0 };
    // Also set intensity to 'off' so syncAthleteSchedule and calendarDays
    // both treat the day as a rest day — prevents ghost sessions from re-appearing.
    const newTrainingDays = trainingDays.map(day =>
      day.date === dayDate
        ? { ...day, sessions: 0, sessionNames: [], sessionNotes: undefined, testNames: [], eventNames: [], isTestDay: false, isEventDay: false, intensity: 'off' as IntensityLevel, isTrainingDay: false }
        : day
    );
    // Clear daily intensity entry for the day so it renders as rest.
    const newDailyIntensityData = dailyIntensityData.map(di =>
      di.date === dayDate ? { ...di, intensity: 'off' as IntensityLevel } : di
    );
    // Clear per-session intensities for the day.
    const newSessionIntensities = Object.fromEntries(
      Object.entries(sessionIntensities).filter(([k]) => !k.startsWith(`${dayDate}-`))
    ) as typeof sessionIntensities;

    // Update React state
    setExerciseDistribution(newExercises);
    setSessionSections(newSections);
    setSupersets(newSupersets);
    setDaySplitStates(newDaySplitStates);
    setTrainingDays(newTrainingDays);
    setDailyIntensityData(newDailyIntensityData);
    setSessionIntensities(newSessionIntensities);

    // IMMEDIATE localStorage write (bypass debounce)
    if (selectedAssignmentId) {
      const storageKey = `athlete-assignment-${selectedAssignmentId}`;
      const savePayload = {
        exerciseDistribution: newExercises,
        sessionSections: newSections,
        supersets: newSupersets,
        parameterValues,
        dailyIntensity: newDailyIntensityData,
        trainingDays: newTrainingDays,
        daySplitStates: newDaySplitStates,
        sessionIntensities: newSessionIntensities,
        testEventDays,
        lastModified: new Date().toISOString(),
      };
      persistAssignmentPlan(storageKey, JSON.stringify(savePayload));
      lastSavedStateRef.current = JSON.stringify({
        exerciseDistribution: newExercises,
        sessionSections: newSections,
        supersets: newSupersets,
        parameterValues,
        dailyIntensity: newDailyIntensityData,
        trainingDays: newTrainingDays,
        daySplitStates: newDaySplitStates,
        sessionIntensities: newSessionIntensities,
        testEventDays,
      });
      setLastSavedAt(new Date().toISOString());
    }

  }, [exerciseDistribution, sessionSections, supersets, daySplitStates, trainingDays, dailyIntensityData, parameterValues, sessionIntensities, testEventDays, selectedAssignmentId]);

  // Atomic multi-day clear — avoids the stale-closure bug that happens when
  // handleClearDay is called in a loop (each call reads the same snapshot).
  const handleClearDays = useCallback((dates: string[]) => {
    if (dates.length === 0) return;
    if (selectedAssignmentId) { clearSessionSettings(selectedAssignmentId, dates); notifySessionMetaChanged(); }
    const dateSet = new Set(dates);
    const newExercises = exerciseDistribution.filter(ex => !dateSet.has(ex.dayDate));
    const newSections = sessionSections.filter(s => !dateSet.has(s.dayDate));
    const newSupersets = { ...supersets };
    dates.forEach(d => delete newSupersets[d]);
    const newDaySplitStates = { ...daySplitStates };
    dates.forEach(d => { newDaySplitStates[d] = 0; });
    // Set intensity to 'off' and isTrainingDay to false for all cleared dates
    // so syncAthleteSchedule and calendarDays treat them as rest days.
    const newTrainingDays = trainingDays.map(day =>
      dateSet.has(day.date)
        ? { ...day, sessions: 0, sessionNames: [], sessionNotes: undefined, testNames: [], eventNames: [], isTestDay: false, isEventDay: false, intensity: 'off' as IntensityLevel, isTrainingDay: false }
        : day
    );
    // Clear daily intensity entries for cleared dates.
    const newDailyIntensityData = dailyIntensityData.map(di =>
      dateSet.has(di.date) ? { ...di, intensity: 'off' as IntensityLevel } : di
    );
    // Clear per-session intensities for cleared dates.
    const newSessionIntensities = Object.fromEntries(
      Object.entries(sessionIntensities).filter(([k]) => !dates.some(d => k.startsWith(`${d}-`)))
    ) as typeof sessionIntensities;
    setExerciseDistribution(newExercises);
    setSessionSections(newSections);
    setSupersets(newSupersets);
    setDaySplitStates(newDaySplitStates);
    setTrainingDays(newTrainingDays);
    setDailyIntensityData(newDailyIntensityData);
    setSessionIntensities(newSessionIntensities);
    if (selectedAssignmentId) {
      const storageKey = `athlete-assignment-${selectedAssignmentId}`;
      const savePayload = {
        exerciseDistribution: newExercises,
        sessionSections: newSections,
        supersets: newSupersets,
        parameterValues,
        dailyIntensity: newDailyIntensityData,
        trainingDays: newTrainingDays,
        daySplitStates: newDaySplitStates,
        sessionIntensities: newSessionIntensities,
        testEventDays,
        lastModified: new Date().toISOString(),
      };
      persistAssignmentPlan(storageKey, JSON.stringify(savePayload));
      lastSavedStateRef.current = JSON.stringify({
        exerciseDistribution: newExercises,
        sessionSections: newSections,
        supersets: newSupersets,
        parameterValues,
        dailyIntensity: newDailyIntensityData,
        trainingDays: newTrainingDays,
        daySplitStates: newDaySplitStates,
        sessionIntensities: newSessionIntensities,
        testEventDays,
      });
      setLastSavedAt(new Date().toISOString());
    }
  }, [exerciseDistribution, sessionSections, supersets, daySplitStates, trainingDays, dailyIntensityData, parameterValues, sessionIntensities, testEventDays, selectedAssignmentId]);

  const handlePasteDay = useCallback((targetDate: string) => {
    if (!copiedDay) return;

    // After the day's own sessions (see pasteStartIndex)
    const sessionOffset = pasteStartOn(targetDate);

    const copiedSplitState = copiedDay.splitState || 1;
    const newTotalSessions = sessionOffset + copiedSplitState;
    const currentSplitState = daySplitStates[targetDate] ?? 0;
    const newSplitState = Math.max(currentSplitState, newTotalSessions);

    const sectionIdMapping = new Map<string, string>();
    copiedDay.sections.forEach(section => {
      sectionIdMapping.set(section.id, `section-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`);
    });

    const exerciseIdMapping = new Map<string, string>();
    const pastedExercises = copiedDay.exercises.map(ex => {
      const newId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      exerciseIdMapping.set(ex.id, newId);
      return {
        ...ex,
        id: newId,
        dayDate: targetDate,
        sessionIndex: ex.sessionIndex + sessionOffset,
        sectionId: ex.sectionId ? sectionIdMapping.get(ex.sectionId) : undefined,
      };
    });

    const pastedSections = copiedDay.sections.map(section => ({
      ...section,
      id: sectionIdMapping.get(section.id)!,
      dayDate: targetDate,
      sessionIndex: section.sessionIndex + sessionOffset,
    }));

    // Merge supersets (don't replace existing)
    const newSupersets = { ...supersets };
    if (!newSupersets[targetDate]) {
      newSupersets[targetDate] = {};
    }

    Object.entries(copiedDay.supersets).forEach(([sessionIdxStr, sessionSupersets]) => {
      const newSessionIdx = parseInt(sessionIdxStr) + sessionOffset;
      newSupersets[targetDate][newSessionIdx] = {};
      Object.entries(sessionSupersets).forEach(([sectionKey, supersetMap]) => {
        const destSectionKey = sectionKey === '__unsectioned__'
          ? '__unsectioned__'
          : (sectionIdMapping.get(sectionKey) || sectionKey);
        newSupersets[targetDate][newSessionIdx][destSectionKey] = {};
        Object.entries(supersetMap).forEach(([supersetId, exerciseIds]) => {
          const mappedIds = exerciseIds.map(id => exerciseIdMapping.get(id)).filter(Boolean) as string[];
          if (mappedIds.length >= 2) {
            newSupersets[targetDate][newSessionIdx][destSectionKey][supersetId] = mappedIds;
          }
        });
      });
    });

    setExerciseDistribution(prev => [...prev, ...pastedExercises]);
    setSessionSections(prev => [...prev, ...pastedSections]);
    setSupersets(newSupersets);
    setDaySplitStates(prev => ({ ...prev, [targetDate]: newSplitState }));
    // The copied sessions' own intensities come along (at their new positions)
    const copiedIntensities = copiedDay.sessionIntensities ?? {};
    if (Object.keys(copiedIntensities).length > 0) {
      setSessionIntensities(prev => {
        const next = { ...prev };
        Object.entries(copiedIntensities).forEach(([idx, value]) => {
          next[`${targetDate}-${Number(idx) + sessionOffset}`] = value;
        });
        return next;
      });
    }

    const targetDateObj = new Date(targetDate + 'T12:00:00');
    const intensity = copiedDay.intensity || '5' as IntensityLevel;
    // Names and notes of the copied sessions — at their new positions after the day's own sessions
    const copiedNameAt = (pastedIdx: number) => copiedDay.sessionNames?.[pastedIdx - sessionOffset];
    const copiedNoteAt = (pastedIdx: number) => copiedDay.sessionNotes?.[pastedIdx - sessionOffset] ?? '';

    setTrainingDays(prev => {
      const updated = [...prev];
      const existingIdx = updated.findIndex(d => d.date === targetDate);

      if (existingIdx >= 0) {
        const existingDay = updated[existingIdx];
        const newNames = [...(existingDay.sessionNames || [])].slice(0, sessionOffset);
        const newNotes = [...(existingDay.sessionNotes || [])].slice(0, sessionOffset);
        while (newNames.length < sessionOffset) newNames.push(`Session ${newNames.length + 1}`);
        while (newNotes.length < sessionOffset) newNotes.push('');
        for (let i = sessionOffset; i < newTotalSessions; i++) {
          newNames.push(copiedNameAt(i) || `Session ${i + 1}`);
          newNotes.push(copiedNoteAt(i));
        }
        updated[existingIdx] = {
          ...existingDay,
          sessions: newSplitState,
          sessionNames: newNames,
          sessionNotes: newNotes.some(n => n) ? newNotes : undefined,
          isTrainingDay: true,
        };
      } else {
        updated.push({
          date: targetDate,
          dayOfWeek: targetDateObj.getDay(),
          dayName: format(targetDateObj, 'EEEE'),
          mesocycleId: copiedDay.sourceMesocycleId || '',
          microcycleId: copiedDay.sourceMicrocycleId || '',
          isTrainingDay: true,
          isTestDay: false,
          isEventDay: false,
          intensity,
          sessions: newSplitState,
          sessionNames: Array.from({ length: newSplitState }, (_, i) => copiedNameAt(i) || `Session ${i + 1}`),
          ...(copiedDay.sessionNotes?.some(n => n)
            ? { sessionNotes: Array.from({ length: newSplitState }, (_, i) => copiedNoteAt(i)) }
            : {}),
        } as TrainingDay);
      }

      return updated.sort((a, b) => a.date.localeCompare(b.date));
    });

    setDailyIntensityData(prev => {
      const existingIdx = prev.findIndex(di => di.date === targetDate);
      if (existingIdx >= 0) {
        return prev; // keep existing intensity
      }
      return [...prev, { date: targetDate, intensity }].sort((a, b) => a.date.localeCompare(b.date));
    });

    // The sessions' own settings (shown columns etc.) come along
    if (selectedAssignmentId) {
      for (let i = 0; i < copiedSplitState; i++) {
        copySessionSettings(selectedAssignmentId,
          { dayDate: copiedDay.sourceDate, sessionIndex: i },
          { dayDate: targetDate, sessionIndex: i + sessionOffset });
      }
      notifySessionMetaChanged();
    }

    toast({ title: "Day pasted", description: `${pastedExercises.length} exercise(s) pasted` });
    setCopiedDay(null);
  }, [copiedDay, supersets, daySplitStates, pasteStartOn, selectedAssignmentId, toast]);

  // === Week Management Handlers ===

  const handleCopyWeek = useCallback((weekStartDate: string) => {
    const [sy, sm, sd] = weekStartDate.split('-').map(Number);
    const startDate = new Date(sy, sm - 1, sd);
    const weekDates: string[] = [];
    for (let i = 0; i < 7; i++) {
      weekDates.push(format(addDays(startDate, i), 'yyyy-MM-dd'));
    }

    const weekSections = sessionSections.filter(s => weekDates.includes(s.dayDate));
    const weekExercises = exerciseDistribution.filter(ex => weekDates.includes(ex.dayDate)).filter(ex =>
      !isLeftoverOfDeletedSection(ex, weekSections.filter(s => s.dayDate === ex.dayDate && s.sessionIndex === ex.sessionIndex)));
    const weekTrainingDays = trainingDays.filter(td => weekDates.includes(td.date));

    // Build session structure: which days have which session indices
    const sessionStructure: Record<string, number[]> = {};
    weekDates.forEach(dayDate => {
      const dayExercises = weekExercises.filter(ex => ex.dayDate === dayDate);
      const sessionIndices = [...new Set(dayExercises.map(ex => ex.sessionIndex))].sort((a, b) => a - b);
      if (sessionIndices.length > 0) {
        sessionStructure[dayDate] = sessionIndices;
      }
    });

    // Copy supersets for this week
    const weekSupersets: SupersetMapping = {};
    weekDates.forEach(dayDate => {
      if (supersets[dayDate]) {
        weekSupersets[dayDate] = supersets[dayDate];
      }
    });

    setCopiedWeek({
      exercises: weekExercises,
      sections: weekSections,
      supersets: weekSupersets,
      sessionStructure,
      weekStartDate,
      trainingDays: weekTrainingDays,
      sessionIntensities: Object.fromEntries(Object.entries(sessionIntensities)
        .filter(([k]) => weekDates.some(d => k.startsWith(`${d}-`)))),
    });

    toast({ title: "Week copied", description: `${weekExercises.length} exercise(s) copied` });
  }, [exerciseDistribution, sessionSections, supersets, trainingDays, sessionIntensities, toast]);

  const handleClearWeek = useCallback((weekStartDate: string) => {
    const [cy, cm, cd] = weekStartDate.split('-').map(Number);
    const startDateVal = new Date(cy, cm - 1, cd);
    const weekDates: string[] = [];
    for (let i = 0; i < 7; i++) {
      weekDates.push(format(addDays(startDateVal, i), 'yyyy-MM-dd'));
    }
    const weekDateSet = new Set(weekDates);
    if (selectedAssignmentId) { clearSessionSettings(selectedAssignmentId, weekDates); notifySessionMetaChanged(); }

    // Compute new state values for immediate save
    const newExercises = exerciseDistribution.filter(ex => !weekDateSet.has(ex.dayDate));
    const newSections = sessionSections.filter(s => !weekDateSet.has(s.dayDate));
    const newSupersets = { ...supersets };
    weekDates.forEach(d => delete newSupersets[d]);
    const newDaySplitStates = { ...daySplitStates };
    weekDates.forEach(d => { newDaySplitStates[d] = 0; });
    // Set intensity to 'off' and isTrainingDay to false for all cleared dates.
    const newTrainingDays = trainingDays.map(day =>
      weekDateSet.has(day.date)
        ? { ...day, sessions: 0, sessionNames: [], sessionNotes: undefined, testNames: [], eventNames: [], isTestDay: false, isEventDay: false, intensity: 'off' as IntensityLevel, isTrainingDay: false }
        : day
    );
    // Clear daily intensity for cleared dates.
    const newDailyIntensityData = dailyIntensityData.map(di =>
      weekDateSet.has(di.date) ? { ...di, intensity: 'off' as IntensityLevel } : di
    );
    // Clear per-session intensities for cleared dates.
    const newSessionIntensities = Object.fromEntries(
      Object.entries(sessionIntensities).filter(([k]) => !weekDates.some(d => k.startsWith(`${d}-`)))
    ) as typeof sessionIntensities;

    // Update React state
    setExerciseDistribution(newExercises);
    setSessionSections(newSections);
    setSupersets(newSupersets);
    setDaySplitStates(newDaySplitStates);
    setTrainingDays(newTrainingDays);
    setDailyIntensityData(newDailyIntensityData);
    setSessionIntensities(newSessionIntensities);

    // IMMEDIATE localStorage write (bypass debounce)
    if (selectedAssignmentId) {
      const storageKey = `athlete-assignment-${selectedAssignmentId}`;
      const savePayload = {
        exerciseDistribution: newExercises,
        sessionSections: newSections,
        supersets: newSupersets,
        parameterValues,
        dailyIntensity: newDailyIntensityData,
        trainingDays: newTrainingDays,
        daySplitStates: newDaySplitStates,
        sessionIntensities: newSessionIntensities,
        testEventDays,
        lastModified: new Date().toISOString(),
      };
      persistAssignmentPlan(storageKey, JSON.stringify(savePayload));
      lastSavedStateRef.current = JSON.stringify({
        exerciseDistribution: newExercises,
        sessionSections: newSections,
        supersets: newSupersets,
        parameterValues,
        dailyIntensity: newDailyIntensityData,
        trainingDays: newTrainingDays,
        daySplitStates: newDaySplitStates,
        sessionIntensities: newSessionIntensities,
        testEventDays,
      });
      setLastSavedAt(new Date().toISOString());
    }

    toast({ title: "Week cleared" });
  }, [exerciseDistribution, sessionSections, supersets, daySplitStates, trainingDays, dailyIntensityData, parameterValues, sessionIntensities, testEventDays, selectedAssignmentId, toast]);

  const handlePasteWeek = useCallback((targetWeekStartDate: string) => {
    if (!copiedWeek) return;

    // Noon local time: a plain "yyyy-MM-dd" is read as UTC midnight (the previous day west of UTC)
    const sourceStart = new Date(copiedWeek.weekStartDate + 'T12:00:00');
    const targetStart = new Date(targetWeekStartDate + 'T12:00:00');
    // Per target day: old session index → new one (the same for exercises, sections and supersets)
    const sessionIndexMaps = new Map<string, Map<number, number>>();
    const pastedSessionIntensities: Record<string, IntensityLevel> = {};
    const dayOffset = differenceInCalendarDays(targetStart, sourceStart);

    // Calculate new section IDs
    const sectionIdMapping = new Map<string, string>();
    copiedWeek.sections.forEach(section => {
      sectionIdMapping.set(section.id, `section-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`);
    });

    // Calculate new exercise IDs
    const exerciseIdMapping = new Map<string, string>();
    copiedWeek.exercises.forEach(ex => {
      exerciseIdMapping.set(ex.id, `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`);
    });

    // For each source day, calculate target day and session offset
    const pastedExercises: ExerciseDistribution[] = [];
    const pastedSections: SessionSection[] = [];
    const newDaySplitUpdates: Record<string, number> = {};
    const newTrainingDayUpdates: Record<string, Partial<TrainingDay>> = {};

    Object.entries(copiedWeek.sessionStructure).forEach(([sourceDayDate, sessionIndices]) => {
      const sourceDate = new Date(sourceDayDate + 'T12:00:00');
      const targetDate = addDays(sourceDate, dayOffset);
      const targetDayDate = format(targetDate, 'yyyy-MM-dd');

      // Calculate session offset based on existing sessions on target day
      const sessionOffset = pasteStartOn(targetDayDate);

      // Map old session indices to new ones
      const sessionIndexMapping = new Map<number, number>();
      sessionIndices.forEach((oldIdx, i) => {
        sessionIndexMapping.set(oldIdx, sessionOffset + i);
        const copiedIntensity = copiedWeek.sessionIntensities?.[`${sourceDayDate}-${oldIdx}`];
        if (copiedIntensity) pastedSessionIntensities[`${targetDayDate}-${sessionOffset + i}`] = copiedIntensity;
      });
      sessionIndexMaps.set(targetDayDate, sessionIndexMapping);

      // Copy sections for this day
      copiedWeek.sections
        .filter(s => s.dayDate === sourceDayDate)
        .forEach(section => {
          const newSessionIndex = sessionIndexMapping.get(section.sessionIndex) ?? section.sessionIndex;
          pastedSections.push({
            ...section,
            id: sectionIdMapping.get(section.id)!,
            dayDate: targetDayDate,
            sessionIndex: newSessionIndex,
          });
        });

      // Copy exercises for this day
      copiedWeek.exercises
        .filter(ex => ex.dayDate === sourceDayDate)
        .forEach(ex => {
          const newSessionIndex = sessionIndexMapping.get(ex.sessionIndex) ?? ex.sessionIndex;
          pastedExercises.push({
            ...ex,
            id: exerciseIdMapping.get(ex.id)!,
            dayDate: targetDayDate,
            sessionIndex: newSessionIndex,
            sectionId: ex.sectionId ? sectionIdMapping.get(ex.sectionId) : undefined,
          });
        });

      // Track updates needed
      const newMaxSession = sessionOffset + sessionIndices.length;
      const currentSplit = daySplitStates[targetDayDate] ?? 0;
      newDaySplitUpdates[targetDayDate] = Math.max(currentSplit, newMaxSession);

      // Build training day update - include full day structure for new days
      // FIX: Copy intensity from source training day, not target
      const existingDay = trainingDays.find(d => d.date === targetDayDate);
      const sourceTrainingDay = copiedWeek.trainingDays.find(td => td.date === sourceDayDate);
      const copiedIntensity = sourceTrainingDay?.intensity || '5' as IntensityLevel;

      // The day's own sessions keep their names; the pasted ones bring theirs (and their notes)
      const newNames = [...(existingDay?.sessionNames || [])].slice(0, sessionOffset);
      const newNotes = [...(existingDay?.sessionNotes || [])].slice(0, sessionOffset);
      while (newNames.length < sessionOffset) newNames.push(`Session ${newNames.length + 1}`);
      while (newNotes.length < sessionOffset) newNotes.push('');
      sessionIndices.forEach((oldIdx, i) => {
        newNames.push(sourceTrainingDay?.sessionNames?.[oldIdx] || `Session ${sessionOffset + i + 1}`);
        newNotes.push(sourceTrainingDay?.sessionNotes?.[oldIdx] ?? '');
      });

      newTrainingDayUpdates[targetDayDate] = {
        date: targetDayDate,
        dayOfWeek: targetDate.getDay(),
        dayName: format(targetDate, 'EEEE'),
        isTrainingDay: true,
        intensity: copiedIntensity, // Use intensity from source day
        sessions: Math.max(currentSplit, newMaxSession),
        sessionNames: newNames,
        sessionNotes: newNotes.some(n => n) ? newNotes : undefined,
      };
    });

    // Apply updates
    setExerciseDistribution(prev => [...prev, ...pastedExercises]);
    setSessionSections(prev => [...prev, ...pastedSections]);
    setDaySplitStates(prev => ({ ...prev, ...newDaySplitUpdates }));

    // FIX: Use merge logic instead of map to add missing days
    setTrainingDays(prev => {
      const updated = [...prev];
      Object.entries(newTrainingDayUpdates).forEach(([date, update]) => {
        const existingIdx = updated.findIndex(d => d.date === date);
        if (existingIdx >= 0) {
          // Update existing day
          updated[existingIdx] = { ...updated[existingIdx], ...update };
        } else {
          // Add new day entry
          updated.push({
            date,
            dayOfWeek: update.dayOfWeek ?? new Date(date + 'T12:00:00').getDay(),
            dayName: update.dayName ?? format(new Date(date + 'T12:00:00'), 'EEEE'),
            isTrainingDay: true,
            intensity: update.intensity ?? '5' as IntensityLevel,
            sessions: update.sessions ?? 1,
            sessionNames: update.sessionNames ?? ['Session 1'],
            ...(update.sessionNotes ? { sessionNotes: update.sessionNotes } : {}),
          } as TrainingDay);
        }
      });
      // Sort by date
      return updated.sort((a, b) => a.date.localeCompare(b.date));
    });

    // Remap supersets
    const newSupersets = { ...supersets };
    Object.entries(copiedWeek.supersets).forEach(([sourceDayDate, daySupersets]) => {
      const sourceDate = new Date(sourceDayDate + 'T12:00:00');
      const targetDate = addDays(sourceDate, dayOffset);
      const targetDayDate = format(targetDate, 'yyyy-MM-dd');
      // The same new session index as the session's exercises got
      const indexMap = sessionIndexMaps.get(targetDayDate);
      if (!indexMap) return; // no exercises of that day were pasted

      newSupersets[targetDayDate] = { ...(newSupersets[targetDayDate] ?? {}) };

      Object.entries(daySupersets).forEach(([sessionIdxStr, sessionSupersets]) => {
        const newSessionIdx = indexMap.get(parseInt(sessionIdxStr));
        if (newSessionIdx === undefined) return;

        if (!newSupersets[targetDayDate][newSessionIdx]) {
          newSupersets[targetDayDate][newSessionIdx] = {};
        }

        Object.entries(sessionSupersets).forEach(([sectionKey, supersetMap]) => {
          const destSectionKey = sectionKey === '__unsectioned__'
            ? '__unsectioned__'
            : (sectionIdMapping.get(sectionKey) || sectionKey);

          if (!newSupersets[targetDayDate][newSessionIdx][destSectionKey]) {
            newSupersets[targetDayDate][newSessionIdx][destSectionKey] = {};
          }

          Object.entries(supersetMap).forEach(([supersetId, exerciseIds]) => {
            const mappedIds = exerciseIds.map(id => exerciseIdMapping.get(id)).filter(Boolean) as string[];
            if (mappedIds.length >= 2) {
              newSupersets[targetDayDate][newSessionIdx][destSectionKey][supersetId] = mappedIds;
            }
          });
        });
      });
    });

    setSupersets(newSupersets);
    if (Object.keys(pastedSessionIntensities).length > 0) {
      setSessionIntensities(prev => ({ ...prev, ...pastedSessionIntensities }));
    }

    // FIX: Also update dailyIntensityData to sync intensity values
    setDailyIntensityData(prev => {
      const updated = [...prev];
      Object.entries(newTrainingDayUpdates).forEach(([date, dayUpdate]) => {
        const existingIdx = updated.findIndex(di => di.date === date);
        if (existingIdx >= 0) {
          updated[existingIdx] = { ...updated[existingIdx], intensity: dayUpdate.intensity };
        } else {
          updated.push({ date, intensity: dayUpdate.intensity });
        }
      });
      return updated.sort((a, b) => a.date.localeCompare(b.date));
    });

    // The sessions' own settings (shown columns etc.) come along
    if (selectedAssignmentId) {
      Object.keys(copiedWeek.sessionStructure).forEach(sourceDayDate => {
        const targetDayDate = format(addDays(new Date(sourceDayDate + 'T12:00:00'), dayOffset), 'yyyy-MM-dd');
        sessionIndexMaps.get(targetDayDate)?.forEach((newIdx, oldIdx) => {
          copySessionSettings(selectedAssignmentId,
            { dayDate: sourceDayDate, sessionIndex: oldIdx },
            { dayDate: targetDayDate, sessionIndex: newIdx });
        });
      });
      notifySessionMetaChanged();
    }

    toast({ title: "Week pasted", description: `${pastedExercises.length} exercise(s) pasted as new sessions` });
    setCopiedWeek(null);
  }, [copiedWeek, exerciseDistribution, supersets, daySplitStates, trainingDays, pasteStartOn, selectedAssignmentId, toast]);

  // === Test/Event Management Handlers ===

  const handleAddTestEvent = useCallback((
    dayDate: string,
    type: 'test' | 'event',
    id: string,
    name: string,
    isNew: boolean,
    comments?: string
  ) => {
    console.log('[handleAddTestEvent] called:', { dayDate, type, id, name, isNew, comments });
    setTestEventDays(prev => {
      const existing = prev[dayDate] || { testNames: [], eventNames: [] };
      if (type === 'test') {
        if (existing.testNames.includes(name)) return prev;
        return { ...prev, [dayDate]: { ...existing, testNames: [...existing.testNames, name] } };
      } else {
        if (existing.eventNames.includes(name)) return prev;
        return { ...prev, [dayDate]: { ...existing, eventNames: [...existing.eventNames, name] } };
      }
    });
    console.log('[handleAddTestEvent] testEventDays updated, toast firing');
    toast({ title: `${type === 'test' ? 'Test' : 'Event'} added`, description: name });
  }, [toast]);

  const handleDeleteTestEvent = useCallback((dayDate: string, type: 'test' | 'event', name: string) => {
    setTestEventDays(prev => {
      const existing = prev[dayDate];
      if (!existing) return prev;
      if (type === 'test') {
        const testNames = existing.testNames.filter(t => t !== name);
        if (testNames.length === 0 && existing.eventNames.length === 0) {
          const updated = { ...prev };
          delete updated[dayDate];
          return updated;
        }
        return { ...prev, [dayDate]: { ...existing, testNames } };
      } else {
        const eventNames = existing.eventNames.filter(e => e !== name);
        if (existing.testNames.length === 0 && eventNames.length === 0) {
          const updated = { ...prev };
          delete updated[dayDate];
          return updated;
        }
        return { ...prev, [dayDate]: { ...existing, eventNames } };
      }
    });
    toast({ title: `${type === 'test' ? 'Test' : 'Event'} removed` });
  }, [toast]);

  // === Section Management Handlers ===

  const handleAddSectionToSession = useCallback((dayDate: string, sessionIndex: number) => {
    const existingSections = sessionSections.filter(
      s => s.dayDate === dayDate && s.sessionIndex === sessionIndex
    );
    const newSectionNumber = existingSections.length + 1;

    const newSection: SessionSection = {
      id: `section-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      dayDate,
      sessionIndex,
      name: `Section ${newSectionNumber}`,
      // After the last one — the count could repeat an order after a section was deleted
      order: Math.max(0, ...existingSections.map(s => s.order)) + 1,
    };

    setSessionSections(prev => [...prev, newSection]);
    toast({ title: "Section added" });
  }, [sessionSections, toast]);

  /** The session's sections numbered 0, 1, 2 … in the given order (ids not given keep their place after them) */
  const renumberSections = (prev: SessionSection[], dayDate: string, sessionIndex: number, orderedIds: string[]): SessionSection[] => {
    const inSession = prev
      .map((s, idx) => ({ s, idx }))
      .filter(({ s }) => s.dayDate === dayDate && s.sessionIndex === sessionIndex)
      .sort((a, b) => (a.s.order - b.s.order) || (a.idx - b.idx))
      .map(({ s }) => s.id);
    const ordered = [...orderedIds.filter(id => inSession.includes(id)), ...inSession.filter(id => !orderedIds.includes(id))];
    const rank = new Map(ordered.map((id, i) => [id, i]));
    return prev.map(s => (s.dayDate === dayDate && s.sessionIndex === sessionIndex && rank.has(s.id) && s.order !== rank.get(s.id)
      ? { ...s, order: rank.get(s.id)! }
      : s));
  };

  const handleSectionReorder = useCallback((dayDate: string, sessionIndex: number, sectionId: string, direction: 'up' | 'down') => {
    setSessionSections(prev => {
      // Positions as shown (equal orders in list order) — swapping two equal values changed nothing
      const ids = prev
        .map((s, idx) => ({ s, idx }))
        .filter(({ s }) => s.dayDate === dayDate && s.sessionIndex === sessionIndex)
        .sort((a, b) => (a.s.order - b.s.order) || (a.idx - b.idx))
        .map(({ s }) => s.id);
      const idx = ids.indexOf(sectionId);
      if (idx === -1) return prev;
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= ids.length) return prev;
      [ids[idx], ids[swapIdx]] = [ids[swapIdx], ids[idx]];
      return renumberSections(prev, dayDate, sessionIndex, ids);
    });
  }, []);

  /** Section order changed in the mobile coach app — taken over here, so desktop and app agree */
  const applySectionOrderFromApp = useCallback((dayDate: string, sessionIndex: number, orderedIds: string[]) => {
    setSessionSections(prev => {
      const current = prev
        .map((s, idx) => ({ s, idx }))
        .filter(({ s }) => s.dayDate === dayDate && s.sessionIndex === sessionIndex)
        .sort((a, b) => (a.s.order - b.s.order) || (a.idx - b.idx))
        .map(({ s }) => s.id);
      const common = orderedIds.filter(id => current.includes(id));
      if (common.length < 2) return prev;
      // Already in this order — nothing to change (no save, no sync)
      if (current.filter(id => common.includes(id)).join('|') === common.join('|')) return prev;
      return renumberSections(prev, dayDate, sessionIndex, orderedIds);
    });
  }, []);

  const handleSectionDuplicate = useCallback((dayDate: string, sessionIndex: number, sectionId: string) => {
    const section = sessionSections.find(s => s.id === sectionId);
    if (!section) return;

    const sectionExercises = exerciseDistribution.filter(ex => ex.sectionId === sectionId);
    const existingSections = sessionSections.filter(s => s.dayDate === dayDate && s.sessionIndex === sessionIndex);

    const newSectionId = `section-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const newSection: SessionSection = {
      ...section,
      id: newSectionId,
      name: `${section.name} (Copy)`,
      order: Math.max(0, ...existingSections.map(s => s.order)) + 1,
    };

    const newExercises = sectionExercises.map(ex => ({
      ...ex,
      id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      sectionId: newSectionId,
    }));

    setSessionSections(prev => [...prev, newSection]);
    setExerciseDistribution(prev => [...prev, ...newExercises]);
    toast({ title: "Section duplicated" });
  }, [sessionSections, exerciseDistribution, toast]);

  const handleSectionDelete = useCallback((dayDate: string, sessionIndex: number, sectionId: string) => {
    const sectionExercises = exerciseDistribution.filter(ex => ex.sectionId === sectionId);

    // Cleanup supersets for deleted exercises
    let cleanedSupersets = supersets;
    sectionExercises.forEach(ex => {
      cleanedSupersets = cleanupSupersetsOnExerciseDelete(cleanedSupersets, ex.id);
    });

    setExerciseDistribution(prev => prev.filter(ex => ex.sectionId !== sectionId));
    setSessionSections(prev => prev.filter(s => s.id !== sectionId));
    setSupersets(cleanedSupersets);
    toast({ title: "Section deleted" });
  }, [exerciseDistribution, supersets, toast]);

  const handleSectionCommentChange = useCallback((sectionId: string, comment: string) => {
    setSessionSections(prev =>
      prev.map(s => s.id === sectionId ? { ...s, comments: comment } : s)
    );
  }, []);

  // === Exercise Management Handlers ===

  const handleAddExerciseToSection = useCallback((dayDate: string, sessionIndex: number, sectionId: string) => {
    // This opens the exercise library popup - the actual addition happens via onExerciseChange
    // Return the context needed for the popup
    return { dayDate, sessionIndex, sectionId };
  }, []);

  const handleExerciseReorder = useCallback((dayDate: string, sessionIndex: number, sectionId: string, exerciseId: string, direction: 'up' | 'down') => {
    setExerciseDistribution(prev => {
      const sectionExercises = prev
        .filter(ex => ex.dayDate === dayDate && ex.sessionIndex === sessionIndex && ex.sectionId === sectionId)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

      const idx = sectionExercises.findIndex(ex => ex.id === exerciseId);
      if (idx === -1) return prev;
      if (direction === 'up' && idx === 0) return prev;
      if (direction === 'down' && idx === sectionExercises.length - 1) return prev;

      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      const tempOrder = sectionExercises[idx].order;
      sectionExercises[idx].order = sectionExercises[swapIdx].order;
      sectionExercises[swapIdx].order = tempOrder;

      return prev.map(ex => {
        const updated = sectionExercises.find(se => se.id === ex.id);
        return updated || ex;
      });
    });
  }, []);

  const handleExerciseDuplicate = useCallback((dayDate: string, sessionIndex: number, sectionId: string, exerciseId: string) => {
    const exercise = exerciseDistribution.find(ex => ex.id === exerciseId);
    if (!exercise) return;

    const sectionExercises = exerciseDistribution.filter(
      ex => ex.dayDate === dayDate && ex.sessionIndex === sessionIndex && ex.sectionId === sectionId
    );

    const newExercise: ExerciseDistribution = {
      ...exercise,
      id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      order: sectionExercises.length,
    };

    setExerciseDistribution(prev => [...prev, newExercise]);
    toast({ title: "Exercise duplicated" });
  }, [exerciseDistribution, toast]);

  /** Copies an exercise with the values it shows on its day (utils/exerciseCopy) */
  const handleCopyExercise = useCallback((exercise: ExerciseDistribution, resolvedParams: Record<string, string | number>, sessionSlot: number) => {
    setCopiedExercise(makeExerciseCopy(exercise, resolvedParams, sessionSlot));
    toast({ title: 'Exercise copied', description: exercise.exerciseName });
  }, [toast]);

  /** Pastes the copied exercise at the end of a section (sectionId '' = a session without sections) */
  const handlePasteExercise = useCallback((dayDate: string, sessionIndex: number, sectionId: string) => {
    if (!copiedExercise) return;
    setExerciseDistribution(prev => pasteExerciseInto(prev, copiedExercise, dayDate, sessionIndex, sectionId));
    toast({ title: 'Exercise pasted', description: copiedExercise.exerciseName });
    setCopiedExercise(null);
  }, [copiedExercise, toast]);

  const handleExerciseDelete = useCallback((dayDate: string, sessionIndex: number, sectionId: string, exerciseId: string) => {
    const cleanedSupersets = cleanupSupersetsOnExerciseDelete(supersets, exerciseId);

    setExerciseDistribution(prev => prev.filter(ex => ex.id !== exerciseId));
    setSupersets(cleanedSupersets);
    toast({ title: "Exercise deleted" });
  }, [supersets, toast]);

  const handleExerciseNotesChange = useCallback((exerciseId: string, notes: string) => {
    setExerciseDistribution(prev =>
      prev.map(ex => ex.id === exerciseId ? { ...ex, notes } : ex)
    );
  }, []);

  /** Exercise names as they are in the libraries now (exerciseId → name) — e.g. an exercise renamed
   *  before this plan was opened. Only names change; exercises not in a library keep theirs. */
  const syncExerciseNames = useCallback((nameById: Map<string, string>) => {
    if (nameById.size === 0) return;
    setExerciseDistribution(prev => {
      const renames = new Map<string, string>();
      const collect = (exerciseId: string | undefined, name: string | undefined) => {
        const current = exerciseId ? nameById.get(exerciseId) : undefined;
        if (exerciseId && current && current !== name) renames.set(exerciseId, current);
      };
      prev.forEach(ex => {
        collect(ex.exerciseId, ex.exerciseName);
        ex.circuitExercises?.forEach(ce => collect(ce.exerciseId, ce.exerciseName));
      });
      let next = prev;
      renames.forEach((name, exerciseId) => { next = renameExerciseInValue(next, exerciseId, name); });
      return next;
    });
  }, []);

  /** A superset's rest (after its round / between its exercises) — on all its exercises */
  const handleSupersetRestChange = useCallback((exerciseIds: string[], rest: { after?: number; between?: number }) => {
    const ids = new Set(exerciseIds);
    setExerciseDistribution(prev => prev.map(ex => (ids.has(ex.id)
      ? { ...ex, supersetRestAfter: rest.after, supersetRestBetween: rest.between }
      : ex)));
  }, []);

  /** An exercise's parameter visibility, kept on the exercise too (copied with it) */
  const handleExerciseVisibilityChange = useCallback((exerciseId: string, overrides: Record<string, boolean>) => {
    setExerciseDistribution(prev => withExerciseVisibility(prev, exerciseId, overrides));
  }, []);

  /** "Values from": the periodization session this placement takes its values from (undefined = automatic) */
  const handleExerciseSessionSlotChange = useCallback((exerciseId: string, slot: number | undefined) => {
    setExerciseDistribution(prev => prev.map(ex => {
      if ((ex.id || ex.exerciseId) !== exerciseId) return ex;
      const { methodSessionSlot: _old, ...rest } = ex;
      return slot === undefined ? rest : { ...rest, methodSessionSlot: slot };
    }));
  }, []);

  /** This placement and every later placement of the same exercise (the following weeks) */
  const handleExerciseEachSideChange = useCallback((exerciseId: string, eachSide: boolean) => {
    setExerciseDistribution(prev => {
      const source = prev.find(ex => ex.id === exerciseId);
      if (!source) return prev;
      return prev.map(ex =>
        ex === source || (ex.exerciseId === source.exerciseId && ex.dayDate > source.dayDate)
          ? { ...ex, eachSide } : ex
      );
    });
  }, []);

  const handleExerciseChange = useCallback((
    dayDate: string,
    sessionIndex: number,
    sectionId: string,
    exerciseId: string,
    newExercise: { exerciseId: string; exerciseName: string; libraryId: string }
  ) => {
    setExerciseDistribution(prev =>
      prev.map(ex => {
        if (ex.id === exerciseId) {
          return {
            ...ex,
            exerciseId: newExercise.exerciseId,
            exerciseName: newExercise.exerciseName,
          };
        }
        return ex;
      })
    );
    toast({ title: "Exercise changed" });
  }, [toast]);

  // === Intensity Management Handlers ===

  const handleDayIntensityChange = useCallback((dayDate: string, intensity: IntensityLevel) => {
    // Always update day-level intensity
    setTrainingDays(prev =>
      prev.map(day => day.date === dayDate ? { ...day, intensity } : day)
    );
    setDailyIntensityData(prev =>
      prev.map(di => di.date === dayDate ? { ...di, intensity } : di)
    );

    // For single-session days, also sync the per-session intensity
    const sessionCount = daySplitStates[dayDate] ?? 1;
    if (sessionCount === 1) {
      setSessionIntensities(prev => ({
        ...prev,
        [`${dayDate}-0`]: intensity
      }));
    }
    // For multi-session days, session intensities remain INDEPENDENT - do not update them
  }, [daySplitStates]);

  const handleSessionIntensityChange = useCallback((dayDate: string, sessionIndex: number, intensity: IntensityLevel) => {
    // Check session count from daySplitStates (source of truth), not trainingDays.sessions
    const sessionCount = daySplitStates[dayDate] ?? 1;

    // Store per-session intensity
    setSessionIntensities(prev => ({
      ...prev,
      [`${dayDate}-${sessionIndex}`]: intensity
    }));

    // For single session days, also sync session intensity to day intensity
    if (sessionCount === 1) {
      setTrainingDays(prev =>
        prev.map(day => day.date === dayDate ? { ...day, intensity } : day)
      );
      setDailyIntensityData(prev =>
        prev.map(di => di.date === dayDate ? { ...di, intensity } : di)
      );
    }
    // For multi-session days, session intensity is independent
  }, [daySplitStates]);

  // === Ensure sessionIntensities exist for multi-session days ===
  // When a day has 2+ sessions, each session should have its own intensity entry
  // so that changing day intensity doesn't affect them.
  // NOTE: sessionIntensities is intentionally excluded from the dependency array.
  // It is only used as a guard (to skip already-set keys) — including it would
  // cause the effect to re-run on every intensity update, creating an O(n) loop
  // that was the root cause of the "Maximum update depth exceeded" error and
  // the slow calendar loading. The setSessionIntensities updater form is used
  // to read the latest value at update time without it being a dep.
  useEffect(() => {
    setSessionIntensities(prev => {
      const updates: Record<string, IntensityLevel> = {};

      Object.entries(daySplitStates).forEach(([dayDate, sessionCount]) => {
        if (sessionCount > 1) {
          // Find the day's current intensity
          const dayIntensity = dailyIntensityData.find(d => d.date === dayDate)?.intensity
            || trainingDays.find(d => d.date === dayDate)?.intensity
            || '5' as IntensityLevel;

          // Ensure each session has an intensity entry (if missing)
          for (let sessionIdx = 0; sessionIdx < sessionCount; sessionIdx++) {
            const key = `${dayDate}-${sessionIdx}`;
            if (prev[key] === undefined) {
              updates[key] = dayIntensity as IntensityLevel;
            }
          }
        }
      });

      // Return same reference if nothing changed — prevents a spurious re-render
      if (Object.keys(updates).length === 0) return prev;
      return { ...prev, ...updates };
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [daySplitStates, dailyIntensityData, trainingDays]);

  // === Session Naming Handlers ===

  const handleSessionNameChange = useCallback((dayDate: string, sessionIndex: number, newName: string) => {
    setTrainingDays(prev =>
      prev.map(day => {
        if (day.date !== dayDate) return day;
        const sessionNames = [...(day.sessionNames || [])];
        while (sessionNames.length <= sessionIndex) {
          sessionNames.push(`Session ${sessionNames.length + 1}`);
        }
        sessionNames[sessionIndex] = newName;
        return { ...day, sessionNames };
      })
    );
  }, []);

  /** A session's notes, saved with the plan (trainingDays[].sessionNotes — every coach sees them) */
  const setSessionNote = useCallback((dayDate: string, sessionIndex: number, note: string) => {
    setTrainingDays(prev => prev.map(day => {
      if (day.date !== dayDate) return day;
      const current = day.sessionNotes?.[sessionIndex] ?? '';
      if (current === note.trim()) return day;
      const sessionNotes = [...(day.sessionNotes || [])];
      while (sessionNotes.length <= sessionIndex) sessionNotes.push('');
      sessionNotes[sessionIndex] = note.trim();
      // Kept even when empty: a cleared note stays cleared (the plan's notes count, not an older
      // copy in some browser)
      return { ...day, sessionNotes };
    }));
  }, []);

  const handleSessionCommentChange = useCallback((dayDate: string, sessionIndex: number, comment: string) => {
    // Store in localStorage for this assignment
    if (selectedAssignmentId) {
      const key = `athlete-session-comment-${selectedAssignmentId}-${dayDate}-${sessionIndex}`;
      localStorage.setItem(key, comment);
    }
  }, [selectedAssignmentId]);

  // === Superset Management ===

  const handleToggleSuperset = useCallback((dayDate: string, sessionIndex: number, exerciseId1: string, exerciseId2: string, sectionId?: string) => {
    const result = toggleSuperset(supersets, dayDate, sessionIndex, exerciseId1, exerciseId2, sectionId);
    setSupersets(result.newSupersets);
    toast({ title: result.message });
  }, [supersets, toast]);

  // === Parameter Handlers ===

  const handleParameterChange = useCallback((
    dayDate: string,
    sessionIndex: number,
    methodId: string,
    categoryName: string,
    parameterName: string,
    value: string | number,
    exerciseId?: string,
  ) => {
    // A value edited on one exercise belongs to that exercise on this day (same as the session view
    // and the wizard): an exercise from the toolbox keeps it in its own values (adhocPlannedParams),
    // any other as its own edit over the Periodization Table (parameterOverrides). Before, it went
    // into the method's Periodization Table at this day's session number — that changed other
    // exercises of the method in the week, and often not the one edited.
    if (exerciseId) {
      const isTarget = (ex: ExerciseDistribution) =>
        ex.dayDate === dayDate && ex.sessionIndex === sessionIndex && (ex.id || ex.exerciseId) === exerciseId;
      const target = exerciseDistribution.find(isTarget);
      if (target) {
        setExerciseDistribution(prev => prev.map(ex => (isTarget(ex)
          ? withExerciseValueChanges(ex, { [parameterName]: value })
          : ex)));
        return;
      }
    }
    // Store in wizard format [mesoId][mcIdx][fullMethodKey][sessionIdx][paramName]
    // so MasterPlannerColumn.getExerciseParams can read it back for formula evaluation.
    const trainingDay = trainingDays.find(td => td.date === dayDate);
    const mesoId = trainingDay?.mesocycleId || selectedAssignment?.assignedMesocycles?.[0]?.id;
    if (!mesoId) return;
    const meso = selectedAssignment?.assignedMesocycles?.find(m => m.id === mesoId);
    const rawMcIdx = meso?.microcycles?.findIndex((m: { id: string }) => m.id === trainingDay?.microcycleId) ?? -1;
    const mcIdx = rawMcIdx < 0 ? 0 : rawMcIdx;
    const fullMethodKey = categoryName ? `${methodId}::${categoryName}` : methodId;

    setParameterValues(prev => {
      const updated = JSON.parse(JSON.stringify(prev));
      if (!updated[mesoId]) updated[mesoId] = {};
      if (!updated[mesoId][mcIdx]) updated[mesoId][mcIdx] = {};
      if (!updated[mesoId][mcIdx][fullMethodKey]) updated[mesoId][mcIdx][fullMethodKey] = {};
      if (!updated[mesoId][mcIdx][fullMethodKey][sessionIndex]) {
        updated[mesoId][mcIdx][fullMethodKey][sessionIndex] = {};
      }
      updated[mesoId][mcIdx][fullMethodKey][sessionIndex][parameterName] = value;
      return updated;
    });
  }, [trainingDays, selectedAssignment, exerciseDistribution]);

  /**
   * Several values of one exercise at once — the Master Planner's add / delete a set (the later sets
   * move up). Stored on the exercise: an exercise from the toolbox in its own values
   * (adhocPlannedParams), any other in its overrides of the Periodization Table (parameterOverrides).
   * `undefined` removes the exercise's own value.
   */
  const handleParameterChanges = useCallback((
    dayDate: string,
    sessionIndex: number,
    changes: Record<string, string | number | undefined>,
    exerciseId: string,
  ) => {
    setExerciseDistribution(prev => prev.map(ex =>
      (ex.dayDate === dayDate && ex.sessionIndex === sessionIndex && (ex.id || ex.exerciseId) === exerciseId)
        ? withExerciseValueChanges(ex, changes)
        : ex));
  }, []);

  /**
   * Values (and notes) the coach changed in the coach phone app become this plan's own values of the
   * exercise — before, the session view and the athlete app showed them but the Master Planner the
   * plan's, and the next desktop change of the exercise could replace them. Exercises are found by
   * their id (unique); nothing changes when the plan already has these values.
   */
  const adoptAppEdits = useCallback((edits: Array<{ exerciseId: string; dayDate: string; values: Record<string, string | number>; notes?: string }>) => {
    if (edits.length === 0) return;
    const byId = new Map(edits.map(e => [e.exerciseId, e]));
    setExerciseDistribution(prev => {
      let changed = false;
      const next = prev.map(ex => {
        const edit = byId.get(ex.id || ex.exerciseId);
        // An id that is only the library id (old plans) must also match the day
        if (!edit || (!ex.id && ex.dayDate !== edit.dayDate)) return ex;
        const own = (ex.parameterSource === 'toolbox' ? ex.adhocPlannedParams : ex.parameterOverrides) ?? {};
        const differing = Object.fromEntries(Object.entries(edit.values).filter(([k, v]) => String(own[k] ?? '') !== String(v ?? '')));
        const notesDiffer = edit.notes !== undefined && (edit.notes ?? '') !== (ex.notes ?? '');
        if (Object.keys(differing).length === 0 && !notesDiffer) return ex;
        changed = true;
        const withValues = Object.keys(differing).length > 0 ? withExerciseValueChanges(ex, differing) : ex;
        return notesDiffer ? { ...withValues, notes: edit.notes } : withValues;
      });
      return changed ? next : prev;
    });
  }, []);

  /** "Reset to periodization": the exercise's own edits are dropped, the Periodization Table counts again */
  const handleExerciseOverridesReset = useCallback((exerciseId: string) => {
    setExerciseDistribution(prev => prev.map(ex => {
      if ((ex.id || ex.exerciseId) !== exerciseId || ex.parameterSource === 'toolbox') return ex;
      const { parameterOverrides: _dropped, ...rest } = ex;
      return rest;
    }));
  }, []);

  // Persist the full parameter snapshot for a specific exercise into adhocPlannedParams /
  // adhocVisibleParams on the exercise distribution entry.  The auto-save effect picks up
  // the exerciseDistribution change and triggers the Supabase sync, so the values appear
  // in the athlete app without a full plan re-assignment.
  const handleExerciseParameterSave = useCallback((
    dayDate: string,
    sessionIndex: number,
    exerciseId: string,
    parameters: Record<string, string | number>,
    visibleParamNames: string[],
  ) => {
    setExerciseDistribution(prev => prev.map(ex => {
      if (ex.dayDate !== dayDate || ex.sessionIndex !== sessionIndex || ex.exerciseId !== exerciseId) return ex;
      // Only persist ad-hoc params for toolbox-sourced exercises.
      // Periodization exercises derive planned values from the assignment's parameterValues;
      // overwriting parameterSource would send them through the wrong lookup path on reopen.
      if (ex.parameterSource !== 'toolbox') return ex;
      return {
        ...ex,
        adhocPlannedParams: parameters,
        adhocVisibleParams: visibleParamNames.length > 0 ? visibleParamNames : ex.adhocVisibleParams,
      };
    }));
  }, []);

  // === Calculate Calendar Days for Master Planner ===

  const allAssignmentDays = useMemo((): CalendarDay[] => {
    if (!selectedAssignment) return [];

    // Collect all dates from all data sources (continuous workout stream model)
    const trainingDayDates = new Set(trainingDays.map(td => td.date));
    const allDates = new Set(trainingDayDates);

    // Include dates from exerciseDistribution not in trainingDays
    exerciseDistribution.forEach(ex => allDates.add(ex.dayDate));

    // Include dates from daySplitStates not in trainingDays
    Object.keys(daySplitStates).forEach(dateStr => allDates.add(dateStr));

    const sortedDates = Array.from(allDates).sort();

    return sortedDates.map(dateStr => {
      const trainingDay = trainingDays.find(td => td.date === dateStr);
      const dayExercises = exerciseDistribution.filter(e => e.dayDate === dateStr);
      const hasExplicitSplitState = dateStr in daySplitStates;
      const daySessions = hasExplicitSplitState 
        ? daySplitStates[dateStr] 
        : (dayExercises.length > 0 ? 1 : 0);

      const sessions = [];
      for (let sessionIdx = 0; sessionIdx < Math.max(daySessions, 1); sessionIdx++) {
        const sessionExercises = dayExercises.filter(e => e.sessionIndex === sessionIdx);
        sessions.push({
          id: `${dateStr}-${sessionIdx}`,
          sessionIndex: sessionIdx,
          sessionName: trainingDay?.sessionNames?.[sessionIdx] || `Session ${sessionIdx + 1}`,
          exercises: sessionExercises,
          methods: [...new Set(sessionExercises.map(e => e.methodId))],
          sessionIntensity: trainingDay?.intensity,
        });
      }

      // Create synthetic trainingDay for dates outside the original range
      const effectiveTrainingDay: TrainingDay = trainingDay || {
        date: dateStr,
        dayOfWeek: (() => { const [py, pm, pd] = dateStr.split('-').map(Number); return new Date(py, pm - 1, pd).getDay(); })(),
        dayName: (() => { const [py, pm, pd] = dateStr.split('-').map(Number); return format(new Date(py, pm - 1, pd), 'EEEE'); })(),
        mesocycleId: selectedAssignment.assignedMesocycles[0]?.id || '',
        microcycleId: '',
        isTestDay: false,
        isEventDay: false,
        isTrainingDay: daySessions > 0,
        intensity: '5' as IntensityLevel,
        sessions: daySessions,
        sessionNames: [],
      };

      return {
        date: (() => { const [py, pm, pd] = dateStr.split('-').map(Number); return new Date(py, pm - 1, pd); })(),
        dateString: dateStr,
        isCurrentMonth: true,
        trainingDay: effectiveTrainingDay,
        sessions: daySessions > 0 ? sessions : [],
        totalExercises: dayExercises.length,
      };
    });
  }, [selectedAssignment, trainingDays, exerciseDistribution, daySplitStates]);

  // Merge program sessions into the current assignment's editing state.
  // Used by the assign-program flow when an assignment already exists.
  const mergeSessionData = useCallback((
    newExercises: ExerciseDistribution[],
    newSections: SessionSection[],
    newSupersets: SupersetMapping,
    newTrainingDays: TrainingDay[],
    newDaySplitStates: Record<string, number>,
    newDailyIntensity: Array<{ date: string; intensity: IntensityLevel | string }>,
    newParameterValues: Record<string, any> = {},
  ) => {
    // Compute session offset per day so new sessions append after existing ones
    const sessionOffsetByDay: Record<string, number> = {};
    const affectedDays = new Set([
      ...newExercises.map(ex => ex.dayDate),
      ...newTrainingDays.map(td => td.date),
    ]);
    affectedDays.forEach(dayDate => {
      const existing = exerciseDistribution.filter(ex => ex.dayDate === dayDate);
      const maxIdx = existing.length > 0 ? Math.max(...existing.map(ex => ex.sessionIndex)) : -1;
      sessionOffsetByDay[dayDate] = maxIdx + 1;
    });

    // Remap IDs and session indices
    const sectionIdMapping = new Map<string, string>();
    newSections.forEach(s => {
      sectionIdMapping.set(s.id, `section-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`);
    });

    const exerciseIdMapping = new Map<string, string>();
    const remappedExercises = newExercises.map(ex => {
      const newId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      exerciseIdMapping.set(ex.id, newId);
      return {
        ...ex,
        id: newId,
        sessionIndex: ex.sessionIndex + (sessionOffsetByDay[ex.dayDate] ?? 0),
        sectionId: ex.sectionId ? sectionIdMapping.get(ex.sectionId) : undefined,
      };
    });

    const remappedSections = newSections.map(s => ({
      ...s,
      id: sectionIdMapping.get(s.id)!,
      sessionIndex: s.sessionIndex + (sessionOffsetByDay[s.dayDate] ?? 0),
    }));

    setExerciseDistribution(prev => [...prev, ...remappedExercises]);
    setSessionSections(prev => [...prev, ...remappedSections]);

    setSupersets(prev => {
      const merged = { ...prev };
      Object.entries(newSupersets).forEach(([dayDate, daySupersets]) => {
        const offset = sessionOffsetByDay[dayDate] ?? 0;
        if (!merged[dayDate]) merged[dayDate] = {};
        Object.entries(daySupersets).forEach(([sessionIdxStr, sessionSupersets]) => {
          const newSessionIdx = parseInt(sessionIdxStr) + offset;
          if (!merged[dayDate][newSessionIdx]) merged[dayDate][newSessionIdx] = {};
          Object.entries(sessionSupersets).forEach(([sectionKey, supersetMap]) => {
            const destSectionKey = sectionKey === '__unsectioned__'
              ? '__unsectioned__'
              : (sectionIdMapping.get(sectionKey) || sectionKey);
            merged[dayDate][newSessionIdx][destSectionKey] = {};
            Object.entries(supersetMap).forEach(([supersetId, exerciseIds]) => {
              const mappedIds = exerciseIds.map(id => exerciseIdMapping.get(id)).filter(Boolean) as string[];
              if (mappedIds.length >= 2) {
                merged[dayDate][newSessionIdx][destSectionKey][supersetId] = mappedIds;
              }
            });
          });
        });
      });
      return merged;
    });

    setDaySplitStates(prev => {
      const updated = { ...prev };
      Object.entries(newDaySplitStates).forEach(([dayDate, splitCount]) => {
        const offset = sessionOffsetByDay[dayDate] ?? 0;
        const newTotal = offset + splitCount;
        updated[dayDate] = Math.max(updated[dayDate] ?? 0, newTotal);
      });
      return updated;
    });

    setTrainingDays(prev => {
      const updated = [...prev];
      newTrainingDays.forEach(td => {
        const offset = sessionOffsetByDay[td.date] ?? 0;
        const newTotal = offset + (td.sessions ?? 1);
        const existingIdx = updated.findIndex(d => d.date === td.date);
        // The merged program's own session names, placed after the day's existing sessions
        const incomingNames = td.sessionNames ?? [];
        const nameAt = (i: number) => incomingNames[i - offset] || `Session ${i + 1}`;
        if (existingIdx >= 0) {
          const existing = updated[existingIdx];
          const existingNames = existing.sessionNames || [];
          const newNames = [...existingNames];
          while (newNames.length < newTotal) {
            newNames.push(nameAt(newNames.length));
          }
          // A day without sessions of its own takes the merged program's mesocycle/microcycle,
          // so its sessions are looked up in that program's periodization
          const adoptIds = offset === 0 && (existing.sessions ?? 0) === 0;
          updated[existingIdx] = {
            ...existing,
            ...(adoptIds && td.mesocycleId ? { mesocycleId: td.mesocycleId, microcycleId: td.microcycleId } : {}),
            intensity: td.intensity ?? existing.intensity,
            sessions: Math.max(existing.sessions ?? 0, newTotal),
            sessionNames: newNames,
            isTrainingDay: true,
          };
        } else {
          updated.push({
            ...td,
            sessions: newTotal,
            sessionNames: Array.from({ length: newTotal }, (_, i) => nameAt(i)),
          } as TrainingDay);
        }
      });
      return updated.sort((a, b) => a.date.localeCompare(b.date));
    });

    setDailyIntensityData(prev => {
      const newByDate = new Map(newDailyIntensity.map(d => [d.date, d]));
      const merged = prev.map(d => newByDate.has(d.date) ? { ...d, ...newByDate.get(d.date) } : d);
      const existingDates = new Set(prev.map(d => d.date));
      const toAdd = newDailyIntensity.filter(d => !existingDates.has(d.date));
      return [...merged, ...toAdd].sort((a, b) => a.date.localeCompare(b.date));
    });

    if (Object.keys(newParameterValues).length > 0) {
      setParameterValues(prev => ({ ...prev, ...newParameterValues }));
    }
  }, [exerciseDistribution]);

  return {
    // State
    lastSavedAt,
    isInitializing,
    isMobileCreated,
    exerciseDistribution,
    sessionSections,
    supersets,
    parameterValues,
    dailyIntensityData,
    trainingDays,
    daySplitStates,
    sessionIntensities,
    testEventDays,
    copiedSession,
    copiedDay,
    copiedExercise,
    copiedWeek,
    selectedAssignment,
    allAssignmentDays,
    reloadOpenAssignment,

    // Session handlers
    handleAddSession,
    handleAddSessionFromLibrary,
    handleDeleteSession,
    handleCopySession,
    handlePasteSession,
    handleMoveSession,

    // Day handlers
    handleCopyDay,
    handleClearDay,
    handleClearDays,
    handlePasteDay,

    // Week handlers
    handleCopyWeek,
    handleClearWeek,
    handlePasteWeek,

    // Test/Event handlers
    handleAddTestEvent,
    handleDeleteTestEvent,

    // Section handlers
    handleAddSectionToSession,
    handleSectionReorder,
    applySectionOrderFromApp,
    handleSectionDuplicate,
    handleSectionDelete,
    handleSectionCommentChange,

    // Exercise handlers
    handleAddExerciseToSection,
    handleExerciseReorder,
    handleExerciseDuplicate,
    handleParameterChanges,
    handleExerciseOverridesReset,
    adoptAppEdits,
    handleCopyExercise,
    handlePasteExercise,
    handleExerciseDelete,
    handleExerciseNotesChange,
    handleExerciseEachSideChange,
    handleExerciseVisibilityChange,
    setSessionNote,
    handleExerciseSessionSlotChange,
    handleSupersetRestChange,
    syncExerciseNames,
    handleExerciseChange,

    // Intensity handlers
    handleDayIntensityChange,
    handleSessionIntensityChange,

    // Session naming handlers
    handleSessionNameChange,
    handleSessionCommentChange,

    // Superset handlers
    handleToggleSuperset,

    // Parameter handlers
    handleParameterChange,
    handleExerciseParameterSave,

    // State setters for direct manipulation
    setExerciseDistribution,
    setSessionSections,
    setSupersets,

    // Assign-program merge helper
    mergeSessionData,
    mergeSessionIntensities,
  };
}
