/**
 * useOverviewCards — works out what the cards of an athlete's overview show and which values can be
 * added. Exercises and daily check-ins are only loaded when a card needs them (or while choosing).
 */
import { useCallback, useMemo } from 'react';
import { format } from 'date-fns';
import type { AthleteConnection } from '@/hooks/useAthleteConnections';
import { useAthleteCheckins } from '@/hooks/useAthleteCheckins';
import { useCalendarEvents } from '@/hooks/useCalendarEvents';
import { useExerciseCharts } from '@/hooks/useExerciseCharts';
import { useExerciseMetrics } from '@/hooks/useExerciseMetrics';
import { useMetricFormulas } from '@/hooks/useMetricFormulas';
import type { AthleteBiometric, AthletePerformanceParameter, BiometricDefinition, CustomMetricBlockConfig, ParameterValue } from '@/types/athlete';
import type { ParameterV2 } from '@/types/parametersV2';
import { E1RM_METRIC, choiceOfOption, hasTotal, metricOption, startingChart, totalOption, type ChartAggregation } from '@/utils/exerciseChart';
import { exercisePoints } from '@/utils/exercisePoints';
import { allValuesOf, goalUnit, valuesOfMeasure } from '@/utils/goalMeasures';
import { parseMeasuredNumber } from '@/utils/latestParameterValue';
import { formulaIdOf, formulaMetric, paramsOf, usesSets } from '@/utils/metricFormula';
import {
  cardGoals, checkinCard, exerciseCard, overviewText, sourceKey, valueCard, wellnessDays,
  type CardData, type CardSource, type Lang, type OverviewCard, type WellnessItem,
} from '@/utils/overviewCards';
import { hasCustomMeasures, measureById, measureRef, metricRefOf, monitoringRefsOf, monitoringSideOf, parameterMeasures } from '@/utils/parameterMeasures';

export interface CardOption { key: string; label: string; source: CardSource }
export interface CardOptionGroup { label: string; options: CardOption[] }

const WELLNESS_ITEMS: WellnessItem[] = ['score', 'fatigue', 'sleep', 'soreness', 'stress', 'mood', 'pain'];

export function useOverviewCards(input: {
  athleteId: string;
  connection: AthleteConnection | undefined;
  parameters: ParameterV2[];
  tracked: AthletePerformanceParameter[];
  biometrics: { ab: AthleteBiometric; def: BiometricDefinition }[];
  reported: Map<string, ParameterValue[]>;
  cards: OverviewCard[];
  /** Cards are being chosen: load everything there is to choose from */
  choosing: boolean;
}) {
  const { athleteId, connection, parameters, tracked, biometrics, reported, cards, choosing } = input;
  const needs = (type: CardSource['type']) => choosing || cards.some(c => c.source.type === type);
  const needsExercises = needs('exercise');
  const { exercises, loading: exercisesLoading, paramTags, getExerciseHistory } = useExerciseMetrics(needsExercises ? connection?.id ?? null : null);
  const { checkins, loading: checkinsLoading } = useAthleteCheckins(needs('wellness') ? connection?.id ?? null : null);
  const { formulas } = useMetricFormulas();
  const { chartChoices } = useExerciseCharts(athleteId);
  const { getEventsForAthlete } = useCalendarEvents();
  const tests = getEventsForAthlete(athleteId);

  const questions = useMemo(() => (connection?.profileData?.monitoringConfig?.blocks ?? []).flatMap((b): CustomMetricBlockConfig[] =>
    (b.type === 'custom_metric' && b.enabled && b.config && b.config.inputType !== 'levels' ? [b.config] : [])), [connection]);

  /** What the chart of an exercise can show */
  const exerciseMetrics = useCallback((name: string) => {
    const entry = exercises.find(e => e.name === name);
    if (!entry) return null;
    const sessions = getExerciseHistory(name);
    const numeric = entry.allParamNames.filter(p => sessions.some(s => s.sets.some(set => !isNaN(parseFloat(set.values[p] ?? '')))));
    const usable = formulas.filter(f => paramsOf(f).every(p => numeric.includes(p)));
    return { entry, sessions, numeric, usable, hasE1RM: !!paramTags[name] };
  }, [exercises, getExerciseHistory, formulas, paramTags]);

  const metricLabel = useCallback((metric: string, aggregation: ChartAggregation, lang: Lang = 'en') => {
    const t = overviewText(lang).metric;
    if (metric === E1RM_METRIC) return t.e1rm;
    const formulaId = formulaIdOf(metric);
    if (formulaId) {
      const f = formulas.find(x => x.id === formulaId);
      return f ? `${usesSets(f) ? '' : `${t[aggregation]} `}${f.name}` : '';
    }
    return `${t[aggregation]} ${metric}`;
  }, [formulas]);

  /** Options of an exercise card's value (edit mode) */
  const metricOptions = useCallback((name: string): { value: string; label: string }[] => {
    const m = exerciseMetrics(name);
    if (!m) return [];
    return [
      ...(m.hasE1RM ? [{ value: E1RM_METRIC, label: overviewText().metric.e1rm }] : []),
      ...m.numeric.filter(hasTotal).map(p => ({ value: totalOption(p), label: `Total ${p}` })),
      ...m.numeric.map(p => ({ value: p, label: `Max ${p}` })),
      ...m.usable.map(f => ({ value: formulaMetric(f.id), label: f.name })),
    ];
  }, [exerciseMetrics]);

  const options = useMemo((): CardOptionGroup[] => {
    if (!choosing) return [];
    const taken = new Set(cards.filter(c => c.source.type !== 'exercise').map(c => sourceKey(c.source)));
    const option = (label: string, source: CardSource): CardOption[] => (taken.has(sourceKey(source)) ? [] : [{ key: sourceKey(source), label, source }]);
    const ofParams = (biometric: boolean) => tracked.flatMap(pp => {
      const p = parameters.find(x => x.id === pp.athleticismParameterId);
      if (!p || !!p.isBiometric !== biometric) return [];
      return parameterMeasures(p).flatMap((m, i) => option(hasCustomMeasures(p) ? `${p.name} · ${m.name}` : p.name,
        { type: 'param', id: p.id, ...(i > 0 ? { measureId: m.id } : {}) }));
    });
    const byLabel = (list: CardOption[]) => list.sort((a, b) => a.label.localeCompare(b.label));
    return [
      { label: 'Tests', options: byLabel(ofParams(false)) },
      { label: 'Body metrics', options: byLabel([...ofParams(true), ...biometrics.flatMap(({ def }) => option(def.name, { type: 'bio', id: def.id }))]) },
      {
        label: 'Exercises',
        options: exercises.map(e => {
          const m = exerciseMetrics(e.name)!;
          const start = startingChart({ ...chartChoices(e.name), hasE1RM: m.hasE1RM, numericParams: m.numeric, formulaMetrics: m.usable.map(f => formulaMetric(f.id)) });
          return { key: `exercise|${e.name}`, label: e.name, source: { type: 'exercise' as const, name: e.name, ...start } };
        }),
      },
      {
        label: 'Daily check-in',
        options: connection?.monitoringEnabled || checkins.length > 0 ? [
          ...questions.flatMap(q => option(q.parameterName, { type: 'checkin', ref: metricRefOf(q) })),
          ...WELLNESS_ITEMS.flatMap(item => option(overviewText().wellness[item], { type: 'wellness', item })),
        ] : [],
      },
    ].filter(g => g.options.length > 0);
  }, [choosing, cards, tracked, parameters, biometrics, exercises, exerciseMetrics, chartChoices, connection, checkins.length, questions]);

  /** null: the value isn't tracked for the athlete any more; 'loading': not loaded yet */
  const cardData = (card: OverviewCard, lang: Lang = 'en'): CardData | null | 'loading' => {
    const s = card.source;
    const today = format(new Date(), 'yyyy-MM-dd');
    const ownGoals = cardGoals(card.goal, tests, null, false, today);
    if (s.type === 'param') {
      const param = parameters.find(p => p.id === s.id);
      const pp = tracked.find(x => x.athleticismParameterId === s.id);
      const measure = param && measureById(param, s.measureId);
      if (!param || !pp || !measure) return null;
      const values = ([undefined, 'L', 'R'] as const).flatMap(side => {
        const own = valuesOfMeasure(allValuesOf(pp), s.measureId, side).filter(v => side || !v.side);
        const ids = new Set(own.map(v => v.id));
        const extra = (reported.get(measureRef(s.id, s.measureId, side)) ?? []).filter(v => !ids.has(v.id)).map(v => (side ? { ...v, side } : v));
        return [...own, ...extra];
      });
      return valueCard({
        title: param.name, metric: hasCustomMeasures(param) ? measure.name : undefined, values, measure,
        unit: goalUnit(measure, undefined, param.unit ?? ''), perSide: !!param.perSide, zoomed: !!param.isBiometric,
        goals: cardGoals(card.goal, tests, { parameterId: s.id, measureId: s.measureId }, !!param.perSide, today), lang,
      });
    }
    if (s.type === 'bio') {
      const found = biometrics.find(b => b.def.id === s.id);
      if (!found) return null;
      const ids = new Set(found.ab.values.map(v => v.id));
      return valueCard({
        title: found.def.name, values: [...found.ab.values, ...(reported.get(`bio:${s.id}`) ?? []).filter(v => !ids.has(v.id))].map(v => ({ ...v, side: undefined })),
        measure: undefined, unit: found.def.unit ?? '', perSide: false, zoomed: true, goals: ownGoals, lang,
      });
    }
    if (s.type === 'exercise') {
      if (exercisesLoading) return 'loading';
      const m = exerciseMetrics(s.name);
      const units = m?.entry.allParamUnits ?? {};
      const weight = paramTags[s.name]?.weightParam;
      return exerciseCard({
        title: s.name, metric: metricLabel(s.metric, s.aggregation, lang),
        unit: (s.metric === E1RM_METRIC ? (weight ? units[weight] : '') : units[s.metric]) ?? '',
        points: m ? exercisePoints(m.sessions, s, formulas, units) : [], goals: ownGoals, lang,
        // More weight is better; for totals (volume) and own formulas that depends on the plan
        better: s.metric === E1RM_METRIC ? 'higher' : undefined,
      });
    }
    if (s.type === 'wellness') {
      if (checkinsLoading) return 'loading';
      const pain = s.item === 'pain';
      return checkinCard({
        title: overviewText(lang).wellness[s.item], unit: pain ? '/10' : '/5', scale: pain ? { min: 0, max: 10 } : { min: 1, max: 5 },
        better: pain ? 'lower' : 'higher', series: [{ days: wellnessDays(checkins, s.item) }], goals: ownGoals, lang,
      });
    }
    const q = questions.find(x => metricRefOf(x) === s.ref);
    if (!q) return null;
    const answers = monitoringRefsOf(q).flatMap(ref => (reported.get(ref) ?? []).map(v => ({ ...v, side: monitoringSideOf(ref) })))
      .sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
    const daysOf = (side?: 'L' | 'R') => {
      const days = new Map<string, number>();
      for (const v of answers) {
        const n = parseMeasuredNumber(v.value);
        if (v.side === side && n !== null) days.set(format(new Date(v.recordedAt), 'yyyy-MM-dd'), n);
      }
      return [...days].map(([day, v]) => ({ day, v }));
    };
    const sided = !!q.perSide && answers.some(v => v.side);
    const param = parameters.find(p => p.id === q.parameterId);
    const scaleMax = q.scaleMax ?? 10;
    return checkinCard({
      title: q.parameterName, unit: q.inputType === 'scale' ? `/${scaleMax}` : q.parameterUnit ?? '',
      ...(q.inputType === 'scale' ? { scale: { min: q.scaleMin ?? 0, max: scaleMax } } : {}),
      better: param ? measureById(param, q.measureId)?.betterWhen : undefined,
      series: sided ? [{ side: 'L', days: daysOf('L') }, { side: 'R', days: daysOf('R') }] : [{ days: daysOf() }],
      goals: ownGoals, lang,
    });
  };

  return {
    cardData, options, metricOptions,
    optionsLoading: choosing && (exercisesLoading || checkinsLoading),
    metricOption, choiceOfOption,
  };
}
