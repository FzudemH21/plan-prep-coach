/**
 * outcomeLines — a performance outcome (athlete Analysis tab, Stimulus & Performance) as chart lines:
 * one line per side for a parameter recorded left / right (older values without a side get their
 * own), of one measure of the parameter.
 */
import type { ParameterValue } from '@/types/athlete';
import type { ParameterV2 } from '@/types/parametersV2';
import { goalNumberOf, seriesOfValues, valuesOfMeasure } from '@/utils/goalMeasures';
import { hasCustomMeasures, measureById } from '@/utils/parameterMeasures';

export interface OutcomeLine {
  /** Key of the line in the chart data */
  key: string;
  /** "Left" / "Right" — empty for values without a side */
  label: string;
  side?: 'L' | 'R';
  values: Array<{ day: string; recordedAt: string; num: number; text: string }>;
}

export interface OutcomeLines {
  /** The measure shown (unset = the main one) */
  measureId?: string;
  /** Its name, when the parameter has several */
  measureName?: string;
  unit: string;
  lines: OutcomeLine[];
}

/**
 * The lines of an outcome. Without a measure id: the main measure — or, when nothing was ever
 * recorded for it, the first measure that has values (otherwise the chart would just stay empty).
 */
export function outcomeLines(id: string, param: ParameterV2 | undefined, all: ParameterValue[], measureId?: string): OutcomeLines {
  let values = valuesOfMeasure(all, measureId);
  let shown = measureId;
  if (values.length === 0 && !measureId) {
    const first = seriesOfValues(param, all)[0];
    if (first) { shown = first.measureId; values = valuesOfMeasure(all, shown); }
  }
  const measure = param ? measureById(param, shown) : undefined;
  const series = seriesOfValues(param, values);
  return {
    measureId: shown,
    measureName: param && hasCustomMeasures(param) ? measure?.name : undefined,
    unit: series[0]?.unit ?? param?.unit ?? '',
    lines: series.map((s) => ({
      key: `${id}|${s.side ?? ''}`,
      label: s.side === 'L' ? 'Left' : s.side === 'R' ? 'Right' : '',
      side: s.side,
      values: s.values.flatMap((v) => {
        const num = goalNumberOf(measure, v.value);
        return num === null || Number.isNaN(num) ? [] : [{ day: v.recordedAt.slice(0, 10), recordedAt: v.recordedAt, num, text: v.value }];
      }).sort((a, b) => a.recordedAt.localeCompare(b.recordedAt)),
    })),
  };
}

/** The latest value of a line from one day to another (yyyy-MM-dd, inclusive) */
export function latestInDays(line: OutcomeLine, from: string, to: string) {
  return line.values.filter((v) => v.day >= from && v.day <= to).pop();
}
