// Athlete Progress tab — three inner tabs (Body Metrics / Performance / Exercises)
// Each tab has a search bar + list → inline detail drill-down (no Sheets).
// Mobile-first, 390px design.

import { parseMeasuredNumber } from '@/utils/latestParameterValue';
import { useState, useMemo, useEffect } from 'react';
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer,
} from 'recharts';
import { Input } from '@/components/ui/input';
import {
  Loader2, ChevronRight, ChevronDown, ChevronUp,
  ChevronLeft, Trophy, Search,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { format, parseISO } from 'date-fns';
import { timeAxisProps, timeLabel } from '@/utils/timeAxis';
import { useAthleteExerciseMetrics } from '@/hooks/useAthleteExerciseMetrics';
import { epley1RM, type ExerciseSession, type ExerciseEntry, type ParamTags } from '@/hooks/useExerciseMetrics';
import type { AthleteConnection } from '@/hooks/useAthleteApp';
import type { MetricsSnapshotItem } from '@/hooks/useAthleteConnections';
import { supabase } from '@/lib/supabase';
import { parseMeasureRef } from '@/utils/parameterMeasures';
import { toParameterId } from '@/utils/parameterRef';
import { MAIN_SERIES_KEY, metricLatest, seriesKey, withUnit, type MetricSeries } from '@/utils/metricSeries';
import { SeriesChips } from '@/components/progress/SeriesChips';

// ── Types ─────────────────────────────────────────────────────────────────────

type Section = 'body' | 'performance' | 'exercises';
type DateRangeKey = '3M' | '6M' | '1Y' | 'All';

/** A value as shown: the coach's (from the metrics snapshot) or the athlete's own test result */
type ShownValue = { value: string; recordedAt: string; mine?: boolean; measureId?: string; side?: 'L' | 'R' };
/** `series`: Left / Right / other measures of the parameter — always at least one */
type ShownItem = Omit<MetricsSnapshotItem, 'values' | 'series'> & { series: MetricSeries<ShownValue>[] };

/** The coach's series (snapshot) with the athlete's own results added to the matching one */
function toShownItem(item: MetricsSnapshotItem, own: ShownValue[]): ShownItem {
  const fromSnapshot = !!item.series;
  const series: MetricSeries<ShownValue>[] = item.series
    ? item.series.map(s => ({ key: seriesKey(s.measureId, s.side), label: s.label, unit: s.unit, measureId: s.measureId, side: s.side, values: [...s.values] }))
    : [{ key: MAIN_SERIES_KEY, label: '', unit: item.unit ?? '', values: [...item.values] }];
  for (const v of own) {
    const key = seriesKey(v.measureId, v.side);
    let target = series.find(s => s.key === key);
    if (!target && !v.measureId) {
      // A side (or the main series) the coach has no values for yet
      target = { key, label: v.side === 'L' ? 'Left' : v.side === 'R' ? 'Right' : item.perSide ? 'No side' : '', unit: item.unit ?? '', side: v.side, values: [] };
      series.push(target);
    }
    target?.values.push(v);
  }
  if (!fromSnapshot) {
    const rank = (s: MetricSeries<ShownValue>) => (s.side === 'L' ? 1 : s.side === 'R' ? 2 : 0);
    series.sort((a, b) => rank(a) - rank(b));
  }
  // An empty main series only stays when it is the only one
  return { ...item, series: series.filter(s => s.values.length > 0 || s.key !== MAIN_SERIES_KEY || series.length === 1) };
}

// ── Date range helpers ────────────────────────────────────────────────────────

const DATE_RANGE_LABELS: Record<DateRangeKey, string> = {
  '3M': '3M', '6M': '6M', '1Y': '1Y', 'All': 'All',
};
const DATE_RANGE_DAYS: Record<DateRangeKey, number | null> = {
  '3M': 90, '6M': 180, '1Y': 365, 'All': null,
};

function cutoffDate(range: DateRangeKey): Date | null {
  const days = DATE_RANGE_DAYS[range];
  if (days === null) return null;
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(0, 0, 0, 0);
  return d;
}

// ── Date range selector component ─────────────────────────────────────────────

function DateRangeSelector({
  value,
  onChange,
}: {
  value: DateRangeKey;
  onChange: (v: DateRangeKey) => void;
}) {
  return (
    <div className="flex gap-1.5">
      {(Object.keys(DATE_RANGE_LABELS) as DateRangeKey[]).map(key => (
        <button
          key={key}
          onClick={() => onChange(key)}
          className={cn(
            'flex-1 py-1 rounded-md text-xs font-medium transition-colors',
            value === key
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted text-muted-foreground hover:bg-muted/80 active:bg-muted/60',
          )}
        >
          {DATE_RANGE_LABELS[key]}
        </button>
      ))}
    </div>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtDate(iso: string): string {
  try { return format(parseISO(iso), 'MMM d, yyyy'); } catch { return iso; }
}

function fmtDateShort(iso: string): string {
  try { return format(parseISO(iso), 'MMM d'); } catch { return iso; }
}

function getLatest(values: ShownValue[]) {
  if (!values.length) return null;
  return [...values].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))[0];
}

// ── Metric list ───────────────────────────────────────────────────────────────

function MetricList({
  items,
  search,
  onSelect,
  emptyText,
}: {
  items: ShownItem[];
  search: string;
  onSelect: (item: ShownItem) => void;
  emptyText: string;
}) {
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? items.filter(i => i.name.toLowerCase().includes(q)) : items;
  }, [items, search]);

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
        <p className="text-sm text-muted-foreground leading-relaxed">{emptyText}</p>
      </div>
    );
  }

  if (filtered.length === 0) {
    return (
      <p className="text-sm text-muted-foreground text-center py-8">No results for &quot;{search}&quot;</p>
    );
  }

  return (
    <div className="space-y-px">
      {filtered.map((item, i) => {
        const latest = metricLatest(item.series, item.perSide);
        return (
          <button
            key={i}
            onClick={() => onSelect(item)}
            className="w-full flex items-center gap-3 px-1 py-3 rounded-lg hover:bg-accent active:bg-accent/80 transition-colors text-left"
          >
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">{item.name}</p>
              {item.category && (
                <p className="text-xs text-muted-foreground">{item.category}</p>
              )}
            </div>
            <div className="text-right shrink-0">
              {latest ? (
                <>
                  <p className="text-sm font-semibold tabular-nums">
                    {latest.text}
                  </p>
                  <p className="text-xs text-muted-foreground">{fmtDateShort(latest.recordedAt)}</p>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">No data</p>
              )}
            </div>
            <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
          </button>
        );
      })}
    </div>
  );
}

// ── Metric detail ─────────────────────────────────────────────────────────────

function MetricDetail({
  item,
  onBack,
}: {
  item: ShownItem;
  onBack: () => void;
}) {
  const [range, setRange] = useState<DateRangeKey>('All');
  // Per-side / per-measure parameters: one series at a time (Left, Right …)
  const [seriesKeyShown, setSeriesKeyShown] = useState(() => (item.series.find(s => s.values.length > 0) ?? item.series[0])?.key);
  const shown = item.series.find(s => s.key === seriesKeyShown) ?? item.series[0];
  const values = useMemo(() => shown?.values ?? [], [shown]);
  const unit = shown?.unit || null;

  const filteredValues = useMemo(() => {
    const cutoff = cutoffDate(range);
    if (!cutoff) return values;
    return values.filter(v => new Date(v.recordedAt) >= cutoff);
  }, [values, range]);

  const chartData = useMemo(() =>
    [...filteredValues]
      .filter(v => !isNaN((parseMeasuredNumber(v.value) ?? NaN)))
      .sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))
      .map(v => ({ t: new Date(v.recordedAt).getTime(), value: (parseMeasuredNumber(v.value) ?? NaN) })),
    [filteredValues],
  );

  const sortedValues = useMemo(() =>
    [...filteredValues].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)),
    [filteredValues],
  );

  const latest = getLatest(values); // always the series' latest, regardless of range

  return (
    <div className="space-y-4">
      {/* Back button */}
      <button
        onClick={onBack}
        className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground -ml-1 active:opacity-60 transition-opacity"
      >
        <ChevronLeft className="h-4 w-4" />
        Back
      </button>

      {/* Header */}
      <div>
        <h3 className="text-lg font-semibold">{item.name}</h3>
        {item.category && <p className="text-xs text-muted-foreground mt-0.5">{item.category}</p>}
        {latest && (
          <div className="flex items-baseline gap-1.5 mt-1">
            <span className="text-3xl font-bold tabular-nums">{latest.value}</span>
            {unit && <span className="text-muted-foreground">{unit}</span>}
            <span className="text-xs text-muted-foreground ml-1">as of {fmtDate(latest.recordedAt)}</span>
          </div>
        )}
      </div>

      <SeriesChips series={item.series} value={shown?.key} onChange={setSeriesKeyShown} />

      {/* Date range selector */}
      <DateRangeSelector value={range} onChange={setRange} />

      {/* Chart */}
      {chartData.length >= 2 ? (
        <div className="h-48">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="metGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.25} />
                  <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
              <XAxis dataKey="t" type="number" scale="time" {...timeAxisProps(chartData.map(d => d.t), 5)} padding={{ left: 6, right: 6 }} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} domain={['auto', 'auto']} />
              <Tooltip
                contentStyle={{ backgroundColor: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))', borderRadius: '6px', fontSize: '12px' }}
                labelFormatter={timeLabel}
                formatter={(v: number) => [withUnit(String(v), unit), shown?.label ? `${item.name} · ${shown.label}` : item.name]}
              />
              <Area type="monotone" dataKey="value" stroke="hsl(var(--primary))" strokeWidth={2} fill="url(#metGrad)" dot={{ r: 3, fill: 'hsl(var(--primary))' }} activeDot={{ r: 5 }} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="h-24 flex items-center justify-center border rounded-lg bg-muted/20">
          <p className="text-xs text-muted-foreground text-center px-4">
            {chartData.length === 0
              ? (range === 'All' ? 'No measurements recorded yet' : `No measurements in the last ${DATE_RANGE_LABELS[range]}`)
              : 'Add more measurements to see a trend chart'}
          </p>
        </div>
      )}

      {/* History */}
      {sortedValues.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">History</p>
          <div className="border rounded-lg divide-y">
            {sortedValues.map((v, i) => (
              <div key={i} className="px-3 py-2.5 flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  {fmtDate(v.recordedAt)}
                  {v.mine && <span className="ml-1.5 text-primary">· by you</span>}
                </span>
                <span className="text-sm font-medium tabular-nums">
                  {withUnit(v.value, unit)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Session row (inside exercise detail) ──────────────────────────────────────

function SessionRow({
  session,
  tags,
  allParamNames,
}: {
  session: ExerciseSession;
  tags: ParamTags | null;
  allParamNames: string[];
}) {
  const [open, setOpen] = useState(true);

  // Only columns that have at least one value in this session
  const sessionParamNames = useMemo(() => {
    const seen = new Set<string>();
    for (const set of session.sets) {
      for (const [k, v] of Object.entries(set.values)) {
        if (v !== undefined && v !== null && v !== '') seen.add(k);
      }
    }
    return allParamNames.filter(p => seen.has(p));
  }, [session.sets, allParamNames]);

  // Context chips: plannedParams whose base name is not a grid-logged param.
  // plannedParams stores per-set planned values as Reps_set1, Intensity_set2 etc.;
  // strip the _setN suffix to get the base name and skip if the athlete logged it per-set.
  const contextChips = useMemo(() => {
    if (!session.plannedParams) return [];
    const gridSet = new Set(sessionParamNames);
    const seen = new Map<string, string>();
    for (const [k, v] of Object.entries(session.plannedParams)) {
      if (!v || v === '' || k.endsWith('_unit')) continue;
      const base = k.replace(/_set\d+$/i, '');
      if (gridSet.has(base) || base.toLowerCase() === 'sets') continue;
      if (!seen.has(base)) seen.set(base, v);
    }
    return Array.from(seen.entries()).map(([label, value]) => ({ label, value }));
  }, [session.plannedParams, sessionParamNames]);

  const bestSetIdx = useMemo(() => {
    if (!tags || session.e1rm === null) return -1;
    let best: { idx: number; e1rm: number } | null = null;
    session.sets.forEach((s, i) => {
      if (!s.completed) return;
      const w = parseFloat(s.values[tags.weightParam] ?? '');
      const r = parseFloat(s.values[tags.repsParam] ?? '');
      if (isNaN(w) || isNaN(r)) return;
      const rir = tags.rirParam ? parseFloat(s.values[tags.rirParam] ?? '0') : 0;
      const est = epley1RM(w, r, isNaN(rir) ? 0 : rir);
      if (!best || est > best.e1rm) best = { idx: i, e1rm: est };
    });
    return best?.idx ?? -1;
  }, [session, tags]);

  return (
    <div className="border rounded-lg overflow-hidden">
      <button
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center gap-2 px-3 py-3 bg-muted/20 hover:bg-muted/40 active:bg-muted/60 transition-colors text-left"
      >
        <div className="flex-1 min-w-0">
          <span className="text-sm font-medium">
            {format(parseISO(session.date + 'T12:00:00'), 'MMM d, yyyy')}
          </span>
          <span className="ml-2 text-xs text-muted-foreground">{session.sessionName}</span>
        </div>
        {session.e1rm !== null && (
          <span className="text-xs font-bold text-primary tabular-nums shrink-0">
            e1RM {session.e1rm.toFixed(1)}
          </span>
        )}
        {open
          ? <ChevronUp className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          : <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
      </button>

      {open && (
        <>
          {contextChips.length > 0 && (
            <div className="flex flex-wrap gap-1 px-3 py-2 border-t bg-muted/5">
              {contextChips.map(({ label, value }) => (
                <span key={label} className="inline-flex items-center gap-1 text-[10px] bg-muted rounded px-1.5 py-0.5 text-muted-foreground">
                  <span className="font-medium text-foreground/60">{label}:</span>{value}
                </span>
              ))}
            </div>
          )}
          {sessionParamNames.length > 0 ? (
          <div>
            <table className="table-fixed w-full text-xs">
              <thead>
                <tr className="border-t bg-muted/10">
                  <th className="text-left px-1.5 py-1.5 text-[9px] font-medium text-muted-foreground uppercase w-8">Set</th>
                  {sessionParamNames.map(p => (
                    <th key={p} className="text-left px-1.5 py-1.5 text-[9px] font-medium text-muted-foreground uppercase truncate">{p}</th>
                  ))}
                  {tags && session.e1rm !== null && (
                    <th className="text-left px-1.5 py-1.5 text-[9px] font-medium text-muted-foreground uppercase">e1RM</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y">
                {session.sets.map((s, i) => {
                  const isBest = i === bestSetIdx;
                  const w = tags ? parseFloat(s.values[tags.weightParam] ?? '') : NaN;
                  const r = tags ? parseFloat(s.values[tags.repsParam] ?? '') : NaN;
                  const rir = tags?.rirParam ? parseFloat(s.values[tags.rirParam] ?? '0') : 0;
                  const setE1rm = (!isNaN(w) && !isNaN(r) && r > 0 && s.completed && tags)
                    ? epley1RM(w, r, isNaN(rir) ? 0 : rir) : null;
                  return (
                    <tr key={i} className={cn(!s.completed && 'opacity-40', isBest && 'bg-primary/5')}>
                      <td className="px-1.5 py-1.5 text-[10px] text-muted-foreground font-medium">
                        {String(s.setNumber).padStart(2, '0')}
                      </td>
                      {sessionParamNames.map(p => (
                        <td key={p} className="px-1.5 py-1.5 tabular-nums">
                          {s.values[p] ?? <span className="text-muted-foreground/40">—</span>}
                        </td>
                      ))}
                      {tags && session.e1rm !== null && (
                        <td className={cn('px-1.5 py-1.5 tabular-nums', isBest && 'font-bold text-primary')}>
                          {setE1rm !== null
                            ? <>{setE1rm.toFixed(1)}{isBest && <Trophy className="inline h-3 w-3 ml-1 text-amber-500" />}</>
                            : <span className="text-muted-foreground/40">—</span>}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          ) : (
            <div className="px-3 py-2 text-xs text-muted-foreground">No set data logged</div>
          )}
        </>
      )}
    </div>
  );
}

// ── Exercise list ─────────────────────────────────────────────────────────────

function ExerciseList({
  exercises,
  search,
  onSelect,
  paramTags,
  loading,
}: {
  exercises: ExerciseEntry[];
  search: string;
  onSelect: (name: string) => void;
  paramTags: Record<string, ParamTags>;
  loading: boolean;
}) {
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? exercises.filter(e => e.name.toLowerCase().includes(q)) : exercises;
  }, [exercises, search]);

  if (loading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (exercises.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
        <p className="text-sm text-muted-foreground leading-relaxed">
          No exercises logged yet. Complete your first workout to see history here.
        </p>
      </div>
    );
  }

  if (filtered.length === 0) {
    return (
      <p className="text-sm text-muted-foreground text-center py-8">No results for &quot;{search}&quot;</p>
    );
  }

  return (
    <div className="space-y-px">
      {filtered.map((ex, i) => (
        <button
          key={i}
          onClick={() => onSelect(ex.name)}
          className="w-full flex items-center gap-3 px-1 py-3 rounded-lg hover:bg-accent active:bg-accent/80 transition-colors text-left"
        >
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate">{ex.name}</p>
            <p className="text-xs text-muted-foreground">
              {ex.sessionCount} session{ex.sessionCount !== 1 ? 's' : ''}
            </p>
          </div>
          {!!paramTags[ex.name] && (
            <span className="text-[10px] font-medium text-amber-700 bg-amber-100 rounded-full px-2 py-0.5 shrink-0 dark:bg-amber-900/40 dark:text-amber-400">
              e1RM
            </span>
          )}
          <span className="text-xs text-muted-foreground shrink-0">
            {format(parseISO(ex.lastDate + 'T12:00:00'), 'MMM d')}
          </span>
          <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
        </button>
      ))}
    </div>
  );
}

// ── Exercise detail ───────────────────────────────────────────────────────────

function ExerciseDetail({
  exercise,
  sessions,
  tags,
  onBack,
}: {
  exercise: ExerciseEntry;
  sessions: ExerciseSession[];
  tags: ParamTags | null;
  onBack: () => void;
}) {
  const [range, setRange] = useState<DateRangeKey>('All');

  const filteredSessions = useMemo(() => {
    const cutoff = cutoffDate(range);
    if (!cutoff) return sessions;
    return sessions.filter(s => new Date(s.date + 'T12:00:00') >= cutoff);
  }, [sessions, range]);

  const chartData = useMemo(() => {
    if (!tags) return [];
    return filteredSessions
      .filter(s => s.e1rm !== null)
      .map(s => ({
        t: new Date(s.date + 'T12:00:00').getTime(),
        value: parseFloat((s.e1rm as number).toFixed(1)),
      }));
  }, [filteredSessions, tags]);

  const latestE1RM = sessions.filter(s => s.e1rm !== null).pop()?.e1rm ?? null; // global latest
  const weightUnit = tags?.weightParam ? (exercise.allParamUnits[tags.weightParam] ?? '') : '';

  return (
    <div className="space-y-4">
      {/* Back button */}
      <button
        onClick={onBack}
        className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground -ml-1 active:opacity-60 transition-opacity"
      >
        <ChevronLeft className="h-4 w-4" />
        Back
      </button>

      {/* Header */}
      <div>
        <h3 className="text-lg font-semibold">{exercise.name}</h3>
        <p className="text-xs text-muted-foreground mt-0.5">
          {sessions.length} session{sessions.length !== 1 ? 's' : ''} logged
        </p>
        {tags && latestE1RM !== null && (
          <div className="flex items-baseline gap-1.5 mt-1">
            <span className="text-3xl font-bold tabular-nums">{latestE1RM.toFixed(1)}</span>
            <span className="text-muted-foreground">
              {weightUnit ? `${weightUnit} ` : ''}est. 1RM
            </span>
          </div>
        )}
      </div>

      {/* Date range selector */}
      <DateRangeSelector value={range} onChange={setRange} />

      {/* e1RM chart */}
      {tags && (
        chartData.length >= 2 ? (
          <>
            <div className="h-44">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="e1rmGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis dataKey="t" type="number" scale="time" {...timeAxisProps(chartData.map(d => d.t), 5)} padding={{ left: 6, right: 6 }} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} domain={['auto', 'auto']} />
                  <Tooltip
                    contentStyle={{ backgroundColor: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))', borderRadius: '6px', fontSize: '12px' }}
                    labelFormatter={timeLabel}
                    formatter={(v: number) => [`${v.toFixed(1)}${weightUnit ? ` ${weightUnit}` : ''}`, 'est. 1RM']}
                  />
                  <Area type="monotone" dataKey="value" stroke="hsl(var(--primary))" strokeWidth={2} fill="url(#e1rmGrad)" dot={{ r: 3, fill: 'hsl(var(--primary))' }} activeDot={{ r: 5 }} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <p className="text-[10px] text-muted-foreground text-right -mt-2">
              Epley: weight × (1 + (reps{tags.rirParam ? ' + RIR' : ''}) / 30)
            </p>
          </>
        ) : (
          <div className="h-16 flex items-center justify-center border rounded-lg bg-muted/20">
            <p className="text-xs text-muted-foreground text-center px-4">
              {chartData.length === 0
                ? (range === 'All'
                    ? 'Log sets with weight + reps for e1RM estimation'
                    : `No e1RM data in the last ${DATE_RANGE_LABELS[range]}`)
                : 'Log more sessions with weight + reps to see the trend'}
            </p>
          </div>
        )
      )}

      {/* Session history */}
      <div className="space-y-2">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
          Session History{filteredSessions.length !== sessions.length ? ` (${filteredSessions.length} of ${sessions.length})` : ''}
        </p>
        {filteredSessions.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-4">
            No sessions in the last {DATE_RANGE_LABELS[range]}
          </p>
        ) : [...filteredSessions].reverse().map((session, i) => (
          <SessionRow
            key={`${session.logId}-${i}`}
            session={session}
            tags={tags}
            allParamNames={exercise.allParamNames}
          />
        ))}
      </div>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

interface Props {
  connection: AthleteConnection;
}

const SECTIONS: { key: Section; label: string }[] = [
  { key: 'body',        label: 'Body Metrics'  },
  { key: 'performance', label: 'Performance'   },
  { key: 'exercises',   label: 'Exercises'     },
];

export function AthleteProgressTab({ connection }: Props) {
  const snapshot = connection.profileData.metricsSnapshot ?? null;
  const { exercises, loading, paramTags, getExerciseHistory } = useAthleteExerciseMetrics(
    connection.id,
    connection.coachUserId,
  );

  const [activeSection, setActiveSection] = useState<Section>('body');
  const [search, setSearch] = useState('');
  const [selectedMetricKey, setSelectedMetricKey] = useState<string | null>(null);
  const [selectedExerciseName, setSelectedExerciseName] = useState<string | null>(null);

  const handleSectionChange = (s: Section) => {
    setActiveSection(s);
    setSearch('');
    setSelectedMetricKey(null);
    setSelectedExerciseName(null);
  };

  const selectedExercise = exercises.find(e => e.name === selectedExerciseName) ?? null;
  const selectedHistory = selectedExerciseName ? getExerciseHistory(selectedExerciseName) : [];
  const selectedTags = selectedExerciseName ? (paramTags[selectedExerciseName] ?? null) : null;

  // The athlete's own test results (also sides / other measures; daily check-in answers belong to monitoring),
  // shown with the coach's values — the same values the coach sees
  const [ownResults, setOwnResults] = useState<Map<string, ShownValue[]>>(new Map());
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from('athlete_test_results')
        .select('parameter_id, value, recorded_at')
        .eq('athlete_connection_id', connection.id);
      if (cancelled || error) return;
      const map = new Map<string, ShownValue[]>();
      for (const row of (data ?? []) as Array<{ parameter_id: string; value: string; recorded_at: string }>) {
        const ref = parseMeasureRef(row.parameter_id);
        if (ref.checkin) continue;
        const key = toParameterId(ref.parameterId);
        map.set(key, [...(map.get(key) ?? []), {
          value: row.value, recordedAt: row.recorded_at, mine: true,
          ...(ref.measureId ? { measureId: ref.measureId } : {}),
          ...(ref.side ? { side: ref.side } : {}),
        }]);
      }
      setOwnResults(map);
    })();
    return () => { cancelled = true; };
  }, [connection.id]);

  const withOwn = (items: MetricsSnapshotItem[]): ShownItem[] =>
    items.map(item => toShownItem(item, item.parameterId ? ownResults.get(item.parameterId) ?? [] : []));
  const bodyItems    = useMemo(() => withOwn(snapshot?.bodyMetrics ?? []), [snapshot, ownResults]); // eslint-disable-line react-hooks/exhaustive-deps
  const perfItems    = useMemo(() => withOwn(snapshot?.performanceParams ?? []), [snapshot, ownResults]); // eslint-disable-line react-hooks/exhaustive-deps
  const itemKey = (item: ShownItem) => item.parameterId ?? `name:${item.name}`;
  const selectedMetric = selectedMetricKey
    ? [...bodyItems, ...perfItems].find(item => itemKey(item) === selectedMetricKey) ?? null
    : null;
  const inDetail     = !!selectedMetric || !!selectedExerciseName;

  return (
    <div className="space-y-3 py-2">

      {/* Inner section tab strip — hidden in detail view */}
      {!inDetail && (
        <div className="flex border-b">
          {SECTIONS.map(({ key, label }) => (
            <button
              key={key}
              onClick={() => handleSectionChange(key)}
              className={cn(
                'flex-1 py-2 text-xs font-medium transition-colors',
                activeSection === key
                  ? 'border-b-2 border-primary text-primary'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {/* Search bar — hidden in detail view */}
      {!inDetail && (
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
          <Input
            placeholder={
              activeSection === 'body'        ? 'Search body metrics…'        :
              activeSection === 'performance' ? 'Search performance metrics…' :
              'Search exercises…'
            }
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-9 h-9 text-sm"
          />
        </div>
      )}

      {/* Body Metrics tab */}
      {activeSection === 'body' && (
        selectedMetric
          ? <MetricDetail item={selectedMetric} onBack={() => setSelectedMetricKey(null)} />
          : <MetricList
              items={bodyItems}
              search={search}
              onSelect={item => setSelectedMetricKey(itemKey(item))}
              emptyText="No body metrics yet. Your coach will add metrics like weight, height, and body fat to your profile."
            />
      )}

      {/* Performance tab */}
      {activeSection === 'performance' && (
        selectedMetric
          ? <MetricDetail item={selectedMetric} onBack={() => setSelectedMetricKey(null)} />
          : <MetricList
              items={perfItems}
              search={search}
              onSelect={item => setSelectedMetricKey(itemKey(item))}
              emptyText="No performance metrics yet. Your coach will link parameters like Squat 1RM or Sprint times to your profile."
            />
      )}

      {/* Exercises tab */}
      {activeSection === 'exercises' && (
        selectedExercise
          ? <ExerciseDetail
              exercise={selectedExercise}
              sessions={selectedHistory}
              tags={selectedTags}
              onBack={() => setSelectedExerciseName(null)}
            />
          : <ExerciseList
              exercises={exercises}
              search={search}
              onSelect={setSelectedExerciseName}
              paramTags={paramTags}
              loading={loading}
            />
      )}

    </div>
  );
}
