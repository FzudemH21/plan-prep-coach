import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useAuth } from './useAuth';
import {
  canEditProgram, ensureProgramsLoaded, getProgramStoreState, markProgramDeleted, putPrograms, resetProgramStore, subscribeProgramStore,
} from '@/lib/programStore';
import { savePlanMemory } from '@/lib/planMemory';
import { areaAccess, type AreaAccess } from '@/lib/dataScope';
import { snapshotProgram } from '@/lib/programVersions';
import { bindTabToProgram, programSwitchedElsewhere, ProgramOpenElsewhereError } from '@/lib/wizardTabProgram';
import { isProgramChatId } from '@/contexts/AIChatContext';
import { PlanDuration, SmartGoal, SubGoal, Event, TrainableQuality, IntensityLevel } from '@/types/training';
import { athleteStore } from '@/hooks/useAthletes';
import { getAthleteDisplayName } from '@/types/athlete';
import { toast } from '@/hooks/use-toast';
import {
  CARRY_OVER_KEYS, EXTRA_SESSION_KEYS, LEGACY_SESSION_KEY_PREFIXES, PLAN_KEYS, isSessionKey,
} from '@/lib/wizardKeys';

// Interface for manually added methods
interface ManuallyAddedMethod {
  methodId: string;
  rationale?: string;
}

// Core training program interface
export interface TrainingProgram {
  id: string;
  name: string;
  athleteId: string | null;
  athleteName: string | null;
  primaryGoal: string;
  duration: {
    startDate: string;
    endDate: string;
    weeks: number;
  };
  createdAt: string;
  lastModifiedAt: string;
  status: 'draft' | 'active' | 'completed' | 'archived';

  // Persisted AI chat history keyed by chatId (wizard step label)
  aiConversations: Record<string, import('@/utils/anthropicApi').Message[]> | null;

  // Macrocycle data
  macrocycleData: {
    planName: string;
    selectedAthleteId: string | null;
    planDuration: PlanDuration | null;
    smartGoals: SmartGoal[];
    subGoals: SubGoal[];
    events: Event[];
    qualities: TrainableQuality[];
    qualitiesBySubGoal: Record<string, { label: string; list: string[] }>;
    methodsByQuality: Record<string, { subGoalLabel: string; qualityName: string; list: string[] }>;
    selectedTest: string | null;
    selectedEvent: string | null;
    selectedMethods: string[];
    manuallyAddedMethods: ManuallyAddedMethod[];
  } | null;

  // Mesocycle data
  mesocycleData: any | null;

  // Microcycle planning data
  trainingDays: any[] | null;
  exerciseDistribution: any[] | null;
  parameterValues: Record<string, any> | null;
  dailyIntensityData: any[] | null;
  daySplitStates: Record<string, number> | null;
  sessionSections: Record<string, any[]> | null;
  supersets: Record<string, Record<string, string>> | null;
  methodAllocations: Record<string, string[]> | null;

  /**
   * Raw localStorage values of the EXTRA_SESSION_KEYS below, keyed by storage key.
   * Optional: programs saved before 2026-09-25 don't have it.
   */
  extraSessionState?: Record<string, string> | null;
}

const readExtraSessionState = (): Record<string, string> => {
  const state: Record<string, string> = {};
  [...EXTRA_SESSION_KEYS, ...CARRY_OVER_KEYS].forEach(key => {
    const value = localStorage.getItem(key);
    if (value !== null) state[key] = value;
  });

  // Per-session keys of this program only: its mesocycles and training days. These keys used to
  // survive program switches, so browser storage can still hold other programs' entries.
  let planDates: Set<string> | null = null;
  let mesoIds: Set<string> | null = null;
  try {
    const days = JSON.parse(localStorage.getItem('trainingDays') ?? '[]') as Array<{ date?: string }>;
    if (Array.isArray(days) && days.length > 0) planDates = new Set(days.map(d => d.date ?? ''));
    const meso = JSON.parse(localStorage.getItem('mesocycleData') ?? 'null') as { mesocycles?: Array<{ id?: string }> } | null;
    if (meso?.mesocycles?.length) mesoIds = new Set(meso.mesocycles.map(m => m.id ?? ''));
  } catch { /* keep all */ }
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !isSessionKey(key)) continue;
    const match = key.match(/^[A-Za-z]+_(.+)_(\d{4}-\d{2}-\d{2})_\d+$/);
    if (match) {
      if (mesoIds && !mesoIds.has(match[1])) continue;
      if (planDates && !planDates.has(match[2])) continue;
    }
    const value = localStorage.getItem(key);
    if (value !== null) state[key] = value;
  }
  return state;
};

/**
 * The program whose working copy this page holds — loaded here (loadProgramIntoSession) or created
 * here (first save). Page memory, like the working copy itself.
 *
 * The extra wizard state (methods on the days, exercise selection, per-session details …) is saved
 * as the page has it. A page that has a program open but never loaded it (an empty planner, another
 * tab switched programs) has none of it — saving that emptied a program's methods on the days on
 * 2026-12-20. Such a page now keeps the stored extra state instead.
 */
let sessionProgramId: string | null = null;
/** lastModifiedAt of the program as this page last loaded or saved it — a newer stored program
 *  (saved by another coach or tab, or restored) is no longer this page's copy */
let sessionProgramVersion: string | null = null;

/** The extra state to store for a program: this page's, if it holds the program — otherwise the stored one */
function extraStateToSave(programId: string | null, stored: TrainingProgram | undefined, snapshot: Record<string, string>): Record<string, string> {
  const before = stored?.extraSessionState ?? null;
  if (!programId || !before) return snapshot;
  if (sessionProgramId !== programId) return before;
  // Saved elsewhere since this page loaded it (another coach or tab, a restore): the page's copy is
  // old — what it has empty must not empty the newer stored one
  const stale = sessionProgramVersion !== (stored?.lastModifiedAt ?? null);
  const isEmpty = (value: string | undefined) => value === undefined || value.length <= 2;
  const kept: Record<string, string> = {};
  EXTRA_SESSION_KEYS.forEach(key => {
    // A main key this page doesn't have at all was never loaded into it (clearing writes an empty value)
    if (before[key] !== undefined && (snapshot[key] === undefined || (stale && isEmpty(snapshot[key]) && !isEmpty(before[key])))) {
      kept[key] = before[key];
    }
  });
  if (stale && Object.keys(kept).length > 0) {
    console.warn(`[programs] saved elsewhere since this page opened it — kept as stored: ${Object.keys(kept).join(', ')}`);
  }
  return { ...snapshot, ...kept };
}

const removeSessionKeys = () => {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && (isSessionKey(key) || LEGACY_SESSION_KEY_PREFIXES.some(p => key.startsWith(p)))) keys.push(key);
  }
  keys.forEach(key => localStorage.removeItem(key));
};

const removeExtraSessionKeys = () => {
  EXTRA_SESSION_KEYS.forEach(key => localStorage.removeItem(key));
  removeSessionKeys();
};

type ChatMap = Record<string, import('@/utils/anthropicApi').Message[]>;

const readChatsFromLS = (): ChatMap => {
  try { return JSON.parse(localStorage.getItem('aiConversations') ?? '{}') as ChatMap; } catch { return {}; }
};

/** Keep only program chats (isProgramChatId === keep) or only global chats (=== !keep). */
const filterChats = (chats: ChatMap | null | undefined, keepProgramChats: boolean): ChatMap =>
  Object.fromEntries(Object.entries(chats ?? {}).filter(([id]) => isProgramChatId(id) === keepProgramChats));

export interface TrainingProgramsData {
  version: number;
  programs: TrainingProgram[];
  /** Ids of programs deleted on purpose — the only way a program may leave the list */
  deletedProgramIds?: string[];
}

/** Of a recovered list, the programs a restore would add or replace (see restorePrograms) */
export function programsToRestore(recovered: TrainingProgramsData, current: TrainingProgramsData): TrainingProgram[] {
  const deleted = new Set(current.deletedProgramIds ?? []);
  const byId = new Map(current.programs.map(p => [p.id, p]));
  return (Array.isArray(recovered?.programs) ? recovered.programs : []).filter(p => {
    if (!p?.id || deleted.has(p.id)) return false;
    const stored = byId.get(p.id);
    return !stored || (p.lastModifiedAt ?? '') > (stored.lastModifiedAt ?? '');
  });
}

const generateId = () => `prog_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

/**
 * A program that didn't fit completely into this browser's storage when it was opened (its id, per
 * tab — survives a reload). The wizard then shows it incomplete (e.g. exercises without their
 * sections), and saving would store the incomplete plan over the good one — so it isn't saved until
 * it opens completely.
 */
const INCOMPLETE_KEY = 'wizardProgramIncomplete';

export class ProgramIncompleteError extends Error {
  constructor() {
    super('The program did not open completely in this browser — not saved, so the stored version stays intact');
    this.name = 'ProgramIncompleteError';
  }
}

/** Refused save: exercises would lose sections they use (see sectionsLostBy) */
export class ProgramInconsistentError extends Error {
  constructor(count: number) {
    super(`Not saved: ${count} exercises would lose their section — the stored program stays as it was`);
    this.name = 'ProgramInconsistentError';
  }
}

type SectionRef = { id?: string };
type ExerciseRef = { sectionId?: string | null };
const asArray = <T,>(value: unknown): T[] => (Array.isArray(value) ? value as T[] : []);

/**
 * Exercises that point to a section the stored program has and the new one doesn't. Deleting a
 * section deletes its exercises, so a real edit never does this — it means part of the program
 * is missing here (2026-12-14: a program saved without its sections). Same rule in the database
 * (20261218_program_records_guard.sql).
 */
function sectionsLostBy(next: Partial<TrainingProgram>, stored: TrainingProgram): number {
  const storedIds = new Set(asArray<SectionRef>(stored.sessionSections).map(s => s.id));
  if (storedIds.size === 0) return 0;
  const nextIds = new Set(asArray<SectionRef>(next.sessionSections ?? stored.sessionSections).map(s => s.id));
  const exercises = asArray<ExerciseRef>(next.exerciseDistribution ?? stored.exerciseDistribution);
  return exercises.filter(e => !!e.sectionId && storedIds.has(e.sectionId) && !nextIds.has(e.sectionId)).length;
}

let inconsistentWarned = false;
function warnInconsistent(count: number) {
  if (inconsistentWarned) return;
  inconsistentWarned = true;
  toast({
    title: 'Not saved — part of the program is missing here',
    description: `${count} exercises would lose their section, so this change was not saved (the stored program stays as it was). Reload the page to open the program again.`,
    variant: 'destructive',
    duration: 15000,
  });
}

let incompleteWarned = false;
function warnIncomplete() {
  if (incompleteWarned) return;
  incompleteWarned = true;
  toast({
    title: 'Program not completely loaded',
    description: "Part of this program didn't fit into this browser's storage, so changes here are not saved (the stored program stays as it was). Open it again from Training Programs.",
    variant: 'destructive',
    duration: 15000,
  });
}

export function useTrainingPrograms() {
  const { user, loading: authLoading } = useAuth();
  // One row per program, shared by every component of this tab (see programStore.ts)
  const store = useSyncExternalStore(subscribeProgramStore, getProgramStoreState);
  // The programs' account: the organization's for members (lib/dataScope)
  const [access, setAccess] = useState<AreaAccess | null>(null);
  useEffect(() => {
    if (!user) { setAccess(null); return; }
    let cancelled = false;
    void areaAccess(user.id, 'programs').then((a) => { if (!cancelled) setAccess(a); });
    return () => { cancelled = true; };
  }, [user]);
  useEffect(() => {
    if (user && access) void ensureProgramsLoaded(access.dataId, { ...access, me: user.id });
    else if (!user && !authLoading) resetProgramStore();
  }, [user, authLoading, access]);
  const dataId = access?.dataId ?? null;
  const ownStore = !!dataId && store.userId === dataId;
  const isLoading = user ? !ownStore || store.status === 'idle' || store.status === 'loading' : authLoading;
  const data = useMemo<TrainingProgramsData>(() => ({
    version: 1,
    programs: ownStore ? store.programs : [],
    deletedProgramIds: ownStore ? Object.keys(store.deleted) : [],
  }), [ownStore, store.programs, store.deleted]);

  // Get all programs
  const getPrograms = useCallback(() => {
    return data.programs;
  }, [data.programs]);

  // Get a single program by ID
  const getProgram = useCallback((id: string) => {
    return data.programs.find(p => p.id === id) || null;
  }, [data.programs]);

  // Save or update a program
  const saveProgram = useCallback(async (program: Partial<TrainingProgram> & { id?: string }): Promise<TrainingProgram> => {
    const now = new Date().toISOString();

    if (program.id) {
      // The newest stored version (not this render's copy, which can be a save behind)
      const existing = getProgramStoreState().programs.find(p => p.id === program.id);
      // Another coach's program, opened to look at (planner read-only): nothing to save — the
      // planner's auto-save and "Back to library" stay quiet
      if (existing && !canEditProgram(existing.id)) return existing;
      if (existing) {
        const updated: TrainingProgram = {
          ...existing,
          ...program,
          lastModifiedAt: now,
        };
        await putPrograms([updated]);
        // This page's own save: its copy is still the current one
        if (sessionProgramId === updated.id) sessionProgramVersion = now;
        // Persist summary to plan_memory in the background (non-blocking)
        if (dataId) savePlanMemory(updated, dataId).catch(() => {});
        // Version history in the background (at most one version per hour; never blocks the save)
        if (dataId) void snapshotProgram(updated, dataId);
        return updated;
      }
    }

    const newProgram: TrainingProgram = {
      id: generateId(),
      name: program.name || 'Untitled Program',
      athleteId: program.athleteId || null,
      athleteName: program.athleteName || null,
      primaryGoal: program.primaryGoal || '',
      duration: program.duration || { startDate: '', endDate: '', weeks: 0 },
      createdAt: now,
      lastModifiedAt: now,
      status: program.status || 'draft',
      macrocycleData: program.macrocycleData || null,
      mesocycleData: program.mesocycleData || null,
      trainingDays: program.trainingDays || null,
      exerciseDistribution: program.exerciseDistribution || null,
      parameterValues: program.parameterValues || null,
      dailyIntensityData: program.dailyIntensityData || null,
      daySplitStates: program.daySplitStates || null,
      sessionSections: program.sessionSections || null,
      supersets: program.supersets || null,
      methodAllocations: program.methodAllocations || null,
      aiConversations: program.aiConversations || null,
      extraSessionState: program.extraSessionState || null,
    };

    await putPrograms([newProgram]);
    // Persist summary to plan_memory in the background (non-blocking)
    if (dataId) savePlanMemory(newProgram, dataId).catch(() => {});
    if (dataId) void snapshotProgram(newProgram, dataId);
    return newProgram;
  }, [dataId]);

  // Copy a program
  const copyProgram = useCallback(async (id: string): Promise<TrainingProgram | null> => {
    const original = data.programs.find(p => p.id === id);
    if (!original) return null;

    const now = new Date().toISOString();
    const copy: TrainingProgram = {
      ...original,
      id: generateId(),
      name: `${original.name} (Copy)`,
      createdAt: now,
      lastModifiedAt: now,
      status: 'draft',
    };

    await putPrograms([copy]);
    return copy;
  }, [data]);

  // Delete a program
  const deleteProgram = useCallback(async (id: string): Promise<boolean> => {
    const index = data.programs.findIndex(p => p.id === id);
    if (index < 0) return false;

    // Its last state stays in the version history (and in its row, marked deleted), so a deleted
    // program can be brought back
    if (dataId) void snapshotProgram(data.programs[index], dataId, 'deleted');
    await markProgramDeleted(id);
    return true;
  }, [data, dataId]);

  /**
   * Puts a program back to an earlier version (also a deleted one). The state it has now is kept
   * in the version history first, so the restore itself can be undone.
   */
  const restoreProgramVersion = useCallback(async (version: TrainingProgram): Promise<TrainingProgram> => {
    const current = data.programs.find(p => p.id === version.id);
    if (current && dataId) await snapshotProgram(current, dataId, 'before-restore');
    const restored: TrainingProgram = { ...version, lastModifiedAt: new Date().toISOString() };
    await putPrograms([restored]);
    return restored;
  }, [data, dataId]);

  /**
   * Before the session is replaced, write the open program's extra wizard state into it.
   * Normally auto-save already has it, but programs saved before extraSessionState existed
   * only get it on their next edit — without this, switching away first would lose it.
   * Skipped when nothing changed, so it doesn't bump lastModifiedAt needlessly.
   */
  const flushExtraStateToActiveProgram = useCallback((exceptId?: string) => {
    const activeId = localStorage.getItem('activeProgramId');
    if (!activeId || activeId === exceptId) return;
    const active = data.programs.find(p => p.id === activeId);
    if (!active) return;
    // This page never loaded it, or the stored one is newer (saved elsewhere, restored): its empty
    // or old state would replace the program's
    if (sessionProgramId !== activeId || sessionProgramVersion !== (active.lastModifiedAt ?? null)) return;
    const snapshot = extraStateToSave(activeId, active, readExtraSessionState());
    if (JSON.stringify(active.extraSessionState ?? {}) === JSON.stringify(snapshot)) return;
    saveProgram({ id: activeId, extraSessionState: snapshot })
      .then(saved => { if (sessionProgramId === saved.id) sessionProgramVersion = saved.lastModifiedAt ?? null; })
      .catch(() => {});
  }, [data.programs, saveProgram]);

  // Load program data into the active session (localStorage keys used by wizard)
  // `programOverride`: load this version instead of the stored one (a just-restored version — the
  // list in this render doesn't have it yet). It replaces the open plan, so nothing is flushed.
  const loadProgramIntoSession = useCallback((id: string, programOverride?: TrainingProgram): boolean => {
    const program = programOverride ?? data.programs.find(p => p.id === id);
    if (!program) return false;

    // Reopening the program this page already holds — its extra state here is the newest. Not when
    // the page never loaded it (activeProgramId outlives reloads) or the stored one is newer (saved
    // elsewhere, restored): then the page's extra state is empty or old and must not be kept.
    const reopeningActiveProgram = localStorage.getItem('activeProgramId') === id
      && sessionProgramId === id
      && sessionProgramVersion === (program.lastModifiedAt ?? null);
    if (!programOverride) flushExtraStateToActiveProgram(id);

    const keysToCheck = [
      'macrocycleData', 'mesocycleData', 'trainingDays', 'exerciseDistribution',
      'parameterValues', 'dailyIntensityData', 'daySplitStates', 'sessionSections',
      'supersets', 'methodAllocations', 'macrocycleStep', 'mesocycleStep', 'microcycleStep',
    ];
    keysToCheck.forEach(key => localStorage.removeItem(key));

    if (program.macrocycleData) localStorage.setItem('macrocycleData', JSON.stringify(program.macrocycleData));
    if (program.mesocycleData) localStorage.setItem('mesocycleData', JSON.stringify(program.mesocycleData));
    if (program.trainingDays) localStorage.setItem('trainingDays', JSON.stringify(program.trainingDays));
    if (program.exerciseDistribution) localStorage.setItem('exerciseDistribution', JSON.stringify(program.exerciseDistribution));
    if (program.parameterValues) localStorage.setItem('parameterValues', JSON.stringify(program.parameterValues));
    if (program.dailyIntensityData) localStorage.setItem('dailyIntensityData', JSON.stringify(program.dailyIntensityData));
    if (program.daySplitStates) localStorage.setItem('daySplitStates', JSON.stringify(program.daySplitStates));
    if (program.sessionSections) localStorage.setItem('sessionSections', JSON.stringify(program.sessionSections));
    if (program.supersets) localStorage.setItem('supersets', JSON.stringify(program.supersets));
    if (program.methodAllocations) localStorage.setItem('methodAllocations', JSON.stringify(program.methodAllocations));

    // Extra wizard state: restore this program's own copy. When reopening the program that
    // is already open, localStorage is the live (newest) state, so leave it untouched — unless a
    // restored version replaces it.
    if (!reopeningActiveProgram || programOverride) {
      const hasSavedSessionKeys = Object.keys(program.extraSessionState ?? {}).some(isSessionKey);
      if (hasSavedSessionKeys) {
        removeExtraSessionKeys();
      } else {
        // Migration: saved before per-session keys were stored with the program — keep the ones
        // on this program's dates (what it showed so far); its next save stores them
        EXTRA_SESSION_KEYS.forEach(key => localStorage.removeItem(key));
        const planDates = new Set((program.trainingDays ?? []).map((d: { date?: string }) => d.date ?? ''));
        const stale: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (!key) continue;
          if (LEGACY_SESSION_KEY_PREFIXES.some(pf => key.startsWith(pf))) { stale.push(key); continue; }
          if (!isSessionKey(key)) continue;
          const date = key.match(/_(\d{4}-\d{2}-\d{2})_\d+$/)?.[1];
          if (!date || !planDates.has(date)) stale.push(key);
        }
        stale.forEach(key => localStorage.removeItem(key));
      }
      Object.entries(program.extraSessionState ?? {}).forEach(([key, value]) => {
        if ((EXTRA_SESSION_KEYS as readonly string[]).includes(key) || (CARRY_OVER_KEYS as readonly string[]).includes(key) || isSessionKey(key)) localStorage.setItem(key, value);
      });
    }

    // Everything there? (Browser storage full: a part couldn't be written — utils/storageGuard)
    const missing = PLAN_KEYS.filter(key => program[key] != null && localStorage.getItem(key) === null);
    try {
      if (missing.length > 0) sessionStorage.setItem(INCOMPLETE_KEY, id);
      else sessionStorage.removeItem(INCOMPLETE_KEY);
    } catch { /* unavailable */ }
    if (missing.length > 0) {
      console.error(`[programs] "${program.name}" did not open completely — missing: ${missing.join(', ')}`);
      incompleteWarned = false;
      warnIncomplete();
    }

    localStorage.setItem('activeProgramId', id);
    bindTabToProgram(id);
    sessionProgramId = id;
    sessionProgramVersion = program.lastModifiedAt ?? null;

    // Restore this program's AI conversation so initChatsFromLocalStorage() picks it up.
    // Global chats (Parameter Database, Toolbox, …) stay as they are — older programs also
    // saved copies of those, which are ignored here.
    localStorage.setItem('aiConversations', JSON.stringify({
      ...filterChats(readChatsFromLS(), false),
      ...filterChats(program.aiConversations, true),
    }));

    return true;
  }, [data.programs, flushExtraStateToActiveProgram]);

  // Collect current session data to save as a program
  const collectSessionData = useCallback((): Partial<TrainingProgram> => {
    const get = (key: string) => {
      try {
        const s = localStorage.getItem(key);
        return s ? JSON.parse(s) : null;
      } catch { return null; }
    };

    const macrocycleData = get('macrocycleData');
    const mesocycleData = get('mesocycleData');

    let name = 'Untitled Program';
    let athleteId: string | null = null;
    let athleteName: string | null = null;
    let primaryGoal = '';
    let duration = { startDate: '', endDate: '', weeks: 0 };

    if (macrocycleData) {
      name = macrocycleData.planName || 'Untitled Program';
      athleteId = macrocycleData.selectedAthleteId || null;
      // The athlete's name goes with the program: coaches who aren't assigned to the athlete (and
      // can't look them up) still see whom the program is for. Unknown here: keep the stored one.
      if (athleteId) {
        const athlete = (athleteStore.getState().data?.athletes ?? []).find(a => a.id === athleteId);
        const activeId = localStorage.getItem('activeProgramId');
        const stored = activeId ? getProgramStoreState().programs.find(p => p.id === activeId) : undefined;
        athleteName = athlete ? getAthleteDisplayName(athlete) : (stored?.athleteId === athleteId ? stored.athleteName ?? null : null);
      }
      if (macrocycleData.smartGoals?.length > 0) primaryGoal = macrocycleData.smartGoals[0].description || '';
      if (macrocycleData.planDuration) {
        const pd = macrocycleData.planDuration;
        duration = {
          startDate: pd.startDate ? new Date(pd.startDate).toISOString() : '',
          endDate: pd.endDate ? new Date(pd.endDate).toISOString() : '',
          weeks: pd.totalWeeks || 0,
        };
      }
    }

    return {
      name, athleteId, athleteName, primaryGoal, duration,
      macrocycleData,
      mesocycleData,
      trainingDays: get('trainingDays'),
      exerciseDistribution: get('exerciseDistribution'),
      parameterValues: get('parameterValues'),
      dailyIntensityData: get('dailyIntensityData'),
      daySplitStates: get('daySplitStates'),
      sessionSections: get('sessionSections'),
      supersets: get('supersets'),
      methodAllocations: get('methodAllocations'),
      aiConversations: filterChats(readChatsFromLS(), true),
      extraSessionState: readExtraSessionState(),
    };
  }, []);

  // Save current session as a new program or update existing
  const saveCurrentSession = useCallback(async (overrideData?: Partial<TrainingProgram>): Promise<TrainingProgram> => {
    // Another tab opened a different program: the wizard state in browser storage is now that
    // program's (mixed with this tab's), and saving would write it into the wrong program
    if (programSwitchedElsewhere()) throw new ProgramOpenElsewhereError();
    const activeProgramId = localStorage.getItem('activeProgramId');
    // Opened incompletely (browser storage full): saving would store the incomplete plan
    let incomplete = false;
    try { incomplete = !!activeProgramId && sessionStorage.getItem(INCOMPLETE_KEY) === activeProgramId; } catch { /* unavailable */ }
    if (incomplete) {
      warnIncomplete();
      throw new ProgramIncompleteError();
    }
    // A program is marked open, but this page never loaded it (e.g. the program list failed to load
    // and the planner opened empty): whatever it has would be written into the real program
    if (activeProgramId && sessionProgramId !== activeProgramId
        && getProgramStoreState().programs.some(p => p.id === activeProgramId)) {
      console.error('[programs] save refused — this page has not loaded the open program');
      throw new ProgramIncompleteError();
    }
    const sessionData = collectSessionData();

    const programData: Partial<TrainingProgram> & { id?: string } = {
      ...sessionData,
      ...overrideData,
      id: activeProgramId || undefined,
    };

    // A part missing in this browser (couldn't be kept — storage full) never replaces the stored one
    let storedBefore = false;
    if (activeProgramId) {
      const stored = getProgramStoreState().programs.find(p => p.id === activeProgramId);
      if (stored) {
        storedBefore = true;
        if (!(overrideData && 'extraSessionState' in overrideData)) {
          const extra = extraStateToSave(activeProgramId, stored, programData.extraSessionState ?? {});
          if (extra !== programData.extraSessionState && sessionProgramId !== activeProgramId) {
            console.warn('[programs] this page has not loaded the program — its methods on the days, exercise selection and session details are kept as stored');
          }
          programData.extraSessionState = extra;
        }
        const kept = PLAN_KEYS.filter(key => programData[key] == null && stored[key] != null && !(overrideData && key in overrideData));
        kept.forEach(key => { delete programData[key]; });
        if (kept.length > 0) console.warn(`[programs] not in this browser, the stored version is kept: ${kept.join(', ')}`);
        // Exercises must keep the sections they use
        const lost = sectionsLostBy(programData, stored);
        if (lost > 0) {
          console.error(`[programs] save refused — ${lost} exercises would lose their section`);
          warnInconsistent(lost);
          throw new ProgramInconsistentError(lost);
        }
      }
    }

    const saved = await saveProgram(programData);
    localStorage.setItem('activeProgramId', saved.id);
    bindTabToProgram(saved.id);
    // Created here: this page's state is the program's
    if (!storedBefore) sessionProgramId = saved.id;
    if (sessionProgramId === saved.id) sessionProgramVersion = saved.lastModifiedAt ?? null;
    return saved;
  }, [collectSessionData, saveProgram]);

  // Clear session and start fresh
  const clearSession = useCallback(() => {
    flushExtraStateToActiveProgram();
    removeExtraSessionKeys();
    sessionProgramId = null;
    sessionProgramVersion = null;

    const staticKeys = [
      'macrocycleData', 'mesocycleData', 'trainingDays', 'exerciseDistribution',
      'parameterValues', 'dailyIntensityData', 'daySplitStates', 'sessionSections',
      'supersets', 'methodAllocations', 'macrocycleStep', 'mesocycleStep', 'microcycleStep', 'activeProgramId',
    ];
    staticKeys.forEach(key => localStorage.removeItem(key));
    bindTabToProgram(null);
    // Drop the program's AI conversation but keep global chats (Parameter Database, Toolbox, …)
    localStorage.setItem('aiConversations', JSON.stringify(filterChats(readChatsFromLS(), false)));
  }, [flushExtraStateToActiveProgram]);

  // Update program status
  const updateProgramStatus = useCallback(async (id: string, status: TrainingProgram['status']): Promise<boolean> => {
    const program = data.programs.find(p => p.id === id);
    if (!program) return false;
    await saveProgram({ id, status });
    return true;
  }, [data.programs, saveProgram]);

  // Merge seed/demo programs into the store in a single atomic Supabase write.
  // Upserts by id: replaces existing entries, prepends new ones.
  const mergeSeedPrograms = useCallback(async (
    seedPrograms: Array<{ id: string; [key: string]: unknown }>,
  ): Promise<void> => {
    const now = new Date().toISOString();
    const changed = seedPrograms.map(seed => {
      const existing = data.programs.find(p => p.id === seed.id);
      return existing
        ? { ...existing, ...(seed as unknown as TrainingProgram), lastModifiedAt: now }
        : { ...(seed as unknown as TrainingProgram), createdAt: now, lastModifiedAt: now };
    });
    await putPrograms(changed);
  }, [data]);

  /** Restore programs from a saved/recovered program list: missing ones are added, and of a
   *  program in both, the newer version wins. Programs deleted on purpose stay deleted (they come
   *  back under "Deleted programs"). Returns how many changed. */
  const restorePrograms = useCallback(async (recovered: TrainingProgramsData): Promise<number> => {
    const changed = programsToRestore(recovered, data);
    await putPrograms(changed);
    return changed.length;
  }, [data]);

  // Get programs sorted by last modified
  const getRecentPrograms = useCallback((limit?: number) => {
    const sorted = [...data.programs].sort((a, b) =>
      new Date(b.lastModifiedAt).getTime() - new Date(a.lastModifiedAt).getTime()
    );
    return limit ? sorted.slice(0, limit) : sorted;
  }, [data.programs, dataId]);

  return {
    programs: data.programs,
    /** While loading: the library's columns of every program, to show meanwhile (not for saving) */
    programSummaries: ownStore && isLoading ? store.summaries : [],
    /** Programs deleted on purpose (kept, marked deleted) */
    deletedProgramIds: data.deletedProgramIds ?? [],
    isLoading,
    getPrograms,
    getProgram,
    saveProgram,
    copyProgram,
    deleteProgram,
    restorePrograms,
    restoreProgramVersion,
    loadProgramIntoSession,
    collectSessionData,
    saveCurrentSession,
    clearSession,
    updateProgramStatus,
    getRecentPrograms,
    mergeSeedPrograms,
  };
}
