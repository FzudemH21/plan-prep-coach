/**
 * metricSeries — a tracked parameter's values split into series for the Progress views (coach
 * mobile, athlete app): the main series, each side of a parameter recorded per side, and each
 * further measure. A per-side parameter always has a Left and a Right series (so a value can be
 * added to either side); values without a side only get a series of their own when there are any.
 */
import type { ParameterV2 } from '@/types/parametersV2';
import { goalUnit, seriesOfValues, type MeasuredValue } from '@/utils/goalMeasures';
import { hasCustomMeasures, measureById, parameterMeasures } from '@/utils/parameterMeasures';

export interface MetricSeries<V> {
  key: string;
  /** "Left", "Pain · Right" … — empty for the only series of a plain parameter */
  label: string;
  unit: string;
  measureId?: string;
  side?: 'L' | 'R';
  values: V[];
}

type Shown = { value: string; recordedAt: string };

export const seriesKey = (measureId?: string, side?: 'L' | 'R'): string => `${measureId ?? ''}|${side ?? ''}`;
export const MAIN_SERIES_KEY = seriesKey();

const sideRank = (side?: 'L' | 'R') => (side === 'L' ? 1 : side === 'R' ? 2 : 0);

export function metricSeriesOf<V extends MeasuredValue>(param: ParameterV2 | undefined, values: V[]): MetricSeries<V>[] {
  const mainUnit = goalUnit(param ? measureById(param, undefined) : undefined, undefined, param?.unit ?? '');
  const series: MetricSeries<V>[] = seriesOfValues(param, values).map((s) => ({ ...s, key: seriesKey(s.measureId, s.side) }));
  if (param?.perSide) {
    for (const side of ['L', 'R'] as const) {
      if (!series.some((s) => !s.measureId && s.side === side)) {
        series.push({ key: seriesKey(undefined, side), label: side === 'L' ? 'Left' : 'Right', unit: mainUnit, side, values: [] });
      }
    }
  }
  if (series.length === 0) series.push({ key: MAIN_SERIES_KEY, label: '', unit: mainUnit, values: [] });
  // The main measure first (values without a side, then left, right), then the other measures
  const measures = param ? parameterMeasures(param) : [];
  const order = (s: MetricSeries<V>) => Math.max(0, measures.findIndex((m) => m.id === (s.measureId ?? measures[0]?.id))) * 3 + sideRank(s.side);
  series.sort((a, b) => (a.measureId ? order(a) : sideRank(a.side)) - (b.measureId ? order(b) : sideRank(b.side)));
  // The main series needs a name once there are others
  const main = series.find((s) => s.key === MAIN_SERIES_KEY);
  if (main && series.length > 1) {
    main.label = param && hasCustomMeasures(param) ? (measureById(param, undefined)?.name ?? 'Main') : 'No side';
  }
  return series;
}

export function latestOfValues<V extends Shown>(values: V[]): V | undefined {
  return values.reduce<V | undefined>((a, b) => (!a || b.recordedAt > a.recordedAt ? b : a), undefined);
}

export function withUnit(value: string, unit: string | null | undefined): string {
  if (!unit) return value;
  return unit.startsWith('/') ? `${value}${unit}` : `${value} ${unit}`;
}

/** The list's value: "9 / 11 cm" (latest left / right) for a per-side parameter, else the latest value */
export function metricLatest<V extends Shown>(series: MetricSeries<V>[], perSide?: boolean): { text: string; recordedAt: string } | null {
  if (perSide) {
    const sideSeries = (side: 'L' | 'R') => series.find((s) => !s.measureId && s.side === side);
    const l = latestOfValues(sideSeries('L')?.values ?? []);
    const r = latestOfValues(sideSeries('R')?.values ?? []);
    if (l || r) {
      const recordedAt = [l, r].filter((x): x is V => !!x).map((x) => x.recordedAt).sort().pop() ?? '';
      return { text: withUnit(`${l?.value ?? '–'} / ${r?.value ?? '–'}`, sideSeries('L')?.unit), recordedAt };
    }
  }
  for (const s of series) {
    const v = latestOfValues(s.values);
    if (v) return { text: withUnit(v.value, s.unit), recordedAt: v.recordedAt };
  }
  return null;
}
