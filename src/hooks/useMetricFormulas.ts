/**
 * useMetricFormulas — the coach's own formulas for the exercise charts (utils/metricFormula), for
 * every athlete and, in an organization, every coach. One row per formula (coach_records, store
 * "metric_formulas", id "_f:<id>" — the "_" keeps it out of "Recent changes").
 */
import { useCallback, useMemo } from 'react';
import { createRecordStore, useRecordStore } from '@/lib/recordStore';
import { joinMap, splitMap } from '@/lib/recordSplit';
import { isMetricFormula, type MetricFormula } from '@/utils/metricFormula';

type FormulaIndex = Record<string, MetricFormula>;
const PREFIX = '_f:';

function normalize(raw: unknown): FormulaIndex {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter((e): e is [string, MetricFormula] => isMetricFormula(e[1])));
}

const metricFormulasStore = createRecordStore<FormulaIndex>({
  table: 'coach_records',
  store: 'metric_formulas',
  label: 'chart formulas',
  area: 'athletes',
  sharedMayBeEmpty: true,
  defaultValue: () => ({}),
  migrate: normalize,
  split: data => splitMap(data, PREFIX),
  join: records => normalize(joinMap(records, PREFIX)),
  guardedPrefix: id => id.startsWith(PREFIX),
  maxRemovalsPerSave: 1,
  cacheKey: 'coach_records_metric_formulas_sb_cache',
});

export function useMetricFormulas() {
  const [index, save] = useRecordStore(metricFormulasStore);
  const formulas = useMemo(() => Object.values(index).sort((a, b) => a.name.localeCompare(b.name)), [index]);

  // Both build on the newest data; recordStore tells the coach when something wasn't saved
  const saveFormula = useCallback(async (formula: MetricFormula): Promise<boolean> => {
    try {
      await save({ ...metricFormulasStore.getState().data, [formula.id]: formula });
      return true;
    } catch (err) {
      console.error('[formulas] not saved', err);
      return false;
    }
  }, [save]);

  const deleteFormula = useCallback(async (id: string): Promise<boolean> => {
    const { [id]: _removed, ...rest } = metricFormulasStore.getState().data;
    try {
      await save(rest);
      return true;
    } catch (err) {
      console.error('[formulas] not deleted', err);
      return false;
    }
  }, [save]);

  return { formulas, saveFormula, deleteFormula };
}
