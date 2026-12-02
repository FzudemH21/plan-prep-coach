/**
 * SquadDashboard
 *
 * Live monitoring view for all non-archived athletes.
 * - Card view: portrait "player card" — centred avatar, name, wellness, stats
 * - List view: compact table
 *
 * Group selection is lifted to AthleteDatabase so the sidebar and the
 * dashboard stay in sync.
 */

import { useMemo, useState } from 'react';
import { LayoutGrid, List, Thermometer, Zap, Users, Loader2, ChevronLeft, ChevronRight, CalendarDays, FlaskConical, Check } from 'lucide-react';
import { isBorgLevel, getBorgBg, getBorgFg } from '@/utils/intensityScale';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { addDays, subDays, format } from 'date-fns';
import {
  useSquadOverview,
  type AthleteSquadSummary,
  type WellnessStatus,
  type CustomSquadColumn,
} from '@/hooks/useSquadOverview';
import type { Athlete, AthleteGroup } from '@/types/athlete';
import { getAthleteDisplayName } from '@/types/athlete';
import type { AthleteConnection } from '@/hooks/useAthleteConnections';

// ── Wellness config ───────────────────────────────────────────────────────────

interface WellnessConfig {
  label: string;
  dotClass: string;
  borderClass: string;    // card border
  textClass: string;
  bgClass: string;
  avatarBorderClass: string;
  avatarTextClass: string;
}

const WELLNESS: Record<WellnessStatus, WellnessConfig> = {
  good: {
    label: 'Good', dotClass: 'bg-emerald-500',
    borderClass: 'border-emerald-200', textClass: 'text-emerald-700',
    bgClass: 'bg-emerald-50', avatarBorderClass: 'border-emerald-300', avatarTextClass: 'text-emerald-800',
  },
  moderate: {
    label: 'Moderate', dotClass: 'bg-amber-400',
    borderClass: 'border-amber-200', textClass: 'text-amber-700',
    bgClass: 'bg-amber-50', avatarBorderClass: 'border-amber-300', avatarTextClass: 'text-amber-800',
  },
  poor: {
    label: 'Poor', dotClass: 'bg-red-500',
    borderClass: 'border-red-200', textClass: 'text-red-700',
    bgClass: 'bg-red-50', avatarBorderClass: 'border-red-300', avatarTextClass: 'text-red-800',
  },
  unknown: {
    label: 'No data', dotClass: 'bg-slate-300',
    borderClass: 'border-border', textClass: 'text-muted-foreground',
    bgClass: 'bg-muted/30', avatarBorderClass: 'border-border', avatarTextClass: 'text-muted-foreground',
  },
};

const STATUS_PRIORITY: Record<WellnessStatus, number> = {
  poor: 0, moderate: 2, good: 4, unknown: 6,
};

function sortScore(s: AthleteSquadSummary | null): number {
  if (!s) return 8;
  return (s.hasPainFlag || s.hasIllnessFlag)
    ? STATUS_PRIORITY[s.wellnessStatus] - 1
    : STATUS_PRIORITY[s.wellnessStatus];
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return parts.length === 1
    ? parts[0].slice(0, 2).toUpperCase()
    : (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// ── Micro-components ──────────────────────────────────────────────────────────

function WellnessDot({ status }: { status: WellnessStatus }) {
  return <span className={cn('inline-block w-2 h-2 rounded-full shrink-0', WELLNESS[status].dotClass)} />;
}

function FlagIcons({ summary }: { summary: AthleteSquadSummary }) {
  if (!summary.hasPainFlag && !summary.hasIllnessFlag) return null;
  return (
    <div className="flex items-center justify-center gap-1">
      {summary.hasPainFlag    && <span title="Pain reported"><Zap className="h-3.5 w-3.5 text-orange-500" /></span>}
      {summary.hasIllnessFlag && <span title="Illness reported"><Thermometer className="h-3.5 w-3.5 text-purple-500" /></span>}
    </div>
  );
}

/**
 * Inline z-score badge.
 * positiveIsGood=true  (wellness): z≥1 green, z≤-1 red
 * positiveIsGood=false (load AU):  z≥1.5 amber (spike), z≤-1.5 sky (dip), else muted
 */
function ZBadge({ z, positiveIsGood = false }: { z: number; positiveIsGood?: boolean }) {
  const sign = z >= 0 ? '+' : '';
  const label = `z${sign}${z.toFixed(1)}`;
  const colorClass = positiveIsGood
    ? z >= 1   ? 'text-emerald-600'
    : z <= -1  ? 'text-red-500'
    : 'text-muted-foreground'
    : z >= 1.5  ? 'text-amber-600'
    : z <= -1.5 ? 'text-sky-600'
    : 'text-muted-foreground';
  return (
    <span className={cn('text-xs font-mono tabular-nums', colorClass)} title="Z-score (28-day reference)">
      {label}
    </span>
  );
}


/**
 * Renders up to 2 tests/events; shows a "+n more" tooltip for overflow.
 * Works in both card and list views.
 */
function TestsEventsDisplay({
  tests, events, truncateClass = 'max-w-[120px]',
}: {
  tests: string[];
  events: string[];
  truncateClass?: string;
}) {
  const all = [
    ...tests.map(t => ({ label: t, kind: 'test' as const })),
    ...events.map(e => ({ label: e, kind: 'event' as const })),
  ];
  if (all.length === 0) return <span className="text-muted-foreground">—</span>;

  const visible  = all.slice(0, 2);
  const overflow = all.slice(2);

  return (
    <div className="flex flex-col gap-0.5">
      {visible.map((item, i) => (
        <div
          key={i}
          className={cn('flex items-center gap-1 text-[10px]', item.kind === 'test' ? 'text-amber-700' : 'text-blue-700')}
        >
          {item.kind === 'test'
            ? <FlaskConical className="h-3 w-3 shrink-0" />
            : <CalendarDays className="h-3 w-3 shrink-0" />}
          <span className={cn('truncate', truncateClass)}>{item.label}</span>
        </div>
      ))}
      {overflow.length > 0 && (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="text-[10px] text-muted-foreground cursor-default hover:text-foreground w-fit">
                +{overflow.length} more
              </span>
            </TooltipTrigger>
            <TooltipContent side="right" className="max-w-[200px]">
              <div className="flex flex-col gap-1">
                {overflow.map((item, i) => (
                  <div
                    key={i}
                    className={cn('flex items-center gap-1 text-xs', item.kind === 'test' ? 'text-amber-700' : 'text-blue-700')}
                  >
                    {item.kind === 'test'
                      ? <FlaskConical className="h-3 w-3 shrink-0" />
                      : <CalendarDays className="h-3 w-3 shrink-0" />}
                    <span>{item.label}</span>
                  </div>
                ))}
              </div>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
    </div>
  );
}

// ── Date navigator ────────────────────────────────────────────────────────────

function DateNavigator({ date, onChange }: { date: Date; onChange: (d: Date) => void }) {
  const todayStr = format(new Date(), 'yyyy-MM-dd');
  const dateStr  = format(date, 'yyyy-MM-dd');
  const isToday  = dateStr === todayStr;

  return (
    <div className="flex items-center gap-0.5">
      {/* Left arrow */}
      <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => onChange(subDays(date, 1))}>
        <ChevronLeft className="h-3.5 w-3.5" />
      </Button>
      {/* Always show the actual date (never "Today" label here) */}
      <span className="text-xs font-medium px-1 min-w-[84px] text-center tabular-nums">
        {format(date, 'MMM d, yyyy')}
      </span>
      {/* Right arrow */}
      <Button
        variant="ghost" size="sm" className="h-7 w-7 p-0"
        disabled={isToday} onClick={() => onChange(addDays(date, 1))}
      >
        <ChevronRight className="h-3.5 w-3.5" />
      </Button>
      {/* Calendar icon — to the right of >, opens the date picker */}
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="h-7 w-7 p-0">
            <CalendarDays className="h-3.5 w-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="end">
          <Calendar
            mode="single"
            selected={date}
            onSelect={d => d && onChange(d)}
            disabled={d => d > new Date()}
            initialFocus
          />
        </PopoverContent>
      </Popover>
      {/* "Today" button — always rendered to avoid layout shift */}
      <Button
        variant="ghost" size="sm" className="h-7 px-2 text-xs font-medium"
        disabled={isToday}
        onClick={() => onChange(new Date())}
      >
        Today
      </Button>
    </div>
  );
}

// ── Card view — portrait "player card" ────────────────────────────────────────

interface CardProps { name: string; summary: AthleteSquadSummary | null; onClick: () => void; }

function AthleteCard({ name, summary, onClick }: CardProps) {
  const status = summary?.wellnessStatus ?? 'unknown';
  const cfg    = WELLNESS[status];

  return (
    <button
      onClick={onClick}
      className={cn(
        'w-full rounded-xl border-2 bg-card p-4',
        'flex flex-col items-center text-center gap-2',
        'hover:shadow-md transition-all duration-150',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        cfg.borderClass,
      )}
    >
      {/* Avatar */}
      <div className={cn(
        'w-16 h-16 rounded-full flex items-center justify-center',
        'text-xl font-bold border-2 shrink-0',
        cfg.bgClass, cfg.avatarBorderClass, cfg.avatarTextClass,
      )}>
        {getInitials(name)}
      </div>

      {/* Name + wellness */}
      <div className="w-full space-y-0.5">
        <p className="font-semibold text-sm leading-tight truncate">{name}</p>
        {summary ? (
          <div className="flex items-center justify-center gap-1.5 flex-wrap">
            <WellnessDot status={status} />
            <span className={cn('text-xs font-medium', cfg.textClass)}>{cfg.label}</span>
            {summary.wellnessComposite !== null && (
              <span className="text-xs text-muted-foreground">{summary.wellnessComposite}</span>
            )}
            {summary.wellnessZScore !== null && <ZBadge z={summary.wellnessZScore} positiveIsGood />}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Not connected</p>
        )}
      </div>

      {/* Flags */}
      {summary && <FlagIcons summary={summary} />}

      {/* Stats */}
      {summary && (
        <div className="w-full border-t border-border/50 pt-2 mt-auto grid grid-cols-2 gap-x-2 text-xs">
          <div className="text-center">
            <p className="text-[10px] text-muted-foreground">Week AU</p>
            <p className="font-medium tabular-nums">
              {summary.weekAU > 0 ? summary.weekAU : '—'}
            </p>
            {summary.avgWeeklyAU > 0 && (
              <p className="text-[10px] text-muted-foreground tabular-nums">avg {summary.avgWeeklyAU}</p>
            )}
            {summary.weekAUZScore !== null && <ZBadge z={summary.weekAUZScore} />}
          </div>
          <div className="text-center">
            {/* The shown day: sessions done, or rest day; below it the week's adherence */}
            <p className="text-[10px] text-muted-foreground">Sessions</p>
            {(() => {
              const daySessions = summary.daySchedule?.sessions ?? [];
              const dayDone = daySessions.filter(s => s.done).length;
              return daySessions.length > 0 ? (
                <p className={cn('font-medium tabular-nums', dayDone === daySessions.length && 'text-emerald-600')}>
                  {dayDone} of {daySessions.length} done
                </p>
              ) : (
                <p className="font-medium text-muted-foreground">Rest day</p>
              );
            })()}
            {summary.weekPlannedSessions > 0 && (
              <p className="text-[10px] text-muted-foreground tabular-nums">
                {Math.round((summary.weekCompletedSessions / summary.weekPlannedSessions) * 100)}% this week
              </p>
            )}
          </div>
        </div>
      )}

      {/* Sessions for the day — with intensity bar */}
      {summary?.daySchedule && summary.daySchedule.sessions.length > 0 && (
        <div className="w-full border-t border-border/50 pt-2 space-y-1">
          {summary.daySchedule.sessions.map((s, i) => (
            <div key={i} className="text-xs text-left w-full">
              <div className="flex items-center justify-between gap-1">
                {s.done && <Check className="h-3 w-3 shrink-0 text-emerald-600" aria-label="Done" />}
                <span className={cn('truncate font-medium flex-1', s.done && 'text-muted-foreground')}>{s.name}</span>
                {s.intensity && isBorgLevel(s.intensity) && (
                  <span
                    className="shrink-0 px-1 rounded text-[10px] font-bold"
                    style={{ background: getBorgBg(s.intensity), color: getBorgFg(s.intensity) }}
                  >
                    {s.intensity}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Tests / Events for the day */}
      {summary?.daySchedule && (summary.daySchedule.tests.length > 0 || summary.daySchedule.events.length > 0) && (
        <div className={cn(
          'w-full',
          summary.daySchedule.sessions.length === 0 ? 'border-t border-border/50 pt-2' : 'pt-1',
        )}>
          <TestsEventsDisplay
            tests={summary.daySchedule.tests}
            events={summary.daySchedule.events}
            truncateClass="max-w-full"
          />
        </div>
      )}

      {!summary && (
        <p className="text-xs text-muted-foreground mt-auto">No app data yet</p>
      )}
    </button>
  );
}

// ── List row ──────────────────────────────────────────────────────────────────

interface RowProps {
  name: string;
  summary: AthleteSquadSummary | null;
  onClick: () => void;
  customColumns: CustomSquadColumn[];
}

function AthleteListRow({ name, summary, onClick, customColumns }: RowProps) {
  const status = summary?.wellnessStatus ?? 'unknown';
  const cfg    = WELLNESS[status];

  return (
    <tr className="hover:bg-muted/40 cursor-pointer transition-colors border-b border-border/40 last:border-0" onClick={onClick}>
      {/* Athlete */}
      <td className="py-2.5 px-3">
        <div className="flex items-center gap-2">
          <WellnessDot status={status} />
          <span className="text-sm font-medium">{name}</span>
        </div>
      </td>
      {/* Wellness */}
      <td className="py-2.5 px-3 text-sm">
        {summary
          ? (
            <div className="flex items-center gap-1.5">
              <span className={cfg.textClass}>
                {summary.wellnessComposite !== null ? String(summary.wellnessComposite) : cfg.label}
              </span>
              {summary.wellnessZScore !== null && <ZBadge z={summary.wellnessZScore} positiveIsGood />}
            </div>
          )
          : <span className="text-muted-foreground text-xs">Not connected</span>}
      </td>
      {/* Flags */}
      <td className="py-2.5 px-3">
        {summary && <FlagIcons summary={summary} />}
      </td>
      {/* Custom monitoring columns — grouped beside Wellness/Flags */}
      {customColumns.map(col => {
        const entry = summary?.customMetricValues?.[col.parameterId] ?? null;
        return (
          <td key={col.parameterId} className="py-2.5 px-3 text-sm tabular-nums">
            {entry ? (
              <div className="flex flex-col gap-0.5">
                <span>{entry.value}{col.unit ? ` ${col.unit}` : ''}</span>
                <span className="text-[10px] text-muted-foreground">{entry.date}</span>
              </div>
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </td>
        );
      })}
      {/* Training column — session name + intensity pill + bar */}
      <td className="py-2.5 px-3 text-sm">
        {summary?.daySchedule && summary.daySchedule.sessions.length > 0 ? (
          <div className="flex flex-col gap-1">
            {summary.daySchedule.sessions.map((s, i) => (
              <div key={i}>
                <div className="flex items-center gap-1.5 text-xs">
                  {s.done && <Check className="h-3 w-3 shrink-0 text-emerald-600" aria-label="Done" />}
                  <span className={cn('truncate max-w-[110px]', s.done && 'text-muted-foreground')}>{s.name}</span>
                  {s.intensity && isBorgLevel(s.intensity) && (
                    <span
                      className="shrink-0 px-1 rounded text-[10px] font-bold"
                      style={{ background: getBorgBg(s.intensity), color: getBorgFg(s.intensity) }}
                    >
                      {s.intensity}
                    </span>
                  )}
                </div>
                </div>
            ))}
          </div>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      {/* Tests / Events column — up to 2 shown, overflow in tooltip */}
      <td className="py-2.5 px-3 text-sm">
        {summary?.daySchedule
          ? <TestsEventsDisplay tests={summary.daySchedule.tests} events={summary.daySchedule.events} />
          : <span className="text-muted-foreground">—</span>}
      </td>
      {/* Week AU — moved to end */}
      <td className="py-2.5 px-3 text-sm tabular-nums">
        {summary
          ? (summary.weekAU > 0
            ? (
              <div className="flex items-center gap-1.5">
                <span>{summary.weekAU}</span>
                {summary.avgWeeklyAU > 0 && (
                  <span className="text-xs text-muted-foreground">avg {summary.avgWeeklyAU}</span>
                )}
                {summary.weekAUZScore !== null && <ZBadge z={summary.weekAUZScore} />}
              </div>
            )
            : <span className="text-muted-foreground">—</span>)
          : <span className="text-muted-foreground">—</span>}
      </td>
    </tr>
  );
}

// ── Props ─────────────────────────────────────────────────────────────────────

interface SquadDashboardProps {
  athletes: Athlete[];
  groups: AthleteGroup[];
  connections: AthleteConnection[];
  viewMode: 'list' | 'card';
  onViewModeChange: (mode: 'list' | 'card') => void;
  onSelectAthlete: (id: string) => void;
  /** Lifted from AthleteDatabase so sidebar + dashboard stay in sync. */
  selectedGroupId: string | null;
  onGroupChange: (id: string | null) => void;
  /** Only the athletes assigned to the logged-in coach are passed ("My athletes") */
  onlyMine?: boolean;
}

// ── Main component ────────────────────────────────────────────────────────────

export function SquadDashboard({
  athletes, groups, connections,
  viewMode, onViewModeChange,
  onSelectAthlete,
  selectedGroupId, onGroupChange, onlyMine = false,
}: SquadDashboardProps) {

  const filteredAthletes = useMemo(
    () => selectedGroupId ? athletes.filter(a => a.groupIds.includes(selectedGroupId)) : athletes,
    [athletes, selectedGroupId],
  );

  const connByAthleteId = useMemo(
    () => new Map(connections.map(c => [c.athleteLocalId, c])),
    [connections],
  );

  const connectedConns = useMemo(
    () => filteredAthletes.flatMap(a => {
      const c = connByAthleteId.get(a.id);
      return c ? [{ id: c.id, athleteLocalId: c.athleteLocalId, athleteName: c.athleteName, monitoringConfig: c.monitoringConfig }] : [];
    }),
    [filteredAthletes, connByAthleteId],
  );

  // Must be declared before useSquadOverview which consumes it
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());

  const { summaries, loading, customColumns } = useSquadOverview(connectedConns, selectedDate);

  const summaryByConnId = useMemo(
    () => new Map(summaries.map(s => [s.connectionId, s])),
    [summaries],
  );

  const displayItems = useMemo(() => {
    const items = filteredAthletes.map(a => {
      const conn    = connByAthleteId.get(a.id);
      const summary = conn ? (summaryByConnId.get(conn.id) ?? null) : null;
      return { athlete: a, summary };
    });
    return items.sort((a, b) => {
      const d = sortScore(a.summary) - sortScore(b.summary);
      return d !== 0 ? d : getAthleteDisplayName(a.athlete).localeCompare(getAthleteDisplayName(b.athlete));
    });
  }, [filteredAthletes, connByAthleteId, summaryByConnId]);

  const connectedCount = displayItems.filter(i => i.summary !== null).length;
  const flaggedCount   = displayItems.filter(i => i.summary && (i.summary.hasPainFlag || i.summary.hasIllnessFlag)).length;

  const activeGroupName = useMemo(
    () => selectedGroupId ? (groups.find(g => g.id === selectedGroupId)?.name ?? 'Squad') : (onlyMine ? 'My Athletes' : 'All Athletes'),
    [groups, selectedGroupId, onlyMine],
  );

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between pb-3 shrink-0">
        <div className="flex items-center gap-3 flex-wrap">
          <h2 className="text-lg font-semibold">{activeGroupName}</h2>

          {/* Status line */}
          <span className="text-xs text-muted-foreground">
            {loading
              ? <span className="flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" />Loading…</span>
              : <>{connectedCount}/{displayItems.length} connected{flaggedCount > 0 && <span className="text-orange-600 font-medium ml-1">· {flaggedCount} flagged</span>}</>
            }
          </span>
        </div>

        {/* Right controls: date navigator + view toggle */}
        <div className="flex items-center gap-2 shrink-0">
          <DateNavigator date={selectedDate} onChange={setSelectedDate} />
          <div className="flex items-center gap-1 border-l pl-2">
            <Button variant={viewMode === 'list' ? 'secondary' : 'ghost'} size="sm" className="h-7 w-7 p-0" title="List view" onClick={() => onViewModeChange('list')}>
              <List className="h-3.5 w-3.5" />
            </Button>
            <Button variant={viewMode === 'card' ? 'secondary' : 'ghost'} size="sm" className="h-7 w-7 p-0" title="Card view" onClick={() => onViewModeChange('card')}>
              <LayoutGrid className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>

      {/* Content */}
      <ScrollArea className="flex-1">
        {displayItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-48 text-muted-foreground gap-2">
            <Users className="h-10 w-10 opacity-30" />
            <p className="text-sm">No athletes in this group.</p>
          </div>
        ) : viewMode === 'card' ? (
          <div className="grid grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-3 pr-3 pb-3">
            {displayItems.map(({ athlete, summary }) => (
              <AthleteCard
                key={athlete.id}
                name={getAthleteDisplayName(athlete)}
                summary={summary}
                onClick={() => onSelectAthlete(athlete.id)}
              />
            ))}
          </div>
        ) : (
          <div className="rounded-md border overflow-hidden mr-3 mb-3">
            <table className="w-full">
              <thead>
                <tr className="bg-muted/50 border-b">
                  {[
                    'Athlete', 'Wellness', 'Flags',
                    ...customColumns.map(c => c.unit ? `${c.name} (${c.unit})` : c.name),
                    'Training', 'Tests / Events', 'Week AU (avg)',
                  ].map(h => (
                    <th key={h} className="text-left text-xs font-medium text-muted-foreground py-2 px-3">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {displayItems.map(({ athlete, summary }) => (
                  <AthleteListRow
                    key={athlete.id}
                    name={getAthleteDisplayName(athlete)}
                    summary={summary}
                    onClick={() => onSelectAthlete(athlete.id)}
                    customColumns={customColumns}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ScrollArea>
    </div>
  );
}
