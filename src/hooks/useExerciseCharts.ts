/**
 * useExerciseCharts — the value each exercise's chart shows for an athlete (Exercise Metrics),
 * remembered for every coach of the athlete. Stored with the athlete's other view settings
 * (athleteOverviewStore, one row per athlete), so no table of its own.
 */
import { useCallback, useState } from 'react';
import { useRecordStore } from '@/lib/recordStore';
import { useDataScope } from '@/hooks/useDataScope';
import { athleteOverviewStore } from '@/hooks/useAthleteOverviewLayout';
import { exerciseChartKey, newestChoice, type ChartAggregation, type ExerciseChartChoice } from '@/utils/exerciseChart';

export function useExerciseCharts(athleteId: string) {
  const [index] = useRecordStore(athleteOverviewStore);
  const { canEdit } = useDataScope('athletes');
  // What was picked on this page: also works while loading and for coaches who may only view
  const [picked, setPicked] = useState<Record<string, ExerciseChartChoice>>({});

  const chartChoices = useCallback((exerciseName: string) => {
    const key = exerciseChartKey(exerciseName);
    return {
      own: newestChoice([index[athleteId]?.exerciseCharts?.[key], picked[`${athleteId}|${key}`]]),
      others: newestChoice(Object.entries(index)
        .filter(([id]) => id !== athleteId)
        .map(([, layout]) => layout.exerciseCharts?.[key])),
    };
  }, [index, picked, athleteId]);

  const chooseChart = useCallback((exerciseName: string, metric: string, aggregation: ChartAggregation) => {
    const key = exerciseChartKey(exerciseName);
    const choice: ExerciseChartChoice = { metric, aggregation, at: new Date().toISOString() };
    setPicked(prev => ({ ...prev, [`${athleteId}|${key}`]: choice }));
    const state = athleteOverviewStore.getState();
    if (!canEdit || state.status !== 'loaded') return;
    const layout = state.data[athleteId];
    void athleteOverviewStore.save({
      ...state.data,
      [athleteId]: { ...layout, exerciseCharts: { ...layout?.exerciseCharts, [key]: choice } },
    }).catch(err => console.error('[exercise charts] choice not saved', err));
  }, [athleteId, canEdit]);

  return { chartChoices, chooseChart };
}
