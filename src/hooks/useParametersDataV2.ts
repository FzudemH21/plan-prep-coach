import { useCallback, useEffect, useRef } from 'react';
import { createRecordStore, useRecordStore } from '@/lib/recordStore';
import { joinFields, splitFields } from '@/lib/recordSplit';
import { ParametersDatabaseV2, ParameterV2, ParameterInteraction, ParameterMethodV2, NewParameterInput, InteractionDirection, InteractionStrength } from '@/types/parametersV2';

const LEGACY_KEY = 'parameters-database-v2';
const OLD_LEGACY_KEY = 'goals-database-v2';

const defaultDatabase: ParametersDatabaseV2 = {
  parameters: [],
  interactions: [],
  parameterMethods: [],
  lastUpdated: new Date().toISOString(),
};

// ─── Migration helpers (same logic as before, applied on legacy load) ─────────

function migrateFromGoals(oldData: any): ParametersDatabaseV2 {
  return {
    parameters: (oldData.goals || []).map((g: any) => ({
      id: g.id,
      name: g.name,
      unit: g.unit,
      category: g.category,
      createdAt: g.createdAt,
    })),
    interactions: (oldData.interactions || []).map((i: any) => ({
      id: i.id,
      sourceParameterId: i.goalId,
      targetParameterId: i.interactingGoalId,
      direction: 'contributes_to' as InteractionDirection,
      strength: 'moderate' as InteractionStrength,
    })),
    parameterMethods: (oldData.goalMethods || []).map((m: any) => ({
      id: m.id,
      parameterId: m.goalId,
      methodId: m.methodId,
      rationale: m.rationale,
    })),
    lastUpdated: oldData.lastUpdated || new Date().toISOString(),
  };
}

function migrateToDirectional(data: ParametersDatabaseV2): ParametersDatabaseV2 {
  return {
    ...data,
    interactions: data.interactions.map((i: any) => {
      if (i.sourceParameterId && i.targetParameterId && i.direction) return i;
      return {
        id: i.id,
        sourceParameterId: i.parameterId || i.sourceParameterId,
        targetParameterId: i.interactingParameterId || i.targetParameterId,
        direction: i.direction || ('contributes_to' as InteractionDirection),
        strength: i.strength || ('moderate' as InteractionStrength),
      };
    }),
  };
}

function migrateLegacy(raw: unknown): ParametersDatabaseV2 {
  // Try the very old goals format first
  const r = raw as any;
  let db: ParametersDatabaseV2;
  if (r && 'goals' in r) {
    db = migrateFromGoals(r);
  } else {
    db = r as ParametersDatabaseV2;
  }
  // Also check for old key in localStorage (one-time migration)
  if (!r && typeof window !== 'undefined') {
    const oldRaw = localStorage.getItem(OLD_LEGACY_KEY);
    if (oldRaw) {
      try {
        db = migrateFromGoals(JSON.parse(oldRaw));
        localStorage.removeItem(OLD_LEGACY_KEY);
      } catch { db = defaultDatabase; }
    }
  }
  return migrateToDirectional(db ?? defaultDatabase);
}

// ─── Stored one row per parameter, interaction, method link and level set ─────
// (coach_records, store "parameters"; "_meta" holds the rest and the order). The old one-row table
// parameters_database stays as a frozen backup.
const PARAMETER_LISTS = { parameters: 'p:', interactions: 'i:', parameterMethods: 'pm:', levelPresets: 'lp:' };

/** Stored data as it is (missing lists filled, old interaction format brought up to date) */
function normalizeParameters(raw: unknown): ParametersDatabaseV2 {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<ParametersDatabaseV2> & { goals?: unknown };
  if ('goals' in r) return migrateLegacy(r);
  return migrateToDirectional({
    ...r,
    parameters: Array.isArray(r.parameters) ? r.parameters : [],
    interactions: Array.isArray(r.interactions) ? r.interactions : [],
    parameterMethods: Array.isArray(r.parameterMethods) ? r.parameterMethods : [],
    lastUpdated: r.lastUpdated ?? new Date().toISOString(),
  });
}

export const parametersStore = createRecordStore<ParametersDatabaseV2>({
  table: 'coach_records',
  store: 'parameters',
  area: 'libraries',
  legacyTable: 'parameters_database',
  label: 'parameter database',
  defaultValue: () => ({ ...defaultDatabase, lastUpdated: new Date().toISOString() }),
  migrate: normalizeParameters,
  split: db => splitFields(db, PARAMETER_LISTS),
  join: records => normalizeParameters(joinFields(records, PARAMETER_LISTS, defaultDatabase)),
  guardedPrefix: id => id.startsWith('p:'),
  refuseEmptying: true,
  cacheKey: 'coach_records_parameters_sb_cache',
  oldCacheKeys: [`${LEGACY_KEY}_sb_cache`],
});

export function useParametersDataV2() {
  const [data, setData, isLoading] = useRecordStore(parametersStore);

  // Tracks the latest committed-or-pending data so sequential writes within the
  // same render cycle (e.g. "Apply All" firing multiple updates synchronously)
  // each build on the previous result rather than all reading the same stale `data`.
  const pendingRef = useRef(data);
  useEffect(() => { pendingRef.current = data; }, [data]);

  const saveData = useCallback(async (newData: ParametersDatabaseV2) => {
    await setData({ ...newData, lastUpdated: new Date().toISOString() });
  }, [setData]);

  // ── Parameter CRUD ────────────────────────────────────────────────────────

  const addParameter = useCallback(async (parameter: Omit<ParameterV2, 'id' | 'createdAt'>) => {
    const newParameter: ParameterV2 = {
      ...parameter,
      id: Date.now().toString(),
      createdAt: new Date().toISOString(),
    };
    await saveData({ ...data, parameters: [...data.parameters, newParameter] });
    return newParameter;
  }, [data, saveData]);

  /** Add a parameter together with its influences and methods, in a single save */
  const createParameter = useCallback(async ({ interactions, methods, ...parameter }: NewParameterInput): Promise<ParameterV2> => {
    const base = pendingRef.current;
    const now = Date.now();
    const created: ParameterV2 = { ...parameter, id: now.toString(), createdAt: new Date(now).toISOString() };
    const pairs = new Set<string>();
    const newInteractions: ParameterInteraction[] = [];
    interactions.forEach((i) => {
      // Always stored as "contributes to"
      const [source, target] = i.direction === 'contributes_to' ? [created.id, i.targetParameterId] : [i.targetParameterId, created.id];
      if (pairs.has(`${source}|${target}`)) return;
      pairs.add(`${source}|${target}`);
      newInteractions.push({ id: `${now}_i${newInteractions.length}`, sourceParameterId: source, targetParameterId: target, direction: 'contributes_to', strength: i.strength });
    });
    const next: ParametersDatabaseV2 = {
      ...base,
      parameters: [...base.parameters, created],
      interactions: [...base.interactions, ...newInteractions],
      parameterMethods: [...base.parameterMethods, ...methods.map((m, i) => ({ ...m, id: `${now}_m${i}`, parameterId: created.id }))],
    };
    pendingRef.current = next;
    try {
      await saveData(next);
    } catch (err) {
      pendingRef.current = base;
      throw err;
    }
    return created;
  }, [saveData]);

  /** Add complete parameters with their own ids (skips ids that already exist) — e.g. the body
   *  metrics moved over from the athlete database, which keep their ids so references stay valid. */
  const importParameters = useCallback(async (parameters: ParameterV2[]): Promise<number> => {
    // Builds on the newest data (pendingRef), not this render's copy
    const base = pendingRef.current;
    const existing = new Set(base.parameters.map((p) => p.id));
    const fresh = parameters.filter((p) => !existing.has(p.id));
    const imported = new Set(base.importedBiometricIds ?? []);
    const newlyMarked = parameters.filter((p) => p.isBiometric && !imported.has(p.id));
    if (fresh.length === 0 && newlyMarked.length === 0) return 0;
    const next: ParametersDatabaseV2 = {
      ...base,
      parameters: [...base.parameters, ...fresh],
      importedBiometricIds: [...imported, ...newlyMarked.map((p) => p.id)],
    };
    pendingRef.current = next;
    await saveData(next);
    return fresh.length;
  }, [saveData]);

  /** Add many parameters in a single save — avoids stale-closure overwrites from sequential calls. */
  const addParametersBulk = useCallback(async (parameters: Array<Omit<ParameterV2, 'id' | 'createdAt'>>) => {
    const now = new Date().toISOString();
    const newParams: ParameterV2[] = parameters.map((p, i) => ({
      ...p,
      id: `${Date.now()}_${i}`,
      createdAt: now,
    }));
    await saveData({ ...data, parameters: [...data.parameters, ...newParams] });
    return newParams;
  }, [data, saveData]);

  const updateParameter = useCallback(async (id: string, updates: Partial<ParameterV2>) => {
    await saveData({
      ...data,
      parameters: data.parameters.map(p => p.id === id ? { ...p, ...updates } : p),
    });
  }, [data, saveData]);

  const deleteParameter = useCallback(async (id: string) => {
    await saveData({
      ...data,
      parameters: data.parameters.filter(p => p.id !== id),
      interactions: data.interactions.filter(i => i.sourceParameterId !== id && i.targetParameterId !== id),
      parameterMethods: data.parameterMethods.filter(m => m.parameterId !== id),
    });
  }, [data, saveData]);

  // ── Interaction CRUD ──────────────────────────────────────────────────────

  const addInteraction = useCallback(async (
    sourceParameterId: string,
    targetParameterId: string,
    direction: InteractionDirection = 'contributes_to',
    strength: InteractionStrength = 'moderate',
  ) => {
    const exists = data.interactions.some(
      i => i.sourceParameterId === sourceParameterId &&
           i.targetParameterId === targetParameterId &&
           i.direction === direction
    );
    if (exists) return;
    const newInteraction: ParameterInteraction = {
      id: Date.now().toString(),
      sourceParameterId,
      targetParameterId,
      direction,
      strength,
    };
    await saveData({ ...data, interactions: [...data.interactions, newInteraction] });
  }, [data, saveData]);

  /** Add many interactions in a single save — avoids stale-closure overwrites. */
  const addInteractionsBulk = useCallback(async (
    entries: Array<{ sourceParameterId: string; targetParameterId: string; direction: InteractionDirection; strength: InteractionStrength }>,
  ) => {
    const existing = new Set(
      data.interactions.map((i) => `${i.sourceParameterId}|${i.targetParameterId}|${i.direction}`),
    );
    const newInteractions: ParameterInteraction[] = entries
      .filter((e) => !existing.has(`${e.sourceParameterId}|${e.targetParameterId}|${e.direction}`))
      .map((e, i) => ({
        id: `${Date.now()}_${i}`,
        sourceParameterId: e.sourceParameterId,
        targetParameterId: e.targetParameterId,
        direction: e.direction,
        strength: e.strength,
      }));
    if (newInteractions.length === 0) return;
    await saveData({ ...data, interactions: [...data.interactions, ...newInteractions] });
  }, [data, saveData]);

  const updateInteraction = useCallback(async (id: string, updates: Partial<ParameterInteraction>) => {
    await saveData({
      ...data,
      interactions: data.interactions.map(i => i.id === id ? { ...i, ...updates } : i),
    });
  }, [data, saveData]);

  const removeInteraction = useCallback(async (id: string) => {
    await saveData({ ...data, interactions: data.interactions.filter(i => i.id !== id) });
  }, [data, saveData]);

  const getContributesToParameters = useCallback((sourceParameterId: string) =>
    data.interactions.filter(i => i.sourceParameterId === sourceParameterId && i.direction === 'contributes_to'),
  [data.interactions]);

  const getImprovedByParameters = useCallback((targetParameterId: string) =>
    data.interactions.filter(i => i.targetParameterId === targetParameterId && i.direction === 'contributes_to'),
  [data.interactions]);

  const getInteractionsForParameter = useCallback((parameterId: string) =>
    data.interactions.filter(i => i.sourceParameterId === parameterId || i.targetParameterId === parameterId),
  [data.interactions]);

  // ── Parameter Method CRUD ─────────────────────────────────────────────────

  const addParameterMethod = useCallback(async (parameterId: string, methodId: string, rationale?: string, evidence?: string, evidenceQuality?: string) => {
    const exists = data.parameterMethods.some(m => m.parameterId === parameterId && m.methodId === methodId);
    if (exists) return;
    const newMethod: ParameterMethodV2 = { id: Date.now().toString(), parameterId, methodId, rationale, evidence, evidenceQuality };
    await saveData({ ...data, parameterMethods: [...data.parameterMethods, newMethod] });
  }, [data, saveData]);

  /** Add multiple parameter-method links in a single save — avoids stale-closure overwrites. */
  const addParameterMethodsBulk = useCallback(async (
    entries: Array<{ parameterId: string; methodId: string; rationale?: string; evidence?: string; evidenceQuality?: string }>,
  ) => {
    const existing = new Set(
      data.parameterMethods.map((m) => `${m.parameterId}|${m.methodId}`),
    );
    const newMethods: ParameterMethodV2[] = entries
      .filter((e) => !existing.has(`${e.parameterId}|${e.methodId}`))
      .map((e, i) => ({
        id: `${Date.now()}_${i}`,
        parameterId: e.parameterId,
        methodId: e.methodId,
        rationale: e.rationale,
        evidence: e.evidence,
        evidenceQuality: e.evidenceQuality,
      }));
    if (newMethods.length === 0) return;
    await saveData({ ...data, parameterMethods: [...data.parameterMethods, ...newMethods] });
  }, [data, saveData]);

  const updateParameterMethod = useCallback(async (id: string, updates: Partial<ParameterMethodV2>) => {
    const base = pendingRef.current;
    const next = {
      ...base,
      parameterMethods: base.parameterMethods.map(m => m.id === id ? { ...m, ...updates } : m),
    };
    pendingRef.current = next;
    await saveData(next);
  }, [saveData]);

  const removeParameterMethod = useCallback(async (id: string) => {
    const base = pendingRef.current;
    const next = { ...base, parameterMethods: base.parameterMethods.filter(m => m.id !== id) };
    pendingRef.current = next;
    await saveData(next);
  }, [saveData]);

  const getMethodsForParameter = useCallback((parameterId: string) =>
    data.parameterMethods.filter(m => m.parameterId === parameterId),
  [data.parameterMethods]);

  return {
    data,
    isLoading,
    addParameter,
    createParameter,
    addParametersBulk,
    importParameters,
    updateParameter,
    deleteParameter,
    addInteraction,
    addInteractionsBulk,
    updateInteraction,
    removeInteraction,
    getInteractionsForParameter,
    getContributesToParameters,
    getImprovedByParameters,
    addParameterMethod,
    addParameterMethodsBulk,
    updateParameterMethod,
    removeParameterMethod,
    getMethodsForParameter,
    saveData,
  };
}
