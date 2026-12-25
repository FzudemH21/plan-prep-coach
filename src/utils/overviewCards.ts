/**
 * overviewCards — the cards of an athlete's overview: what a card shows, worked out from the athlete's
 * tests, exercises and daily check-ins. The same data and chart geometry are used on screen and in the PDF.
 */
import { format } from 'date-fns';
import { de, enUS } from 'date-fns/locale';
import type { AthleteCheckin } from '@/hooks/useAthleteCheckins';
import type { ParameterValue } from '@/types/athlete';
import type { ParameterMeasure } from '@/types/parametersV2';
import type { ChartAggregation } from '@/utils/exerciseChart';
import { parseMeasuredNumber } from '@/utils/latestParameterValue';
import { limbSymmetryIndex, parseMeasureRef } from '@/utils/parameterMeasures';
import { toParameterId } from '@/utils/parameterRef';

export type Lang = 'en' | 'de';
export type WellnessItem = 'score' | 'fatigue' | 'sleep' | 'soreness' | 'stress' | 'mood' | 'pain';

export type CardSource =
  | { type: 'param'; id: string; measureId?: string }
  /** Older body metrics (not parameters) */
  | { type: 'bio'; id: string }
  | { type: 'exercise'; name: string; metric: string; aggregation: ChartAggregation }
  | { type: 'wellness'; item: WellnessItem }
  /** A question of the daily check-in, by the reference its values are stored under */
  | { type: 'checkin'; ref: string };

export interface OverviewCard {
  id: string;
  source: CardSource;
  /** Just the number, no chart */
  numberOnly?: boolean;
  /** The coach's own goal line — unset: the target of the athlete's next scheduled test */
  goal?: string;
}

export function isOverviewCard(value: unknown): value is OverviewCard {
  const v = value as Partial<OverviewCard> | null;
  return !!v && typeof v === 'object' && typeof v.id === 'string' && !!v.source && typeof v.source.type === 'string';
}

/** The same value (an exercise can be on several cards, e.g. its 1RM and its total reps) */
export const sourceKey = (s: CardSource): string =>
  s.type === 'param' ? `param|${s.id}|${s.measureId ?? ''}`
    : s.type === 'bio' ? `bio|${s.id}`
    : s.type === 'exercise' ? `exercise|${s.name}`
    : s.type === 'wellness' ? `wellness|${s.item}` : `checkin|${s.ref}`;

const TEXT = {
  en: {
    left: 'Left', right: 'Right', goal: 'Goal', previous: 'Previous', lsi: 'LSI', noValues: 'No values yet', weekAverage: '7-day average', to: '7 days to',
    wellness: { score: 'Wellness score', fatigue: 'Energy', sleep: 'Sleep', soreness: 'Soreness', stress: 'Stress', mood: 'Mood', pain: 'Pain (highest)' },
    metric: { e1rm: 'Estimated 1RM', sum: 'Total', max: 'Max', min: 'Min', avg: 'Avg' },
  },
  de: {
    left: 'Links', right: 'Rechts', goal: 'Ziel', previous: 'Zuvor', lsi: 'LSI', noValues: 'Noch keine Werte', weekAverage: '7-Tage-Schnitt', to: '7 Tage bis',
    wellness: { score: 'Wellness-Score', fatigue: 'Energie', sleep: 'Schlaf', soreness: 'Muskelkater', stress: 'Stress', mood: 'Stimmung', pain: 'Schmerz (höchster)' },
    metric: { e1rm: 'Geschätztes 1RM', sum: 'Summe', max: 'Max.', min: 'Min.', avg: 'Ø' },
  },
} as const;
export const overviewText = (lang: Lang = 'en') => TEXT[lang];

export const cardDate = (t: number, lang: Lang = 'en'): string =>
  format(t, lang === 'de' ? 'd. MMM yyyy' : 'MMM d, yyyy', { locale: lang === 'de' ? de : enUS });

/** At most two decimals, with the decimal sign of the language */
export function cardNumber(n: number, lang: Lang = 'en'): string {
  const s = String(Math.round(n * 100) / 100);
  return lang === 'de' ? s.replace('.', ',') : s;
}
/** "121 Nm", "3/10" */
export const withCardUnit = (value: string, unit: string): string => (!unit ? value : `${value}${unit.startsWith('/') ? '' : ' '}${unit}`);

export type Side = 'L' | 'R';
/** Left and right on screen (the PDF has its own) */
export const SIDE_COLORS: Record<Side, string> = { L: 'hsl(var(--primary))', R: '#f97316' };
export interface CardPoint { t: number; v: number }
export interface CardSeries {
  side?: Side;
  points: CardPoint[];
  /** Latest value as text (also levels, pass / fail) */
  latest?: string;
  latestT?: number;
  /** The value before the latest one */
  previous?: { text: string; t: number };
  /** Since the first value; `better` only when the parameter says which direction is better */
  change?: { text: string; better?: boolean };
}
export interface CardGoal { side?: Side; value: number; text: string }
export interface CardData {
  title: string;
  /** What exactly is shown (the measure, the exercise's value) — part of the heading */
  metric?: string;
  /** How it is worked out, in small print */
  note?: string;
  unit: string;
  series: CardSeries[];
  lsi: number | null;
  goals: CardGoal[];
  /** Lowest and highest value of the chart */
  domain: [number, number];
  /** Values written on the y-axis */
  ticks: number[];
  /** The points are averages of 7 days (daily check-in) */
  weekly?: boolean;
  latestT?: number;
}

type BetterWhen = 'higher' | 'lower' | undefined;

/** Where a value sits in the chart: from 0 for tests and lifts, zoomed in for body metrics, the whole scale for scales */
type AxisMode = { kind: 'zero' } | { kind: 'zoom' } | { kind: 'scale'; min: number; max: number };

function domainOf(values: number[], axis: AxisMode): [number, number] {
  if (axis.kind === 'scale') return [Math.min(axis.min, ...values), Math.max(axis.max, ...values)];
  if (values.length === 0) return [0, 1];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  if (axis.kind === 'zoom') {
    const pad = (hi - lo || Math.abs(hi) * 0.05 || 1) * 0.2;
    return [lo - pad, hi + pad];
  }
  const span = Math.max(0, hi) - Math.min(0, lo) || 1;
  return [lo < 0 ? lo - span * 0.08 : 0, hi > 0 ? hi + span * 0.08 : 0];
}

function changeOf(points: CardPoint[], absolute: boolean, better: BetterWhen, lang: Lang): CardSeries['change'] {
  if (points.length < 2) return undefined;
  const first = points[0].v;
  const last = points[points.length - 1].v;
  const diff = last - first;
  if (!absolute && first <= 0) return undefined; // no meaningful percentage
  const n = Math.round((absolute ? diff : (diff / first) * 100) * 10) / 10;
  const sign = n > 0 ? '+' : n < 0 ? '−' : '±';
  return {
    text: `${sign}${cardNumber(Math.abs(n), lang)}${absolute ? '' : lang === 'de' ? ' %' : '%'}`,
    ...(better && n !== 0 ? { better: (n > 0) === (better === 'higher') } : {}),
  };
}

const dayOf = (recordedAt: string) => format(new Date(recordedAt), 'yyyy-MM-dd');
const noon = (day: string) => new Date(`${day}T12:00:00`).getTime();

/** The latest value of each day, oldest first */
function perDay(values: ParameterValue[]): { day: string; value: string }[] {
  const days = new Map<string, string>();
  for (const v of [...values].sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime())) days.set(dayOf(v.recordedAt), v.value);
  return [...days].map(([day, value]) => ({ day, value })).sort((a, b) => a.day.localeCompare(b.day));
}

export interface GoalTest { date: string; type: string; parameterId?: string; targetValue?: string; dismissed?: boolean }

/** "≤ 0/10" → 0, "130 Nm" → 130 */
export const goalNumber = (text: string): number | null => parseMeasuredNumber(text.replace(/^[^\d+-]+/, ''));

/** Goals of a value: the coach's own, else the target of the next scheduled test (or the last one) */
export function cardGoals(
  own: string | undefined, tests: GoalTest[], ref: { parameterId: string; measureId?: string } | null, perSide: boolean, today: string,
): CardGoal[] {
  if (own?.trim()) {
    const value = goalNumber(own);
    return value === null ? [] : [{ value, text: own.trim() }];
  }
  if (!ref) return [];
  const of = (side?: Side): CardGoal[] => {
    const matching = tests.filter((e) => {
      if (e.type !== 'test' || e.dismissed || !e.parameterId || !e.targetValue?.trim()) return false;
      const r = parseMeasureRef(e.parameterId);
      return toParameterId(r.parameterId) === ref.parameterId && !r.checkin && r.side === side
        && (r.measureId ?? 'main') === (ref.measureId ?? 'main');
    }).sort((a, b) => a.date.localeCompare(b.date));
    const test = matching.find((e) => e.date >= today) ?? matching[matching.length - 1];
    const value = test ? goalNumber(test.targetValue!) : null;
    return value === null ? [] : [{ ...(side ? { side } : {}), value, text: test.targetValue!.trim() }];
  };
  if (!perSide) return of();
  const sides = [...of('L'), ...of('R')];
  if (sides.length === 0) return of();
  // The same goal for both sides is one line
  return sides.length === 2 && sides[0].value === sides[1].value ? [{ value: sides[0].value, text: sides[0].text }] : sides;
}

/** A test, body metric or parameter */
export function valueCard(input: {
  title: string; metric?: string; values: ParameterValue[]; measure: ParameterMeasure | undefined; unit: string;
  perSide: boolean; zoomed: boolean; goals: CardGoal[]; lang?: Lang;
}): CardData {
  const { values, measure, lang = 'en' } = input;
  const kind = measure?.kind ?? 'number';
  const numeric = kind === 'number' || kind === 'scale';
  const build = (list: ParameterValue[], side?: Side): CardSeries => {
    const days = perDay(list);
    const points = numeric ? days.flatMap(({ day, value }) => {
      const v = parseMeasuredNumber(value);
      return v === null ? [] : [{ t: noon(day), v }];
    }) : [];
    const last = days[days.length - 1];
    const before = days[days.length - 2];
    const textOf = (value: string) => {
      const n = numeric ? parseMeasuredNumber(value) : null;
      return n !== null ? cardNumber(n, lang) : value;
    };
    return {
      ...(side ? { side } : {}), points,
      ...(last ? { latest: textOf(last.value), latestT: noon(last.day) } : {}),
      ...(before ? { previous: { text: textOf(before.value), t: noon(before.day) } } : {}),
      change: changeOf(points, kind === 'scale', measure?.betterWhen, lang),
    };
  };
  const sided = input.perSide && values.some((v) => v.side);
  const series = sided
    ? [build(values.filter((v) => v.side === 'L'), 'L'), build(values.filter((v) => v.side === 'R'), 'R')]
    : [build(values.filter((v) => !v.side))];
  const [l, r] = series;
  const lsi = sided && kind === 'number' && l.latestT !== undefined && l.latestT === r.latestT
    ? limbSymmetryIndex(l.points[l.points.length - 1]?.v, r.points[r.points.length - 1]?.v) : null;
  return finish({
    title: input.title, metric: input.metric, unit: input.unit, series, lsi, goals: numeric ? input.goals : [],
  }, kind === 'scale' ? { kind: 'scale', min: measure?.scaleMin ?? 0, max: measure?.scaleMax ?? 10 } : { kind: input.zoomed ? 'zoom' : 'zero' });
}

/** Latest value and the one before */
function lastTwo(points: CardPoint[], lang: Lang): Pick<CardSeries, 'latest' | 'latestT' | 'previous'> {
  const last = points[points.length - 1];
  const before = points[points.length - 2];
  return {
    ...(last ? { latest: cardNumber(last.v, lang), latestT: last.t } : {}),
    ...(before ? { previous: { text: cardNumber(before.v, lang), t: before.t } } : {}),
  };
}

/** An exercise: one value per session */
export function exerciseCard(input: {
  title: string; metric: string; unit: string; points: { t: number; value: number }[]; goals: CardGoal[]; better?: 'higher' | 'lower'; lang?: Lang;
}): CardData {
  const { lang = 'en' } = input;
  const points = input.points.map((p) => ({ t: p.t, v: p.value }));
  return finish({
    title: input.title, metric: input.metric, unit: input.unit, lsi: null, goals: input.goals,
    series: [{ points, ...lastTwo(points, lang), change: changeOf(points, false, input.better, lang) }],
  }, { kind: 'zero' });
}

const DAY = 86_400_000;
/** Daily answers as averages of 7 days, counted back from the last answer (the last 12 weeks) */
export function weeklyAverages(days: { day: string; v: number }[]): CardPoint[] {
  if (days.length === 0) return [];
  const end = Math.max(...days.map((d) => noon(d.day)));
  const weeks = new Map<number, number[]>();
  for (const d of days) {
    const back = Math.floor(Math.round((end - noon(d.day)) / DAY) / 7);
    if (back < 12) weeks.set(back, [...(weeks.get(back) ?? []), d.v]);
  }
  return [...weeks].sort((a, b) => b[0] - a[0]).map(([back, list]) => ({
    // Calendar days, not 24 hours: noon stays noon over the change to summer time
    t: new Date(new Date(end).setDate(new Date(end).getDate() - back * 7)).getTime(),
    v: Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10,
  }));
}

/** A daily check-in answer */
export function checkinCard(input: {
  title: string; unit: string; series: { side?: Side; days: { day: string; v: number }[] }[];
  scale?: { min: number; max: number }; better?: 'higher' | 'lower'; goals: CardGoal[]; lang?: Lang;
}): CardData {
  const { lang = 'en' } = input;
  const series = input.series.map(({ side, days }): CardSeries => {
    const points = weeklyAverages(days);
    return {
      ...(side ? { side } : {}), points,
      ...lastTwo(points, lang),
      change: changeOf(points, !!input.scale, input.better, lang),
    };
  });
  return finish({
    title: input.title, note: TEXT[lang].weekAverage, unit: input.unit, series, lsi: null, goals: input.goals, weekly: true,
  }, input.scale ? { kind: 'scale', ...input.scale } : { kind: 'zoom' });
}

/** Round values for the y-axis: the widest steps (1, 2, 5, 10 …) with at least three of them */
export function axisTicks([min, max]: [number, number]): number[] {
  const span = max - min;
  if (!(span > 0)) return [min];
  for (let exp = Math.ceil(Math.log10(span)); ; exp--) {
    for (const base of [5, 2, 1]) {
      const step = base * 10 ** exp;
      const from = Math.ceil(min / step - 1e-9);
      const to = Math.floor(max / step + 1e-9);
      if (to - from >= 2) return Array.from({ length: to - from + 1 }, (_, i) => Number(((from + i) * step).toPrecision(12)));
    }
  }
}

function finish(data: Omit<CardData, 'domain' | 'ticks' | 'latestT'>, axis: AxisMode): CardData {
  const times = data.series.flatMap((s) => (s.latestT === undefined ? [] : [s.latestT]));
  const values = [...data.series.flatMap((s) => s.points.map((p) => p.v)), ...data.goals.map((g) => g.value)];
  const domain = domainOf(values, axis);
  const middle = (domain[0] + domain[1]) / 2;
  // A scale shows its ends (and the middle, when it is a whole number)
  const ticks = axis.kind === 'scale' ? [domain[0], ...(Number.isInteger(middle) ? [middle] : []), domain[1]] : axisTicks(domain);
  return { ...data, domain, ticks, ...(times.length ? { latestT: Math.max(...times) } : {}) };
}

const WELLNESS_FIELD = {
  fatigue: 'wellnessFatigue', sleep: 'wellnessSleep', soreness: 'wellnessSoreness', stress: 'wellnessStress', mood: 'wellnessMood',
} as const;
const WELLNESS_FIELDS = Object.values(WELLNESS_FIELD);

/** The daily values of a wellness item; pain: the highest of the day, a check-in without pain is 0 */
export function wellnessDays(checkins: AthleteCheckin[], item: WellnessItem): { day: string; v: number }[] {
  return checkins.flatMap((c) => {
    if (item === 'pain') return [{ day: c.date, v: c.hasPain ? Math.max(0, ...c.painAreas.map((a) => a.severity)) : 0 }];
    const values = (item === 'score' ? WELLNESS_FIELDS : [WELLNESS_FIELD[item]]).map((f) => c[f]).filter((v): v is number => v !== null);
    return values.length ? [{ day: c.date, v: values.reduce((a, b) => a + b, 0) / values.length }] : [];
  });
}

// ── Chart ──

export interface MiniChart {
  lines: { side?: Side; dots: { x: number; y: number; t: number; v: number }[] }[];
  goals: { side?: Side; y: number }[];
  ticks: { y: number; label: string }[];
  /** Where the chart starts, right of the y-axis values */
  left: number;
  /** First and last day (the only dates written under the chart) */
  first: number;
  last: number;
}

/** Positions in a box of w × h, true to time; null when there is nothing to draw */
export function miniChart(data: CardData, w: number, h: number, opts: { pad?: number; charWidth?: number; lang?: Lang } = {}): MiniChart | null {
  const { pad = 6, charWidth = 5.4, lang = 'en' } = opts;
  const times = data.series.flatMap((s) => s.points.map((p) => p.t));
  if (times.length === 0) return null;
  const first = Math.min(...times);
  const last = Math.max(...times);
  const [min, max] = data.domain;
  const labels = data.ticks.map((v) => cardNumber(v, lang));
  const left = Math.ceil(Math.max(...labels.map((l) => l.length)) * charWidth) + 5;
  const x = (t: number) => (first === last ? (left + w) / 2 : left + pad + ((t - first) / (last - first)) * (w - left - 2 * pad));
  const y = (v: number) => (max === min ? h / 2 : h - pad - ((v - min) / (max - min)) * (h - 2 * pad));
  return {
    lines: data.series.map((s) => ({ ...(s.side ? { side: s.side } : {}), dots: s.points.map((p) => ({ x: x(p.t), y: y(p.v), t: p.t, v: p.v })) })),
    goals: data.goals.map((g) => ({ ...(g.side ? { side: g.side } : {}), y: y(g.value) })),
    ticks: data.ticks.map((v, i) => ({ y: y(v), label: labels[i] })),
    left,
    first, last,
  };
}
