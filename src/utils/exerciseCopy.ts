/**
 * Copy / paste of a single exercise in the Master Planner (plan wizard and athlete calendar).
 *
 * The copy keeps the values the exercise shows where it was copied (Periodization Table + its own
 * edits) as its own values, so the pasted exercise shows exactly the same in whatever week it lands.
 * It is also pinned to the periodization session it took its values from ("Values from"): pinned
 * exercises don't count in a method's automatic session order, so pasting never shifts which
 * session the other exercises of that method take their values from.
 */
import type { ExerciseDistribution } from '@/types/microcycle-planning';

/** The copied exercise, with the values it shows on its day as its own values */
export function makeExerciseCopy(
  exercise: ExerciseDistribution,
  resolvedParams: Record<string, string | number>,
  sessionSlot: number,
): ExerciseDistribution {
  // An exercise from the toolbox has only its own values (adhocPlannedParams) — the session view,
  // the Master Planner and the athlete app all read them there; no Periodization Table edits
  if (exercise.parameterSource === 'toolbox') {
    const { parameterOverrides: _ignored, ...rest } = exercise;
    const own = { ...(exercise.adhocPlannedParams ?? {}), ...resolvedParams };
    return { ...rest, ...(Object.keys(own).length > 0 ? { adhocPlannedParams: own } : {}) };
  }
  const values = { ...resolvedParams };
  const hasValues = Object.keys(values).length > 0;
  return {
    ...exercise,
    methodSessionSlot: Number.isInteger(sessionSlot) && sessionSlot >= 0 ? sessionSlot : 0,
    ...(hasValues ? { parameterOverrides: values } : {}),
  };
}

/**
 * The distribution with the copied exercise added at the end of a section (sectionId '' = a
 * session without sections). The copy stands alone: no superset.
 */
export function pasteExerciseInto<T extends ExerciseDistribution>(
  distribution: T[],
  copied: ExerciseDistribution,
  dayDate: string,
  sessionIndex: number,
  sectionId: string,
): T[] {
  const targetSectionId = sectionId || undefined;
  const inTarget = distribution.filter(ex =>
    ex.dayDate === dayDate && ex.sessionIndex === sessionIndex && (ex.sectionId || undefined) === targetSectionId);
  const nextOrder = inTarget.length > 0 ? Math.max(...inTarget.map(ex => ex.order ?? 0)) + 1 : 0;
  const { supersetId: _ss, supersetRestAfter: _ra, supersetRestBetween: _rb, ...rest } = copied;
  const pasted = {
    ...rest,
    id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    dayDate,
    sessionIndex,
    sectionId: targetSectionId,
    order: nextOrder,
  } as T;
  return [...distribution, pasted];
}
