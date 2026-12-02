/**
 * Where an exercise's own values live — one rule for the Master Planner (wizard and athlete
 * calendar), the session view and the athlete app sync:
 * - added from the toolbox (parameterSource 'toolbox'): its own values, adhocPlannedParams
 * - from the Periodization Table: its edits over the table, parameterOverrides
 */
import type { ExerciseDistribution } from '@/types/microcycle-planning';

/** The exercise with these values changed (`undefined` removes the exercise's own value) */
export function withExerciseValueChanges<T extends Pick<ExerciseDistribution, 'parameterSource' | 'adhocPlannedParams' | 'parameterOverrides'>>(
  exercise: T,
  changes: Record<string, string | number | undefined>,
): T {
  const apply = (base: Record<string, string | number> | undefined) => {
    const next: Record<string, string | number> = { ...(base ?? {}) };
    Object.entries(changes).forEach(([key, value]) => {
      if (value === undefined) delete next[key];
      else next[key] = value;
    });
    return next;
  };
  return exercise.parameterSource === 'toolbox'
    ? { ...exercise, adhocPlannedParams: apply(exercise.adhocPlannedParams) }
    : { ...exercise, parameterOverrides: apply(exercise.parameterOverrides) };
}
