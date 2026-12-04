import { metricRefOf, monitoringRefsOf, monitoringSideOf } from '@/utils/parameterMeasures';

/** A monitoring question's series: without a side under its reference, per side "<ref>::L" / "::R" */
const metricSeriesKey = (ref: string, side?: 'L' | 'R') => (side ? `${ref}::${side}` : ref);
import { useState, useEffect, useMemo, useCallback } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { ChevronLeft, ChevronRight, ChevronDown, ChevronUp, Dumbbell, Link2, CheckCircle2, Clock, BedDouble, Activity, AlertTriangle, Plus, BookOpen, Check, GripVertical, Trash2, MessageCircle, Trophy, Calendar, ClipboardCheck, Loader2, ArrowUp, ArrowDown, Settings2 } from 'lucide-react';
import { CoachAthleteProgressTab } from '@/components/coach-mobile/CoachAthleteProgressTab';
import { CoachAthleteSettingsTab } from '@/components/coach-mobile/CoachAthleteSettingsTab';
import { DragDropContext, Droppable, Draggable } from '@hello-pangea/dnd';
import type { DropResult } from '@hello-pangea/dnd';
import { cn } from '@/lib/utils';
import { useAthletes } from '@/hooks/useAthletes';
import { useAthleteConnections } from '@/hooks/useAthleteConnections';
import { supabase } from '@/lib/supabase';
import type { AthleteScheduleEntry, SessionSummary, ExerciseSummary, AthleteCalendarEvent } from '@/hooks/useAthleteApp';
import { useCalendarEvents, eventCoversDate, eventDateList } from '@/hooks/useCalendarEvents';
import { patchScheduleEvents, scheduleEntryOf } from '@/utils/athleteScheduleSync';
import { eventRangeLabel } from '@/utils/eventRange';
import type { CalendarEvent } from '@/hooks/useCalendarEvents';
import { CalendarEventDialog } from '@/components/shared/CalendarEventDialog';
import { format, parseISO } from 'date-fns';
import { IntensityBadge, INTENSITY_CONFIG } from '@/components/athlete-app/IntensityBadge';
import { Card, CardContent } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useAthleteCheckins, wellnessComposite, type AthleteCheckin } from '@/hooks/useAthleteCheckins';
import { DEFAULT_MONITORING_CONFIG, type AthleteNote } from '@/types/athlete';
import { FRONT_REGIONS, BACK_REGIONS, nrsSeverityColor, nrsSeverityStroke, svgRegionKey, svgRegionKeyLegacy } from '@/lib/bodyMapData';
import { LineChart, Line, ResponsiveContainer, XAxis, YAxis, Tooltip, CartesianGrid, ComposedChart, Area } from 'recharts';
import { lastPerDay, outsideRange, rangeStatus, withNormalRange, type TrendPoint, type GapPoint } from '@/utils/normalRange';
import { fillMissingDays } from '@/utils/dailySeries';
import { useSessionLibrary } from '@/hooks/useSessionLibrary';
import { useAppointments } from '@/hooks/useAppointments';
import { MonthCalendarSheet, type MonthDayMarks } from '@/components/shared/MonthCalendarSheet';
import type { SessionLibraryEntry } from '@/types/sessionLibrary';
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from 'react-i18next';
import { dayIntensityFromSessions } from '@/utils/dayIntensity';
import { TestDetailsDialog } from '@/components/athlete-app/TestDetailsDialog';
import { useParametersDataV2 } from '@/hooks/useParametersDataV2';
import { measureById, parseMeasureRef } from '@/utils/parameterMeasures';
import { CalendarBusyError, isCalendarBusy, useCalendarWriteGate } from '@/components/athletes/AthleteEditGate';
import { pickSessionLog } from '@/utils/sessionLogMatch';

// ── Monitoring helpers ─────────────────────────────────────────────────────────

const WELLNESS_LABELS: Record<string, string> = {
  fatigue: 'Energy', sleep: 'Sleep', soreness: 'Soreness', stress: 'Stress', mood: 'Mood',
};
const WELLNESS_DOT_COLORS: Record<number, string> = {
  1: 'bg-red-500', 2: 'bg-orange-400', 3: 'bg-amber-400', 4: 'bg-green-400', 5: 'bg-green-600',
};
const WELLNESS_TEXT_COLORS: Record<number, string> = {
  1: 'text-red-600', 2: 'text-orange-500', 3: 'text-amber-500', 4: 'text-green-500', 5: 'text-green-700',
};
const WELLNESS_KEYS = ['fatigue', 'sleep', 'soreness', 'stress', 'mood'] as const;
type WellnessKey = typeof WELLNESS_KEYS[number];
const WELLNESS_FIELD: Record<WellnessKey, keyof AthleteCheckin> = {
  fatigue: 'wellnessFatigue', sleep: 'wellnessSleep', soreness: 'wellnessSoreness',
  stress: 'wellnessStress', mood: 'wellnessMood',
};

function fmtMonitoringDate(dateStr: string, todayStr: string, t?: (key: string) => string): string {
  if (dateStr === todayStr) return t ? t('coachMobile.athleteProfile.today') : 'Today';
  const yesterday = toLocalDateStr(new Date(Date.now() - 86400000));
  if (dateStr === yesterday) return t ? t('coachMobile.athleteProfile.yesterday') : 'Yesterday';
  return new Date(dateStr + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

function NoteEntry({ note }: { note: AthleteNote }) {
  const { t } = useTranslation();
  return (
    <div className="rounded-lg border bg-muted/30 px-3 py-2 text-sm">
      <p className="flex items-center gap-1 text-xs text-muted-foreground mb-1">
        <Clock className="h-3 w-3 shrink-0" />
        {format(new Date(note.timestamp), 'MMM d, yyyy · HH:mm')}
        {note.id === '__migrated__' && <span className="ml-1 italic">{t('coachMobile.athleteProfile.imported')}</span>}
      </p>
      <p className="whitespace-pre-wrap leading-snug">{note.text}</p>
    </div>
  );
}

function ScoreDots({ value, max = 5 }: { value: number | null; max?: number }) {
  const v = value ?? 0;
  return (
    <div className="flex gap-0.5">
      {Array.from({ length: max }, (_, i) => (
        <div key={i} className={cn('w-2.5 h-2.5 rounded-full', i < v ? (WELLNESS_DOT_COLORS[v] ?? 'bg-primary') : 'bg-muted')} />
      ))}
    </div>
  );
}

const ILLNESS_SYMPTOM_LABELS: Record<string, string> = {
  fever: 'Fever', fatigue: 'Fatigue', lymph_nodes: 'Swollen lymph nodes',
  sore_throat: 'Sore throat', blocked_nose: 'Blocked/runny nose', cough: 'Cough',
  breathing: 'Breathing difficulties', headache: 'Headache', nausea: 'Nausea',
  vomiting: 'Vomiting', diarrhoea: 'Diarrhoea', constipation: 'Constipation',
  fainting: 'Fainting', rash: 'Rash/itching', arrhythmia: 'Arrhythmia',
  chest_pain: 'Chest pain', abdominal_pain: 'Abdominal pain', numbness: 'Numbness',
  anxiety: 'Anxiety', low_mood: 'Low mood', irritability: 'Irritability',
  eye_problems: 'Eye problems', ear_problems: 'Ear problems', urinary: 'Urinary symptoms',
};

interface PainDotInfo { cx: number; cy: number; view: 'front' | 'back'; nrs: number }

function buildMobilePainDots(painAreas: AthleteCheckin['painAreas']): PainDotInfo[] {
  const dots: PainDotInfo[] = [];
  for (const area of painAreas) {
    const key = area.regionKey ?? String(area.areaId);
    // svgRegionKeyLegacy also matches un-migrated pre-view-split records, so
    // old data still renders (on both views, as it always did).
    for (const r of FRONT_REGIONS) {
      if (svgRegionKey(r) === key || svgRegionKeyLegacy(r) === key) { dots.push({ cx: r.x + r.w / 2, cy: r.y + r.h / 2, view: 'front', nrs: area.severity }); break; }
    }
    for (const r of BACK_REGIONS) {
      if (svgRegionKey(r) === key || svgRegionKeyLegacy(r) === key) { dots.push({ cx: r.x + r.w / 2, cy: r.y + r.h / 2, view: 'back',  nrs: area.severity }); break; }
    }
  }
  return dots;
}

function MobileBodyMap({ painAreas }: { painAreas: AthleteCheckin['painAreas'] }) {
  const { t: tMap } = useTranslation();
  const dots      = buildMobilePainDots(painAreas);
  const frontDots = dots.filter(d => d.view === 'front');
  const backDots  = dots.filter(d => d.view === 'back');

  function HalfMap({ imgSrc, viewBox, viewDots, label }: { imgSrc: string; viewBox: string; viewDots: PainDotInfo[]; label: string }) {
    return (
      <div className="flex-1">
        <p className="text-[10px] text-muted-foreground text-center mb-1 font-medium uppercase tracking-wide">{label}</p>
        <div className="relative" style={{ height: '155px' }}>
          <img src={imgSrc} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
          <svg style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' }} viewBox={viewBox} preserveAspectRatio="xMidYMid meet">
            {viewDots.map((d, i) => (
              <g key={i}>
                <circle cx={d.cx} cy={d.cy} r={8} fill={nrsSeverityColor(d.nrs)} stroke={nrsSeverityStroke(d.nrs)} strokeWidth={1.5} />
                <text x={d.cx} y={d.cy + 4} textAnchor="middle" fontSize="8" fontWeight="bold" fill="white">{d.nrs}</text>
              </g>
            ))}
          </svg>
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-2 pt-1">
      <HalfMap imgSrc="/bodymap-front.png" viewBox="0 0 193 306" viewDots={frontDots} label={tMap('coachMobile.athleteProfile.front')} />
      <HalfMap imgSrc="/bodymap-back.png"  viewBox="0 0 211 317" viewDots={backDots}  label={tMap('coachMobile.athleteProfile.back')}  />
    </div>
  );
}

// ── Chart helpers ─────────────────────────────────────────────────────────────

const DAY_OPTIONS = [7, 14, 28, 90] as const;

function DaysSelector({ selected, onChange }: { selected: number; onChange: (d: number) => void }) {
  return (
    <div className="flex gap-1">
      {DAY_OPTIONS.map(d => (
        <button
          key={d}
          onClick={e => { e.stopPropagation(); onChange(d); }}
          className={cn(
            'px-2 py-0.5 text-xs rounded font-medium transition-colors',
            selected === d
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {d}d
        </button>
      ))}
    </div>
  );
}

function WellnessMiniChart({ checkins, days }: { checkins: AthleteCheckin[]; days: number }) {
  const data = useMemo(() => {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    const byDate = new Map(checkins.map(c => [c.date, c]));
    const end = new Date(toLocalDateStr(new Date()) + 'T12:00:00');
    const result: { date: string; label: string; value: number | null }[] = [];
    for (
      let cursor = new Date(toLocalDateStr(cutoff) + 'T12:00:00');
      cursor.getTime() <= end.getTime();
      cursor = new Date(cursor.getTime() + 86_400_000)
    ) {
      const dateStr = toLocalDateStr(cursor);
      const c = byDate.get(dateStr);
      result.push({
        date: dateStr,
        label: cursor.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        value: c ? wellnessComposite(c) : null,
      });
    }
    return result;
  }, [checkins, days]);

  const { t: tChart } = useTranslation();
  if (data.filter(d => d.value !== null).length < 2) return (
    <p className="text-xs text-muted-foreground text-center py-4">{tChart('coachMobile.athleteProfile.notEnoughData')}</p>
  );

  return (
    <ResponsiveContainer width="100%" height={130}>
      <LineChart data={data} margin={{ top: 4, right: 4, left: -28, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.06)" />
        <XAxis dataKey="label" tick={{ fontSize: 9, fill: '#94a3b8' }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
        <YAxis domain={[1, 5]} ticks={[1, 2, 3, 4, 5]} tick={{ fontSize: 9, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
        <Tooltip
          formatter={(v: number) => [v != null ? v.toFixed(1) : '—', tChart('coachMobile.athleteProfile.wellness')]}
          contentStyle={{ fontSize: 10, padding: '4px 8px', borderRadius: 6 }}
          labelStyle={{ fontSize: 10 }}
        />
        <Line type="monotone" dataKey="value" stroke="#22c55e" strokeWidth={2} dot={{ r: 3, fill: '#22c55e' }} connectNulls={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

const shortLabel = (date: string) =>
  new Date(date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const round1 = (n: number) => Math.round(n * 10) / 10;

function CustomMetricMiniChart({
  history, days, unit, scaleMax, normalRange = false,
}: {
  history: Array<{ date: string; value: number }>;
  days: number;
  unit?: string | null;
  scaleMax?: number;
  /** Number questions: the athlete's normal range (average ± 1 SD of the 28 days before) behind the values */
  normalRange?: boolean;
}) {
  const cutoffStr = useMemo(() => {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    return toLocalDateStr(cutoff);
  }, [days]);
  // Every day — a day without an entry is a gap in the chart
  const data = useMemo(() => {
    const points: Array<TrendPoint | GapPoint> = normalRange
      ? withNormalRange(lastPerDay(history), cutoffStr)
      : history.filter(h => h.date >= cutoffStr);
    return fillMissingDays(points, date => ({ date, value: null })).map(p => ({ ...p, label: shortLabel(p.date) }));
  }, [history, cutoffStr, normalRange]);

  const { t: tMetric } = useTranslation();
  if (data.filter(p => p.value !== null).length < 2) return (
    <p className="text-xs text-muted-foreground text-center py-4">{tMetric('coachMobile.athleteProfile.notEnoughDataMetric')}</p>
  );

  const withUnit = (v: number | string) => (unit ? `${v} ${unit}` : String(v));

  if (normalRange) {
    const color = 'hsl(var(--primary))';
    const RangeTooltip = ({ active, payload }: { active?: boolean; payload?: { payload: (TrendPoint | GapPoint) & { label: string } }[] }) => {
      const pt = active ? payload?.[0]?.payload : undefined;
      if (!pt || pt.value === null) return null;
      return (
        <div className="rounded-md border bg-background px-2 py-1 text-[11px] shadow-sm space-y-0.5">
          <p className="font-medium">{pt.label}</p>
          <p>
            {withUnit(pt.value)}
            {pt.z !== undefined && <span className="text-muted-foreground"> · {pt.z >= 0 ? '+' : ''}{pt.z.toFixed(1)} SD</span>}
          </p>
          {pt.mean !== undefined && <p className="text-muted-foreground">Mean: {round1(pt.mean)}{unit ? ` ${unit}` : ''}</p>}
          {pt.band && <p className="text-muted-foreground">Normal: {round1(pt.band[0])}–{round1(pt.band[1])}{unit ? ` ${unit}` : ''}</p>}
        </div>
      );
    };
    return (
      <ResponsiveContainer width="100%" height={130}>
        <ComposedChart data={data} margin={{ top: 4, right: 4, left: -28, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.06)" />
          <XAxis dataKey="label" tick={{ fontSize: 9, fill: '#94a3b8' }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
          <YAxis domain={['auto', 'auto']} tick={{ fontSize: 9, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
          <Tooltip content={<RangeTooltip />} />
          {/* Normal range (± 1 SD) and the average */}
          <Area type="monotone" dataKey="band" stroke="none" fill={color} fillOpacity={0.12} isAnimationActive={false} />
          <Line type="monotone" dataKey="mean" stroke={color} strokeOpacity={0.5} strokeWidth={1} strokeDasharray="4 3" dot={false} activeDot={false} isAnimationActive={false} />
          <Line
            type="monotone" dataKey="value" stroke={color} strokeWidth={2} isAnimationActive={false} activeDot={{ r: 5 }}
            // Days outside the normal range: amber
            dot={(props: { cx?: number; cy?: number; index?: number; payload?: TrendPoint | GapPoint }) => (
              props.payload?.value == null || props.cy == null ? <g key={props.index} /> :
              <circle
                key={props.index} cx={props.cx} cy={props.cy}
                r={outsideRange(props.payload) ? 4 : 3}
                fill={outsideRange(props.payload) ? '#f59e0b' : color}
                stroke="white" strokeWidth={1}
              />
            )}
          />
        </ComposedChart>
      </ResponsiveContainer>
    );
  }

  const domainMax = scaleMax ?? undefined;

  return (
    <ResponsiveContainer width="100%" height={120}>
      <LineChart data={data} margin={{ top: 4, right: 4, left: -28, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgba(0,0,0,0.06)" />
        <XAxis dataKey="label" tick={{ fontSize: 9, fill: '#94a3b8' }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
        <YAxis domain={[0, domainMax ?? 'auto']} tick={{ fontSize: 9, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
        <Tooltip
          formatter={(v: number | null) => [v == null ? '—' : withUnit(v), 'Value']}
          contentStyle={{ fontSize: 10, padding: '4px 8px', borderRadius: 6 }}
          labelStyle={{ fontSize: 10 }}
        />
        <Line type="monotone" dataKey="value" stroke="hsl(var(--primary))" strokeWidth={2} dot={{ r: 3 }} connectNulls={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

// ── Avatar helpers ─────────────────────────────────────────────────────────────

const PALETTE = [
  'bg-blue-500','bg-emerald-500','bg-violet-500',
  'bg-orange-500','bg-pink-500','bg-teal-500','bg-rose-500','bg-indigo-500',
];
function avatarColor(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = name.charCodeAt(i) + ((h << 5) - h);
  return PALETTE[Math.abs(h) % PALETTE.length];
}

// ── Date helpers ───────────────────────────────────────────────────────────────

function toLocalDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDays(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T12:00:00');
  return toLocalDateStr(new Date(d.getTime() + n * 86_400_000));
}

function getMondayOf(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00:00');
  const dow = d.getDay(); // 0 = Sun
  const diff = dow === 0 ? -6 : 1 - dow;
  return toLocalDateStr(new Date(d.getTime() + diff * 86_400_000));
}

function fmtShort(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00:00');
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.`;
}

function fmtFull(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00:00');
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
}

function formatWeekRange(mondayStr: string): string {
  return `${fmtShort(mondayStr)} – ${fmtFull(addDays(mondayStr, 6))}`;
}

function formatDayHeader(dateStr: string): { weekday: string; dateLabel: string } {
  const d = new Date(dateStr + 'T12:00:00');
  return {
    weekday: d.toLocaleDateString('en-US', { weekday: 'long' }),
    dateLabel: d.toLocaleDateString('en-US', { day: 'numeric', month: 'short' }),
  };
}

// ── Schedule hook (coach-side read) ───────────────────────────────────────────

function useAthleteSchedule(connectionId: string | null) {
  const [schedule, setSchedule] = useState<AthleteScheduleEntry[]>([]);
  // Loading until the first fetch is done (when there is something to fetch) — lists show a spinner, not "nothing here"
  const [loading, setLoading] = useState(!!connectionId);

  useEffect(() => {
    if (!connectionId) { setLoading(false); return; }
    setLoading(true);

    const today = new Date();
    const from = new Date(today); from.setDate(today.getDate() - 14);
    const to   = new Date(today); to.setDate(today.getDate() + 90);
    const fmt  = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;

    supabase
      .from('athlete_schedule')
      .select('*')
      .eq('athlete_connection_id', connectionId)
      .gte('date', fmt(from))
      .lte('date', fmt(to))
      .order('date', { ascending: true })
      .then(({ data }) => {
        setSchedule(
          (data ?? []).map((row: Record<string, unknown>) => ({
            id: row.id as string,
            date: row.date as string,
            intensity: row.intensity as string | null,
            sessions: (row.sessions as AthleteScheduleEntry['sessions']) || [],
            events: (row.events as AthleteScheduleEntry['events']) || [],
            programName: row.program_name as string | null,
            mesocycleName: row.mesocycle_name as string | null,
            microcycleName: row.microcycle_name as string | null,
          }))
        );
        setLoading(false);
      });
  }, [connectionId]);

  return { schedule, setSchedule, loading };
}

// ── Session library → SessionSummary conversion ───────────────────────────────

function sessionLibraryToSummary(entry: SessionLibraryEntry, order: number): SessionSummary {
  const exercises: ExerciseSummary[] = entry.exercises.map((ex, i) => {
    const section = entry.sections.find(s => s.id === ex.sectionId);
    return {
      id: `mobile_lib_ex_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 4)}`,
      name: ex.exerciseName,
      order: ex.order ?? i,
      sectionId: ex.sectionId,
      sectionName: section?.name,
      sectionOrder: section?.order,
      exerciseLibraryId: ex.exerciseId,
      isCircuit: ex.isCircuit,
      circuitRounds: ex.isCircuit ? (ex as unknown as Record<string, unknown>).circuitRounds as string | undefined : undefined,
      mobileEdited: true,
      mobileAdded: true,
      plannedSets: 3,
      plannedParams: { Sets: 3, Reps_set1: '', Reps_set2: '', Reps_set3: '' },
      visibleParams: ['Reps'],
    };
  });
  return {
    id: `mobile_lib_session_${Date.now()}`,
    name: entry.name,
    order,
    methodCount: 0,
    exerciseCount: exercises.length,
    exercises,
  };
}

// ── Component ──────────────────────────────────────────────────────────────────

type Tab = 'overview' | 'training' | 'progress' | 'settings';

export default function CoachMobileAthleteProfilePage() {
  const { t } = useTranslation();
  const { athleteId } = useParams<{ athleteId: string }>();
  // Changes to the calendar take its edit lock first (the desktop calendar's) — while another coach
  // edits it, a dialog says who and the change is not made
  const { allowWrite: allowCalendarWrite, dialog: calendarBusyDialog } = useCalendarWriteGate(athleteId);
  const navigate = useNavigate();
  const location = useLocation();
  // Restore the tab the user was on before navigating into a session (returnState from session edit)
  const restoredTab = (location.state as { tab?: Tab } | null)?.tab;
  const [tab, setTab] = useState<Tab>(restoredTab ?? 'overview');

  // Sync tab from location.state on every navigation — location.key changes even when
  // path and state are identical (e.g. notification clicked twice to same tab), so this
  // handles both the first visit and repeated navigations to the same athlete page.
  useEffect(() => {
    const state = location.state as { tab?: Tab; weekOf?: string } | null;
    if (state?.tab) {
      setTab(state.tab);
    }
    // Back from a session: the calendar shows that session's week again (not the current week)
    if (state?.weekOf) setWeekMonday(getMondayOf(state.weekOf));
  }, [location.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const today = toLocalDateStr(new Date());
  const [weekMonday, setWeekMonday] = useState<string>(() => {
    const weekOf = (location.state as { weekOf?: string } | null)?.weekOf;
    return getMondayOf(weekOf ?? today);
  });

  const { athletes, isLoading: athletesLoading, updateAthlete, athletePerformanceParameters, getAthleteBiometrics } = useAthletes();
  const { getEventsForAthlete, addEvent: addCalendarEvent, deleteEvent: deleteCalendarEvent } = useCalendarEvents();
  const { connections } = useAthleteConnections();

  const athlete = athletes.find(a => a.id === athleteId);
  const connection = connections.find(c => c.athleteLocalId === athleteId);
  const { schedule, setSchedule, loading: schedLoading } = useAthleteSchedule(connection?.id ?? null);
  // Month view (tap on the week header): a day jumps to its week and scrolls to it
  const { appointments } = useAppointments(athleteId);
  const [monthOpen, setMonthOpen] = useState(false);
  const [focusDay, setFocusDay] = useState<string | null>(null);
  useEffect(() => {
    if (!focusDay) return;
    const el = document.querySelector<HTMLElement>(`[data-plan-date="${focusDay}"]`);
    if (!el) return; // not rendered yet — runs again
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setFocusDay(null);
  }, [focusDay, weekMonday, schedLoading]);
  const { entries: sessionLibraryEntries, isLoading: sessionLibraryLoading } = useSessionLibrary();
  const { toast } = useToast();

  // ── Session logs for the visible week — keyed by "date|sessionId" ─────────
  interface SessionLogSummary { date: string; sessionId: string | null; sessionName: string | null; durationSeconds: number | null; borgRating: number | null; completedAt: string | null; }
  const [sessionLogs, setSessionLogs] = useState<SessionLogSummary[]>([]);
  // The session's log of this day — by id and name (see pickSessionLog)
  const logOf = (date: string, session: { id: string; name?: string | null }) =>
    pickSessionLog(sessionLogs, l => l, session, date);
  useEffect(() => {
    if (!connection?.id) return;
    const weekEnd = addDays(weekMonday, 6);
    supabase
      .from('athlete_session_logs')
      .select('date, session_id, session_name, completed_at, duration_seconds, borg_rating')
      .eq('athlete_connection_id', connection.id)
      .gte('date', weekMonday)
      .lte('date', weekEnd)
      .not('completed_at', 'is', null)
      .then(({ data }) => {
        setSessionLogs(((data ?? []) as Record<string, unknown>[]).map(r => ({
          date: r.date as string,
          sessionId: (r.session_id as string | null) ?? null,
          sessionName: (r.session_name as string | null) ?? null,
          durationSeconds: r.duration_seconds as number | null,
          borgRating: r.borg_rating as number | null,
          completedAt: r.completed_at as string | null,
        })));
      });
  }, [connection?.id, weekMonday]);

  // ── Training-tab mutation state ────────────────────────────────────────────────
  const [dayActionTarget, setDayActionTarget] = useState<string | null>(null);
  const [dayActionsMenuDate, setDayActionsMenuDate] = useState<string | null>(null);
  const [dayIntensityPickerOpen, setDayIntensityPickerOpen] = useState(false);
  const [newSessionDialogOpen, setNewSessionDialogOpen] = useState(false);
  const [clearWeekConfirmOpen, setClearWeekConfirmOpen] = useState(false);
  const [newSessionName, setNewSessionName] = useState('');
  const [sessionLibraryPickerOpen, setSessionLibraryPickerOpen] = useState(false);
  const [sessionSourcePickerOpen, setSessionSourcePickerOpen] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [editingNotes, setEditingNotes] = useState(false);
  const [notesInput, setNotesInput] = useState('');
  const [notesExpanded, setNotesExpanded] = useState(false);

  // Derive all notes (newest-first), appending the legacy `notes` string as the
  // oldest entry until it's been migrated — keeps it visible even after newer
  // notesHistory entries exist, instead of only showing it while history is empty.
  // (the athlete can still be loading — this runs before the "not found" check below)
  const allNotes = useMemo((): AthleteNote[] => {
    const history = athlete?.notesHistory ?? [];
    const alreadyMigrated = history.some(n => n.id === '__migrated__');
    if (athlete && !alreadyMigrated && athlete.notes) {
      return [...history, { id: '__migrated__', text: athlete.notes, timestamp: athlete.createdAt }];
    }
    return history;
  }, [athlete]);

  const handleAddNote = async () => {
    const text = notesInput.trim();
    if (!text) return;
    const newEntry: AthleteNote = { id: `note-${Date.now()}`, text, timestamp: new Date().toISOString() };
    await updateAthlete(athleteId!, { notesHistory: [newEntry, ...(athlete?.notesHistory ?? [])] });
    setNotesInput('');
    setEditingNotes(false);
  };

  // Tests & events
  const [eventDialogDate, setEventDialogDate] = useState<string | null>(null);
  // A test tapped: how it is done (instructions + demo video from the parameter database)
  const [detailsTest, setDetailsTest] = useState<AthleteCalendarEvent | null>(null);
  const { data: parametersData } = useParametersDataV2();
  const openTestDetails = (ev: AthleteCalendarEvent) => {
    // The newest instructions / video from the parameter database (the schedule's copy as fallback)
    const ref = ev.parameterId ? parseMeasureRef(ev.parameterId) : undefined;
    const param = ref ? parametersData?.parameters.find(p => p.id === ref.parameterId) : undefined;
    const m = param ? measureById(param, ref?.measureId) : undefined;
    setDetailsTest({
      ...ev,
      unit: ev.unit ?? (m?.kind === 'number' ? m.unit : m?.kind === 'scale' ? `/${m.scaleMax ?? 10}` : undefined),
      instructions: param?.testInstructions || ev.instructions,
      videoUrl: param?.testVideoUrl || ev.videoUrl,
    });
  };
  const [testResultTarget, setTestResultTarget] = useState<{ event: AthleteCalendarEvent; date: string } | null>(null);
  const [testResultDate, setTestResultDate] = useState('');
  // Days whose tests are unfolded in the calendar (folded by default, like in the athlete app)
  const [openTestDays, setOpenTestDays] = useState<Set<string>>(new Set());
  const [testResultValue, setTestResultValue] = useState('');
  const [testResultNote, setTestResultNote] = useState('');
  const [testResultSaving, setTestResultSaving] = useState(false);
  const [testResultSaved, setTestResultSaved] = useState(false);
  const [existingTestResults, setExistingTestResults] = useState<Map<string, string>>(new Map());

  // Fetch already-entered test results for this athlete (keyed by parameterId, most recent wins)
  useEffect(() => {
    if (!connection?.id) return;
    (async () => {
      // A result counts for the test it was entered for (scheduled_for); older results / before
      // the migration: for the test on their recorded date
      type Row = { parameter_id: string; value: string; recorded_at: string; scheduled_for?: string | null };
      const full = await supabase
        .from('athlete_test_results')
        .select('parameter_id, value, recorded_at, scheduled_for')
        .eq('athlete_connection_id', connection.id)
        .order('recorded_at', { ascending: false });
      let rows = full.data as Row[] | null;
      if (full.error) {
        const basic = await supabase
          .from('athlete_test_results')
          .select('parameter_id, value, recorded_at')
          .eq('athlete_connection_id', connection.id)
          .order('recorded_at', { ascending: false });
        rows = basic.data as Row[] | null;
      }
      const map = new Map<string, string>();
      for (const row of rows ?? []) {
        const date = row.scheduled_for ?? row.recorded_at.slice(0, 10);
        const key = `${row.parameter_id}:${date}`;
        if (!map.has(key)) map.set(key, row.value);
      }
      setExistingTestResults(map);
    })();
  }, [connection?.id]);

  // ── Event handlers (tests & events) ───────────────────────────────────────────

  /** The shown schedule after an event was added (entry) or removed (null) on these days */
  const applyLocalEvent = useCallback((dates: string[], eventId: string, entry: AthleteCalendarEvent | null) => {
    setSchedule(prev => {
      const days = new Set(dates);
      const next = prev.map(e => (days.has(e.date)
        ? { ...e, events: [...e.events.filter(ce => ce.id !== eventId), ...(entry ? [entry] : [])] }
        : e));
      if (entry) {
        for (const date of dates) {
          if (prev.some(e => e.date === date)) continue;
          next.push({ id: `tmp-${date}`, date, intensity: null, sessions: [], events: [entry], programName: null, mesocycleName: null, microcycleName: null });
        }
      }
      return next.sort((a, b) => a.date.localeCompare(b.date));
    });
  }, [setSchedule]);

  const handleAddEvent = useCallback(async (payload: Omit<CalendarEvent, 'id'>) => {
    if (!connection || !athleteId) return;
    const newEvent = await addCalendarEvent(athleteId, payload);
    // Every day of the event (rest days get a row of their own)
    await patchScheduleEvents(connection.id, { upsert: [newEvent] })
      .catch(e => console.error('[coach-mobile] event → app schedule failed', e));
    applyLocalEvent(eventDateList(newEvent), newEvent.id, scheduleEntryOf(newEvent) as AthleteCalendarEvent);
  }, [addCalendarEvent, athleteId, connection, applyLocalEvent]);

  const handleDeleteEvent = useCallback(async (eventId: string) => {
    if (!connection || !athleteId) return;
    const allEvents = getEventsForAthlete(athleteId);
    const ev = allEvents.find(e => e.id === eventId);
    await deleteCalendarEvent(athleteId, eventId);
    if (!ev) return;
    await patchScheduleEvents(connection.id, { remove: [ev] })
      .catch(e => console.error('[coach-mobile] event removal → app schedule failed', e));
    applyLocalEvent(eventDateList(ev), eventId, null);
  }, [deleteCalendarEvent, athleteId, getEventsForAthlete, connection, applyLocalEvent]);

  const handleSubmitTestResult = useCallback(async () => {
    if (!testResultTarget || !testResultValue.trim() || !connection) return;
    const { event } = testResultTarget;
    // The date entered in the sheet (defaults to the scheduled day)
    const date = /^\d{4}-\d{2}-\d{2}$/.test(testResultDate) ? testResultDate : testResultTarget.date;
    if (!event.parameterId) return;
    setTestResultSaving(true);
    try {
      const recordedAt = new Date(`${date}T12:00:00`).toISOString();
      const baseRow = {
        athlete_connection_id: connection.id,
        parameter_id: event.parameterId,
        value: testResultValue.trim(),
        recorded_at: recordedAt,
        note: testResultNote.trim() || null,
      };
      // Linked to the scheduled test (column from migration 20260929_…; without it: plain insert)
      let { error } = await supabase.from('athlete_test_results').insert({ ...baseRow, scheduled_for: testResultTarget.date });
      if (error) ({ error } = await supabase.from('athlete_test_results').insert(baseRow));
      if (error) {
        toast({ title: 'Failed to save result', description: error.message, variant: 'destructive' });
        return;
      }
      setExistingTestResults(prev => new Map(prev).set(`${event.parameterId!}:${testResultTarget.date}`, testResultValue.trim()));
      setTestResultSaved(true);
      setTimeout(() => {
        setTestResultTarget(null);
        setTestResultSaved(false);
        setTestResultValue('');
        setTestResultNote('');
      }, 1200);
    } finally {
      setTestResultSaving(false);
    }
  }, [testResultTarget, testResultValue, testResultNote, testResultDate, connection]);

  // Intensity levels for picker
  const intensityLevels = Object.entries(INTENSITY_CONFIG)
    .filter(([k]) => /^\d+$/.test(k))
    .sort((a, b) => parseInt(a[0]) - parseInt(b[0]));

  // ── Monitoring ────────────────────────────────────────────────────────────────
  const monitoringEnabled   = connection?.monitoringEnabled ?? false;
  const monitoringConfig    = connection?.monitoringConfig ?? DEFAULT_MONITORING_CONFIG;
  const enabledBlocks       = monitoringEnabled ? (monitoringConfig?.blocks ?? []).filter(b => b.enabled) : [];
  const hasWellbeing        = enabledBlocks.some(b => b.type === 'wellbeing');
  const hasOstrc            = enabledBlocks.some(b => b.type === 'ostrc');
  const enabledCustomBlocks = enabledBlocks.filter(
    (b): b is typeof b & { config: NonNullable<typeof b.config> } => b.type === 'custom_metric' && !!b.config
  );
  const customBlockParamIds = enabledCustomBlocks.map(b => `${metricRefOf(b.config)}${b.config.perSide ? ':sides' : ''}`).join(',');

  const { checkins, loading: checkinsLoading } = useAthleteCheckins(connection?.id ?? null, 90);
  const todayCheckin   = checkins.find(c => c.date === today) ?? null;
  const latestCheckin  = checkins[0] ?? null;
  const todayComposite = todayCheckin ? wellnessComposite(todayCheckin) : null;

  // Expanded / chart state
  const [wellnessExpanded, setWellnessExpanded] = useState(false);
  const [wellnessDays, setWellnessDays] = useState(28);
  const [expandedMetricId, setExpandedMetricId] = useState<string | null>(null);
  const [metricDays, setMetricDays] = useState(28);

  const [customMetricValues, setCustomMetricValues] = useState<Map<string, { value: string; recordedAt: string }>>(new Map());
  const [customMetricHistory, setCustomMetricHistory] = useState<Map<string, Array<{ date: string; value: number }>>>(new Map());

  useEffect(() => {
    if (!connection?.id || enabledCustomBlocks.length === 0) {
      setCustomMetricValues(new Map());
      setCustomMetricHistory(new Map());
      return;
    }
    let cancelled = false;
    Promise.all(
      enabledCustomBlocks.map(async (block) => {
        // The check-in answers (per side) and the older ones saved before the check-in tag
        const { data } = await supabase
          .from('athlete_test_results')
          .select('parameter_id, value, recorded_at')
          .eq('athlete_connection_id', connection.id)
          .in('parameter_id', monitoringRefsOf(block.config))
          .order('recorded_at', { ascending: true });
        const rows = (data ?? []).map((r: { parameter_id: string; value: string; recorded_at: string }) => ({
          date: (r.recorded_at as string).slice(0, 10),
          value: parseFloat(String(r.value)),
          side: monitoringSideOf(r.parameter_id),
        }));
        return { parameterId: metricRefOf(block.config), rows };
      })
    ).then(results => {
      if (cancelled) return;
      const valMap = new Map<string, { value: string; recordedAt: string }>();
      const histMap = new Map<string, Array<{ date: string; value: number }>>();
      results.forEach(({ parameterId, rows }) => {
        for (const side of [undefined, 'L', 'R'] as const) {
          const series = rows.filter(r => r.side === side).map(({ date, value }) => ({ date, value }));
          if (series.length === 0) continue;
          const key = metricSeriesKey(parameterId, side);
          histMap.set(key, series);
          const last = series[series.length - 1];
          valMap.set(key, { value: String(last.value), recordedAt: last.date });
        }
      });
      setCustomMetricValues(valMap);
      setCustomMetricHistory(histMap);
    });
    return () => { cancelled = true; };
  }, [connection?.id, customBlockParamIds]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Mutation helpers ──────────────────────────────────────────────────────────

  const upsertDayRow = useCallback(async (
    dateStr: string,
    patch: Partial<{ intensity: string | null; sessions: SessionSummary[] }>,
  ) => {
    if (!connection) return;
    if (!(await allowCalendarWrite())) throw new CalendarBusyError();

    // Always attempt UPDATE first using the stable composite key.
    // Returning 'id' lets us detect whether any row was matched.
    // This correctly handles rows that exist in Supabase but are absent
    // from local state (e.g. event-only rows written by syncAthleteSchedule).
    const { data: updatedRows, error: updError } = await supabase
      .from('athlete_schedule')
      .update(patch)
      .eq('athlete_connection_id', connection.id)
      .eq('date', dateStr)
      .select('id');

    if (updError) throw updError;

    if (((updatedRows as Array<{ id: string }> | null) ?? []).length > 0) {
      // Row existed and was updated — sync local state
      setSchedule(prev => {
        const exists = prev.some(e => e.date === dateStr);
        if (exists) {
          return prev.map(e => e.date === dateStr ? { ...e, ...patch } : e);
        }
        // Row was in Supabase but not in local state (e.g. created by syncAthleteSchedule)
        const rowId = (updatedRows as Array<{ id: string }>)[0]?.id ?? dateStr;
        return [...prev, {
          id: rowId,
          date: dateStr,
          intensity: patch.intensity ?? null,
          sessions: patch.sessions ?? [],
          events: [],
          programName: null,
          mesocycleName: null,
          microcycleName: null,
        }].sort((a, b) => a.date.localeCompare(b.date));
      });
    } else {
      // No row found in Supabase — INSERT a new row.
      // Do NOT use .select().single() here: if RLS blocks the coach from SELECTing
      // back the row it just inserted, Supabase throws PGRST116 even though the
      // INSERT succeeded. We know what we inserted so we update local state directly.
      const { error: insError } = await supabase
        .from('athlete_schedule')
        .insert({
          athlete_connection_id: connection.id,
          date: dateStr,
          sessions: patch.sessions ?? [],
          events: [],
          intensity: patch.intensity ?? null,
        });

      if (insError) {
        // Unique constraint: another process (e.g. syncAthleteSchedule) created
        // the row concurrently between our UPDATE (0 rows) and this INSERT.
        // Retry with a plain UPDATE — no .select() to avoid RLS SELECT issues.
        if ((insError as { code?: string }).code === '23505') {
          const { error: retryErr } = await supabase
            .from('athlete_schedule')
            .update(patch)
            .eq('athlete_connection_id', connection.id)
            .eq('date', dateStr);
          if (retryErr) throw retryErr;
        } else {
          throw insError;
        }
      }

      // Update local state from patch data (we don't need the DB row back)
      setSchedule(prev => {
        if (prev.some(e => e.date === dateStr)) {
          // Entry already exists (e.g. from an optimistic update) — just apply the patch
          return prev.map(e => e.date === dateStr ? { ...e, ...patch } : e);
        }
        return [...prev, {
          id: dateStr,   // temporary id; real UUID is only needed if we query this row
          date: dateStr,
          intensity: patch.intensity ?? null,
          sessions: patch.sessions ?? [],
          events: [],
          programName: null,
          mesocycleName: null,
          microcycleName: null,
        }].sort((a, b) => a.date.localeCompare(b.date));
      });
    }
  }, [connection, setSchedule, allowCalendarWrite]);

  const handleSetDayIntensity = useCallback(async (intensity: string | null) => {
    if (!dayActionTarget) return;
    setMutating(true);
    try {
      await upsertDayRow(dayActionTarget, { intensity });
      setDayIntensityPickerOpen(false);
      setDayActionTarget(null);
    } catch (e) {
      if (!isCalendarBusy(e)) toast({ title: 'Error', description: 'Could not update intensity.', variant: 'destructive' });
    } finally {
      setMutating(false);
    }
  }, [dayActionTarget, upsertDayRow, toast]);

  const handleCreateSession = useCallback(async () => {
    if (!dayActionTarget) return;
    const name = newSessionName.trim() || 'Session';
    const existing = schedule.find(e => e.date === dayActionTarget);
    const order = existing?.sessions.length ?? 0;
    const newSession: SessionSummary = {
      id: `mobile_session_${Date.now()}`,
      name,
      order,
      methodCount: 0,
      exerciseCount: 0,
      exercises: [],
    };
    const sessions = [...(existing?.sessions ?? []), newSession];
    setMutating(true);
    try {
      await upsertDayRow(dayActionTarget, { sessions });
      setNewSessionDialogOpen(false);
      setNewSessionName('');
      setDayActionTarget(null);
    } catch (e) {
      if (!isCalendarBusy(e)) toast({ title: 'Error', description: 'Could not create session.', variant: 'destructive' });
    } finally {
      setMutating(false);
    }
  }, [dayActionTarget, newSessionName, schedule, upsertDayRow, toast]);

  const handleAddFromLibrary = useCallback(async (libEntry: SessionLibraryEntry) => {
    if (!dayActionTarget) return;
    const existing = schedule.find(e => e.date === dayActionTarget);
    const order = existing?.sessions.length ?? 0;
    const newSession = sessionLibraryToSummary(libEntry, order);
    const sessions = [...(existing?.sessions ?? []), newSession];
    setMutating(true);
    try {
      await upsertDayRow(dayActionTarget, { sessions });
      setSessionLibraryPickerOpen(false);
      setDayActionTarget(null);
    } catch (e) {
      if (!isCalendarBusy(e)) toast({ title: 'Error', description: 'Could not add session from library.', variant: 'destructive' });
    } finally {
      setMutating(false);
    }
  }, [dayActionTarget, schedule, upsertDayRow, toast]);

  const handleDeleteSession = useCallback(async (dateStr: string, sessionIdx: number) => {
    const dayEntry = schedule.find(e => e.date === dateStr);
    if (!dayEntry) return;
    const newSessions = dayEntry.sessions
      .filter((_, i) => i !== sessionIdx)
      .map((s, i) => ({ ...s, order: i }));
    setMutating(true);
    try {
      await upsertDayRow(dateStr, { sessions: newSessions });
    } catch (e) {
      if (!isCalendarBusy(e)) toast({ title: 'Error', description: 'Could not delete session.', variant: 'destructive' });
    } finally {
      setMutating(false);
    }
  }, [schedule, upsertDayRow, toast]);

  const handleClearDay = useCallback(async (dateStr: string) => {
    if (!connection) return;
    if (!(await allowCalendarWrite())) return;
    setSchedule(prev => prev.filter(e => e.date !== dateStr));
    setMutating(true);
    try {
      await supabase
        .from('athlete_schedule')
        .delete()
        .eq('athlete_connection_id', connection.id)
        .eq('date', dateStr);
    } catch (e) {
      if (!isCalendarBusy(e)) toast({ title: 'Error', description: 'Could not clear day.', variant: 'destructive' });
    } finally {
      setMutating(false);
    }
  }, [connection, toast, allowCalendarWrite]);

  const handleClearWeek = useCallback(async () => {
    if (!connection) return;
    if (!(await allowCalendarWrite())) return;
    const days = Array.from({ length: 7 }, (_, i) => addDays(weekMonday, i));
    setSchedule(prev => prev.filter(e => !days.includes(e.date)));
    setMutating(true);
    try {
      await supabase
        .from('athlete_schedule')
        .delete()
        .eq('athlete_connection_id', connection.id)
        .in('date', days);
    } catch (e) {
      if (!isCalendarBusy(e)) toast({ title: 'Error', description: 'Could not clear week.', variant: 'destructive' });
    } finally {
      setMutating(false);
    }
  }, [connection, weekMonday, toast, allowCalendarWrite]);

  const onSessionDragEnd = useCallback(async (result: DropResult) => {
    const { source, destination } = result;
    if (!destination) return;
    if (source.droppableId === destination.droppableId && source.index === destination.index) return;

    const sourceDate = source.droppableId;
    const destDate   = destination.droppableId;
    const schedMap   = new Map(schedule.map(e => [e.date, e]));
    const srcEntry   = schedMap.get(sourceDate);
    if (!srcEntry) return;
    const movedSession = srcEntry.sessions[source.index];
    if (!movedSession) return;

    if (sourceDate === destDate) {
      // Within-day reorder
      const sessions = [...srcEntry.sessions];
      const [mv] = sessions.splice(source.index, 1);
      sessions.splice(destination.index, 0, mv);
      const reordered = sessions.map((s, i) => ({ ...s, order: i }));

      // Optimistic update — show result immediately
      setSchedule(prev => prev.map(e => e.date === sourceDate ? { ...e, sessions: reordered } : e));
      setMutating(true);
      try {
        await upsertDayRow(sourceDate, { sessions: reordered });
      } catch (err) {
        // Rollback
        setSchedule(prev => prev.map(e => e.date === sourceDate ? { ...e, sessions: srcEntry.sessions } : e));
        if (!isCalendarBusy(err)) toast({ title: 'Error', description: 'Could not reorder session.', variant: 'destructive' });
      } finally {
        setMutating(false);
      }
      return;
    }

    // Cross-day move — remove from source, insert into destination
    const srcSessions = [...srcEntry.sessions];
    srcSessions.splice(source.index, 1);
    const newSrc = srcSessions.map((s, i) => ({ ...s, order: i }));

    const dstEntry = schedMap.get(destDate);
    const dstSessions = [...(dstEntry?.sessions ?? [])];
    // Track the original plan date so syncAthleteSchedule can reverse the
    // plan's session placement and honour this mobile rearrangement.
    const originalDate = movedSession.originalDate ?? sourceDate;
    const isBackToOriginal = destDate === originalDate;
    const srcDayIntensity = srcEntry.intensity ?? null;
    const dstDayIntensity = dstEntry?.intensity ?? null;
    const taggedSession: typeof movedSession = {
      ...movedSession,
      // Keeps its intensity — the day's, if it had none of its own
      intensity: movedSession.intensity ?? srcDayIntensity ?? undefined,
      mobileRearranged: isBackToOriginal ? undefined : true,
      originalDate: isBackToOriginal ? undefined : originalDate,
    };
    dstSessions.splice(destination.index, 0, taggedSession);
    const newDst = dstSessions.map((s, i) => ({ ...s, order: i }));
    // Day intensities follow the sessions: empty day → rest, otherwise the hardest session's
    const newSrcIntensity = dayIntensityFromSessions(newSrc.map(s => ({ intensity: s.intensity, dayFallback: srcDayIntensity })), srcDayIntensity);
    // The receiving day never gets easier: its previous day intensity counts too (if it had sessions)
    const newDstIntensity = dayIntensityFromSessions([
      ...newDst.map(s => ({ intensity: s.intensity, dayFallback: dstDayIntensity })),
      ...((dstEntry?.sessions.length ?? 0) > 0 && dstDayIntensity ? [{ intensity: dstDayIntensity }] : []),
    ], dstDayIntensity);

    // Optimistic update — move session in UI immediately, before any Supabase call.
    // This prevents the session from disappearing if one of the two writes partially
    // completes before the other fails.
    setSchedule(prev => {
      const dstInPrev = prev.some(e => e.date === destDate);
      const next = prev.map(e => {
        if (e.date === sourceDate) return { ...e, sessions: newSrc, intensity: newSrcIntensity };
        if (e.date === destDate)   return { ...e, sessions: newDst, intensity: newDstIntensity };
        return e;
      });
      // If destDate had no local entry yet, add one
      if (!dstInPrev) {
        next.push({
          id: destDate,
          date: destDate,
          intensity: newDstIntensity,
          sessions: newDst,
          events: [],
          programName: null,
          mesocycleName: null,
          microcycleName: null,
        });
        next.sort((a, b) => a.date.localeCompare(b.date));
      }
      return next;
    });

    setMutating(true);
    try {
      await Promise.all([
        upsertDayRow(sourceDate, { sessions: newSrc, intensity: newSrcIntensity }),
        upsertDayRow(destDate,   { sessions: newDst, intensity: newDstIntensity }),
      ]);
    } catch (err) {
      console.error('[drag] upsert failed → rolling back:', err);
      // Rollback to original state
      setSchedule(prev => prev.map(e => {
        if (e.date === sourceDate) return { ...e, sessions: srcEntry.sessions, intensity: srcEntry.intensity };
        if (e.date === destDate)   return { ...e, sessions: dstEntry?.sessions ?? [], intensity: dstEntry?.intensity ?? null };
        return e;
      }));
      if (!isCalendarBusy(err)) toast({ title: 'Error', description: 'Could not move session.', variant: 'destructive' });
    } finally {
      setMutating(false);
    }
  }, [schedule, setSchedule, upsertDayRow, toast]);

  if (!athlete) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-muted-foreground text-sm">
        {athletesLoading ? t('common.loading') : t('coachMobile.athleteProfile.notFound')}
      </div>
    );
  }

  const fullName = `${athlete.firstName} ${athlete.lastName}`;
  const bg = avatarColor(fullName);
  const ini = `${athlete.firstName?.[0] ?? ''}${athlete.lastName?.[0] ?? ''}`.toUpperCase();
  const sports = athlete.sports?.length ? athlete.sports : athlete.sport ? [athlete.sport] : [];
  const isConnected = !!connection?.connectedAt;
  const isPending   = connection && !connection.connectedAt;

  // ── Week navigation ──────────────────────────────────────────────────────────
  const prevMonday = addDays(weekMonday, -7);
  const nextMonday = addDays(weekMonday, 7);
  const weekDays   = Array.from({ length: 7 }, (_, i) => addDays(weekMonday, i));
  const scheduleMap = new Map(schedule.map(e => [e.date, e]));
  const isCurrentWeek = weekMonday === getMondayOf(today);
  const marksFor = (date: string): MonthDayMarks => {
    const entry = scheduleMap.get(date);
    return {
      session: (entry?.sessions.length ?? 0) > 0,
      test: !!entry?.events.some(e => e.type === 'test'),
      event: !!entry?.events.some(e => e.type !== 'test'),
      appointment: appointments.some(a => a.date === date && a.status !== 'cancelled' && a.status !== 'cancelled_charged'),
    };
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Compact header: back · avatar + name + badge · chat */}
      <div className="flex items-center gap-3 px-4 py-3 shrink-0 border-b">
        <button
          onClick={() => navigate('/coach-mobile/athletes')}
          className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-accent shrink-0 -ml-1"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>

        <div className={`w-10 h-10 rounded-full ${bg} flex items-center justify-center shrink-0`}>
          <span className="text-sm font-bold text-white">{ini}</span>
        </div>

        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold truncate">{fullName}</p>
          <span
            className={cn(
              'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium mt-0.5',
              isConnected ? 'bg-emerald-100 text-emerald-700'
              : isPending  ? 'bg-amber-100 text-amber-700'
              : 'bg-muted text-muted-foreground'
            )}
          >
            {isConnected ? <><CheckCircle2 className="h-2.5 w-2.5" /> {t('coachMobile.athleteProfile.connection.connected')}</>
            : isPending   ? <><Clock className="h-2.5 w-2.5" /> {t('coachMobile.athleteProfile.connection.invitePending')}</>
            : t('coachMobile.athleteProfile.connection.noApp')}
          </span>
        </div>

        {connection?.athleteAuthUserId && (
          <button
            onClick={() => navigate(`/coach-mobile/athletes/${athleteId}/chat`)}
            className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-accent text-muted-foreground hover:text-foreground shrink-0"
          >
            <MessageCircle className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Tabs */}
      <div className="flex border-b px-2 shrink-0">
        {([
          { key: 'overview',  label: t('coachMobile.athleteProfile.tabs.overview')  },
          { key: 'training',  label: t('coachMobile.athleteProfile.tabs.training')  },
          { key: 'progress',  label: t('coachMobile.athleteProfile.tabs.progress')  },
          { key: 'settings',  label: t('coachMobile.athleteProfile.tabs.info')      },
        ] as { key: Tab; label: string }[]).map(({ key, label }) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={cn(
              'flex-1 py-2 text-xs font-medium border-b-2 transition-colors',
              tab === key
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {/* ── Overview tab ── */}
      {tab === 'overview' && (
        <ScrollArea className="flex-1 [&>[data-radix-scroll-area-viewport]>div]:!block">
          <div className="px-4 py-4 space-y-4 pb-6">

            {/* Athlete app — only show when invite pending (connected shown in top badge) */}
            {connection && !isConnected && (
              <div className="rounded-xl border bg-card p-4 space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                  {t('coachMobile.athleteProfile.athleteApp')}
                </h3>
                <div className="space-y-1">
                  <p className="text-sm text-muted-foreground">{t('coachMobile.athleteProfile.inviteCode')}</p>
                  <div className="flex items-center gap-2">
                    <code className="text-base font-mono font-bold tracking-widest">
                      {connection.inviteCode}
                    </code>
                    <button
                      onClick={() => navigator.clipboard.writeText(connection.inviteCode)}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <Link2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* ── Monitoring cards ── */}
            {connection && monitoringEnabled && (
              <div className="space-y-3">
                {/* Section header */}
                <div className="flex items-center justify-between px-0.5">
                  <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
                    <Activity className="h-3.5 w-3.5" />
                    {t('coachMobile.athleteProfile.monitoring')}
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    {new Date(today + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
                  </span>
                </div>

                {/* Wellness card — tap to expand */}
                {hasWellbeing && (
                  <div
                    className="rounded-xl border bg-card p-4 space-y-3 cursor-pointer active:opacity-80"
                    onClick={() => setWellnessExpanded(v => !v)}
                  >
                    {/* Header row — always visible */}
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold">{t('coachMobile.athleteProfile.wellness')}</span>
                      {checkinsLoading ? (
                        <span className="text-xs text-muted-foreground">{t('common.loading')}</span>
                      ) : todayComposite !== null ? (
                        <span className={cn('text-sm font-bold', WELLNESS_TEXT_COLORS[Math.round(todayComposite)])}>
                          {todayComposite.toFixed(1)} / 5
                        </span>
                      ) : !todayCheckin ? (
                        <span className="text-xs text-muted-foreground">{t('coachMobile.athleteProfile.noCheckinToday')}</span>
                      ) : null}
                    </div>

                    {/* Progress bar — always visible when data exists */}
                    {!checkinsLoading && todayComposite !== null && (
                      <div className="h-2 rounded-full bg-muted overflow-hidden">
                        <div
                          className={cn('h-full rounded-full transition-all',
                            todayComposite >= 4 ? 'bg-green-500' : todayComposite >= 3 ? 'bg-amber-400' : 'bg-red-500'
                          )}
                          style={{ width: `${((todayComposite - 1) / 4) * 100}%` }}
                        />
                      </div>
                    )}

                    {/* Expanded: dimension rows + chart */}
                    {wellnessExpanded && !checkinsLoading && todayCheckin && (
                      <div className="space-y-3 pt-1 border-t" onClick={e => e.stopPropagation()}>
                        {WELLNESS_KEYS.map(key => {
                          const value = todayCheckin[WELLNESS_FIELD[key]] as number | null;
                          return (
                            <div key={key} className="flex items-center gap-2">
                              <span className="text-xs text-muted-foreground w-16 shrink-0">{WELLNESS_LABELS[key]}</span>
                              <ScoreDots value={value} />
                              <span className={cn('text-xs font-semibold ml-auto', value ? WELLNESS_TEXT_COLORS[value] : 'text-muted-foreground')}>
                                {value ?? '—'}
                              </span>
                            </div>
                          );
                        })}
                        {todayCheckin.notes && (
                          <p className="text-xs text-muted-foreground italic border-t pt-2 whitespace-pre-line">"{todayCheckin.notes}"</p>
                        )}
                        <div className="border-t pt-3 space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-muted-foreground font-medium">{t('coachMobile.athleteProfile.trend')}</span>
                            <DaysSelector selected={wellnessDays} onChange={setWellnessDays} />
                          </div>
                          <WellnessMiniChart checkins={checkins} days={wellnessDays} />
                        </div>
                      </div>
                    )}

                    {!checkinsLoading && !todayCheckin && latestCheckin && (
                      <p className="text-xs text-muted-foreground/60">{t('coachMobile.athleteProfile.lastCheckin', { date: fmtMonitoringDate(latestCheckin.date, today) })}</p>
                    )}
                  </div>
                )}

                {/* Pain & Body Map card — always shown when OSTRC enabled */}
                {hasOstrc && (
                  <div className="rounded-xl border bg-card p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold">{t('coachMobile.athleteProfile.painInjury')}</span>
                      {todayCheckin?.hasPain ? (
                        <span className="inline-flex items-center gap-1 text-xs bg-orange-100 text-orange-700 px-2 py-0.5 rounded-full font-medium">
                          <AlertTriangle className="h-3 w-3" />
                          {t('coachMobile.athleteProfile.painAreas', { count: todayCheckin.painAreas.length })}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full font-medium">
                          <CheckCircle2 className="h-3 w-3" />
                          {t('coachMobile.athleteProfile.noPain')}
                        </span>
                      )}
                    </div>
                    <MobileBodyMap painAreas={todayCheckin?.painAreas ?? []} />
                  </div>
                )}

                {/* Illness card */}
                {hasOstrc && (
                  <div className="rounded-xl border bg-card p-3">
                    {todayCheckin?.hasIllness ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-2">
                          <AlertTriangle className="h-4 w-4 text-red-500 shrink-0" />
                          <span className="text-sm font-semibold text-red-700">
                            {t('coachMobile.athleteProfile.illness')}{todayCheckin.illnessNrs !== null ? ` · ${todayCheckin.illnessNrs}/10` : ''}
                          </span>
                        </div>
                        {(todayCheckin.illnessSymptoms.length > 0 || todayCheckin.illnessSymptomOther) && (
                          <p className="text-xs text-muted-foreground pl-6">
                            {[
                              ...todayCheckin.illnessSymptoms.map(id => ILLNESS_SYMPTOM_LABELS[id] ?? id),
                              todayCheckin.illnessSymptomOther,
                            ].filter(Boolean).join(' · ')}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                        <span className="text-sm text-muted-foreground">{t('coachMobile.athleteProfile.noIllness')}</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Custom metric cards — tap to expand chart */}
                {enabledCustomBlocks.map(block => {
                  const pid = metricRefOf(block.config);
                  const sides = block.config.perSide ? (['L', 'R'] as const) : null;
                  // Per side: the latest of each ("L 3 · R 5"), dated by the newer one
                  const sideMetrics = sides?.map(s => customMetricValues.get(metricSeriesKey(pid, s)));
                  const metric = sideMetrics
                    ? sideMetrics.filter(m => !!m).sort((a, b) => b!.recordedAt.localeCompare(a!.recordedAt))[0]
                    : customMetricValues.get(pid);
                  const history = customMetricHistory.get(pid) ?? [];
                  const isExpanded = expandedMetricId === pid;
                  const isToday = metric?.recordedAt === today;
                  const isScale = block.config.scaleMin !== undefined && block.config.scaleMax !== undefined;
                  const isNumber = block.config.inputType === 'number';
                  // Number questions: is the latest answer outside the athlete's normal range?
                  const statusOf = (key: string) => {
                    if (!isNumber) return null;
                    const points = withNormalRange(lastPerDay(customMetricHistory.get(key) ?? []), '');
                    return rangeStatus(points[points.length - 1]);
                  };

                  return (
                    <div
                      key={block.id}
                      className="rounded-xl border bg-card p-4 space-y-3 cursor-pointer active:opacity-80"
                      onClick={() => setExpandedMetricId(isExpanded ? null : pid)}
                    >
                      {/* The question first, readable; the answer below it */}
                      <div className="space-y-2">
                        <p className="text-sm font-medium leading-snug">
                          {block.config.label || block.config.parameterName}
                        </p>
                        <div className="flex items-end justify-between gap-3">
                          {!metric ? (
                            <span className="text-sm text-muted-foreground">—</span>
                          ) : (
                            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                              {(sides ?? [null]).map((s, i) => {
                                const m = sides ? sideMetrics?.[i] : metric;
                                const status = m ? statusOf(s ? metricSeriesKey(pid, s) : pid) : null;
                                return (
                                  <span key={s ?? 'value'} className="inline-flex items-baseline gap-1">
                                    {s && <span className="text-xs font-medium text-muted-foreground">{s}</span>}
                                    <span className={cn('text-lg font-semibold tabular-nums leading-none', status && 'text-amber-600')}>{m ? m.value : '–'}</span>
                                    {status === 'above' && <ArrowUp className="h-3.5 w-3.5 self-center text-amber-600" aria-label="Above normal range" />}
                                    {status === 'below' && <ArrowDown className="h-3.5 w-3.5 self-center text-amber-600" aria-label="Below normal range" />}
                                    {m && (isScale
                                      ? <span className="text-xs text-muted-foreground">/{block.config.scaleMax}</span>
                                      : block.config.parameterUnit && <span className="text-xs text-muted-foreground">{block.config.parameterUnit}</span>)}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                          {metric && !isToday && (
                            <span className="shrink-0 text-xs text-muted-foreground">
                              {fmtMonitoringDate(metric.recordedAt, today)}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Expanded: chart with range picker */}
                      {isExpanded && (
                        <div className="border-t pt-3 space-y-2" onClick={e => e.stopPropagation()}>
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-muted-foreground font-medium">{t('coachMobile.athleteProfile.history')}</span>
                            <DaysSelector selected={metricDays} onChange={setMetricDays} />
                          </div>
                          {sides ? sides.map(s => (
                            <div key={s} className="space-y-1">
                              <p className="text-xs text-muted-foreground">{s === 'L' ? 'Left' : 'Right'}</p>
                              <CustomMetricMiniChart
                                history={customMetricHistory.get(metricSeriesKey(pid, s)) ?? []}
                                days={metricDays}
                                normalRange={isNumber}
                                unit={!isScale ? (block.config.parameterUnit ?? undefined) : undefined}
                                scaleMax={isScale ? block.config.scaleMax : undefined}
                              />
                            </div>
                          )) : (
                            <CustomMetricMiniChart
                              history={history}
                              days={metricDays}
                              normalRange={isNumber}
                              unit={!isScale ? (block.config.parameterUnit ?? undefined) : undefined}
                              scaleMax={isScale ? block.config.scaleMax : undefined}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Notes card */}
            <div className="rounded-xl border bg-card p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                  {t('coachMobile.athleteProfile.notes')}
                </h3>
                <button
                  onClick={() => { setNotesInput(''); setEditingNotes(true); }}
                  className="text-muted-foreground hover:text-foreground active:opacity-60 transition-colors"
                  aria-label="Add note"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>

              {allNotes.length === 0 ? (
                <p className="text-sm text-muted-foreground italic">{t('coachMobile.athleteProfile.noNotes')}</p>
              ) : (
                <>
                  <NoteEntry note={allNotes[0]} />

                  {allNotes.length > 1 && (
                    <button
                      onClick={() => setNotesExpanded(v => !v)}
                      className="flex items-center gap-1 text-xs text-primary active:opacity-60 transition-opacity"
                    >
                      {notesExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                      {notesExpanded ? t('coachMobile.athleteProfile.hidePastNotes') : t('coachMobile.athleteProfile.showMore', { count: allNotes.length - 1 })}
                    </button>
                  )}

                  {notesExpanded && (
                    <div className="space-y-2 pt-1 border-t">
                      {allNotes.slice(1).map(note => <NoteEntry key={note.id} note={note} />)}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Add note dialog */}
            <Dialog open={editingNotes} onOpenChange={o => { if (!o) setEditingNotes(false); }}>
              <DialogContent className="w-[calc(100vw-32px)] max-w-[380px] rounded-2xl">
                <DialogHeader>
                  <DialogTitle>{t('coachMobile.athleteProfile.addNoteFor', { name: fullName })}</DialogTitle>
                </DialogHeader>
                <div className="py-2">
                  <Textarea
                    value={notesInput}
                    onChange={e => setNotesInput(e.target.value)}
                    placeholder={t('coachMobile.athleteProfile.notePlaceholder')}
                    className="min-h-[140px] resize-none"
                    autoFocus
                  />
                </div>
                <DialogFooter className="gap-2">
                  <Button variant="outline" onClick={() => setEditingNotes(false)}>{t('common.cancel')}</Button>
                  <Button onClick={handleAddNote} disabled={!notesInput.trim()}>{t('coachMobile.athleteProfile.saveNote')}</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        </ScrollArea>
      )}

      {/* ── Training tab ── */}
      {tab === 'training' && (
        <div className="flex flex-col flex-1 min-h-0">
          <MonthCalendarSheet
            open={monthOpen}
            onOpenChange={setMonthOpen}
            from={addDays(getMondayOf(today), -26 * 7)}
            to={addDays(getMondayOf(today), 52 * 7 - 1)}
            today={today}
            selectedWeek={weekMonday}
            marksFor={marksFor}
            onPick={date => { setMonthOpen(false); setWeekMonday(getMondayOf(date)); setFocusDay(date); }}
          />
          {/* Week navigation header — matches athlete Plan page style */}
          <div className="flex items-center gap-2 px-3 py-3 border-b shrink-0">
            <button
              onClick={() => setWeekMonday(prevMonday)}
              className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-muted active:bg-muted/80 shrink-0"
              aria-label="Previous week"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => setMonthOpen(true)}
              className="flex-1 min-w-0 min-h-[44px] flex items-center justify-center gap-1 rounded-lg text-sm font-semibold tabular-nums hover:bg-muted active:bg-muted/80 transition-colors"
              aria-label="Open the month calendar"
            >
              <span className="truncate">{formatWeekRange(weekMonday)}</span>
              <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
            </button>
            {!isCurrentWeek && (
              <button
                onClick={() => setWeekMonday(getMondayOf(today))}
                className="text-xs px-2.5 py-1 rounded-full bg-primary text-primary-foreground font-medium shrink-0 active:opacity-70 transition-opacity"
              >
                {t('coachMobile.athleteProfile.today')}
              </button>
            )}
            <button
              onClick={() => setClearWeekConfirmOpen(true)}
              disabled={mutating}
              className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-destructive/10 active:bg-destructive/20 text-muted-foreground hover:text-destructive shrink-0 transition-colors"
              aria-label="Clear week"
              title="Clear entire week"
            >
              <Trash2 className="h-4 w-4" />
            </button>
            <button
              onClick={() => setWeekMonday(nextMonday)}
              className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-muted active:bg-muted/80 shrink-0"
              aria-label="Next week"
            >
              <ChevronLeft className="h-5 w-5 rotate-180" />
            </button>
          </div>

          {schedLoading ? (
            <div className="flex-1 flex items-center justify-center text-sm text-muted-foreground">
              {t('common.loading')}
            </div>
          ) : (
            <DragDropContext onDragEnd={onSessionDragEnd}>
              <div className="flex-1 overflow-y-auto">
                <div className="px-4 py-3 pb-6">
                  {weekDays.map((dateStr, dayIdx) => {
                    const entry    = scheduleMap.get(dateStr) ?? null;
                    const isToday  = dateStr === today;
                    const isPast   = dateStr < today;
                    const { weekday, dateLabel } = formatDayHeader(dateStr);
                    const hasSessions = (entry?.sessions.length ?? 0) > 0;
                    const dayTests = (entry?.events ?? []).filter(ev => ev.type === 'test');
                    const dayEvents = (entry?.events ?? []).filter(ev => ev.type !== 'test');
                    const testsOpen = openTestDays.has(dateStr);
                    const testsDone = dayTests.filter(ev => ev.parameterId && existingTestResults.has(`${ev.parameterId}:${dateStr}`)).length;

                    return (
                      <div key={dateStr} data-plan-date={dateStr} className="scroll-mt-2">
                      {dayIdx > 0 && <div className="my-3 border-t border-border" />}
                      <div
                        className={cn(
                          'rounded-xl p-3 space-y-2',
                          isToday && 'bg-primary/5 ring-1 ring-primary/20',
                        )}
                      >
                        {/* Day header */}
                        {/* Day header */}
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={cn(
                            'text-sm font-semibold',
                            isToday ? 'text-primary' : isPast ? 'text-muted-foreground' : 'text-foreground'
                          )}>
                            {weekday}
                          </span>
                          <span className="text-xs text-muted-foreground">{dateLabel}</span>
                          {isToday && (
                            <span className="text-xs font-medium text-primary bg-primary/10 rounded-full px-2 py-0.5">
                              {t('coachMobile.athleteProfile.today')}
                            </span>
                          )}
                        </div>

                        {/* Daily intensity — tap to edit */}
                        <button
                          onClick={() => {
                            setDayActionTarget(dateStr);
                            setDayIntensityPickerOpen(true);
                          }}
                          className="flex items-center gap-1.5 active:opacity-60 transition-opacity"
                        >
                          {entry?.intensity
                            ? <IntensityBadge intensity={entry.intensity} />
                            : <span className="opacity-40"><IntensityBadge intensity="0" /></span>}
                        </button>

                        {/* Events (competitions, …) */}
                        {dayEvents.length > 0 && (
                          <div className="space-y-1.5">
                            {dayEvents.map(ev => {
                              const resultValue = ev.parameterId ? existingTestResults.get(`${ev.parameterId}:${dateStr}`) : undefined;
                              const hasResult = resultValue !== undefined;
                              return (
                                <button
                                  key={ev.id}
                                  onClick={() => setEventDialogDate(dateStr)}
                                  className={cn(
                                    'w-full text-left rounded-lg border p-2.5 active:opacity-70 transition-opacity',
                                    ev.type === 'test' ? 'bg-amber-50 border-amber-200' : 'bg-blue-50 border-blue-200',
                                  )}
                                >
                                  <div className="flex items-start gap-2">
                                    {ev.type === 'test'
                                      ? <Trophy className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                                      : <Calendar className="h-3.5 w-3.5 text-blue-600 shrink-0 mt-0.5" />}
                                    <div className="flex-1 min-w-0">
                                      <p className={cn('text-xs font-medium truncate', ev.type === 'test' ? 'text-amber-800' : 'text-blue-800')}>
                                        {ev.title}
                                      </p>
                                      {eventRangeLabel(ev) && <p className="text-xs text-blue-700 mt-0.5">{eventRangeLabel(ev)}</p>}
                                      {ev.type === 'test' && ev.targetValue && (
                                        <p className="text-xs text-amber-700 mt-0.5">{t('coachMobile.athleteProfile.goal', { value: ev.targetValue })}</p>
                                      )}
                                    </div>
                                  </div>
                                  {ev.type === 'test' && ev.parameterId && (
                                    hasResult ? (
                                      <div className="mt-1.5 flex items-center gap-1 text-xs text-green-700 font-medium">
                                        <Check className="h-3 w-3 shrink-0" />
                                        {resultValue}
                                      </div>
                                    ) : (
                                      <button
                                        onClick={e => {
                                          e.stopPropagation();
                                          setTestResultTarget({ event: ev, date: dateStr });
                                          setTestResultDate(dateStr);
                                          setTestResultValue('');
                                          setTestResultNote('');
                                        }}
                                        className="mt-1.5 w-full flex items-center justify-center gap-1.5 text-xs font-medium text-amber-700 bg-amber-100 hover:bg-amber-200 active:bg-amber-300 rounded-md py-1.5 transition-colors"
                                      >
                                        <ClipboardCheck className="h-3.5 w-3.5" />
                                        {t('coachMobile.athleteProfile.enterResult')}
                                      </button>
                                    )
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {/* Tests — folded behind one button, like in the athlete app */}
                        {dayTests.length > 0 && (
                          <div className="space-y-1.5">
                            <div className={cn('flex items-stretch gap-1.5', isPast && 'opacity-60')}>
                            <button
                              type="button"
                              onClick={() => setOpenTestDays(prev => {
                                const next = new Set(prev);
                                if (next.has(dateStr)) next.delete(dateStr); else next.add(dateStr);
                                return next;
                              })}
                              aria-expanded={testsOpen}
                              className={cn(
                                'flex-1 min-w-0 min-h-[44px] flex items-center gap-2 rounded-lg px-3 py-2 border text-left transition-colors',
                                'border-amber-200 bg-amber-50/80 hover:bg-amber-100 active:bg-amber-200',
                              )}
                            >
                              <Trophy className="h-4 w-4 text-amber-600 shrink-0" />
                              <span className="flex-1 min-w-0 text-sm font-medium text-amber-800">
                                {t(isToday ? 'coachMobile.athleteProfile.testsToday' : isPast ? 'coachMobile.athleteProfile.testsOnDay' : 'coachMobile.athleteProfile.testsScheduled', { count: dayTests.length })}
                              </span>
                              {testsDone > 0 && (
                                <span className="shrink-0 text-xs font-medium text-green-700">
                                  {t('coachMobile.athleteProfile.testsDone', { done: testsDone, total: dayTests.length })}
                                </span>
                              )}
                              <ChevronDown className={cn('h-4 w-4 text-amber-700 shrink-0 transition-transform', testsOpen && 'rotate-180')} />
                            </button>
                            {/* Add, change or remove this day's tests and events */}
                            <button
                              type="button"
                              onClick={() => setEventDialogDate(dateStr)}
                              aria-label={t('coachMobile.athleteProfile.manageTests')}
                              title={t('coachMobile.athleteProfile.manageTests')}
                              className="shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg border border-amber-200 bg-amber-50/80 text-amber-700 hover:bg-amber-100 active:bg-amber-200"
                            >
                              <Settings2 className="h-4 w-4" />
                            </button>
                            </div>
                            {testsOpen && dayTests.map(ev => {
                              const resultValue = ev.parameterId ? existingTestResults.get(`${ev.parameterId}:${dateStr}`) : undefined;
                              const hasResult = resultValue !== undefined;
                              return (
                                <button
                                  key={ev.id}
                                  onClick={() => (ev.type === 'test' ? openTestDetails(ev) : setEventDialogDate(dateStr))}
                                  className={cn(
                                    'w-full text-left rounded-lg border p-2.5 active:opacity-70 transition-opacity',
                                    ev.type === 'test' ? 'bg-amber-50 border-amber-200' : 'bg-blue-50 border-blue-200',
                                  )}
                                >
                                  <div className="flex items-start gap-2">
                                    {ev.type === 'test'
                                      ? <Trophy className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                                      : <Calendar className="h-3.5 w-3.5 text-blue-600 shrink-0 mt-0.5" />}
                                    <div className="flex-1 min-w-0">
                                      <p className={cn('text-xs font-medium truncate', ev.type === 'test' ? 'text-amber-800' : 'text-blue-800')}>
                                        {ev.title}
                                      </p>
                                      {eventRangeLabel(ev) && <p className="text-xs text-blue-700 mt-0.5">{eventRangeLabel(ev)}</p>}
                                      {ev.type === 'test' && ev.targetValue && (
                                        <p className="text-xs text-amber-700 mt-0.5">{t('coachMobile.athleteProfile.goal', { value: ev.targetValue })}</p>
                                      )}
                                    </div>
                                  </div>
                                  {ev.type === 'test' && ev.parameterId && (
                                    hasResult ? (
                                      <div className="mt-1.5 flex items-center gap-1 text-xs text-green-700 font-medium">
                                        <Check className="h-3 w-3 shrink-0" />
                                        {resultValue}
                                      </div>
                                    ) : (
                                      <button
                                        onClick={e => {
                                          e.stopPropagation();
                                          setTestResultTarget({ event: ev, date: dateStr });
                                          setTestResultDate(dateStr);
                                          setTestResultValue('');
                                          setTestResultNote('');
                                        }}
                                        className="mt-1.5 w-full flex items-center justify-center gap-1.5 text-xs font-medium text-amber-700 bg-amber-100 hover:bg-amber-200 active:bg-amber-300 rounded-md py-1.5 transition-colors"
                                      >
                                        <ClipboardCheck className="h-3.5 w-3.5" />
                                        {t('coachMobile.athleteProfile.enterResult')}
                                      </button>
                                    )
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        {/* Sessions droppable — always mounted so cross-day drops work */}
                        <Droppable droppableId={dateStr} type="SESSION">
                          {(sessDrop, sessDropSnap) => (
                            <div
                              ref={sessDrop.innerRef}
                              {...sessDrop.droppableProps}
                              className={cn(
                                'space-y-1.5 rounded-lg transition-colors',
                                sessDropSnap.isDraggingOver && 'bg-primary/5 min-h-12',
                              )}
                            >
                              {hasSessions ? entry!.sessions.map((s, sIdx) => (
                                <Draggable key={s.id} draggableId={s.id} index={sIdx}>
                                  {(sessDrag, sessSnap) => (
                                    <div
                                      ref={sessDrag.innerRef}
                                      {...sessDrag.draggableProps}
                                      className={cn(sessSnap.isDragging && 'shadow-lg opacity-95')}
                                    >
                                      <Card className={cn('overflow-hidden', isPast && 'opacity-60', !!logOf(dateStr, s) && 'bg-green-50 border-green-200')}>
                                        <CardContent className="flex items-center gap-1.5 p-2.5">
                                          {/* Drag handle */}
                                          <div
                                            {...sessDrag.dragHandleProps}
                                            className="flex items-center justify-center w-7 h-7 text-muted-foreground/40 shrink-0 cursor-grab active:cursor-grabbing touch-none"
                                          >
                                            <GripVertical className="h-4 w-4" />
                                          </div>

                                          {/* Tap to open session */}
                                          <button
                                            className="flex items-center gap-2 flex-1 min-w-0 text-left active:opacity-70"
                                            onClick={() => navigate(`/coach-mobile/athletes/${athleteId}/session`, {
                                              state: {
                                                entry, sessionIdx: sIdx, connectionId: connection?.id,
                                                returnPath: `/coach-mobile/athletes/${athleteId}`,
                                                returnState: { tab, weekOf: dateStr },
                                              },
                                            })}
                                          >
                                            {(() => {
                                              const log = logOf(dateStr, s);
                                              return log ? (
                                                <div className="w-7 h-7 rounded-md bg-green-100 flex items-center justify-center shrink-0">
                                                  <Check className="h-3 w-3 text-green-600" />
                                                </div>
                                              ) : (
                                                <div className="w-7 h-7 rounded-md bg-primary/10 flex items-center justify-center shrink-0">
                                                  <Dumbbell className="h-3 w-3 text-primary" />
                                                </div>
                                              );
                                            })()}
                                            <div className="flex-1 min-w-0">
                                              <p className="text-sm font-medium truncate">{s.name || 'Session'}</p>
                                              {(() => {
                                                const log = logOf(dateStr, s);
                                                if (log) {
                                                  const mins = log.durationSeconds !== null ? Math.round(log.durationSeconds / 60) : null;
                                                  const rpe = log.borgRating;
                                                  const srpe = rpe !== null && mins !== null ? rpe * mins : null;
                                                  return (
                                                    <p className="text-xs text-green-700 mt-0.5">
                                                      {t('coachMobile.athleteProfile.completed')}
                                                      {mins !== null && ` · ${mins} min`}
                                                      {rpe !== null && ` · RPE ${rpe}`}
                                                      {srpe !== null && ` · sRPE: ${srpe} AU`}
                                                    </p>
                                                  );
                                                }
                                                return (
                                                  <p className="text-xs text-muted-foreground">
                                                    {t('coachMobile.athleteProfile.exercises', { count: s.exerciseCount })}
                                                  </p>
                                                );
                                              })()}
                                              {s.intensity && !logOf(dateStr, s) && (
                                                <div className="mt-1">
                                                  <IntensityBadge intensity={s.intensity} />
                                                </div>
                                              )}
                                            </div>
                                            <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                                          </button>

                                          {/* Delete session */}
                                          <button
                                            onClick={() => handleDeleteSession(dateStr, sIdx)}
                                            disabled={mutating}
                                            className="w-7 h-7 rounded-full flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 active:opacity-60 transition-colors shrink-0"
                                            aria-label="Delete session"
                                          >
                                            <Trash2 className="h-3.5 w-3.5" />
                                          </button>
                                        </CardContent>
                                      </Card>
                                    </div>
                                  )}
                                </Draggable>
                              )) : (
                                /* Rest-day label — hide when dragging over so the drop zone shows cleanly */
                                !sessDropSnap.isDraggingOver && (
                                  <div className={cn(
                                    'flex items-center gap-1.5 text-xs py-0.5',
                                    isPast ? 'text-muted-foreground/30' : 'text-slate-400'
                                  )}>
                                    <BedDouble className="h-3.5 w-3.5 shrink-0" />
                                    <span>{t('coachMobile.athleteProfile.restDay')}</span>
                                  </div>
                                )
                              )}
                              {sessDrop.placeholder}
                            </div>
                          )}
                        </Droppable>

                        {/* Per-day action menu trigger */}
                        <div className="flex pt-0.5">
                          <button
                            onClick={() => { setDayActionTarget(dateStr); setDayActionsMenuDate(dateStr); }}
                            className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border bg-background hover:bg-muted active:opacity-60 transition-colors"
                          >
                            <Plus className="h-3 w-3" />
                            {t('coachMobile.athleteProfile.add')}
                          </button>
                        </div>
                      </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </DragDropContext>
          )}

        </div>
      )}

      {/* ── Progress tab ── (scroll areas here: content as wide as the phone — by default it grows to its
           widest row, e.g. a long exercise name, and the tab scrolled sideways) */}
      {tab === 'progress' && (
        <ScrollArea className="flex-1 [&>[data-radix-scroll-area-viewport]>div]:!block">
          <div className="px-4 py-4 pb-6">
            <CoachAthleteProgressTab athleteId={athleteId!} connectionId={connection?.id ?? null} />
          </div>
        </ScrollArea>
      )}

      {/* ── Settings tab ── */}
      {tab === 'settings' && connection && (
        <ScrollArea className="flex-1 [&>[data-radix-scroll-area-viewport]>div]:!block">
          <div className="px-4 py-4 pb-6">
            <CoachAthleteSettingsTab athleteId={athleteId!} connection={connection} />
          </div>
        </ScrollArea>
      )}

      {/* ── Day intensity picker ── */}
      <Sheet open={dayIntensityPickerOpen} onOpenChange={o => { if (!o) { setDayIntensityPickerOpen(false); setDayActionTarget(null); } }}>
        <SheetContent
          side="bottom"
          className="rounded-t-2xl flex flex-col sm:w-[480px] sm:left-1/2 sm:right-auto sm:-translate-x-1/2"
          style={{ maxHeight: '75vh', paddingBottom: 'max(env(safe-area-inset-bottom), 24px)' }}
        >
          <SheetHeader className="mb-4 px-4 pt-4 shrink-0">
            <SheetTitle>{t('coachMobile.athleteProfile.dayIntensity')}</SheetTitle>
          </SheetHeader>
          <div className="overflow-y-auto flex-1 px-4">
            <div className="grid grid-cols-1 gap-2 pb-4">
              {intensityLevels.map(([key, cfg]) => {
                const currentIntensity = dayActionTarget ? (scheduleMap.get(dayActionTarget)?.intensity ?? null) : null;
                return (
                  <button
                    key={key}
                    disabled={mutating}
                    onClick={() => handleSetDayIntensity(key)}
                    className={cn(
                      'flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left active:opacity-70 transition-colors',
                      currentIntensity === key ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                    )}
                  >
                    {currentIntensity === key
                      ? <Check className="h-4 w-4 text-primary shrink-0" />
                      : <div className="w-4 shrink-0" />}
                    <span className={cn('text-sm font-medium px-2.5 py-1 rounded-full', cfg.color)}>
                      {cfg.label}
                    </span>
                  </button>
                );
              })}
              <button
                disabled={mutating}
                onClick={() => handleSetDayIntensity(null)}
                className="text-xs text-muted-foreground py-3 text-center active:opacity-70"
              >
                {t('coachMobile.athleteProfile.clearIntensity')}
              </button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      {/* ── Day actions menu ── */}
      <Sheet open={dayActionsMenuDate !== null} onOpenChange={o => { if (!o) setDayActionsMenuDate(null); }}>
        <SheetContent
          side="bottom"
          className="rounded-t-2xl sm:w-[480px] sm:left-1/2 sm:right-auto sm:-translate-x-1/2"
          style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 24px)' }}
        >
          <SheetHeader className="px-4 pt-4 pb-2">
            <SheetTitle className="text-base">
              {dayActionsMenuDate ? format(parseISO(dayActionsMenuDate), 'EEEE, MMM d') : ''}
            </SheetTitle>
          </SheetHeader>
          <div className="flex flex-col px-2 pb-2">
            <button
              onClick={() => {
                setDayActionsMenuDate(null);
                // While the library is still loading, offer the choice (the list shows a spinner)
                if (sessionLibraryEntries.length > 0 || sessionLibraryLoading) {
                  setSessionSourcePickerOpen(true);
                } else {
                  setNewSessionDialogOpen(true);
                }
              }}
              className="flex items-center gap-3 px-3 py-3.5 rounded-xl text-sm font-medium hover:bg-muted active:bg-muted/80 transition-colors text-left"
            >
              <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                <Plus className="h-4 w-4 text-primary" />
              </div>
              {t('coachMobile.athleteProfile.addSession')}
            </button>
            <button
              onClick={() => {
                const date = dayActionsMenuDate;
                setDayActionsMenuDate(null);
                navigate(`/coach-mobile/athletes/${athleteId}/assign-program?startDate=${date ?? ''}`);
              }}
              className="flex items-center gap-3 px-3 py-3.5 rounded-xl text-sm font-medium hover:bg-muted active:bg-muted/80 transition-colors text-left"
            >
              <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                <BookOpen className="h-4 w-4 text-primary" />
              </div>
              {t('coachMobile.athleteProfile.assignProgram')}
            </button>
            <button
              onClick={() => {
                const date = dayActionsMenuDate;
                setDayActionsMenuDate(null);
                setEventDialogDate(date);
              }}
              className="flex items-center gap-3 px-3 py-3.5 rounded-xl text-sm font-medium hover:bg-muted active:bg-muted/80 transition-colors text-left"
            >
              <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                <Trophy className="h-4 w-4 text-primary" />
              </div>
              {t('coachMobile.athleteProfile.addTestEvent')}
            </button>
            {dayActionsMenuDate && (scheduleMap.get(dayActionsMenuDate)?.sessions?.length ?? 0) > 0 && (
              <button
                disabled={mutating}
                onClick={() => {
                  const date = dayActionsMenuDate;
                  setDayActionsMenuDate(null);
                  handleClearDay(date!);
                }}
                className="flex items-center gap-3 px-3 py-3.5 rounded-xl text-sm font-medium hover:bg-destructive/10 active:bg-destructive/20 transition-colors text-left text-destructive"
              >
                <div className="w-8 h-8 rounded-full bg-destructive/10 flex items-center justify-center shrink-0">
                  <Trash2 className="h-4 w-4 text-destructive" />
                </div>
                {t('coachMobile.athleteProfile.clearDay')}
              </button>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* ── Session source picker ── */}
      <Sheet open={sessionSourcePickerOpen} onOpenChange={o => { if (!o) { setSessionSourcePickerOpen(false); setDayActionTarget(null); } }}>
        <SheetContent
          side="bottom"
          className="rounded-t-2xl flex flex-col sm:w-[480px] sm:left-1/2 sm:right-auto sm:-translate-x-1/2"
          style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 24px)' }}
        >
          <SheetHeader className="mb-4 px-4 pt-4 shrink-0">
            <SheetTitle>{t('coachMobile.athleteProfile.addSessionTitle')}</SheetTitle>
          </SheetHeader>
          <div className="px-4 pb-2 space-y-3">
            <button
              onClick={() => { setSessionSourcePickerOpen(false); setNewSessionDialogOpen(true); }}
              className="w-full flex items-center gap-3 p-4 rounded-xl border bg-card hover:bg-muted active:opacity-70 text-left transition-colors"
            >
              <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                <Plus className="h-5 w-5 text-primary" />
              </div>
              <div>
                <p className="text-sm font-semibold">{t('coachMobile.athleteProfile.createFromScratch')}</p>
                <p className="text-xs text-muted-foreground">{t('coachMobile.athleteProfile.createFromScratchDesc')}</p>
              </div>
            </button>
            <button
              onClick={() => { setSessionSourcePickerOpen(false); setSessionLibraryPickerOpen(true); }}
              className="w-full flex items-center gap-3 p-4 rounded-xl border bg-card hover:bg-muted active:opacity-70 text-left transition-colors"
            >
              <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center shrink-0">
                <BookOpen className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <p className="text-sm font-semibold">{t('coachMobile.athleteProfile.chooseFromLibrary')}</p>
                <p className="text-xs text-muted-foreground">
                  {t('coachMobile.athleteProfile.sessionsAvailable', { count: sessionLibraryEntries.length })}
                </p>
              </div>
            </button>
          </div>
        </SheetContent>
      </Sheet>

      {/* ── New session dialog ── */}
      <Dialog open={newSessionDialogOpen} onOpenChange={o => { if (!o) { setNewSessionDialogOpen(false); setNewSessionName(''); setDayActionTarget(null); } }}>
        <DialogContent className="w-[calc(100vw-32px)] max-w-[380px] rounded-2xl">
          <DialogHeader>
            <DialogTitle>{t('coachMobile.athleteProfile.newSessionTitle')}</DialogTitle>
          </DialogHeader>
          <div className="py-2">
            <Input
              value={newSessionName}
              onChange={e => setNewSessionName(e.target.value)}
              placeholder={t('coachMobile.athleteProfile.sessionNamePlaceholder')}
              onKeyDown={e => { if (e.key === 'Enter') handleCreateSession(); }}
              autoFocus
            />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => { setNewSessionDialogOpen(false); setNewSessionName(''); setDayActionTarget(null); }}>
              {t('common.cancel')}
            </Button>
            <Button onClick={handleCreateSession} disabled={mutating}>
              {mutating ? t('coachMobile.athleteProfile.creating') : t('coachMobile.athleteProfile.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Clear week confirmation ── */}
      <AlertDialog open={clearWeekConfirmOpen} onOpenChange={setClearWeekConfirmOpen}>
        <AlertDialogContent className="w-[calc(100vw-32px)] max-w-[380px] rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('coachMobile.athleteProfile.clearWeekTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('coachMobile.athleteProfile.clearWeekDesc', { range: formatWeekRange(weekMonday) })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { handleClearWeek(); setClearWeekConfirmOpen(false); }}
            >
              {t('coachMobile.athleteProfile.clearWeekConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ── Tests & Events dialog ── */}
      {athleteId && (
        <CalendarEventDialog
          athleteId={athleteId}
          open={eventDialogDate !== null}
          onOpenChange={open => { if (!open) setEventDialogDate(null); }}
          date={eventDialogDate ?? today}
          events={eventDialogDate ? getEventsForAthlete(athleteId).filter(e => eventCoversDate(e, eventDialogDate)) : []}
          onAdd={(type, title, notes, parameterId, targetValue, endDate) => {
            if (eventDialogDate) {
              return handleAddEvent({ date: eventDialogDate, type, title, notes, parameterId, targetValue, ...(endDate ? { endDate } : {}) });
            }
          }}
          onDelete={handleDeleteEvent}
          athletePerformanceParameters={athletePerformanceParameters.filter(p => p.athleteId === athleteId)}
          athleteBiometrics={getAthleteBiometrics(athleteId)}
        />
      )}

      {/* ── How a test is done ── */}
      <TestDetailsDialog event={detailsTest} onClose={() => setDetailsTest(null)} />

      {/* ── Test result entry sheet ── */}
      <Sheet
        open={testResultTarget !== null}
        onOpenChange={open => {
          if (!open) { setTestResultTarget(null); setTestResultValue(''); setTestResultNote(''); }
        }}
      >
        <SheetContent
          side="bottom"
          className="rounded-t-2xl flex flex-col sm:w-[480px] sm:left-1/2 sm:right-auto sm:-translate-x-1/2"
          style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 24px)' }}
        >
          <SheetHeader className="mb-4 px-4 pt-4 shrink-0">
            <SheetTitle className="flex items-center gap-2">
              <Trophy className="h-4 w-4 text-amber-600" />
              {testResultTarget?.event.title ?? t('coachMobile.athleteProfile.enterResult')}
            </SheetTitle>
          </SheetHeader>
          <div className="px-4 space-y-3 pb-2">
            {testResultTarget?.event.targetValue && (
              <p className="text-sm text-amber-700">
                {t('coachMobile.athleteProfile.goal', { value: testResultTarget.event.targetValue })}
              </p>
            )}
            {testResultSaved ? (
              <div className="flex items-center justify-center gap-2 py-6 text-green-600 font-medium">
                <Check className="h-5 w-5" />
                {t('coachMobile.athleteProfile.resultSaved')}
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                    {t('coachMobile.athleteProfile.resultValue')}
                  </label>
                  <Input
                    value={testResultValue}
                    onChange={e => setTestResultValue(e.target.value)}
                    placeholder={t('coachMobile.athleteProfile.resultPlaceholder')}
                    autoFocus
                    onKeyDown={e => { if (e.key === 'Enter' && testResultValue.trim()) handleSubmitTestResult(); }}
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="coach-test-result-date" className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                    {t('coachMobile.athleteProfile.testDate')}
                  </label>
                  <Input
                    id="coach-test-result-date"
                    type="date"
                    value={testResultDate}
                    onChange={e => setTestResultDate(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                    {t('coachMobile.athleteProfile.noteOptional')}
                  </label>
                  <Textarea
                    value={testResultNote}
                    onChange={e => setTestResultNote(e.target.value)}
                    placeholder={t('coachMobile.athleteProfile.noteContextPlaceholder')}
                    rows={2}
                    className="text-sm"
                  />
                </div>
                <Button
                  onClick={handleSubmitTestResult}
                  disabled={!testResultValue.trim() || testResultSaving}
                  className="w-full"
                >
                  {testResultSaving ? t('coachMobile.athleteProfile.saving') : t('coachMobile.athleteProfile.saveResult')}
                </Button>
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* ── Session library picker ── */}
      <Sheet open={sessionLibraryPickerOpen} onOpenChange={o => { if (!o) { setSessionLibraryPickerOpen(false); setDayActionTarget(null); } }}>
        <SheetContent
          side="bottom"
          className="rounded-t-2xl flex flex-col sm:w-[480px] sm:left-1/2 sm:right-auto sm:-translate-x-1/2"
          style={{ maxHeight: '80vh', paddingBottom: 'max(env(safe-area-inset-bottom), 24px)' }}
        >
          <SheetHeader className="mb-3 shrink-0 px-4 pt-4">
            <SheetTitle>{t('coachMobile.athleteProfile.addFromLibraryTitle')}</SheetTitle>
          </SheetHeader>
          <div className="overflow-y-auto flex-1 px-4">
            <div className="space-y-2 pb-4">
              {sessionLibraryLoading && sessionLibraryEntries.length === 0 ? (
                <div className="flex justify-center py-8">
                  <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                </div>
              ) : sessionLibraryEntries.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">
                  {t('coachMobile.athleteProfile.noLibrarySessions')}
                </p>
              ) : sessionLibraryEntries.map(entry => (
                <button
                  key={entry.id}
                  disabled={mutating}
                  onClick={() => handleAddFromLibrary(entry)}
                  className="w-full flex items-start gap-3 px-3 py-3 rounded-xl border hover:bg-muted/50 active:bg-muted text-left transition-colors"
                >
                  <BookOpen className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium">{entry.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {t('coachMobile.athleteProfile.exercises', { count: entry.exercises.length })}
                      {entry.sections.length > 0 ? ` · ${t('coachMobile.athleteProfile.sections', { count: entry.sections.length })}` : ''}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </SheetContent>
      </Sheet>
      {calendarBusyDialog}
    </div>
  );
}
