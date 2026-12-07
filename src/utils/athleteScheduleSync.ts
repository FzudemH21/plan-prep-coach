/**
 * athleteScheduleSync
 *
 * Populates the athlete_schedule Supabase table from the shifted assignment data
 * produced during plan assignment. Called after handleAssignProgram writes to
 * localStorage, so the athlete app can read sessions directly from Supabase.
 */
import type { TestMeasureSpec } from '@/utils/parameterMeasures';
import { intervalSpecFor, type IntervalSpec } from '@/types/toolbox';
import { supabase } from '@/lib/supabase';
import { readCoachExerciseLibraries } from '@/lib/exerciseLibraryRecords';
import { getExerciseVisibility, sessionMetaKey, type SessionVisibilityData } from '@/utils/parameterVisibility';
import { AthleteCalendarAssignment } from '@/types/athlete';
import type { ToolboxEntry } from '@/types/toolbox';
import { eventDateList, eventEndDate, isMultiDayEvent, type CalendarEvent } from '@/hooks/useCalendarEvents';
import { evaluateFormula, parseNumeric } from '@/utils/formulaEvaluator';
import { isRestIntensity } from '@/utils/intensityScale';
import { mergedIntensity } from '@/utils/dayIntensity';
import { dataIdFor, resolveDataScope } from '@/lib/dataScope';
import { athleteVisibleNotes } from '@/utils/athleteNotes';
import { pinnedSessionSlot } from '@/utils/sessionIndexUtils';
import { appCopyAfterMoves, type SessionMove } from '@/utils/calendarSessionOps';

/** Percentage units — values like 80 represent 0.80 and must be ÷100 before formula evaluation */
const PCT_UNITS = new Set(['%', '%1RM', '%BW', '%maxV', '%maxHR']);

/**
 * Athlete-specific data used for pre-computing formula results at plan assignment time.
 * All values reflect the athlete's most recent recorded data at the moment of plan assignment.
 *
 * - e1RMByExercise: exercise name (lowercase) → e1RM computed from the athlete's exercise metrics
 *   (only present when the coach has configured 1RM param tags AND the athlete has logged sessions)
 * - biometricsById / perfParamsById: keyed by definition ID (matching toolbox `athleteDataRefs`),
 *   value provides the formula token name and the resolved numeric value
 */
export interface AthleteFormulaData {
  /** exercise name (lowercase) → most recent Epley e1RM from exercise metrics */
  e1RMByExercise: Map<string, number>;
  /** biometric definition ID → { name used in formula, most recent value } */
  biometricsById: Map<string, { name: string; value: number }>;
  /** performance parameter ID → { name used in formula, most recent value } */
  perfParamsById: Map<string, { name: string; value: number }>;
}

interface TrainingDay {
  date: string;
  intensity: string;
  sessions?: number;
  sessionNames?: string[];
  /** Each session's notes as saved in the plan (athlete calendar) */
  sessionNotes?: string[];
  isTrainingDay: boolean;
  mesocycleId?: string;
  microcycleId?: string;
}

// Shared interface — also re-exported from useAthleteApp.ts (keep in sync)
export interface CircuitExerciseSummary {
  id: string;
  /** Library exercise ID — used to look up video/description at sync time. */
  exerciseId?: string;
  exerciseName: string;
  reps: string;
  time?: string;
  distance?: string;
  enabledParams?: string[];
  order: number;
  /** Video URL snapshotted from the library at sync time. */
  exerciseVideoUrl?: string;
  /** Description snapshotted from the library at sync time. */
  exerciseDescription?: string;
}

export interface ExerciseSummary {
  id: string;
  name: string;
  order: number;
  sectionId?: string;
  sectionName?: string;
  sectionOrder?: number;
  /** The section order was changed in the mobile coach app — kept by the plan sync until the
   *  desktop has taken it over (athlete calendar), so the next sync doesn't undo it */
  sectionOrderFromApp?: boolean;
  sectionNotes?: string;
  notes?: string;
  isCircuit?: boolean;
  supersetId?: string;       // shared key for all exercises in the same superset group
  /** Library exercise ID — kept for reference. */
  exerciseLibraryId?: string;
  /** Video URL snapshotted from the library at sync time. */
  exerciseVideoUrl?: string;
  /** Description snapshotted from the library at sync time. */
  exerciseDescription?: string;
  // Circuit-specific fields — populated when isCircuit is true
  circuitRounds?: string;
  circuitRestBetweenRounds?: string;
  circuitRestBetweenExercises?: string;
  circuitComments?: string;
  circuitExercises?: CircuitExerciseSummary[];
  // Planned values from the periodization table
  methodKey?: string;
  plannedSets?: number;
  plannedParams?: Record<string, string | number>;  // flat planned params (Reps_set1, etc.)
  /** Formula-auto-computed values snapshotted at assign time (same key format as plannedParams).
   *  Serves as the restore target when the coach overrides a param on mobile. */
  formulaComputedParams?: Record<string, string | number>;
  visibleParams?: string[];  // param names the coach marked showInAthleteApp
  restParamName?: string;    // name of the rest/pause parameter for this exercise's method
  /** Interval timer of the exercise's method (Training Toolbox interval roles) */
  interval?: IntervalSpec;
  /** True when the coach ticked "Each side" — athlete performs the exercise on each side separately */
  eachSide?: boolean;
  /** True when plannedParams were directly edited on the mobile coach app.
   *  Exercises with this flag have their plannedParams preserved across plan syncs
   *  (syncAthleteSchedule will not overwrite them) — unless the desktop plan of the exercise
   *  changed after that edit (planSignature), then the newer desktop version wins. */
  mobileEdited?: boolean;
  /** Fingerprint of the desktop plan the exercise was last synced from (its Periodization Table
   *  values, own edits and notes — not calculated values) */
  planSignature?: string;
  /** True when the exercise was added on the mobile coach app (not in the plan).
   *  Re-appended to the session after each plan sync so they survive desktop resyncs. */
  mobileAdded?: boolean;
}

export interface SessionSummary {
  id: string;
  name: string;
  order: number;
  exerciseCount: number;
  methodCount: number;
  duration?: number;
  notes?: string;
  intensity?: string;   // session-level planned intensity
  /** The plan's intensity for the session at the last sync (null: none) — tells a desktop change
   *  from a phone-app change on the next sync (mergedIntensity) */
  planIntensity?: string | null;
  exercises: ExerciseSummary[];
  /** Set when a coach moves this session to a different day on mobile.
   *  syncAthleteSchedule reads this flag before DELETE/UPSERT and re-applies the
   *  rearrangement so plan re-syncs from the desktop don't revert mobile moves. */
  mobileRearranged?: boolean;
  /** The plan date this session originally lived on (before any mobile rearrangement). */
  originalDate?: string;
}

/** What a caller hands over per exercise (the plan's ExerciseDistribution fits it) */
interface ExerciseEntryInput {
  id: string;
  exerciseId: string;
  /** The method's periodization session chosen by the coach (0-based) — see ExerciseDistribution */
  methodSessionSlot?: number;
  exerciseName?: string;
  methodId?: string;
  categoryName?: string;
  subCategory?: string;
  dayDate: string;
  sessionIndex: number;
  order: number;
  sectionId?: string;
  notes?: string;
  isCircuit?: boolean;
}
/** Inside the sync: the entry with all its other fields (plan values, overrides, circuit data …) */
type ExerciseEntry = ExerciseEntryInput & { [key: string]: unknown };

interface SessionSectionEntry {
  id: string;
  dayDate: string;
  sessionIndex: number;
  name: string;
  order: number;
}

// parameterValues: [mesocycleId][microcycleIndex][methodKey][sessionIndex][paramName]
type ParamValues = Record<string, Record<number, Record<string, Record<number, Record<string, string | number>>>>>;

// SupersetMapping mirrors the type in microcycle-planning.ts (avoided circular import)
type SupersetMapping = Record<string, Record<number, Record<string, Record<string, string[]>>>>;

// ── Library exercise detail lookup ───────────────────────────────────────────

type ExerciseDetailMap = Map<string, { videoUrl?: string; description?: string }>;

async function buildExerciseDetailMap(userId: string): Promise<ExerciseDetailMap> {
  const map: ExerciseDetailMap = new Map();
  try {
    const libraries = await readCoachExerciseLibraries(userId);
    if (!libraries) return map;

    for (const lib of libraries) {
      const videoCol = lib.columns?.find(c => c.role === 'video');
      const descCol  = lib.columns?.find(c => c.role === 'description');

      for (const ex of lib.exercises ?? []) {
        // Primary: top-level fields (set by detail modal)
        let videoUrl    = ex.videoUrl   ?? undefined;
        let description = ex.description ?? undefined;

        // Fallback: inline cell edit stores value in exercise.data[columnId]
        if (!videoUrl && videoCol) {
          const v = ex.data?.[videoCol.id];
          if (typeof v === 'string' && v) videoUrl = v;
        }
        if (!description && descCol) {
          const d = ex.data?.[descCol.id];
          if (typeof d === 'string' && d) description = d;
        }

        if (videoUrl || description) map.set(ex.id, { videoUrl, description });
      }
    }
  } catch {
    // ignore — exercise detail is optional enrichment
  }
  return map;
}

/** CalendarEvent enriched with the parameter unit, resolved at call time. */
export type SyncCalendarEvent = CalendarEvent & { unit?: string; instructions?: string; videoUrl?: string; measure?: TestMeasureSpec };

/** One test / event as the athlete app reads it from an athlete_schedule row */
export interface ScheduleEventEntry {
  id: string;
  type: string;
  title: string;
  notes?: string;
  targetValue?: string;
  unit?: string;
  parameterId?: string;
  instructions?: string;
  videoUrl?: string;
  /** A test of a measure / side: how the app asks the value */
  measure?: TestMeasureSpec;
  /** Multi-day events: first and last day, so the app can show "1–14 Aug" (the entry is on every day) */
  startDate?: string;
  endDate?: string;
}

export function scheduleEntryOf(ev: SyncCalendarEvent): ScheduleEventEntry {
  return {
    id: ev.id,
    type: ev.type,
    title: ev.title,
    // The LSI goal is the coach's (older tests carried it in the note)
    notes: athleteVisibleNotes(ev.notes),
    targetValue: ev.targetValue ?? undefined,
    unit: ev.unit ?? undefined,
    parameterId: ev.parameterId ?? undefined,
    // Test details from the parameter database (athlete app "Test details")
    instructions: ev.instructions ?? undefined,
    videoUrl: ev.videoUrl ?? undefined,
    ...(ev.measure ? { measure: ev.measure } : {}),
    ...(isMultiDayEvent(ev) ? { startDate: ev.date, endDate: eventEndDate(ev) } : {}),
  };
}

/**
 * Puts tests / events into (and takes them out of) the athlete app's schedule rows, day by day —
 * without a full plan sync. `remove`: every day of these events loses the entry (by id); `upsert`:
 * every day of these events gets the entry (replacing one with the same id). Rows are created for
 * days that have none yet; sessions on a row are never touched. `onlyMissing`: an entry already on
 * a day stays as it is (e.g. a test with details from the full plan sync).
 */
export async function patchScheduleEvents(
  connectionId: string,
  changes: { upsert?: SyncCalendarEvent[]; remove?: Array<Pick<CalendarEvent, 'id' | 'date' | 'endDate'>> },
  opts: { onlyMissing?: boolean } = {},
): Promise<void> {
  const byDate = new Map<string, { add: ScheduleEventEntry[]; drop: Set<string> }>();
  const at = (date: string) => {
    let d = byDate.get(date);
    if (!d) { d = { add: [], drop: new Set() }; byDate.set(date, d); }
    return d;
  };
  for (const ev of changes.remove ?? []) for (const date of eventDateList(ev)) at(date).drop.add(ev.id);
  for (const ev of changes.upsert ?? []) {
    if (ev.dismissed) continue;
    const entry = scheduleEntryOf(ev);
    for (const date of eventDateList(ev)) { const d = at(date); if (!opts.onlyMissing) d.drop.add(ev.id); d.add.push(entry); }
  }
  const dates = [...byDate.keys()];
  if (!connectionId || dates.length === 0) return;

  const existing = new Map<string, { id: string; events: ScheduleEventEntry[] }>();
  for (let i = 0; i < dates.length; i += 200) {
    const { data, error } = await supabase
      .from('athlete_schedule')
      .select('id, date, events')
      .eq('athlete_connection_id', connectionId)
      .in('date', dates.slice(i, i + 200));
    if (error) throw error;
    for (const row of data ?? []) existing.set(row.date as string, { id: row.id as string, events: (row.events as ScheduleEventEntry[]) ?? [] });
  }

  const inserts: Array<Record<string, unknown>> = [];
  for (const [date, { add, drop }] of byDate) {
    const row = existing.get(date);
    const before = row?.events ?? [];
    const kept = before.filter(e => !drop.has(e.id));
    const next = [...kept, ...add.filter(a => !kept.some(e => e.id === a.id))];
    if (row) {
      if (JSON.stringify(next) === JSON.stringify(before)) continue;
      const { error } = await supabase.from('athlete_schedule').update({ events: next })
        .eq('id', row.id).eq('athlete_connection_id', connectionId);
      if (error) throw error;
    } else if (next.length > 0) {
      inserts.push({ athlete_connection_id: connectionId, date, sessions: [], events: next });
    }
  }
  if (inserts.length > 0) {
    const { error } = await supabase.from('athlete_schedule').insert(inserts);
    if (error) throw error;
  }
}

/** The athlete an app connection belongs to (athlete_connections.athlete_local_id) — asked once per connection */
const connectionAthleteCache = new Map<string, string | null>();
async function athleteOfConnection(connectionId: string): Promise<string | null> {
  if (connectionAthleteCache.has(connectionId)) return connectionAthleteCache.get(connectionId) ?? null;
  const { data, error } = await supabase
    .from('athlete_connections')
    .select('athlete_local_id')
    .eq('id', connectionId)
    .maybeSingle();
  if (error) throw new Error(`Could not check the athlete app connection: ${error.message}`);
  const athleteId = ((data as { athlete_local_id?: string | null } | null)?.athlete_local_id) ?? null;
  if (data) connectionAthleteCache.set(connectionId, athleteId);
  return athleteId;
}

/**
 * A plan only ever goes to the app of the athlete it is assigned to. Any other case (a calendar still
 * holding the previous athlete's plan, a mix-up anywhere) is refused here — before anything is written.
 */
export async function assertPlanBelongsToConnection(connectionId: string, assignment: Pick<AthleteCalendarAssignment, 'athleteId'>): Promise<void> {
  const athleteId = await athleteOfConnection(connectionId);
  if (athleteId && assignment.athleteId && athleteId !== assignment.athleteId) {
    throw new Error("This plan belongs to another athlete — it was not sent to this athlete's app.");
  }
}

export async function syncAthleteSchedule(
  connectionId: string,
  assignment: AthleteCalendarAssignment,
  trainingDays: TrainingDay[],
  exercisesIn: ExerciseEntryInput[],
  programName: string,
  paramValues?: ParamValues,
  sessionSections?: SessionSectionEntry[],
  toolboxEntries?: ToolboxEntry[],
  supersets?: SupersetMapping,
  sessionIntensities?: Record<string, string>,
  calendarEvents?: SyncCalendarEvent[],
  athleteFormulaData?: AthleteFormulaData,
  /** Sessions moved in the desktop calendar since the last sync — the app copy follows them first */
  appMoves?: SessionMove[],
): Promise<void> {
  if (!connectionId || trainingDays.length === 0) return;
  await assertPlanBelongsToConnection(connectionId, assignment);
  const exercises = exercisesIn as ExerciseEntry[];

  console.log(`[syncAthleteSchedule] ▶ start | connectionId=${connectionId} | trainingDays=${trainingDays.length} | exercises=${exercises.length} | paramKeys=${Object.keys(paramValues ?? {}).length}`);

  // Fetch exercise video/description from the coach's library (coach is the authenticated user here).
  // Wrap in try/catch: Supabase's GoTrue auth layer uses a Navigator Lock internally and can
  // throw a "Lock was released because another request stole it" error during rapid re-mounts
  // (e.g. React Strict Mode) when two auth calls race for the same lock. This is non-fatal —
  // exercise detail enrichment is cosmetic, so we fall back to an empty map instead of
  // aborting the entire sync and showing an error toast to the coach.
  let coachUser: { id: string } | null = null;
  try {
    const { data } = await supabase.auth.getUser();
    coachUser = data.user;
  } catch (authErr) {
    console.warn('[syncAthleteSchedule] auth.getUser() failed (lock contention?), continuing without exercise details:', authErr);
  }
  // Compute preliminary date range so we can prefetch existing athlete_schedule data
  // in parallel with the exercise detail map — saves one sequential Supabase round-trip.
  const prelimDates = [
    ...trainingDays.map(td => td.date),
    ...(calendarEvents ?? []).flatMap(e => [e.date, eventEndDate(e)]),
  ];
  const pMin = prelimDates.length > 0 ? prelimDates.reduce((a, b) => (a < b ? a : b)) : null;
  const pMax = prelimDates.length > 0 ? prelimDates.reduce((a, b) => (a > b ? a : b)) : null;

  let hasPlanIntensityColumn = false;
  const [exerciseDetails, prefetchResult] = await Promise.all([
    coachUser
      // The organization's exercise library for members (lib/dataScope)
      ? resolveDataScope(coachUser.id).then(scope => buildExerciseDetailMap(dataIdFor(scope, 'libraries')))
      : Promise.resolve(new Map<string, { videoUrl?: string; description?: string }>()),
    pMin && pMax
      ? (async () => {
          const q = (columns: string) => supabase
            .from('athlete_schedule')
            .select(columns)
            .eq('athlete_connection_id', connectionId)
            .gte('date', pMin)
            .lte('date', pMax);
          // plan_intensity: the plan's day intensity at the last sync (migration 20261202) — without it
          // when the column hasn't been added yet
          const withMarker = await q('date, intensity, sessions, plan_intensity');
          if (!withMarker.error) { hasPlanIntensityColumn = true; return withMarker; }
          hasPlanIntensityColumn = false;
          return q('date, intensity, sessions');
        })()
      : Promise.resolve(null),
  ]);
  console.log(`[syncAthleteSchedule] exercise detail map: ${exerciseDetails.size} entries`);

  // Calc toolbox entries — used in getPlannedParams to inject formula results per set.
  // e1RM values come from AthleteFormulaData (built by the caller from the athlete profile).
  const calcToolboxEntries = (toolboxEntries ?? []).filter(te => te.isCalculated && !!te.formula);
  const e1RMByExercise: Map<string, number> = athleteFormulaData?.e1RMByExercise ?? new Map();

  // Build a lookup: date → mesocycle/microcycle name + ids
  const mesoByDate = new Map<string, {
    mesoName: string;
    microName: string | null;
    mesocycleId: string;
    microcycleIndex: number;
  }>();
  for (const meso of assignment.assignedMesocycles) {
    // Normalise to yyyy-MM-dd before appending the noon-local suffix.
    // startDate/endDate may arrive as a full ISO timestamp ("2026-05-25T00:00:00.000Z")
    // from the assignment record; appending 'T12:00:00' to a full ISO string produces
    // an invalid date and causes toISOString() to throw "Invalid time value".
    const start = new Date(meso.startDate.slice(0, 10) + 'T12:00:00');
    let microOffset = 0;
    for (let microIdx = 0; microIdx < (meso.microcycles?.length ?? 0); microIdx++) {
      const micro = meso.microcycles[microIdx];
      for (let d = 0; d < micro.duration; d++) {
        const day = new Date(start.getTime() + (microOffset + d) * 86400000);
        const dateStr = day.toISOString().slice(0, 10);
        mesoByDate.set(dateStr, {
          mesoName: meso.name,
          microName: micro.name ?? null,
          mesocycleId: meso.id,
          microcycleIndex: microIdx,
        });
      }
      microOffset += micro.duration;
    }
    // Fallback if no microcycles
    if (!meso.microcycles?.length) {
      const startD = new Date(meso.startDate.slice(0, 10) + 'T12:00:00');
      const endD = new Date(meso.endDate.slice(0, 10) + 'T12:00:00');
      for (let d = new Date(startD); d <= endD; d = new Date(d.getTime() + 86400000)) {
        const dateStr = d.toISOString().slice(0, 10);
        mesoByDate.set(dateStr, {
          mesoName: meso.name,
          microName: null,
          mesocycleId: meso.id,
          microcycleIndex: 0,
        });
      }
    }
  }

  // Fallback for training days outside the assignment's recorded mesocycles (e.g. sessions
  // pasted into or extended past the assignment in the athlete calendar): use the day's own
  // mesocycle/microcycle ids. A mesocycle's microcycles are numbered in calendar order, so the
  // microcycle index matches the periodization values (parameterValues[meso][mcIdx]).
  {
    const microcycleOrder = new Map<string, string[]>();
    [...trainingDays]
      .sort((a, b) => a.date.localeCompare(b.date))
      .forEach(td => {
        if (!td.mesocycleId || !td.microcycleId) return;
        const list = microcycleOrder.get(td.mesocycleId) ?? [];
        if (!list.includes(td.microcycleId)) list.push(td.microcycleId);
        microcycleOrder.set(td.mesocycleId, list);
      });
    for (const td of trainingDays) {
      if (mesoByDate.has(td.date) || !td.mesocycleId || !td.microcycleId) continue;
      const recorded = assignment.assignedMesocycles.find(m => m.id === td.mesocycleId);
      const recordedIdx = recorded?.microcycles?.findIndex(mc => mc.id === td.microcycleId) ?? -1;
      const microcycleIndex = recordedIdx >= 0
        ? recordedIdx
        : Math.max(0, (microcycleOrder.get(td.mesocycleId) ?? []).indexOf(td.microcycleId));
      const mesoNumber = td.mesocycleId.match(/(\d+)$/)?.[1];
      mesoByDate.set(td.date, {
        mesoName: recorded?.name ?? (mesoNumber ? `Mesocycle ${mesoNumber}` : td.mesocycleId),
        microName: recorded?.microcycles?.[microcycleIndex]?.name ?? null,
        mesocycleId: td.mesocycleId,
        microcycleIndex,
      });
    }
  }

  // Build section lookup: "dayDate-sessionIndex-sectionId" → { name, order, notes }
  // order = the section's position in its session (0, 1, 2 …) as the desktop shows it — sorted by
  // order, equal orders in list order. The raw values could repeat (e.g. two sections "3"), and the
  // app then broke the tie differently: sections in another order than on the desktop.
  const sectionLookup = new Map<string, { name: string; order: number; notes?: string }>();
  if (sessionSections) {
    const bySession = new Map<string, SessionSectionEntry[]>();
    for (const sec of sessionSections) {
      const k = `${sec.dayDate}-${sec.sessionIndex}`;
      if (!bySession.has(k)) bySession.set(k, []);
      bySession.get(k)!.push(sec);
    }
    for (const secs of bySession.values()) {
      secs
        .map((sec, idx) => ({ sec, idx }))
        .sort((a, b) => (a.sec.order - b.sec.order) || (a.idx - b.idx))
        .forEach(({ sec }, rank) => {
          const key = `${sec.dayDate}-${sec.sessionIndex}-${sec.id}`;
          sectionLookup.set(key, { name: sec.name, order: rank, notes: (sec as any).comments ?? undefined });
        });
    }
  }

  // Build superset lookup: exerciseId → supersetGroupId
  // SupersetMapping shape: { dayDate: { sessionIndex: { sectionId: { supersetId: exerciseId[] } } } }
  const supersetLookup = new Map<string, string>();
  if (supersets) {
    for (const [dayDate, bySession] of Object.entries(supersets)) {
      for (const [sessionIdxStr, bySection] of Object.entries(bySession)) {
        for (const [_sectionId, groups] of Object.entries(bySection)) {
          for (const [supersetId, exerciseIds] of Object.entries(groups)) {
            for (const exId of exerciseIds) {
              // Key: "dayDate-sessionIndex-exerciseId" to avoid collisions across days/sessions
              supersetLookup.set(`${dayDate}-${sessionIdxStr}-${exId}`, supersetId);
            }
          }
        }
      }
    }
  }

  // Build toolbox visible-params lookup: "category - subCategory" → string[]
  // Also build rest-param lookup: "category - subCategory" → restParamName
  const toolboxVisibleMap = new Map<string, string[]>();
  const toolboxRestMap = new Map<string, string>();
  // Set-count parameter per method (toolbox isSetParameter, not a rest parameter) — for methods
  // whose set count isn't literally called "Sets"
  const toolboxSetParamMap = new Map<string, string>();
  // Methods with a parameter flagged "rest" in the Training Toolbox — only those count then (the
  // name is no evidence: "Inter-Rep Rest Intensity" is not the rest between sets)
  const methodsWithRestFlag = new Set(
    (toolboxEntries ?? []).filter(e => e.isRestParameter).map(e => (e.subCategory ? `${e.category} - ${e.subCategory}` : e.category)),
  );
  if (toolboxEntries) {
    const grouped = new Map<string, string[]>();
    for (const entry of toolboxEntries) {
      const key = entry.subCategory
        ? `${entry.category} - ${entry.subCategory}`
        : entry.category;
      // Rest parameter (drives the rest timer between sets) = the toolbox flag. Only for legacy
      // methods without any flagged parameter: a set parameter named like rest (tagged only as
      // isSetParameter before the flag existed). Before, every "…Rest…" name counted and the last
      // one won — e.g. "Inter-Set Rest Intensity" instead of "Inter-Set Rest Duration".
      const REST_NAME = /rest|pause|recovery/i;
      const isRest = entry.isRestParameter
        || (!methodsWithRestFlag.has(key) && !!entry.isSetParameter && REST_NAME.test(entry.parameterName));
      if (isRest) {
        if (!toolboxRestMap.has(key)) toolboxRestMap.set(key, entry.parameterName);
      } else if (entry.isSetParameter && !toolboxSetParamMap.has(key)) {
        toolboxSetParamMap.set(key, entry.parameterName);
      }
      // Include all params that are shown in the grid by default (per toolbox config).
      // Qualitative params and rest params are intentionally kept here — the coach app
      // shows them in the session grid and the athlete app should match.
      // Frequency and true set-count params are structural so always excluded.
      // Rest params are excluded from athlete column display inside getParamColumns instead.
      if (!entry.showInGridByDefault || entry.isFrequencyParameter) continue;
      if (entry.isSetParameter && !isRest) continue;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push(entry.parameterName);
    }
    for (const [k, v] of grouped) toolboxVisibleMap.set(k, v);
  }

  /** Strip the ::ExerciseCategory split suffix from a method key, e.g.
   *  "Lower Body Strength - Power::Squat" → "Lower Body Strength - Power" */
  function stripSplitSuffix(methodKey: string): string {
    const idx = methodKey.indexOf('::');
    return idx !== -1 ? methodKey.slice(0, idx) : methodKey;
  }

  // Method session slots per microcycle: "mesoId|mcIdx|method|category" → chronological
  // "date#sessionIndex" list. The method's Nth session of the week (Periodization Table session N)
  // is the Nth distinct training session containing it — same rule as the session sheet and the
  // Master Planner (getMethodSessionIndex).
  const methodSlotKey = (ex: ExerciseEntry) => {
    const m = mesoByDate.get(ex.dayDate);
    return m ? `${m.mesocycleId}|${m.microcycleIndex}|${ex.methodId ?? ''}|${ex.categoryName ?? ''}` : '';
  };
  const methodSlots = new Map<string, string[]>();
  for (const e of exercises) {
    const key = methodSlotKey(e);
    if (!key) continue;
    // An exercise with a chosen session ("Values from") doesn't count for the automatic order
    if (pinnedSessionSlot(e) !== undefined) continue;
    const slot = `${e.dayDate}#${e.sessionIndex ?? 0}`;
    const list = methodSlots.get(key) ?? [];
    if (!list.includes(slot)) list.push(slot);
    methodSlots.set(key, list);
  }
  methodSlots.forEach(list => list.sort());
  const methodSessionIndexOf = (ex: ExerciseEntry): number => {
    const pinned = pinnedSessionSlot(ex);
    if (pinned !== undefined) return pinned;
    const list = methodSlots.get(methodSlotKey(ex)) ?? [];
    return Math.max(0, list.indexOf(`${ex.dayDate}#${ex.sessionIndex ?? 0}`));
  };

  /** Planned set count: a "Sets" parameter, else the method's toolbox set-count parameter */
  function plannedSetCount(params: Record<string, string | number>, methodKey: string): number | undefined {
    const key = Object.keys(params).find(k => /^sets?$/i.test(k))
      ?? (toolboxSetParamMap.has(methodKey) && params[toolboxSetParamMap.get(methodKey)!] !== undefined
        ? toolboxSetParamMap.get(methodKey)
        : undefined);
    const n = key !== undefined && params[key] !== '' ? Number(params[key]) : NaN;
    return !isNaN(n) && n > 0 ? n : undefined;
  }

  /** The method's interval timer (parameters with an interval role in the Training Toolbox) */
  function intervalForMethod(methodId: string | undefined): IntervalSpec | undefined {
    const base = stripSplitSuffix(methodId ?? '');
    if (!base) return undefined;
    return intervalSpecFor((toolboxEntries ?? []).filter(te =>
      (te.subCategory ? `${te.category} - ${te.subCategory}` : te.category) === base));
  }

  /**
   * "{name}_unit" for every quantitative parameter of the exercise's method that has none stored.
   * The session sheet shows the method's first unit option in the header without storing it
   * (e.g. "Work Duration [s]" — only one unit, so nothing to pick); without this the athlete app
   * and coach mobile showed no unit for such columns.
   */
  function withDefaultUnits(
    params: Record<string, string | number> | undefined,
    methodId: string | undefined,
  ): Record<string, string | number> | undefined {
    if (!params) return params;
    const base = stripSplitSuffix(methodId ?? '');
    let out = params;
    for (const te of toolboxEntries ?? []) {
      if ((te.subCategory ? `${te.category} - ${te.subCategory}` : te.category) !== base) continue;
      if (te.parameterType !== 'quantitative' || !(te.options?.length > 0)) continue;
      const key = `${te.parameterName}_unit`;
      if (out[key] !== undefined && out[key] !== '') continue;
      if (out === params) out = { ...params };
      out[key] = te.options[0];
    }
    return out;
  }

  // A short fingerprint of the desktop's own values for an exercise (key order doesn't matter)
  const fingerprint = (value: Record<string, unknown> | undefined, extra = ''): string => {
    const text = JSON.stringify(Object.entries(value ?? {}).sort(([a], [b]) => a.localeCompare(b))) + '|' + extra;
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  };

  // Helper: get planned params for an exercise
  function getPlannedParams(ex: ExerciseEntry): {
    plannedSets: number | undefined;
    plannedParams: Record<string, string | number> | undefined;
    formulaComputedParams: Record<string, string | number> | undefined;
    visibleParams: string[] | undefined;
    restParamName: string | undefined;
    /** The desktop's own values (before calculated ones) — see ExerciseSummary.planSignature */
    planSource?: Record<string, unknown>;
  } {
    // Base method key without any ::ExerciseCategory split suffix
    const baseMethodKey = stripSplitSuffix(ex.methodId ?? '');

    // Ad-hoc (toolbox-sourced) exercises carry their own params — no periodization lookup needed.
    if (ex.parameterSource === 'toolbox') {
      if (ex.adhocPlannedParams) {
        const adhocParams = ex.adhocPlannedParams as Record<string, string | number>;
        const plannedSets = plannedSetCount(adhocParams, baseMethodKey);
        const visibleParams = Array.isArray(ex.adhocVisibleParams)
          ? (ex.adhocVisibleParams as string[])
          : undefined;
        const restParamName = toolboxRestMap.get(baseMethodKey);
        return {
          plannedSets: plannedSets && !isNaN(plannedSets) ? plannedSets : undefined,
          plannedParams: adhocParams,
          formulaComputedParams: undefined,
          visibleParams: visibleParams && visibleParams.length > 0 ? visibleParams : undefined,
          restParamName,
          planSource: adhocParams,
        };
      }

      // Legacy ad-hoc exercise (added before adhocPlannedParams was introduced):
      // derive visibility from toolbox, no planned values available.
      const vp = toolboxVisibleMap.get(baseMethodKey);
      const restParamName = toolboxRestMap.get(baseMethodKey);
      return {
        plannedSets: undefined,
        plannedParams: undefined,
        formulaComputedParams: undefined,
        visibleParams: vp && vp.length > 0 ? vp : undefined,
        restParamName,
      };
    }

    if (!paramValues) return { plannedSets: undefined, plannedParams: undefined, formulaComputedParams: undefined, visibleParams: undefined, restParamName: undefined };

    const meta = mesoByDate.get(ex.dayDate);
    if (!meta) return { plannedSets: undefined, plannedParams: undefined, formulaComputedParams: undefined, visibleParams: undefined, restParamName: undefined };

    const { mesocycleId, microcycleIndex } = meta;
    const methodKeyBase = ex.methodId ?? '';

    // Mirror WorkoutSessionSheet's fallback chain:
    // 1. Try category-qualified key (for split methods stored as "Method::Category")
    // 2. Fall back to base method key (for unsplit methods)
    // Priority: session-specific index first (training-calendar overrides written by
    // handleSaveParameters), then session 0 (periodization-table baseline shared across sessions).
    const methodKeyFull = (ex.categoryName && ex.categoryName !== 'Uncategorized' && ex.categoryName !== '')
      ? `${methodKeyBase}::${ex.categoryName}`
      : methodKeyBase;

    // The method's session of the week this exercise sits in (modulo the sessions defined)
    const mcParams = paramValues?.[mesocycleId]?.[microcycleIndex];
    const methodEntry = mcParams?.[methodKeyFull] ?? mcParams?.[methodKeyBase] ?? {};
    const definedSessions = Object.keys(methodEntry).filter(k => !isNaN(Number(k))).length;
    const rawSessionIdx = methodSessionIndexOf(ex);
    const sessionIdx = definedSessions > 0 ? rawSessionIdx % definedSessions : rawSessionIdx;

    // Same merge as the session sheet / Master Planner: session-0 baseline, then this session,
    // then the exercise's own edits (parameterOverrides)
    const overrides = (ex.parameterOverrides && typeof ex.parameterOverrides === 'object')
      ? ex.parameterOverrides as Record<string, string | number>
      : {};
    const storedParams: Record<string, string | number> = {
      ...((mcParams?.[methodKeyBase]?.[0] as Record<string, string | number>) || {}),
      ...((mcParams?.[methodKeyFull]?.[0] as Record<string, string | number>) || {}),
      ...((mcParams?.[methodKeyBase]?.[sessionIdx] as Record<string, string | number>) || {}),
      ...((mcParams?.[methodKeyFull]?.[sessionIdx] as Record<string, string | number>) || {}),
      ...overrides,
    };
    const planSource: Record<string, unknown> = { ...storedParams };

    if (Object.keys(storedParams).length === 0) {
      return { plannedSets: undefined, plannedParams: undefined, formulaComputedParams: undefined, visibleParams: undefined, restParamName: undefined };
    }

    // Extract set count
    const plannedSets = plannedSetCount(storedParams, baseMethodKey);

    // Visible parameter columns — same rule as the Workout Session Sheet: every parameter this
    // exercise actually has (Periodization Table / own values + the method's calculated ones),
    // minus set-count / frequency / rest parameters, each shown per the coach's choice for this
    // exercise, else its toolbox "show in grid" default; in Training Toolbox order.
    // (Before, the coach's choices were patched onto the toolbox default list; with that list
    // unavailable only the parameters switched ON survived — e.g. just "RiR", even for methods
    // that don't have it.)
    let visibleParams: string[] | undefined;
    try {
      const methodEntries = (toolboxEntries ?? []).filter(te =>
        (te.subCategory ? `${te.category} - ${te.subCategory}` : te.category) === baseMethodKey);
      const entryFor = (name: string) => methodEntries.find(te => te.parameterName === name);
      const restName = toolboxRestMap.get(baseMethodKey);
      const isStructural = (name: string) => {
        const te = entryFor(name);
        if (te?.isFrequencyParameter || /^frequency/i.test(name)) return true;
        if (/^sets?$/i.test(name)) return true;
        if (te?.isSetParameter && name !== restName) return true;
        return false;
      };
      // Also parameters without a planned value (e.g. Weight when the intensity is prescribed via
      // RiR) — the session sheet shows them as columns, and the athlete fills them in
      const ownNames = Object.keys(storedParams)
        .filter(k => !k.endsWith('_unit') && !/_set\d+$/i.test(k));
      const calcNames = methodEntries.filter(te => te.isCalculated && te.formula).map(te => te.parameterName);
      const candidates = [...new Set([...ownNames, ...calcNames])].filter(n => !isStructural(n));

      // The coach's choices: this calendar's setting for the exercise (assignment-scoped key,
      // then the unscoped one from before scoping), else the choices copied from the program
      const storedVis = localStorage.getItem(sessionMetaKey(mesocycleId, ex.dayDate, ex.sessionIndex, assignment.id))
        ?? localStorage.getItem(sessionMetaKey(mesocycleId, ex.dayDate, ex.sessionIndex));
      const parsed = (storedVis ? JSON.parse(storedVis) : {}) as SessionVisibilityData;
      const exKey = ex.id || ex.exerciseId;
      const ownVisibility = (ex.parameterVisibility && typeof ex.parameterVisibility === 'object')
        ? ex.parameterVisibility as Record<string, boolean>
        : null;
      // The plan's setting first (saved with the plan, the same for every coach) — this browser's
      // copy can be an older choice and would otherwise put it back over another coach's change
      const overrides: Record<string, boolean> = ownVisibility
        ?? parsed.parameterVisibilityByExercise?.[exKey]
        ?? parsed.parameterVisibility
        ?? {};
      // A method parameter the coach switched on is shown even when this exercise has no entry for it
      for (const [name, on] of Object.entries(overrides)) {
        if (on && entryFor(name) && !candidates.includes(name) && !isStructural(name)) candidates.push(name);
      }

      const order = (name: string) => {
        const i = methodEntries.findIndex(te => te.parameterName === name);
        return i === -1 ? Number.MAX_SAFE_INTEGER : i;
      };
      const visible = candidates
        .filter(name => overrides[name] ?? (entryFor(name)?.showInGridByDefault ?? true))
        .map((name, i) => ({ name, i }))
        .sort((a, b) => (order(a.name) - order(b.name)) || (a.i - b.i))
        .map(({ name }) => name);
      if (visible.length > 0) visibleParams = visible;
    } catch {
      // ignore — the app then shows every parameter that has a planned value
    }

    // Get rest param name from toolbox
    const restParamName = toolboxRestMap.get(baseMethodKey);

    // ── Formula pre-computation ───────────────────────────────────────────────
    // For any isCalculated toolbox params belonging to this method, evaluate the
    // formula per set and inject the result — unless the coach manually overrode
    // the value (non-empty stored entry). This mirrors WorkoutExerciseCard.tsx.
    if (calcToolboxEntries.length > 0 && plannedSets) {
      // Match calc entries to this method using the same composite-string comparison
      // as WorkoutSectionCard.getToolboxParamsForExercise:
      //   toolboxMethodId = subCategory ? `${category} - ${subCategory}` : category
      //   match when toolboxMethodId === exercise.methodId (baseMethodKey)
      // This avoids the fragile split-on-' - ' approach that breaks when category or
      // subCategory names themselves contain ' - '.
      const methodCalcEntries = calcToolboxEntries.filter(te => {
        const toolboxMethodId = te.subCategory
          ? `${te.category} - ${te.subCategory}`
          : te.category;
        return toolboxMethodId === baseMethodKey;
      });

      if (methodCalcEntries.length > 0) {
        // Work on a mutable copy to avoid mutating the original paramValues object
        const params: Record<string, string | number> = { ...storedParams };
        const formulaComputedParams: Record<string, string | number> = {};

        for (let setIdx = 0; setIdx < plannedSets; setIdx++) {
          for (const entry of methodCalcEntries) {
            if (!entry.formula) continue;
            const paramKey = `${entry.parameterName}_set${setIdx + 1}`;
            // Skip if the coach has manually entered a value for this set
            if (params[paramKey] !== undefined && params[paramKey] !== '') continue;

            // Build formula evaluation context
            const ctx: Record<string, number> = {};

            // Source params — look up per-set value from the same params copy.
            // Primary: resolve via stored ID (exact match).
            for (const srcId of entry.sourceParameterIds ?? []) {
              const srcEntry = toolboxEntries?.find(te => te.id === srcId);
              if (!srcEntry) continue;
              const raw = params[`${srcEntry.parameterName}_set${setIdx + 1}`] ?? params[srcEntry.parameterName];
              if (raw === undefined || raw === '') continue;
              // Unit stored as `{paramName}_unit` in the params map; fallback to first toolbox option
              const unit = (params[`${srcEntry.parameterName}_unit`] as string | undefined)
                ?? (srcEntry.parameterType === 'quantitative' && srcEntry.options.length > 0 ? srcEntry.options[0] : undefined);
              let n = parseNumeric(raw);
              if (!isNaN(n)) {
                if (unit && PCT_UNITS.has(unit)) n = n / 100;
                ctx[srcEntry.parameterName] = n;
              }
            }
            // Fallback: resolve by parameter name for any variables still missing from ctx.
            // This handles stale sourceParameterIds (e.g. after toolbox migration to Supabase).
            // All toolbox entries for this method are candidates; we look each one up in params.
            const methodSiblingEntries = (toolboxEntries ?? []).filter(te => {
              const mid = te.subCategory ? `${te.category} - ${te.subCategory}` : te.category;
              return mid === baseMethodKey && !te.isCalculated;
            });
            for (const sibling of methodSiblingEntries) {
              if (ctx[sibling.parameterName] !== undefined) continue; // already resolved via ID
              const raw = params[`${sibling.parameterName}_set${setIdx + 1}`] ?? params[sibling.parameterName];
              if (raw === undefined || raw === '') continue;
              const unit = (params[`${sibling.parameterName}_unit`] as string | undefined)
                ?? (sibling.parameterType === 'quantitative' && sibling.options.length > 0 ? sibling.options[0] : undefined);
              let n = parseNumeric(raw);
              if (!isNaN(n)) {
                if (unit && PCT_UNITS.has(unit)) n = n / 100;
                ctx[sibling.parameterName] = n;
              }
            }

            // Athlete data refs (e1RM, biometrics, performance params)
            for (const ref of entry.athleteDataRefs ?? []) {
              if (ref === 'e1RM') {
                const exNameLower = (ex.exerciseName ?? '').toLowerCase();
                const e1rm = e1RMByExercise.get(exNameLower);
                if (e1rm !== undefined) ctx['e1RM'] = e1rm;
              } else if (athleteFormulaData) {
                const bio = athleteFormulaData.biometricsById.get(ref);
                if (bio) { ctx[bio.name] = bio.value; continue; }
                const perf = athleteFormulaData.perfParamsById.get(ref);
                if (perf) ctx[perf.name] = perf.value;
              }
            }

            const result = evaluateFormula(entry.formula, ctx);
            if (result !== null) {
              // Round to nearest 0.5 to match WorkoutExerciseCard display
              const rounded = Math.round(result * 2) / 2;
              params[paramKey] = rounded;
              formulaComputedParams[paramKey] = rounded;
            }
          }
        }

        return {
          plannedSets,
          plannedParams: params,
          formulaComputedParams: Object.keys(formulaComputedParams).length > 0 ? formulaComputedParams : undefined,
          visibleParams,
          restParamName,
          planSource,
        };
      }
    }

    return {
      plannedSets,
      plannedParams: storedParams,
      formulaComputedParams: undefined,
      visibleParams,
      restParamName,
      planSource,
    };
  }

  // Build events-by-date lookup
  // (an event over several days is on every one of its days)
  const eventsByDate = new Map<string, ScheduleEventEntry[]>();
  for (const ev of calendarEvents ?? []) {
    if (ev.dismissed) continue;
    const entry = scheduleEntryOf(ev);
    for (const date of eventDateList(ev)) {
      if (!eventsByDate.has(date)) eventsByDate.set(date, []);
      eventsByDate.get(date)!.push(entry);
    }
  }

  // Build rows — one per training day that has sessions
  const trainingDayDates = new Set(trainingDays.map(td => td.date));
  // A rest day (Borg "0" / old "off") without exercises gets no row: its default "Session 1"
  // reached the athlete app as an empty session on every rest day
  const daysWithExercises = new Set(exercises.map(ex => ex.dayDate));
  const rows = trainingDays
    .filter(td => td.isTrainingDay && (td.sessions ?? 0) > 0)
    .filter(td => !(isRestIntensity(td.intensity) && !daysWithExercises.has(td.date)))
    .map(td => {
      const sessionCount = td.sessions ?? 0;
      const sessions: SessionSummary[] = Array.from({ length: sessionCount }, (_, i) => {
        const exercisesForSession: ExerciseSummary[] = exercises
          .filter(ex => ex.dayDate === td.date && ex.sessionIndex === i)
          .sort((a, b) => a.order - b.order)
          .map(ex => {
            const planned = getPlannedParams(ex);
            const { plannedSets, formulaComputedParams, visibleParams, restParamName } = planned;
            const plannedParams = withDefaultUnits(planned.plannedParams, ex.methodId);

            // Section info
            let sectionName: string | undefined;
            let sectionOrder: number | undefined;
            let sectionNotes: string | undefined;
            if (ex.sectionId) {
              const secKey = `${ex.dayDate}-${i}-${ex.sectionId}`;
              const secInfo = sectionLookup.get(secKey);
              sectionName = secInfo?.name;
              sectionOrder = secInfo?.order;
              sectionNotes = secInfo?.notes;
            }

            // Use the same ID logic as buildSectionsFromExercises so IDs match
            // when the desktop applies mobile coach param overrides.
            const exerciseId = ex.id || ex.exerciseId;

            // Look up superset group for this exercise
            const supersetId = supersetLookup.get(`${ex.dayDate}-${i}-${exerciseId}`);

            return {
              id: exerciseId,
              name: ex.exerciseName ?? ex.exerciseId,
              order: ex.order,
              sectionId: ex.sectionId,
              sectionName,
              sectionOrder,
              sectionNotes,
              notes: ex.notes,
              isCircuit: ex.isCircuit,
              supersetId,
              // The superset's own rest (wizard) — only while the exercise is in a superset
              ...(supersetId && Number(ex.supersetRestAfter) > 0 ? { supersetRestAfter: Number(ex.supersetRestAfter) } : {}),
              ...(supersetId && Number(ex.supersetRestBetween) > 0 ? { supersetRestBetween: Number(ex.supersetRestBetween) } : {}),
              // Library ID + snapshotted detail (undefined for circuits)
              exerciseLibraryId: ex.isCircuit ? undefined : ex.exerciseId,
              exerciseVideoUrl: ex.isCircuit ? undefined : exerciseDetails.get(ex.exerciseId)?.videoUrl,
              exerciseDescription: ex.isCircuit ? undefined : exerciseDetails.get(ex.exerciseId)?.description,
              // Circuit-specific fields
              circuitRounds: ex.isCircuit ? (ex.circuitRounds as string | undefined) : undefined,
              circuitRestBetweenRounds: ex.isCircuit ? (ex.circuitRestBetweenRounds as string | undefined) : undefined,
              circuitRestBetweenExercises: ex.isCircuit ? (ex.circuitRestBetweenExercises as string | undefined) : undefined,
              circuitComments: ex.isCircuit ? (ex.circuitComments as string | undefined) : undefined,
              circuitExercises: ex.isCircuit
                ? ((ex.circuitExercises as (CircuitExerciseSummary & { exerciseId?: string })[] | undefined)
                    ?.map(cex => ({
                      ...cex,
                      exerciseVideoUrl: cex.exerciseId ? exerciseDetails.get(cex.exerciseId)?.videoUrl : undefined,
                      exerciseDescription: cex.exerciseId ? exerciseDetails.get(cex.exerciseId)?.description : undefined,
                    })))
                : undefined,
              methodKey: ex.methodId,
              plannedSets,
              plannedParams,
              formulaComputedParams,
              visibleParams,
              restParamName,
              // Interval timer in the athlete app (e.g. HIIT) — undefined for other methods / circuits
              interval: ex.isCircuit ? undefined : intervalForMethod(ex.methodId),
              eachSide: (ex.eachSide as boolean | undefined) ?? false,
              planSignature: fingerprint(planned.planSource, String(ex.notes ?? '')),
            };
          });

        // Session notes (comments) from localStorage — the key the session window saves to: in the
        // athlete calendar it carries the plan's id (before, only the key without it was read, so
        // notes saved in the calendar never reached the app); older notes without it as fallback
        // The plan's notes when it has them for the day (saved there since 2026-11-23, also cleared
        // ones), else this browser's from before
        let sessionNotes: string | undefined = td.sessionNotes ? (td.sessionNotes[i]?.trim() || undefined) : undefined;
        if (!td.sessionNotes) try {
          const mesoId = mesoByDate.get(td.date)?.mesocycleId;
          if (mesoId) {
            const stored = localStorage.getItem(sessionMetaKey(mesoId, td.date, i, assignment.id))
              ?? localStorage.getItem(sessionMetaKey(mesoId, td.date, i));
            if (stored) {
              const parsed = JSON.parse(stored) as { comments?: string };
              if (parsed.comments && parsed.comments.trim()) {
                sessionNotes = parsed.comments.trim();
              }
            }
          }
        } catch { /* ignore */ }

        // Use full assignment ID so sessions from different plan assignments never
        // share the same ID, AND so the ID matches what the coach calendar builds
        // (${assignment.id}-${date}-${sessionIdx}) for session-log lookups.
        return {
          id: `${assignment.id}-${td.date}-${i}`,
          name: td.sessionNames?.[i] ?? `Session ${i + 1}`,
          order: i,
          exerciseCount: exercisesForSession.length,
          methodCount: 0,
          notes: sessionNotes,
          intensity: sessionIntensities?.[`${td.date}-${i}`] ?? (td.intensity || undefined),
          exercises: exercisesForSession,
        };
      });

      const meta = mesoByDate.get(td.date);
      return {
        athlete_connection_id: connectionId,
        date: td.date,
        intensity: td.intensity ?? null,
        sessions,
        events: eventsByDate.get(td.date) ?? [],
        program_name: programName,
        mesocycle_name: meta?.mesoName ?? null,
        microcycle_name: meta?.microName ?? null,
      };
    });

  const sessionRowDates = new Set(rows.map(r => r.date));
  // Append event-only rows for dates that have events but no training session row.
  // This ensures tests/events on rest days are visible in the athlete app.
  for (const [evDate, evList] of eventsByDate) {
    // Skip only dates that already got a session row above — a plan day WITHOUT sessions (rest
    // day) with a test on it still needs its row, or the test never reaches the app
    if (sessionRowDates.has(evDate)) continue;
    const meta = mesoByDate.get(evDate);
    rows.push({
      athlete_connection_id: connectionId,
      date: evDate,
      intensity: null,
      sessions: [],
      events: evList,
      program_name: programName,
      mesocycle_name: meta?.mesoName ?? null,
      microcycle_name: meta?.microName ?? null,
    });
  }

  // Delete all dates covered by trainingDays OR calendarEvents first so cleared days are removed.
  // This must happen even when rows is empty (full calendar clear case).
  const allDates = [
    ...trainingDays.map(td => td.date),
    ...[...eventsByDate.keys()].filter(d => !trainingDayDates.has(d)),
  ];

  // ── Preserve mobile-edited content AND mobile-added exercises ───────────────
  // Before deleting rows, read existing athlete_schedule data and collect:
  //   1. exercises flagged mobileEdited: true  → preserve their full content
  //      (plannedParams, notes, sectionNotes, visibleParams, etc.)
  //   2. exercises flagged mobileAdded: true   → re-append after sync (not in plan)
  //   3. day-level intensity                   → preserved per date
  //   4. session-level intensity               → preserved per date+sessionIdx
  //   5. session-level notes                   → preserved per date+sessionIdx
  //   6. formula-computed plannedParams        → preserved when re-sync can't recompute
  //      (athleteFormulaData absent = auto/load-sync; existing formula values survive)
  const mobileParamsMap = new Map<string, Map<string, ExerciseSummary>>();
  // mobileAddedMap: date → sessionOrder → exercises[]
  const mobileAddedMap = new Map<string, Map<number, ExerciseSummary[]>>();
  // Day-level intensity: date → intensity string
  const mobileDayIntensityMap = new Map<string, string>();
  // Session-level intensity + notes: `${date}-${sIdx}` → { intensity?, notes? }
  const mobileSessionMetaMap = new Map<string, { intensity?: string; notes?: string; planIntensity?: string | null }>();
  // The plan's day intensity at the last sync (plan_intensity column): date → value
  const dayPlanMarkerMap = new Map<string, string>();
  // The plan's day intensity of this sync — stored with the rows (plan_intensity) when the column exists
  const dayPlanIntensity = new Map<string, string | null>();
  // Section order changed in the mobile coach app: `${date}-${sIdx}` → sectionId → position
  const appSectionOrderMap = new Map<string, Map<string, number>>();
  // Sessions repositioned by the mobile coach app: { targetDate, session }
  const rearrangedSessions: Array<{ targetDate: string; session: SessionSummary }> = [];
  // Full existing sessions per date — ground truth for rearranged dates
  const existingSessionsMap = new Map<string, SessionSummary[]>();
  // Formula-computed planned params from the previous sync (preserve when re-sync can't recompute).
  // Key: "date-sessionIdx-exerciseId" (both stored id and library id), value: plannedParams object.
  // Only populated when athleteFormulaData is absent (auto/load-sync); assign-sync always recomputes.
  const existingFormulaParamsMap = new Map<string, Record<string, string | number>>();
  try {
    if (allDates.length > 0) {
      // Fetch ALL rows within the plan's date range — not just plan dates.
      // This is critical for detecting mobileRearranged sessions on rest days:
      // those dates are not in allDates (no plan sessions or events), so an
      // allDates-scoped .in() query would miss them, leaving rearrangedSessions
      // empty and causing the locked-dates logic to skip the rearrangement.
      // Reuse the prefetched result that ran in parallel with buildExerciseDetailMap above.
      const { data: existingRows } = prefetchResult && typeof prefetchResult === 'object' && 'data' in prefetchResult
        ? (prefetchResult as { data: Array<{ date: string; intensity?: string | null; sessions: SessionSummary[] }> | null })
        : { data: null };
      // What the app keeps of a session (kept by date and place below) follows sessions moved on the desktop
      const existingData = existingRows && appMoves && appMoves.length > 0
        ? appCopyAfterMoves(existingRows, appMoves)
        : existingRows;
      if (existingData) {
        for (const row of existingData as Array<{ date: string; intensity?: string | null; plan_intensity?: string | null; sessions: SessionSummary[] }>) {
          // Preserve day-level intensity if set
          if (row.intensity) mobileDayIntensityMap.set(row.date, row.intensity);
          if (row.plan_intensity) dayPlanMarkerMap.set(row.date, row.plan_intensity);

          const exMap = new Map<string, ExerciseSummary>();
          for (let sIdx = 0; sIdx < (row.sessions ?? []).length; sIdx++) {
            const session = row.sessions[sIdx];

            // Preserve session-level intensity and notes
            const sessionMeta: { intensity?: string; notes?: string; planIntensity?: string | null } = {};
            if (session.intensity) sessionMeta.intensity = session.intensity;
            if (session.planIntensity !== undefined) sessionMeta.planIntensity = session.planIntensity;
            if (session.notes) sessionMeta.notes = session.notes;
            if (sessionMeta.intensity || sessionMeta.notes) {
              mobileSessionMetaMap.set(`${row.date}-${sIdx}`, sessionMeta);
            }

            // Collect sessions repositioned on the mobile coach app
            if ((session as SessionSummary).mobileRearranged) {
              rearrangedSessions.push({ targetDate: row.date, session: session as SessionSummary });
            }

            if ((session.exercises ?? []).some(ex => (ex as ExerciseSummary).sectionOrderFromApp)) {
              const ranks = new Map<string, number>();
              for (const ex of (session.exercises ?? []) as ExerciseSummary[]) {
                if (ex.sectionId && ex.sectionOrder !== undefined && !ranks.has(ex.sectionId)) ranks.set(ex.sectionId, ex.sectionOrder);
              }
              if (ranks.size > 1) appSectionOrderMap.set(`${row.date}-${sIdx}`, ranks);
            }

            const addedExs: ExerciseSummary[] = [];
            for (const ex of (session.exercises ?? [])) {
              const exTyped = ex as ExerciseSummary;
              // Collect mobileEdited exercises for preservation (full object, not just params).
              // This preserves plannedParams, notes, sectionNotes, visibleParams, etc.
              if (exTyped.mobileEdited) {
                // Key by both the stored exercise id AND the stable library id so that
                // the lookup succeeds even when ExerciseDistribution.id has changed
                // (e.g. after the AI re-adds exercises with a new dist-ai-… id).
                exMap.set(exTyped.id, exTyped);
                const libId = exTyped.exerciseLibraryId;
                if (libId) exMap.set(libId, exTyped);
              }
              // Collect mobileAdded exercises for re-appending
              if (exTyped.mobileAdded) {
                addedExs.push(exTyped);
              }
              // When this sync doesn't have athleteFormulaData (auto-sync / load-sync),
              // capture any existing plannedParams so formula-computed values are not lost.
              // Assign-syncs always pass athleteFormulaData and recompute from scratch,
              // so we skip this collection when athleteFormulaData is present.
              if (!athleteFormulaData && exTyped.plannedParams && Object.keys(exTyped.plannedParams).length > 0) {
                const fpKey1 = `${row.date}-${sIdx}-${exTyped.id}`;
                existingFormulaParamsMap.set(fpKey1, exTyped.plannedParams);
                const libId = exTyped.exerciseLibraryId;
                if (libId) {
                  const fpKey2 = `${row.date}-${sIdx}-${libId}`;
                  existingFormulaParamsMap.set(fpKey2, exTyped.plannedParams);
                }
              }
            }
            if (addedExs.length > 0) {
              if (!mobileAddedMap.has(row.date)) mobileAddedMap.set(row.date, new Map());
              mobileAddedMap.get(row.date)!.set(sIdx, addedExs);
            }
          }
          if (exMap.size > 0) mobileParamsMap.set(row.date, exMap);
          // Store full session array so the rearrangement logic can restore it
          existingSessionsMap.set(row.date, (row.sessions ?? []) as SessionSummary[]);
        }
      }
    }
  } catch {
    // Non-fatal — if we can't read existing data, proceed without preserving.
  }

  // ── Restore existing exercises when none were distributed ────────────────────
  // When exerciseDistribution is empty (e.g. initializeFromAssignment was used because
  // no desktop localStorage snapshot exists — typical for freshly-assigned plans that
  // have not yet been edited in the athlete calendar), fall back to the full exercise
  // content from the prefetched athlete_schedule rows.  This prevents the auto-sync
  // from clearing plan exercises that the assign-time sync already wrote to Supabase
  // when the coach only adds a session or edits intensities on a plan with no local
  // exercise snapshot.  New sessions (index ≥ existing count) are left empty as intended.
  // This runs BEFORE the mobileEdited / mobileAdded passes so they can still apply
  // their delta updates on top of the restored exercise arrays.
  if (exercises.length === 0 && existingSessionsMap.size > 0) {
    for (const row of rows) {
      const existingSessions = existingSessionsMap.get(row.date);
      if (!existingSessions || existingSessions.length === 0) continue;
      row.sessions = row.sessions.map((session, sIdx) => {
        const existing = existingSessions[sIdx];
        if (!existing) return session; // Newly added session — keep empty
        return {
          ...session,
          exercises: existing.exercises ?? [],
          exerciseCount: (existing.exercises ?? []).length,
        };
      });
    }
    console.log('[syncAthleteSchedule] no exercises passed — restored existing exercises from athlete_schedule for ' +
      existingSessionsMap.size + ' date(s)');
  }

  // Apply preserved mobile params on top of the newly computed rows.
  if (mobileParamsMap.size > 0) {
    for (const row of rows) {
      const exMap = mobileParamsMap.get(row.date);
      if (!exMap) continue;
      row.sessions = row.sessions.map(session => ({
        ...session,
        exercises: session.exercises.map(ex => {
          // Try primary id first, then fall back to the stable library id.
          const preserved = exMap.get(ex.id)
            ?? exMap.get((ex as ExerciseSummary).exerciseLibraryId ?? '');
          if (!preserved) return ex;
          // The desktop plan of this exercise changed after the mobile edit (its fingerprint differs
          // from the one the edited copy was synced from) → the newer desktop version wins. Older
          // copies without a fingerprint keep the mobile edit, as before.
          // (Only with real plan values — a sync without them must never discard a mobile edit.)
          const hasPlanValues = !!ex.plannedParams && Object.keys(ex.plannedParams).length > 0;
          if (hasPlanValues && preserved.planSignature && ex.planSignature && preserved.planSignature !== ex.planSignature) {
            return ex;
          }
          // Restore content fields edited on mobile while keeping structural fields
          // (sectionId, name, order, methodKey, etc.) from the freshly computed plan.
          return {
            ...ex,
            plannedParams: preserved.plannedParams ?? ex.plannedParams,
            visibleParams: preserved.visibleParams ?? ex.visibleParams,
            notes: preserved.notes,
            sectionNotes: preserved.sectionNotes ?? ex.sectionNotes,
            mobileEdited: true,
          };
        }),
      }));
    }
    console.log(`[syncAthleteSchedule] preserved mobile edits for ${mobileParamsMap.size} dates`);
  }

  // ── Preserve formula-computed planned params from the previous sync ──────────
  // When this sync doesn't have athleteFormulaData (auto-sync / load-sync), any
  // isCalculated formula params that were pre-computed at assign-time would be lost
  // because getPlannedParams() can't evaluate formulas without athlete data refs (e1RM etc.).
  // For each exercise, merge any existing formula-computed params into the fresh plannedParams,
  // but only for keys that are missing in the new result (don't overwrite freshly computed values).
  if (existingFormulaParamsMap.size > 0) {
    for (const row of rows) {
      row.sessions = row.sessions.map((session, sIdx) => ({
        ...session,
        exercises: session.exercises.map(ex => {
          const exId = ex.id;
          const libId = (ex as ExerciseSummary).exerciseLibraryId;
          const existingParams =
            existingFormulaParamsMap.get(`${row.date}-${sIdx}-${exId}`) ??
            (libId ? existingFormulaParamsMap.get(`${row.date}-${sIdx}-${libId}`) : undefined);
          if (!existingParams) return ex;
          // Only merge keys that are absent from the current plannedParams.
          // This preserves formula-computed values while still allowing freshly
          // computed/edited values to take precedence.
          const currentParams = (ex as ExerciseSummary).plannedParams ?? {};
          const merged: Record<string, string | number> = { ...existingParams, ...currentParams };
          if (Object.keys(merged).length === Object.keys(currentParams).length) return ex;
          return { ...ex, plannedParams: merged };
        }),
      }));
    }
    console.log(`[syncAthleteSchedule] preserved formula-computed params for ${existingFormulaParamsMap.size} exercise slots`);
  }

  // Re-append mobile-added exercises (coach added them via mobile — not in the plan).
  if (mobileAddedMap.size > 0) {
    for (const row of rows) {
      const bySession = mobileAddedMap.get(row.date);
      if (!bySession) continue;
      row.sessions = row.sessions.map((session, sIdx) => {
        const addedExs = bySession.get(sIdx) ?? [];
        if (addedExs.length === 0) return session;
        return {
          ...session,
          exercises: [...session.exercises, ...addedExs],
          exerciseCount: session.exerciseCount + addedExs.length,
        };
      });
    }
    console.log(`[syncAthleteSchedule] re-appended mobile-added exercises for ${mobileAddedMap.size} dates`);
  }

  // Section order changed in the mobile coach app: kept until the desktop shows the same order (the
  // athlete calendar takes it over when it loads the app copy) — else a desktop sync would undo it.
  if (appSectionOrderMap.size > 0) {
    for (const row of rows) {
      row.sessions = row.sessions.map((session, sIdx) => {
        const appRanks = appSectionOrderMap.get(`${row.date}-${sIdx}`);
        if (!appRanks) return session;
        const planRanks = new Map<string, number>();
        for (const ex of session.exercises) {
          if (ex.sectionId && !planRanks.has(ex.sectionId)) planRanks.set(ex.sectionId, ex.sectionOrder ?? 0);
        }
        const common = [...planRanks.keys()].filter(id => appRanks.has(id));
        const byApp = [...common].sort((a, b) => appRanks.get(a)! - appRanks.get(b)!);
        const byPlan = [...common].sort((a, b) => planRanks.get(a)! - planRanks.get(b)!);
        if (byApp.join('|') === byPlan.join('|')) return session; // the desktop has it — done
        const ordered = [...planRanks.keys()].sort((a, b) =>
          ((appRanks.get(a) ?? Infinity) - (appRanks.get(b) ?? Infinity)) || (planRanks.get(a)! - planRanks.get(b)!));
        const rank = new Map(ordered.map((id, i) => [id, i]));
        return {
          ...session,
          exercises: session.exercises.map(ex => ex.sectionId && rank.has(ex.sectionId)
            ? { ...ex, sectionOrder: rank.get(ex.sectionId)!, sectionOrderFromApp: true }
            : ex),
        };
      });
    }
  }

  // The app copy's intensities and notes (kept by date and place) on top of the plan's: an intensity
  // changed on the desktop since the last sync wins over the app's (mergedIntensity) — before, the
  // app's always won, so desktop intensity changes never reached the athlete. Each session and day
  // remembers the plan's value of this sync for the next one.
  for (const row of rows) {
    const planDay = row.intensity ?? null;
    dayPlanIntensity.set(row.date, planDay);
    const appDay = mobileDayIntensityMap.get(row.date);
    if (appDay) {
      // Without the column (or an older copy) the marker is unknown: the app's value stays, as before
      const marker = hasPlanIntensityColumn ? (dayPlanMarkerMap.get(row.date) ?? undefined) : undefined;
      row.intensity = (mergedIntensity(planDay, appDay, marker) ?? null) as typeof row.intensity;
    }
    row.sessions = row.sessions.map((session, sIdx) => {
      const planValue = session.intensity ?? null;
      const meta = mobileSessionMetaMap.get(`${row.date}-${sIdx}`);
      const intensity = meta ? mergedIntensity(planValue, meta.intensity, meta.planIntensity) : planValue;
      return {
        ...session,
        intensity: intensity ?? undefined,
        planIntensity: planValue,
        ...(meta?.notes ? { notes: meta.notes } : {}),
      };
    });
  }
  console.log(`[syncAthleteSchedule] merged app intensities/notes for ${mobileDayIntensityMap.size} dates`);

  // ── Apply mobile session rearrangements ──────────────────────────────────────
  // Sessions dragged between days on mobile carry mobileRearranged: true.
  //
  // Rather than patching plan rows (which creates duplicates when the target date
  // already has plan sessions with the same name), we instead use the existing
  // athlete_schedule data as the ground truth for every date involved in a
  // rearrangement.  This avoids the "copy" problem entirely.
  //
  // Delete-takes-precedence: if a rearranged session was deleted from the plan on
  // the desktop, we skip the rearrangement so the plan deletion wins.
  if (rearrangedSessions.length > 0) {
    console.log(`[syncAthleteSchedule] processing ${rearrangedSessions.length} session rearrangement(s)`);

    const lockedDates = new Set<string>();

    for (const { targetDate, session } of rearrangedSessions) {
      // Check if the session still exists in the plan (it might have been deleted
      // on the desktop).  We look for the session ID in the plan row for its
      // original date BEFORE any modification.
      const stillInPlan = session.originalDate
        ? (rows.find(r => r.date === session.originalDate)
               ?.sessions.some(s => s.id === session.id) ?? false)
        : false;

      if (!stillInPlan) {
        console.log(`[syncAthleteSchedule] session ${session.id} no longer in plan — skipping rearrangement (plan delete takes precedence)`);
        continue;
      }

      // The plan has taken the move over (the desktop calendar moves sessions moved in the apps —
      // nextAppMoveToAdopt): it has as many sessions of that name on the day as the app copy, so the
      // plan's rows count — the day isn't pinned to the app copy (desktop edits reach the app again)
      const countOf = (list: Array<{ name?: string }> | undefined) => (list ?? []).filter(x => x.name === session.name).length;
      const planHasMove = !!session.name && countOf(rows.find(r => r.date === targetDate)?.sessions) >= countOf(existingSessionsMap.get(targetDate));
      if (planHasMove) continue;

      lockedDates.add(targetDate);
      if (session.originalDate) lockedDates.add(session.originalDate);
    }

    // For each locked date, replace the plan-computed sessions with the existing
    // athlete_schedule sessions (written by the mobile drag).  This is the last
    // step before DELETE/UPSERT so it overwrites any plan reconstruction.
    for (const lockedDate of lockedDates) {
      const existingSessions = existingSessionsMap.get(lockedDate);
      if (existingSessions === undefined) continue; // date not in athlete_schedule — skip

      const planRow = rows.find(r => r.date === lockedDate);
      if (planRow) {
        planRow.sessions = existingSessions;
        console.log(`[syncAthleteSchedule] locked ${lockedDate}: using existing ${existingSessions.length} session(s) from athlete_schedule`);
      } else if (existingSessions.length > 0) {
        // Rearrangement target was a rest day — create a row so the UPSERT covers it
        const meta = mesoByDate.get(lockedDate);
        rows.push({
          athlete_connection_id: connectionId,
          date: lockedDate,
          intensity: null,
          sessions: existingSessions,
          events: eventsByDate.get(lockedDate) ?? [],
          program_name: programName,
          mesocycle_name: meta?.mesoName ?? null,
          microcycle_name: meta?.microName ?? null,
        });
        if (!allDates.includes(lockedDate)) allDates.push(lockedDate);
        console.log(`[syncAthleteSchedule] locked ${lockedDate}: created rest-day row with ${existingSessions.length} session(s)`);
      }
    }

    if (lockedDates.size > 0) {
      console.log(`[syncAthleteSchedule] locked ${lockedDates.size} date(s) to mobile arrangement`);
    }
  }

  // No ghost sessions in the athlete app: empty sessions at the end of a day are dropped (only at
  // the end — positions stay, so session logs keep matching their session); a day left without
  // sessions and without events gets no row (rest day)
  for (const row of rows) {
    const sessions = (row.sessions ?? []) as Array<{ exercises?: unknown[] }>;
    while (sessions.length > 0 && (sessions[sessions.length - 1].exercises ?? []).length === 0) sessions.pop();
    row.sessions = sessions as typeof row.sessions;
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if ((r.sessions ?? []).length === 0 && ((r.events as unknown[] | undefined) ?? []).length === 0) rows.splice(i, 1);
  }

  console.log(`[syncAthleteSchedule] plan: DELETE ${allDates.length} dates → UPSERT ${rows.length} training-day rows`);
  const DEL_BATCH = 200;
  for (let i = 0; i < allDates.length; i += DEL_BATCH) {
    const batch = allDates.slice(i, i + DEL_BATCH);
    const { error: delError } = await supabase
      .from('athlete_schedule')
      .delete()
      .eq('athlete_connection_id', connectionId)
      .in('date', batch);
    if (delError) {
      console.error(`[syncAthleteSchedule] ✗ DELETE error (code ${delError.code}):`, delError.message, delError.hint ?? '');
    } else {
      console.log(`[syncAthleteSchedule] ✓ DELETE batch: ${batch.length} dates`);
    }
  }

  if (rows.length === 0) {
    console.log(`[syncAthleteSchedule] ✓ cleared ${allDates.length} dates for connection ${connectionId}`);
    return;
  }

  // Upsert active training days (idempotent — handles retries and partial DELETE failures)
  const BATCH = 200;
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH)
      .map(r => hasPlanIntensityColumn ? { ...r, plan_intensity: dayPlanIntensity.get(r.date) ?? null } : r);
    const { error } = await supabase
      .from('athlete_schedule')
      .upsert(batch, { onConflict: 'athlete_connection_id,date' });
    if (error) {
      console.error(`[syncAthleteSchedule] ✗ UPSERT error (code ${error.code}):`, error.message, error.hint ?? '');
      throw new Error(`athlete_schedule upsert failed: ${error.message} (code: ${error.code})`);
    } else {
      console.log(`[syncAthleteSchedule] ✓ UPSERT batch: ${batch.length} rows`);
    }
  }

  console.log(`[syncAthleteSchedule] ✓ done — ${rows.length} rows synced for connection ${connectionId}`);
}
