import { parseMeasuredNumber } from '@/utils/latestParameterValue';
import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import type { AthleteConnection } from '@/hooks/useAthleteConnections';
import { ExerciseMetricsTab } from '@/components/athletes/ExerciseMetricsTab';
import { format, subDays, parseISO } from 'date-fns';
import { SideHistory } from '@/components/athletes/SideHistory';
import { ValueAttachments } from '@/components/athletes/ValueAttachments';
import { sideEntryChanges, type SideEntry, type SideEntryEdit, type SideValueChange } from '@/utils/sideEntries';
import { AthleteOverview } from '@/components/athletes/overview/AthleteOverview';
import { useAthleteDashboard } from '@/hooks/useAthleteDashboard';
import { useReportedResults } from '@/hooks/useReportedResults';
import { toast } from '@/hooks/use-toast';
import type { CardSource } from '@/utils/overviewCards';
import { withSelfReported } from '@/hooks/useSelfReportedResults';
import {
  AreaChart,
  Area,
  LineChart as LineChartRc,
  Line,
  Legend,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { cn } from '@/lib/utils';
import { usePersistentFlags } from '@/hooks/usePersistentState';
import {
  Plus,
  Trash2,
  TrendingUp,
  Activity,
  Check,
  ChevronsUpDown,
  LayoutGrid,
  LineChart,
  Search,
  Dumbbell,
  Download,
  Pencil,
} from 'lucide-react';
import { exportPerformanceXLSX } from '@/utils/xlsxExport';
import {
  Athlete,
  AthleteBiometric,
  BiometricDefinition,
  AthletePerformanceParameter,
  ParameterValue,
} from '@/types/athlete';
import { ParameterV2 } from '@/types/parametersV2';
import { hasCustomMeasures, limbSymmetryIndex, measureById, measureRef, parameterMeasures } from '@/utils/parameterMeasures';
import { allValuesOf, valuesOfMeasure } from '@/utils/goalMeasures';
import { timeAxisProps, timeLabel } from '@/utils/timeAxis';
import { useAthletes } from '@/hooks/useAthletes';
import { useParametersDataV2 } from '@/hooks/useParametersDataV2';

// ── Types ─────────────────────────────────────────────────────────────────────

type SelectedBiometric = {
  kind: 'biometric';
  ab: AthleteBiometric;
  def: BiometricDefinition;
};

type SelectedPerformance = {
  kind: 'performance';
  pp: AthletePerformanceParameter;
  param: ParameterV2;
};

type SelectedItem = SelectedBiometric | SelectedPerformance;
type TimeRange = '1M' | '3M' | '6M' | '1Y' | 'All';
type TopTab = 'overview' | 'bio' | 'performance' | 'exercise';

// ── Helpers ───────────────────────────────────────────────────────────────────

const getLatestValue = (values: ParameterValue[]) => {
  if (!values.length) return null;
  return values.reduce((a, b) =>
    new Date(a.recordedAt) > new Date(b.recordedAt) ? a : b
  );
};

const filterByRange = (values: ParameterValue[], range: TimeRange): ParameterValue[] => {
  if (range === 'All') return values;
  const days = { '1M': 30, '3M': 90, '6M': 180, '1Y': 365 }[range];
  const cutoff = subDays(new Date(), days);
  return values.filter(v => new Date(v.recordedAt) >= cutoff);
};

// recordedAt is always a full ISO string — use parseISO directly
const parseRecordedAt = (recordedAt: string): Date => parseISO(recordedAt);

const toChartData = (values: ParameterValue[], range: TimeRange) => {
  const filtered = filterByRange(values, range);
  return filtered
    .filter(v => !isNaN((parseMeasuredNumber(v.value) ?? NaN)))
    .sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime())
    .map(v => ({
      t: parseRecordedAt(v.recordedAt).getTime(),
      value: (parseMeasuredNumber(v.value) ?? NaN),
      id: v.id,
    }));
};

/** Left and right per day for one chart: { t, L, R } (the latest value of a side per day) */
const toSideChartData = (values: ParameterValue[], range: TimeRange) => {
  const rows = new Map<string, { day: string; t: number; L?: number; R?: number }>();
  for (const v of [...filterByRange(values, range)].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))) {
    const n = parseMeasuredNumber(v.value);
    if (n === null || n === undefined || isNaN(n) || !v.side) continue;
    const day = v.recordedAt.slice(0, 10);
    const row = rows.get(day) ?? { day, t: parseISO(`${day}T12:00:00`).getTime() };
    row[v.side] = n;
    rows.set(day, row);
  }
  return [...rows.values()].sort((a, b) => a.day.localeCompare(b.day));
};

const SIDE_COLORS = { L: 'hsl(var(--primary))', R: '#f97316' } as const;
const SIDE_NAMES = { L: 'Left', R: 'Right' } as const;

// ── Sub-components ────────────────────────────────────────────────────────────

function MetricRow({
  name,
  unit,
  latestValue,
  valueText,
  isSelected,
  isSystem,
  onSelect,
  onRemove,
}: {
  name: string;
  unit?: string | null;
  latestValue: ParameterValue | null;
  /** Shown instead of the latest value (e.g. "9 / 11 cm" for left / right) */
  valueText?: string;
  isSelected: boolean;
  isSystem?: boolean;
  onSelect: () => void;
  onRemove?: () => void;
}) {
  return (
    <button
      onClick={onSelect}
      className={cn(
        'w-full text-left px-3 py-2 flex items-center gap-1 group transition-colors',
        isSelected ? 'bg-primary/10' : 'hover:bg-muted/40'
      )}
    >
      <span title={name} className={cn('flex-1 min-w-0 text-sm font-medium break-words line-clamp-3', isSelected && 'text-primary')}>
        {name}
      </span>
      <span className="w-[72px] shrink-0 text-xs text-muted-foreground text-right truncate" title={valueText ? `Left / right: ${valueText}` : undefined}>
        {valueText ?? (latestValue ? `${latestValue.value}${unit ? ` ${unit}` : ''}` : '—')}
      </span>
      <span className="w-[68px] shrink-0 text-xs text-muted-foreground text-right">
        {latestValue ? format(parseRecordedAt(latestValue.recordedAt), 'MMM d') : '—'}
      </span>
      {!isSystem && onRemove ? (
        <span
          role="button"
          tabIndex={0}
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
          onKeyDown={(e) => e.key === 'Enter' && (e.stopPropagation(), onRemove?.())}
          className="opacity-0 group-hover:opacity-100 ml-1 p-0.5 rounded hover:bg-destructive/10 hover:text-destructive transition-opacity shrink-0"
        >
          <Trash2 className="h-3 w-3" />
        </span>
      ) : (
        <span className="w-5 shrink-0" />
      )}
    </button>
  );
}

function ColumnHeaders() {
  return (
    <div className="flex items-center px-3 py-1 border-b">
      <span className="flex-1 text-[10px] font-medium text-muted-foreground uppercase tracking-wide">Name</span>
      <span className="w-[72px] shrink-0 text-[10px] font-medium text-muted-foreground uppercase tracking-wide text-right">Value</span>
      <span className="w-[68px] shrink-0 text-[10px] font-medium text-muted-foreground uppercase tracking-wide text-right">Updated</span>
      <span className="w-5 shrink-0" />
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

interface AthletePerformanceTabProps {
  athlete: Athlete;
  athleteData: ReturnType<typeof useAthletes>;
  connectionsLoading?: boolean;
  connection?: AthleteConnection;
}

export function AthletePerformanceTab({ athlete, athleteData, connectionsLoading = false, connection: connectionProp }: AthletePerformanceTabProps) {
  // Opens on the overview when the athlete has one
  const { cards, setCards, isLoading: cardsLoading } = useAthleteDashboard(athlete.id);
  const [pickedTab, setTopTab] = useState<TopTab | null>(null);
  const topTab: TopTab = pickedTab ?? (cards.length > 0 ? 'overview' : 'bio');
  // Opened from an overview card
  const [openExercise, setOpenExercise] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const [selected, setSelected] = useState<SelectedItem | null>(null);
  // A parameter with several measures / recorded per side: which series is shown (and added to)
  // Per-side parameters: unset = left and right together, 'lsi' = limb symmetry index, 'none' = older
  // values recorded without a side
  const [measureView, setMeasureView] = useState<{ measureId?: string; side?: 'L' | 'R' | 'lsi' | 'none' }>({});
  const [timeRange, setTimeRange] = useState<TimeRange>('All');
  const [newValue, setNewValue] = useState('');
  const [newDate, setNewDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [newNote, setNewNote] = useState('');
  // Per-side parameters: left and right are entered together
  const [newLeft, setNewLeft] = useState('');
  const [newRight, setNewRight] = useState('');
  // Editing a measurement in the history
  const [savingEdit, setSavingEdit] = useState(false);
  const [editingValueId, setEditingValueId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editNote, setEditNote] = useState('');
  // A newly added metric opens with the cursor in "Value" (set to its id, cleared once focused)
  const [focusValueFor, setFocusValueFor] = useState<string | null>(null);
  const valueInputRef = useRef<HTMLInputElement>(null);

  // Add dialogs
  const [showAddBiometric, setShowAddBiometric] = useState(false);
  const [showAddPerformance, setShowAddPerformance] = useState(false);
  const [selectedBiometricDefId, setSelectedBiometricDefId] = useState('');
  const [newBiometricName, setNewBiometricName] = useState('');
  const [newBiometricType, setNewBiometricType] = useState<'text' | 'quantitative'>('quantitative');
  const [newBiometricUnit, setNewBiometricUnit] = useState('');
  const [selectedAthleticismParamId, setSelectedAthleticismParamId] = useState('');
  const [performanceComboOpen, setPerformanceComboOpen] = useState(false);

  const { data: athleticismData, addParameter } = useParametersDataV2();
  const athleticismParameters = athleticismData?.parameters || [];
  /** Parameters marked "Biometric" in the parameter database show under Body Metrics */
  const isBiometricParam = useCallback(
    (paramId: string) => !!athleticismParameters.find(p => p.id === paramId)?.isBiometric,
    [athleticismParameters],
  );

  const athleteBiometrics = useMemo(
    () => athleteData.getAthleteBiometrics(athlete.id),
    [athleteData, athlete.id]
  );

  /** Older body metrics with numbers, for the overview */
  const overviewBiometrics = useMemo(() => athleteBiometrics.flatMap(ab => {
    const def = athleteData.getBiometricDefinition(ab.biometricDefinitionId);
    return def?.type === 'quantitative' ? [{ ab, def }] : [];
  }), [athleteBiometrics, athleteData]);

  const athletePerformanceParams = useMemo(
    () => athleteData.getAthletePerformanceParameters(athlete.id),
    [athleteData, athlete.id]
  );

  const availableBiometricDefs = useMemo(
    () => athleteData.biometricDefinitions.filter(
      def => !athleteBiometrics.some(ab => ab.biometricDefinitionId === def.id)
    ),
    [athleteData.biometricDefinitions, athleteBiometrics]
  );

  const availableAthleticismParams = useMemo(
    () => athleticismParameters.filter(
      p => !p.isBiometric && !athletePerformanceParams.some(pp => pp.athleticismParameterId === p.id)
    ),
    [athleticismParameters, athletePerformanceParams]
  );

  /** Biometric parameters (parameter database) not tracked for this athlete yet */
  const availableBiometricParams = useMemo(
    () => athleticismParameters.filter(
      p => p.isBiometric && !athletePerformanceParams.some(pp => pp.athleticismParameterId === p.id)
    ),
    [athleticismParameters, athletePerformanceParams]
  );

  // Filtered lists driven by search
  const filteredBiometrics = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return athleteBiometrics;
    return athleteBiometrics.filter(ab => {
      const def = athleteData.getBiometricDefinition(ab.biometricDefinitionId);
      return def?.name.toLowerCase().includes(q);
    });
  }, [athleteBiometrics, search, athleteData]);

  const filterParams = useCallback((biometric: boolean) => {
    const q = search.trim().toLowerCase();
    return athletePerformanceParams.filter(pp => {
      if (isBiometricParam(pp.athleticismParameterId) !== biometric) return false;
      if (!q) return true;
      const param = athleticismParameters.find(p => p.id === pp.athleticismParameterId);
      return param?.name.toLowerCase().includes(q);
    });
  }, [athletePerformanceParams, search, athleticismParameters, isBiometricParam]);
  const filteredPerformance = useMemo(() => filterParams(false), [filterParams]);
  /** Tracked parameters marked "Biometric" — listed with the body metrics */
  const filteredBiometricParams = useMemo(() => filterParams(true), [filterParams]);

  // ── Self-reported test results (entered by athlete in athlete app) ───────────
  // Tracking reported parameters and the athlete app's copy of the progress: AthleteProgressSync
  const connection = connectionProp;
  // Reference (parameter, measure, side) → values the athlete entered
  const { reported: selfReportedMap, changeReported } = useReportedResults(connection);

  // Keep selected item in sync; only resolve if it matches the active tab
  const resolvedSelected = useMemo<SelectedItem | null>(() => {
    if (!selected) return null;
    if (selected.kind === 'biometric') {
      if (topTab !== 'bio') return null;
      const ab = athleteBiometrics.find(x => x.id === selected.ab.id);
      if (!ab) return null;
      return { kind: 'biometric', ab, def: selected.def };
    } else {
      // Biometric parameters are shown (and selected) under the Body Metrics tab
      if (topTab !== (isBiometricParam(selected.pp.athleticismParameterId) ? 'bio' : 'performance')) return null;
      const pp = athletePerformanceParams.find(x => x.id === selected.pp.id);
      if (!pp) return null;
      return { kind: 'performance', pp, param: selected.param };
    }
  }, [selected, topTab, athleteBiometrics, athletePerformanceParams, isBiometricParam]);

  const measureParam = resolvedSelected?.kind === 'performance' ? resolvedSelected.param : undefined;
  const showMeasureSwitch = !!measureParam && (hasCustomMeasures(measureParam) || !!measureParam.perSide);
  const activeMeasure = measureParam ? measureById(measureParam, measureView.measureId) : undefined;
  const perSide = !!measureParam?.perSide;
  /** What is shown: both sides, one side, the LSI, or values without a side */
  const sideView: 'both' | 'L' | 'R' | 'lsi' | 'none' = !perSide
    ? 'none'
    : measureView.side === undefined ? 'both' : measureView.side;
  const sidesNumeric = activeMeasure?.kind === 'number' || activeMeasure?.kind === 'scale';
  useEffect(() => { setMeasureView({}); }, [resolvedSelected?.kind === 'performance' ? resolvedSelected.pp.id : null]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedValues: ParameterValue[] = useMemo(() => {
    if (!resolvedSelected) return [];
    // One measure / side of the parameter: the coach's values of it + the athlete's (stored under
    // the measure's reference); the LSI from left and right of the same day
    if (resolvedSelected.kind === 'performance' && showMeasureSwitch) {
      const paramId = resolvedSelected.pp.athleticismParameterId;
      const seriesOf = (side?: 'L' | 'R') => {
        const own = valuesOfMeasure(allValuesOf(resolvedSelected.pp), measureView.measureId, side)
          // "no side" = the values recorded without one (older values)
          .filter(v => side || !v.side);
        // The athlete's values carry their side too (stored under the side's reference)
        const extra = (selfReportedMap.get(measureRef(paramId, measureView.measureId, side)) ?? []).map(v => (side ? { ...v, side } : v));
        const ids = new Set(own.map(v => v.id));
        return [...own, ...extra.filter(v => !ids.has(v.id))];
      };
      if (sideView === 'both') return [...seriesOf('L'), ...seriesOf('R')];
      if (sideView === 'L' || sideView === 'R') return seriesOf(sideView);
      if (sideView === 'none') return seriesOf(undefined);
      const latestByDay = (list: ParameterValue[]) => {
        const m = new Map<string, ParameterValue>();
        for (const v of [...list].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))) m.set(v.recordedAt.slice(0, 10), v);
        return m;
      };
      const left = latestByDay(seriesOf('L'));
      const right = latestByDay(seriesOf('R'));
      const out: ParameterValue[] = [];
      for (const [day, l] of left) {
        const r = right.get(day);
        const lsi = r ? limbSymmetryIndex(l.value, r.value) : null;
        if (lsi !== null) out.push({ id: `lsi-${day}`, value: String(lsi), recordedAt: `${day}T12:00:00` });
      }
      return out;
    }
    const base = resolvedSelected.kind === 'biometric'
      ? resolvedSelected.ab.values
      : resolvedSelected.pp.values;
    // Merge self-reported values — keyed by athleticismParameterId for performance,
    // or by 'bio:${defId}' for biometrics (matching the prefix used in CalendarEventDialog).
    const selfReportedKey = resolvedSelected.kind === 'performance'
      ? resolvedSelected.pp.athleticismParameterId
      : `bio:${resolvedSelected.ab.biometricDefinitionId}`;
    const selfReported = selfReportedMap.get(selfReportedKey) ?? [];
    if (selfReported.length > 0) {
      const ids = new Set(base.map(v => v.id));
      return [...base, ...selfReported.filter(v => !ids.has(v.id))];
    }
    return base;
  }, [resolvedSelected, selfReportedMap, showMeasureSwitch, measureView, sideView]);

  /** Older values of a per-side parameter recorded without a side (the "Without side" view only shows when there are any) */
  const hasSidelessValues = useMemo(() => {
    if (resolvedSelected?.kind !== 'performance' || !perSide) return false;
    return valuesOfMeasure(allValuesOf(resolvedSelected.pp), measureView.measureId).some(v => !v.side)
      || (selfReportedMap.get(measureRef(resolvedSelected.pp.athleticismParameterId, measureView.measureId)) ?? []).length > 0;
  }, [resolvedSelected, perSide, measureView.measureId, selfReportedMap]);

  const selectedUnit = resolvedSelected
    ? resolvedSelected.kind === 'biometric'
      ? resolvedSelected.def.unit
      : showMeasureSwitch
        ? measureView.side === 'lsi' ? '%'
          : activeMeasure?.kind === 'number' ? (activeMeasure.unit ?? '')
          : activeMeasure?.kind === 'scale' ? `/${activeMeasure.scaleMax ?? 10}` : ''
        : resolvedSelected.param.unit
    : null;

  const selectedName = resolvedSelected
    ? resolvedSelected.kind === 'biometric'
      ? resolvedSelected.def.name
      : showMeasureSwitch
        ? [resolvedSelected.param.name, hasCustomMeasures(resolvedSelected.param) ? activeMeasure?.name : '',
          sideView === 'lsi' ? 'LSI' : sideView === 'L' ? 'Left' : sideView === 'R' ? 'Right' : ''].filter(Boolean).join(' · ')
        : resolvedSelected.param.name
    : '';

  // Chart axis: performance starts at 0 (true proportions), body metrics are zoomed in (81 → 79 kg would
  // be a flat line). Can be switched per parameter; remembered in this browser.
  const [axisFromZero, setAxisFromZero] = usePersistentFlags('view:performanceAxisFromZero');
  const axisKey = resolvedSelected ? (resolvedSelected.kind === 'biometric' ? resolvedSelected.def.id : resolvedSelected.param.id) : '';
  const fromZero = axisFromZero[axisKey] ?? topTab === 'performance';
  const latestValue = getLatestValue(selectedValues);
  const chartData = toChartData(selectedValues, timeRange);
  const sideChartData = sideView === 'both' ? toSideChartData(selectedValues, timeRange) : [];
  const chartNumbers = sideView === 'both' ? sideChartData.flatMap(d => [d.L, d.R]) : chartData.map(d => d.value);
  // The open end is rounded by the chart; with negative values only, 0 is the top
  // LSI (weaker ÷ stronger side) can't be above 100 %: 100 is always the top; zoomed in, the bottom is 90, 75, 50 or 0
  const lsiMin = Math.min(100, ...chartNumbers.map(n => n ?? 100));
  const lsiStep = fromZero ? 20 : [2, 5, 10].find(step => lsiMin >= 100 - 5 * step) ?? 20;
  const yTicks = sideView === 'lsi' ? [5, 4, 3, 2, 1, 0].map(n => 100 - n * lsiStep) : undefined;
  const yDomain: [number | 'auto', number | 'auto'] = yTicks ? [yTicks[0], 100]
    : !fromZero ? ['auto', 'auto']
    : [chartNumbers.some(n => (n ?? 0) < 0) ? 'auto' : 0, chartNumbers.some(n => (n ?? 0) > 0) ? 'auto' : 0];
  /** Both sides: the latest value of each, and the LSI when both are from the same day */
  const latestSides = useMemo(() => {
    if (sideView !== 'both') return null;
    const l = getLatestValue(selectedValues.filter(v => v.side === 'L'));
    const r = getLatestValue(selectedValues.filter(v => v.side === 'R'));
    if (!l && !r) return null;
    const sameDay = l && r && l.recordedAt.slice(0, 10) === r.recordedAt.slice(0, 10);
    return { l, r, lsi: sameDay && sidesNumeric ? limbSymmetryIndex(l.value, r.value) : null };
  }, [sideView, selectedValues, sidesNumeric]);
  // LSI of what is being typed in
  const newLsi = sidesNumeric ? limbSymmetryIndex(newLeft.trim() || undefined, newRight.trim() || undefined) : null;
  const isQuantitative = resolvedSelected
    ? resolvedSelected.kind === 'biometric'
      ? resolvedSelected.def.type === 'quantitative'
      // Levels / pass-fail are shown as a list, not a chart
      : !showMeasureSwitch || measureView.side === 'lsi' || activeMeasure?.kind === 'number' || activeMeasure?.kind === 'scale'
    : false;

  const sortedHistory = [...selectedValues].sort(
    (a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime()
  );

  /** The list: a per-side parameter shows its latest left / right ("9 / 11 cm"), else the latest value */
  const listLatest = (pp: AthletePerformanceParameter, param: { perSide?: boolean; unit?: string }) => {
    if (!param.perSide) {
      return { latest: getLatestValue(withSelfReported(pp.values, selfReportedMap.get(pp.athleticismParameterId))), valueText: undefined };
    }
    const side = (sd: 'L' | 'R') => getLatestValue(withSelfReported(
      valuesOfMeasure(allValuesOf(pp), undefined, sd),
      selfReportedMap.get(measureRef(pp.athleticismParameterId, undefined, sd)),
    ));
    const l = side('L');
    const r = side('R');
    const latest = getLatestValue([l, r].filter((x): x is ParameterValue => !!x));
    if (!latest) return { latest: getLatestValue(withSelfReported(pp.values, selfReportedMap.get(pp.athleticismParameterId))), valueText: undefined };
    return { latest, valueText: `${l?.value ?? '–'} / ${r?.value ?? '–'}${param.unit ? ` ${param.unit}` : ''}` };
  };

  // ── Handlers ────────────────────────────────────────────────────────────────

  const handleAddValue = useCallback(() => {
    if (!resolvedSelected) return;
    const recordedAt = newDate
      ? new Date(newDate + 'T12:00:00').toISOString()
      : new Date().toISOString();
    // Per-side parameter: left and right in one go (either may stay empty)
    if (resolvedSelected.kind === 'performance' && perSide && (sideView === 'both' || sideView === 'lsi')) {
      const note = newNote.trim() || undefined;
      if (!newLeft.trim() && !newRight.trim()) return;
      if (newLeft.trim()) athleteData.addPerformanceParameterValue(resolvedSelected.pp.id, newLeft.trim(), recordedAt, note, { measureId: measureView.measureId, side: 'L' });
      if (newRight.trim()) athleteData.addPerformanceParameterValue(resolvedSelected.pp.id, newRight.trim(), recordedAt, note, { measureId: measureView.measureId, side: 'R' });
      setNewLeft('');
      setNewRight('');
      setNewDate(format(new Date(), 'yyyy-MM-dd'));
      setNewNote('');
      return;
    }
    if (!newValue.trim()) return;
    if (resolvedSelected.kind === 'biometric') {
      athleteData.addBiometricValue(resolvedSelected.ab.id, newValue.trim(), recordedAt, newNote.trim() || undefined);
    } else {
      athleteData.addPerformanceParameterValue(resolvedSelected.pp.id, newValue.trim(), recordedAt, newNote.trim() || undefined,
        showMeasureSwitch && sideView !== 'lsi'
          ? { measureId: measureView.measureId, side: sideView === 'L' || sideView === 'R' ? sideView : undefined }
          : undefined);
    }
    setNewValue('');
    setNewDate(format(new Date(), 'yyyy-MM-dd'));
    setNewNote('');
  }, [resolvedSelected, newValue, newDate, newNote, newLeft, newRight, athleteData, showMeasureSwitch, measureView, perSide, sideView]);

  const handleDeleteValue = useCallback((valueId: string) => {
    if (!resolvedSelected) return;
    if (resolvedSelected.kind === 'biometric') {
      athleteData.deleteBiometricValue(resolvedSelected.ab.id, valueId);
    } else {
      athleteData.deletePerformanceParameterValue(resolvedSelected.pp.id, valueId);
    }
  }, [resolvedSelected, athleteData]);

  const startEditValue = (v: ParameterValue) => {
    setEditingValueId(v.id);
    setEditValue(v.value);
    setEditDate(format(parseRecordedAt(v.recordedAt), 'yyyy-MM-dd'));
    setEditNote(v.note ?? '');
  };

  /** Changes of results the athlete entered; false when they weren't saved */
  const saveReported = useCallback(async (changes: SideValueChange[], refOf: (side: 'L' | 'R') => string): Promise<boolean> => {
    try {
      await changeReported(changes, refOf);
      return true;
    } catch (err) {
      console.error('[performance] result not saved', err);
      toast({ title: 'Not saved', description: err instanceof Error ? err.message : 'Please try again.', variant: 'destructive' });
      return false;
    }
  }, [changeReported]);

  const handleSaveEditValue = useCallback(async (v: ParameterValue) => {
    if (!resolvedSelected || !editValue.trim() || savingEdit) return;
    // Keep the original time when the date is unchanged
    const sameDay = format(parseRecordedAt(v.recordedAt), 'yyyy-MM-dd') === editDate;
    const patch = {
      value: editValue.trim(),
      recordedAt: sameDay || !editDate ? v.recordedAt : new Date(`${editDate}T12:00:00`).toISOString(),
      note: editNote.trim() || undefined,
    };
    if (v.selfReported) {
      setSavingEdit(true);
      const saved = await saveReported([{ type: 'update', id: v.id, patch }], () => '');
      setSavingEdit(false);
      if (!saved) return;
    } else if (resolvedSelected.kind === 'biometric') {
      athleteData.updateBiometricValue(resolvedSelected.ab.id, v.id, patch);
    } else {
      athleteData.updatePerformanceParameterValue(resolvedSelected.pp.id, v.id, patch);
    }
    setEditingValueId(null);
  }, [resolvedSelected, editValue, editDate, editNote, athleteData, savingEdit, saveReported]);

  const handleSaveSideEntry = useCallback(async (entry: SideEntry, edit: SideEntryEdit): Promise<boolean> => {
    if (resolvedSelected?.kind !== 'performance') return false;
    const ppId = resolvedSelected.pp.id;
    const changes = sideEntryChanges(entry, edit);
    if (entry.selfReported) {
      const paramId = resolvedSelected.pp.athleticismParameterId;
      return saveReported(changes, side => measureRef(paramId, measureView.measureId, side));
    }
    for (const c of changes) {
      if (c.type === 'update') athleteData.updatePerformanceParameterValue(ppId, c.id, c.patch);
      else if (c.type === 'delete') athleteData.deletePerformanceParameterValue(ppId, c.id);
      else athleteData.addPerformanceParameterValue(ppId, c.value, c.recordedAt, c.note, { measureId: measureView.measureId, side: c.side });
    }
    return true;
  }, [resolvedSelected, athleteData, measureView.measureId, saveReported]);

  const handleDeleteSideEntry = useCallback((entry: SideEntry) => {
    for (const v of [entry.L, entry.R]) if (v) handleDeleteValue(v.id);
  }, [handleDeleteValue]);

  // Selecting another metric (or another measure / side of it) ends an open edit, and a value or
  // note typed but not added is not carried over — it would land on the wrong metric (82 cm became
  // 82 % body fat). The date stays.
  const selectedKey = resolvedSelected ? (resolvedSelected.kind === 'biometric' ? resolvedSelected.ab.id : resolvedSelected.pp.id) : null;
  useEffect(() => {
    setEditingValueId(null);
    setNewValue('');
    setNewLeft('');
    setNewRight('');
    setNewNote('');
  }, [selectedKey, measureView.measureId, measureView.side]);

  // Newly added metric: cursor straight into "Value"
  useEffect(() => {
    if (!focusValueFor || focusValueFor !== selectedKey) return;
    const t = setTimeout(() => valueInputRef.current?.focus(), 50);
    setFocusValueFor(null);
    return () => clearTimeout(t);
  }, [focusValueFor, selectedKey]);

  const handleRemoveBiometric = useCallback((ab: AthleteBiometric) => {
    if (resolvedSelected?.kind === 'biometric' && resolvedSelected.ab.id === ab.id) {
      setSelected(null);
    }
    athleteData.removeBiometricFromAthlete(ab.id);
  }, [resolvedSelected, athleteData]);

  const handleRemovePerformance = useCallback((pp: AthletePerformanceParameter) => {
    if (resolvedSelected?.kind === 'performance' && resolvedSelected.pp.id === pp.id) {
      setSelected(null);
    }
    athleteData.removePerformanceParameter(pp.id);
  }, [resolvedSelected, athleteData]);

  /** Select a just-added metric and put the cursor into "Value" */
  const selectNew = (item: SelectedItem) => {
    setSearch('');
    setSelected(item);
    setNewValue('');
    setNewNote('');
    setNewDate(format(new Date(), 'yyyy-MM-dd'));
    setFocusValueFor(item.kind === 'biometric' ? item.ab.id : item.pp.id);
  };

  const handleAddBiometric = async () => {
    if (selectedBiometricDefId === 'new') {
      if (!newBiometricName.trim()) return;
      // A new body metric is a parameter marked "Biometric" in the parameter database — one place
      // for all metrics; it can be scheduled as a test and filled in from the athlete app
      const created = await addParameter({
        name: newBiometricName.trim(),
        unit: newBiometricUnit.trim() || undefined,
        category: 'Body Metrics',
        isBiometric: true,
      });
      const pp = await athleteData.addPerformanceParameter(athlete.id, created.id);
      selectNew({ kind: 'performance', pp, param: created });
    } else if (selectedBiometricDefId.startsWith('param:')) {
      const paramId = selectedBiometricDefId.slice('param:'.length);
      const pp = await athleteData.addPerformanceParameter(athlete.id, paramId);
      const param = athleticismParameters.find(p => p.id === paramId);
      if (param) selectNew({ kind: 'performance', pp, param });
    } else if (selectedBiometricDefId) {
      const ab = await athleteData.addBiometricToAthlete(athlete.id, selectedBiometricDefId);
      const def = athleteData.getBiometricDefinition(selectedBiometricDefId);
      if (def) selectNew({ kind: 'biometric', ab, def });
    }
    setShowAddBiometric(false);
    setSelectedBiometricDefId('');
    setNewBiometricName('');
    setNewBiometricUnit('');
  };

  const handleAddPerformance = async () => {
    if (!selectedAthleticismParamId) return;
    const pp = await athleteData.addPerformanceParameter(athlete.id, selectedAthleticismParamId);
    const param = athleticismParameters.find(p => p.id === selectedAthleticismParamId);
    if (param) selectNew({ kind: 'performance', pp, param });
    setShowAddPerformance(false);
    setSelectedAthleticismParamId('');
    setPerformanceComboOpen(false);
  };

  // ── Render ───────────────────────────────────────────────────────────────────

  // Shared right panel (used by bio + performance tabs)
  const rightPanel = (
    <div className="flex-1 min-w-0 flex flex-col">
      {!resolvedSelected ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 text-muted-foreground">
          <LineChart className="h-10 w-10 opacity-30" />
          <p className="text-sm">Select a metric to view its history</p>
        </div>
      ) : (
        <ScrollArea className="flex-1">
          <div className="p-5 space-y-5">

            {/* Header */}
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-lg font-semibold">{selectedName}</h3>
                {latestSides ? (
                  <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 mt-1">
                    {(['L', 'R'] as const).map(sd => {
                      const v = sd === 'L' ? latestSides.l : latestSides.r;
                      return (
                        <span key={sd} className="flex items-baseline gap-1">
                          <span className="text-xs font-medium" style={{ color: SIDE_COLORS[sd] }}>{SIDE_NAMES[sd]}</span>
                          <span className="text-2xl font-bold">{v ? v.value : '–'}</span>
                          {v && selectedUnit && <span className="text-muted-foreground text-sm">{selectedUnit}</span>}
                        </span>
                      );
                    })}
                    {latestSides.lsi !== null && (
                      <span className="text-sm text-muted-foreground">LSI <span className="font-semibold text-foreground">{latestSides.lsi} %</span></span>
                    )}
                    <span className="text-xs text-muted-foreground">
                      as of {format(parseRecordedAt(getLatestValue([latestSides.l, latestSides.r].filter((x): x is ParameterValue => !!x))!.recordedAt), 'MMM d, yyyy')}
                    </span>
                  </div>
                ) : latestValue ? (
                  <div className="flex items-baseline gap-1.5 mt-1">
                    <span className="text-3xl font-bold">{latestValue.value}</span>
                    {selectedUnit && (
                      <span className="text-muted-foreground text-sm">{selectedUnit}</span>
                    )}
                    <span className="text-xs text-muted-foreground ml-1">
                      as of {format(parseRecordedAt(latestValue.recordedAt), 'MMM d, yyyy')}
                    </span>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground mt-1">No measurements yet</p>
                )}
              </div>
              {resolvedSelected.kind === 'performance' && (
                <Badge variant="secondary" className="text-xs">
                  {resolvedSelected.param.category || 'Performance'}
                </Badge>
              )}
            </div>

            {/* Measure / side of the parameter */}
            {showMeasureSwitch && measureParam && (
              <div className="flex flex-wrap items-center gap-1.5">
                {hasCustomMeasures(measureParam) && parameterMeasures(measureParam).map(m => (
                  <Button key={m.id} size="sm" variant={(measureView.measureId ?? 'main') === m.id ? 'default' : 'outline'} className="h-7 text-xs"
                    onClick={() => setMeasureView(v => ({ measureId: m.id, side: v.side === 'lsi' && m.kind !== 'number' ? undefined : v.side }))}>
                    {m.name}
                  </Button>
                ))}
                {measureParam.perSide && (
                  <>
                    {hasCustomMeasures(measureParam) && <span className="mx-1 h-4 w-px bg-border" />}
                    {([[undefined, 'Left & Right'], ['lsi', 'LSI'], ['none', 'Without side']] as const)
                      .filter(([sd]) => (sd !== 'lsi' || activeMeasure?.kind === 'number') && (sd !== 'none' || hasSidelessValues))
                      .map(([sd, label]) => (
                        <Button key={label} size="sm" variant={measureView.side === sd ? 'default' : 'outline'} className="h-7 text-xs"
                          title={sd === 'none' ? 'Older values recorded before left / right was set up' : undefined}
                          onClick={() => setMeasureView(v => ({ ...v, side: sd }))}>
                          {label}
                        </Button>
                      ))}
                  </>
                )}
              </div>
            )}

            {/* Chart */}
            {isQuantitative && (
              <div className="space-y-2">
                <div className="flex items-center gap-1">
                  {(['1M', '3M', '6M', '1Y', 'All'] as TimeRange[]).map(r => (
                    <Button
                      key={r}
                      variant={timeRange === r ? 'default' : 'ghost'}
                      size="sm"
                      className="h-7 text-xs px-2.5"
                      onClick={() => setTimeRange(r)}
                    >
                      {r}
                    </Button>
                  ))}
                  {(sideView === 'both' ? sideChartData : chartData).length >= 2 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="ml-auto h-7 text-xs px-2.5 text-muted-foreground"
                      title={fromZero ? 'Show small changes larger' : 'Start the axis at 0'}
                      onClick={() => setAxisFromZero(prev => ({ ...prev, [axisKey]: !fromZero }))}
                    >
                      {fromZero ? 'Zoom in' : 'Start at 0'}
                    </Button>
                  )}
                </div>
                {sideView === 'both' && sideChartData.length >= 2 ? (
                  <div className="h-48 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChartRc data={sideChartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="t" type="number" scale="time" {...timeAxisProps(sideChartData.map(d => d.t))} padding={{ left: 6, right: 6 }}
                          tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} />
                        <YAxis tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} domain={yDomain} ticks={yTicks} />
                        <Tooltip
                          contentStyle={{ backgroundColor: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))', borderRadius: '6px', fontSize: '12px' }}
                          formatter={(v: number, name: string) => [`${v}${selectedUnit ? ` ${selectedUnit}` : ''}`, name]}
                          labelFormatter={timeLabel}
                          labelStyle={{ color: 'hsl(var(--muted-foreground))' }}
                        />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        {(['L', 'R'] as const).map(sd => (
                          <Line key={sd} type="monotone" dataKey={sd} name={SIDE_NAMES[sd]} stroke={SIDE_COLORS[sd]} strokeWidth={2}
                            dot={{ r: 3, fill: SIDE_COLORS[sd] }} activeDot={{ r: 5 }} connectNulls isAnimationActive={false} />
                        ))}
                      </LineChartRc>
                    </ResponsiveContainer>
                  </div>
                ) : sideView !== 'both' && chartData.length >= 2 ? (
                  <div className="h-48 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                        <defs>
                          <linearGradient id="performanceGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.25} />
                            <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis
                          // True to time: points stand by their date, not at equal distances
                          dataKey="t"
                          type="number"
                          scale="time"
                          {...timeAxisProps(chartData.map(d => d.t))}
                          padding={{ left: 6, right: 6 }}
                          tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }}
                          axisLine={false}
                          tickLine={false}
                          domain={yDomain} ticks={yTicks}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: 'hsl(var(--popover))',
                            border: '1px solid hsl(var(--border))',
                            borderRadius: '6px',
                            fontSize: '12px',
                          }}
                          formatter={(v: number) => [`${v}${selectedUnit ? ` ${selectedUnit}` : ''}`, selectedName]}
                          labelFormatter={timeLabel}
                          labelStyle={{ color: 'hsl(var(--muted-foreground))' }}
                        />
                        <Area
                          type="monotone"
                          dataKey="value"
                          stroke="hsl(var(--primary))"
                          strokeWidth={2}
                          fill="url(#performanceGrad)"
                          dot={{ r: 3, fill: 'hsl(var(--primary))' }}
                          activeDot={{ r: 5 }}
                          // While it runs, the line would stand at its old place on the new axis
                          isAnimationActive={false}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <div className="h-48 w-full flex items-center justify-center border rounded-lg bg-muted/20">
                    <p className="text-sm text-muted-foreground">
                      {selectedValues.length === 0
                        ? 'Add measurements to see the chart'
                        : 'Add at least 2 measurements to see the chart'}
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Add measurement */}
            <div className="border rounded-lg p-4 space-y-3">
              <h4 className="text-sm font-medium">Add measurement</h4>
              <div className="flex gap-2 items-end">
                <div className="space-y-1">
                  <Label className="text-xs">Date</Label>
                  <Input
                    type="date"
                    value={newDate}
                    onChange={e => setNewDate(e.target.value)}
                    className="h-8 text-sm w-36"
                  />
                </div>
                {perSide && (sideView === 'both' || sideView === 'lsi') ? (
                  // Per-side parameter: left and right side by side
                  (['L', 'R'] as const).map(sd => {
                    const val = sd === 'L' ? newLeft : newRight;
                    const setVal = sd === 'L' ? setNewLeft : setNewRight;
                    // The measure's own unit (not the LSI's %)
                    const unit = activeMeasure?.kind === 'number' ? (activeMeasure.unit ?? '') : activeMeasure?.kind === 'scale' ? `/${activeMeasure.scaleMax ?? 10}` : '';
                    return (
                      <div key={sd} className="space-y-1 flex-1">
                        <Label className="text-xs" style={{ color: SIDE_COLORS[sd] }}>{SIDE_NAMES[sd]}{unit ? ` (${unit})` : ''}</Label>
                        {activeMeasure?.kind === 'levels' || activeMeasure?.kind === 'passFail' ? (
                          <select value={val} onChange={e => setVal(e.target.value)}
                            className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm">
                            <option value="">Pick…</option>
                            {(activeMeasure.kind === 'levels' ? (activeMeasure.levels ?? []) : ['Passed', 'Not passed']).map(l => <option key={l} value={l}>{l}</option>)}
                          </select>
                        ) : (
                          <Input
                            ref={sd === 'L' ? valueInputRef : undefined}
                            value={val}
                            onChange={e => setVal(e.target.value)}
                            placeholder="0.0"
                            className="h-8 text-sm"
                            onKeyDown={e => e.key === 'Enter' && !newNote.trim() && handleAddValue()}
                          />
                        )}
                      </div>
                    );
                  })
                ) : (
                <div className="space-y-1 flex-1">
                  <Label className="text-xs">Value{selectedUnit ? ` (${selectedUnit})` : ''}</Label>
                  {showMeasureSwitch && (activeMeasure?.kind === 'levels' || activeMeasure?.kind === 'passFail') && measureView.side !== 'lsi' ? (
                    // Levels / pass-fail: pick one (stored as its name)
                    <select value={newValue} onChange={e => setNewValue(e.target.value)}
                      className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm">
                      <option value="">Pick…</option>
                      {(activeMeasure.kind === 'levels' ? (activeMeasure.levels ?? []) : ['Passed', 'Not passed']).map(l => <option key={l} value={l}>{l}</option>)}
                    </select>
                  ) : (
                    <Input
                      ref={valueInputRef}
                      value={newValue}
                      onChange={e => setNewValue(e.target.value)}
                      placeholder={measureView.side === 'lsi' ? 'calculated from left and right' : isQuantitative ? '0.0' : 'Enter value'}
                      disabled={showMeasureSwitch && measureView.side === 'lsi'}
                      className="h-8 text-sm"
                      onKeyDown={e => e.key === 'Enter' && !newNote.trim() && handleAddValue()}
                    />
                  )}
                </div>
                )}
                <Button size="sm" className="h-8" onClick={handleAddValue}
                  disabled={perSide && (sideView === 'both' || sideView === 'lsi') ? !newLeft.trim() && !newRight.trim() : !newValue.trim()}>
                  <Plus className="h-3.5 w-3.5 mr-1" /> Add
                </Button>
              </div>
              {perSide && (sideView === 'both' || sideView === 'lsi') && newLsi !== null && (
                <p className="text-xs text-muted-foreground">LSI {newLsi} %</p>
              )}
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Note <span className="font-normal">(optional)</span></Label>
                <Input
                  value={newNote}
                  onChange={e => setNewNote(e.target.value)}
                  placeholder="Testing conditions, remarks…"
                  className="h-8 text-sm"
                  onKeyDown={e => e.key === 'Enter' && handleAddValue()}
                />
              </div>
            </div>

            {/* History */}
            {sortedHistory.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-sm font-medium">History</h4>
                {sideView === 'both' ? (
                  // Left and right of one testing occasion are one entry
                  <SideHistory
                    key={`${selectedKey}|${measureView.measureId ?? ''}`}
                    values={sortedHistory}
                    unit={selectedUnit}
                    showLsi={activeMeasure?.kind === 'number'}
                    colors={SIDE_COLORS}
                    onSave={handleSaveSideEntry}
                    onDelete={handleDeleteSideEntry}
                  />
                ) : (
                <div className="border rounded-lg divide-y">
                  {sortedHistory.map(v => editingValueId === v.id ? (
                    <div key={v.id} className="px-4 py-3 text-sm space-y-2 bg-muted/30">
                      <div className="flex gap-2 items-end">
                        <div className="space-y-1">
                          <Label className="text-xs">Date</Label>
                          <Input type="date" value={editDate} onChange={e => setEditDate(e.target.value)} className="h-8 text-sm w-36" />
                        </div>
                        <div className="space-y-1 flex-1">
                          <Label className="text-xs">Value{selectedUnit ? ` (${selectedUnit})` : ''}</Label>
                          <Input
                            autoFocus
                            value={editValue}
                            onChange={e => setEditValue(e.target.value)}
                            className="h-8 text-sm"
                            onKeyDown={e => {
                              if (e.key === 'Enter') handleSaveEditValue(v);
                              if (e.key === 'Escape') setEditingValueId(null);
                            }}
                          />
                        </div>
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs text-muted-foreground">Note <span className="font-normal">(optional)</span></Label>
                        <Input
                          value={editNote}
                          onChange={e => setEditNote(e.target.value)}
                          placeholder="Testing conditions, remarks…"
                          className="h-8 text-sm"
                          onKeyDown={e => {
                            if (e.key === 'Enter') handleSaveEditValue(v);
                            if (e.key === 'Escape') setEditingValueId(null);
                          }}
                        />
                      </div>
                      <div className="flex justify-end gap-2">
                        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setEditingValueId(null)}>Cancel</Button>
                        <Button size="sm" className="h-7 text-xs gap-1" onClick={() => handleSaveEditValue(v)} disabled={!editValue.trim() || savingEdit}>
                          <Check className="h-3 w-3" /> Save
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div key={v.id} className={cn(
                      'px-4 py-2.5 text-sm group',
                      v.selfReported ? 'bg-amber-50/40' : '',
                    )}>
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground text-xs w-28 shrink-0">
                          {format(parseRecordedAt(v.recordedAt), 'MMM d, yyyy')}
                        </span>
                        <span className="font-medium flex-1">
                          {v.value}{selectedUnit ? ` ${selectedUnit}` : ''}
                        </span>
                        {v.selfReported && (
                          <span className="text-[10px] font-medium text-amber-700 bg-amber-100 border border-amber-200 rounded-full px-2 py-0.5 shrink-0 mr-1">
                            Self-reported
                          </span>
                        )}
                        {/* The LSI is calculated from left and right: nothing to edit */}
                        {sideView !== 'lsi' && (
                          <div className="flex gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 shrink-0">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-muted-foreground hover:text-foreground"
                              onClick={() => startEditValue(v)}
                              title="Edit measurement"
                            >
                              <Pencil className="h-3 w-3" />
                            </Button>
                            {!v.selfReported && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6 text-muted-foreground hover:text-destructive"
                                onClick={() => handleDeleteValue(v.id)}
                                title="Delete measurement"
                              >
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                      {v.note && (
                        <p className="text-xs text-muted-foreground mt-1 ml-28 italic">
                          "{v.note}"
                        </p>
                      )}
                      <ValueAttachments paths={v.attachments} />
                    </div>
                  ))}
                </div>
                )}
              </div>
            )}

          </div>
        </ScrollArea>
      )}
    </div>
  );

  /** An overview card: the full history of its value */
  const openFromOverview = (source: CardSource) => {
    if (source.type === 'exercise') {
      setOpenExercise(source.name);
      setTopTab('exercise');
    } else if (source.type === 'param') {
      const pp = athletePerformanceParams.find(x => x.athleticismParameterId === source.id);
      const param = athleticismParameters.find(x => x.id === source.id);
      if (!pp || !param) return;
      setSelected({ kind: 'performance', pp, param });
      setTopTab(param.isBiometric ? 'bio' : 'performance');
    } else if (source.type === 'bio') {
      const found = overviewBiometrics.find(b => b.def.id === source.id);
      if (!found) return;
      setSelected({ kind: 'biometric', ...found });
      setTopTab('bio');
    }
  };

  const TABS = [
    { key: 'overview'    as TopTab, label: 'Overview',         icon: <LayoutGrid className="h-3.5 w-3.5" /> },
    { key: 'bio'         as TopTab, label: 'Body Metrics',     icon: <Activity   className="h-3.5 w-3.5" /> },
    { key: 'performance' as TopTab, label: 'Performance',      icon: <TrendingUp className="h-3.5 w-3.5" /> },
    { key: 'exercise'    as TopTab, label: 'Exercise Metrics', icon: <Dumbbell   className="h-3.5 w-3.5" /> },
  ];

  // ── Shared tab strip (spans full width above all panels) ────────────────
  const tabStrip = (
    <div className="flex border-b shrink-0">
      {TABS.map(({ key, label, icon }) => (
        <button
          key={key}
          onClick={() => { setTopTab(key); setSearch(''); setOpenExercise(null); }}
          className={cn(
            'flex-1 flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium transition-colors border-b-2 -mb-px',
            topTab === key
              ? 'border-primary text-primary'
              : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/40'
          )}
        >
          {icon}
          {label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {tabStrip}

      {/* ── Exercise tab: full-width ──────────────────────────────────── */}
      {topTab === 'exercise' && <ExerciseMetricsTab athlete={athlete} connectionsLoading={connectionsLoading} connection={connectionProp} initialExercise={openExercise} />}

      {/* ── Overview: the coach's cards ──────────────────────────────── */}
      {topTab === 'overview' && (
        <AthleteOverview
          key={athlete.id}
          athleteId={athlete.id}
          athleteName={[athlete.firstName, athlete.lastName].filter(Boolean).join(' ') || 'Athlete'}
          connection={connection}
          parameters={athleticismParameters}
          tracked={athletePerformanceParams}
          biometrics={overviewBiometrics}
          reported={selfReportedMap}
          cards={cards}
          setCards={setCards}
          cardsLoading={cardsLoading}
          onOpen={openFromOverview}
        />
      )}

      {/* ── Bio + Performance tabs: left list + right detail ─────────── */}
      {topTab !== 'exercise' && topTab !== 'overview' && (
      <div className="flex flex-1 min-h-0">

      {/* ── Left panel ────────────────────────────────────────────────────── */}
      {/* Rows wrap long names: the scroll area's inner wrapper is a block, not the default table (which grew to the full text width and pushed Value / Updated out of view) */}
      <div className="w-96 shrink-0 border-r flex flex-col">

        {/* Search + Add */}
        <div className="p-3 border-b flex items-center gap-2 shrink-0">
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
            <Input
              placeholder={topTab === 'bio' ? 'Search metrics…' : 'Search parameters…'}
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="pl-8 h-8 text-sm"
            />
          </div>
          <Button
            variant="outline" size="sm" className="h-8 gap-1 shrink-0 text-xs"
            onClick={() => topTab === 'bio' ? setShowAddBiometric(true) : setShowAddPerformance(true)}
          >
            <Plus className="h-3.5 w-3.5" />
            Add
          </Button>
          <Button
            variant="ghost" size="sm" className="h-8 w-8 p-0 shrink-0"
            title="Export body metrics & performance parameters to XLSX"
            onClick={() => exportPerformanceXLSX(
              athleteBiometrics,
              athleteData.biometricDefinitions,
              athletePerformanceParams,
              athleticismParameters,
              [athlete.firstName, athlete.lastName].filter(Boolean).join(' ') || 'Athlete',
            )}
          >
            <Download className="h-3.5 w-3.5" />
          </Button>
        </div>

        {/* List area */}
        {topTab === 'bio' && (
          <ScrollArea className="flex-1 [&>[data-radix-scroll-area-viewport]>div]:!block">
            <ColumnHeaders />
            {filteredBiometrics.length === 0 && filteredBiometricParams.length === 0 ? (
              <p className="text-xs text-muted-foreground px-3 py-2.5">
                {search ? 'No matches.' : 'No metrics tracked yet.'}
              </p>
            ) : (
              filteredBiometrics.map(ab => {
                const def = athleteData.getBiometricDefinition(ab.biometricDefinitionId);
                if (!def) return null;
                // Include the athlete's self-reported values (athlete app), like the detail view
                const latest = getLatestValue(withSelfReported(ab.values, selfReportedMap.get(`bio:${ab.biometricDefinitionId}`)));
                const isSel = resolvedSelected?.kind === 'biometric' && resolvedSelected.ab.id === ab.id;
                return (
                  <MetricRow
                    key={ab.id}
                    name={def.name}
                    unit={def.unit}
                    latestValue={latest}
                    isSelected={isSel}
                    isSystem={def.isSystem}
                    onSelect={() => setSelected({ kind: 'biometric', ab, def })}
                    onRemove={() => handleRemoveBiometric(ab)}
                  />
                );
              })
            )}
            {filteredBiometricParams.map(pp => {
              const param = athleticismParameters.find(p => p.id === pp.athleticismParameterId);
              if (!param) return null;
              const { latest, valueText } = listLatest(pp, param);
              const isSel = resolvedSelected?.kind === 'performance' && resolvedSelected.pp.id === pp.id;
              return (
                <MetricRow
                  key={pp.id}
                  name={param.name}
                  unit={param.unit}
                  latestValue={latest}
                  valueText={valueText}
                  isSelected={isSel}
                  onSelect={() => setSelected({ kind: 'performance', pp, param })}
                  onRemove={() => handleRemovePerformance(pp)}
                />
              );
            })}
          </ScrollArea>
        )}

        {topTab === 'performance' && (
          <ScrollArea className="flex-1 [&>[data-radix-scroll-area-viewport]>div]:!block">
            <ColumnHeaders />
            {filteredPerformance.length === 0 ? (
              <p className="text-xs text-muted-foreground px-3 py-2.5">
                {search ? 'No matches.' : 'No performance parameters tracked.'}
              </p>
            ) : (
              filteredPerformance.map(pp => {
                const param = athleticismParameters.find(p => p.id === pp.athleticismParameterId);
                if (!param) return null;
                // Include the athlete's self-reported values (athlete app), like the detail view
                const { latest, valueText } = listLatest(pp, param);
                const isSel = resolvedSelected?.kind === 'performance' && resolvedSelected.pp.id === pp.id;
                return (
                  <MetricRow
                    key={pp.id}
                    name={param.name}
                    unit={param.unit}
                    latestValue={latest}
                    valueText={valueText}
                    isSelected={isSel}
                    onSelect={() => setSelected({ kind: 'performance', pp, param })}
                    onRemove={() => handleRemovePerformance(pp)}
                  />
                );
              })
            )}
          </ScrollArea>
        )}
      </div>

      {/* ── Right panel ───────────────────────────────────────────────────── */}
      {rightPanel}

      </div>
      )}

      {/* ── Add Biometric Dialog ─────────────────────────────────────────── */}
      <Dialog open={showAddBiometric} onOpenChange={setShowAddBiometric}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Body Metric</DialogTitle>
            <DialogDescription>
              Track a biometric or anthropometric measurement for this athlete.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Select metric</Label>
              <Select value={selectedBiometricDefId} onValueChange={setSelectedBiometricDefId}>
                <SelectTrigger>
                  <SelectValue placeholder="Choose a metric" />
                </SelectTrigger>
                <SelectContent>
                  {availableBiometricDefs.map(def => (
                    <SelectItem key={def.id} value={def.id}>
                      {def.name}{def.unit ? ` (${def.unit})` : ''}
                    </SelectItem>
                  ))}
                  {availableBiometricParams.map(param => (
                    <SelectItem key={`param:${param.id}`} value={`param:${param.id}`}>
                      {param.name}{param.unit ? ` (${param.unit})` : ''}
                    </SelectItem>
                  ))}
                  <SelectItem value="new">+ Create custom metric</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {selectedBiometricDefId === 'new' && (
              <>
                <div className="space-y-2">
                  <Label>Name</Label>
                  <Input
                    placeholder="e.g., Blood Pressure"
                    value={newBiometricName}
                    onChange={e => setNewBiometricName(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Unit (optional)</Label>
                  <Input
                    placeholder="e.g., cm, mmHg, bpm"
                    value={newBiometricUnit}
                    onChange={e => setNewBiometricUnit(e.target.value)}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  Added to your parameter database as a biometric — available for every athlete, as a test and as a goal.
                </p>
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddBiometric(false)}>Cancel</Button>
            <Button
              onClick={handleAddBiometric}
              disabled={!selectedBiometricDefId || (selectedBiometricDefId === 'new' && !newBiometricName.trim())}
            >
              Add
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Add Performance Parameter Dialog ─────────────────────────────── */}
      <Dialog open={showAddPerformance} onOpenChange={setShowAddPerformance}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Performance Parameter</DialogTitle>
            <DialogDescription>
              Select a parameter from the Athleticism Database to track for this athlete.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Select parameter</Label>
              <Popover open={performanceComboOpen} onOpenChange={setPerformanceComboOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" role="combobox" className="w-full justify-between h-auto min-h-10 whitespace-normal text-left">
                    <span className="min-w-0 break-words">
                      {selectedAthleticismParamId
                        ? athleticismParameters.find(p => p.id === selectedAthleticismParamId)?.name
                        : 'Select a parameter…'}
                    </span>
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
                  <Command>
                    <CommandInput placeholder="Search parameters…" />
                    <CommandList>
                      <CommandEmpty>No parameters found. Add them in the Athleticism Database first.</CommandEmpty>
                      <CommandGroup>
                        {availableAthleticismParams.map(param => (
                          <CommandItem
                            key={param.id}
                            value={param.name}
                            onSelect={() => {
                              setSelectedAthleticismParamId(param.id);
                              setPerformanceComboOpen(false);
                            }}
                          >
                            <Check className={cn('mr-2 h-4 w-4 shrink-0', selectedAthleticismParamId === param.id ? 'opacity-100' : 'opacity-0')} />
                            <span className="min-w-0 break-words">{param.name}</span>
                            {param.unit && <span className="ml-2 shrink-0 text-muted-foreground text-sm">({param.unit})</span>}
                            {param.category && <Badge variant="secondary" className="ml-2 shrink-0 text-xs">{param.category}</Badge>}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddPerformance(false)}>Cancel</Button>
            <Button onClick={handleAddPerformance} disabled={!selectedAthleticismParamId}>Add</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </div>
  );
}
