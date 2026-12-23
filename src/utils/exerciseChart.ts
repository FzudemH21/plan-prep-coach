/**
 * Which value the chart of an exercise shows (Performance tab → Exercise Metrics).
 * The coach's last choice for this exercise and athlete is remembered; without one it starts with
 * something useful instead of an empty 1RM chart.
 */
export type ChartAggregation = 'max' | 'min' | 'avg' | 'sum';

/** The estimated 1RM — other metrics are a parameter name or a formula (utils/metricFormula) */
export const E1RM_METRIC = 'e1rm';

export interface ExerciseChartChoice {
  metric: string;
  aggregation: ChartAggregation;
  /** When it was chosen (ISO) */
  at: string;
}

const AGGREGATIONS: readonly string[] = ['max', 'min', 'avg', 'sum'];

export function isChartChoice(value: unknown): value is ExerciseChartChoice {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<ExerciseChartChoice>;
  return typeof v.metric === 'string' && typeof v.at === 'string'
    && typeof v.aggregation === 'string' && AGGREGATIONS.includes(v.aggregation);
}

/** Exercise names are compared without capitalisation / outer spaces */
export const exerciseChartKey = (exerciseName: string) => exerciseName.trim().toLowerCase();

const isRepsParam = (name: string) =>
  /^(reps?|repetitions?|wdh|wiederholung(en)?)\b/i.test(name.trim()) && !/reserve|rir/i.test(name);
/** Adds up over the sets to a volume (jumps, contacts, metres): offered as an own entry "Total …" */
export const hasTotal = (name: string) =>
  isRepsParam(name) || /^(jumps|spr(u|ü)nge|(foot |ground )?contacts|(boden)?kontakte|distance|distanz)\b/i.test(name.trim());
/** Effort, rest and tempo say little on their own — not the first thing to chart */
const isSideParam = (name: string) => /\b(rir|rpe|rest|pause|tempo)\b|reserve/i.test(name);

const TOTAL = 'total:';
/** The entry of the value list: a parameter, or its total over all sets */
export const metricOption = (metric: string, aggregation: ChartAggregation): string =>
  (aggregation === 'sum' && hasTotal(metric) ? TOTAL + metric : metric);
export const totalOption = (name: string) => TOTAL + name;
/** What picking an entry shows; a plain value starts with its best */
export const choiceOfOption = (option: string): { metric: string; aggregation: ChartAggregation } =>
  (option.startsWith(TOTAL) ? { metric: option.slice(TOTAL.length), aggregation: 'sum' } : { metric: option, aggregation: 'max' });

export function newestChoice(choices: (ExerciseChartChoice | undefined)[]): ExerciseChartChoice | undefined {
  return choices.reduce<ExerciseChartChoice | undefined>(
    (best, c) => (c && (!best || c.at > best.at) ? c : best), undefined);
}

/**
 * 1. what was chosen for this athlete, 2. the 1RM when it is set up, 3. what was chosen for another
 * athlete, 4. total reps, or the first logged number. A choice whose value isn't there is skipped.
 */
export function startingChart(input: {
  own?: ExerciseChartChoice;
  others?: ExerciseChartChoice;
  hasE1RM: boolean;
  numericParams: string[];
  /** Formulas that can be worked out here (only shown when chosen) */
  formulaMetrics?: string[];
}): { metric: string; aggregation: ChartAggregation } {
  const { own, others, hasE1RM, numericParams, formulaMetrics = [] } = input;
  const usable = (c?: ExerciseChartChoice) =>
    !!c && (c.metric === E1RM_METRIC ? hasE1RM : numericParams.includes(c.metric) || formulaMetrics.includes(c.metric));
  if (own && usable(own)) return { metric: own.metric, aggregation: own.aggregation };
  if (hasE1RM) return { metric: E1RM_METRIC, aggregation: 'max' };
  if (others && usable(others)) return { metric: others.metric, aggregation: others.aggregation };
  const first = numericParams.find(isRepsParam) ?? numericParams.find(hasTotal) ?? numericParams.find(p => !isSideParam(p)) ?? numericParams[0];
  return first ? { metric: first, aggregation: hasTotal(first) ? 'sum' : 'max' } : { metric: E1RM_METRIC, aggregation: 'max' };
}
