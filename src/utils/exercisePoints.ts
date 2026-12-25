/** exercisePoints — an exercise's logged value per session, for the exercise chart and the overview */
import type { ExerciseSession } from '@/hooks/useExerciseMetrics';
import { E1RM_METRIC, type ChartAggregation } from '@/utils/exerciseChart';
import { aggregate, formulaIdOf, sessionValue, type MetricFormula } from '@/utils/metricFormula';

export function exercisePoints(
  sessions: ExerciseSession[],
  choice: { metric: string; aggregation: ChartAggregation },
  formulas: MetricFormula[],
  units: Record<string, string>,
): { t: number; value: number }[] {
  const { metric, aggregation } = choice;
  const formulaId = formulaIdOf(metric);
  const formula = formulaId ? formulas.find(f => f.id === formulaId) : undefined;
  if (formulaId && !formula) return [];
  const valueOf = (s: ExerciseSession): number | null => {
    if (metric === E1RM_METRIC) return s.e1rm;
    if (formula) return sessionValue(formula, s.sets, units, aggregation);
    const values = s.sets.filter(set => set.completed)
      .map(set => parseFloat(set.values[metric] ?? '')).filter(v => !isNaN(v));
    return values.length ? aggregate(values, aggregation) : null;
  };
  return sessions.flatMap(s => {
    const value = valueOf(s);
    return value === null ? [] : [{
      t: new Date(s.date + 'T12:00:00').getTime(),
      value: parseFloat(value.toFixed(metric === E1RM_METRIC ? 1 : 2)),
    }];
  });
}
