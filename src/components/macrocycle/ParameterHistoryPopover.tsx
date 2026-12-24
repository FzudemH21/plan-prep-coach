/**
 * ParameterHistoryPopover — an athlete's past values of one measure while a goal is set: a small chart
 * true to time and, per side, the best and the latest value with their dates (a drop after an illness
 * or a break is visible, and what the athlete was once able to do).
 */
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { TrendingUp } from 'lucide-react';
import { format } from 'date-fns';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { ParameterValue } from '@/types/athlete';
import type { ParameterV2 } from '@/types/parametersV2';
import { formatGoalValue, goalUnit, measureHistory, type HistoryPoint, type HistorySeries } from '@/utils/goalMeasures';
import { measureById, measureLabel } from '@/utils/parameterMeasures';
import { timeAxisProps, timeLabel } from '@/utils/timeAxis';

const COLORS: Record<HistorySeries['key'], string> = {
  L: 'hsl(var(--primary))', R: '#f97316', value: 'hsl(var(--primary))', lsi: 'hsl(var(--muted-foreground))',
};

type Row = { t: number; notes: string[] } & Partial<Record<HistorySeries['key'], number>>;

export function ParameterHistoryPopover({ param, measureId, values }: {
  param: ParameterV2;
  measureId?: string;
  values: ParameterValue[];
}) {
  const measure = measureById(param, measureId);
  // Passed / not passed has no course worth a chart
  if (!measure || measure.kind === 'passFail') return null;
  const series = measureHistory(param, measureId, values);
  if (series.length === 0) return null;

  // The LSI has its own unit: it is in the table, not in the chart
  const lines = series.filter((s) => s.key !== 'lsi');
  const byDay = new Map<number, Row>();
  for (const s of lines) {
    for (const p of s.points) {
      const t = new Date(p.t).setHours(12, 0, 0, 0);
      const row = byDay.get(t) ?? { t, notes: [] };
      row[s.key] = p.value;
      if (p.note && !row.notes.includes(p.note)) row.notes.push(p.note);
      byDay.set(t, row);
    }
  }
  const rows = [...byDay.values()].sort((a, b) => a.t - b.t);
  const text = (key: HistorySeries['key'], value: number) => {
    const side = key === 'lsi' ? 'lsi' as const : undefined;
    return key === 'lsi' ? `${value} %` : formatGoalValue({ measureId, side, unit: goalUnit(measure, side, param.unit ?? '') }, value, param);
  };
  // Without "higher / lower is better" on the parameter, "best" would be a guess
  const known = lines.some((s) => s.best);
  const cell = (s: HistorySeries, p: HistoryPoint | undefined) => (
    <td className="py-1 pr-3 align-top last:pr-0">
      {p ? (
        <>
          <span className="block font-medium tabular-nums">{text(s.key, p.value)}</span>
          <span className="block text-xs text-muted-foreground">{format(p.t, "MMM d, yyyy")}</span>
        </>
      ) : '–'}
    </td>
  );

  const beside = window.innerWidth >= 1200;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs text-muted-foreground">
          <TrendingUp className="h-3.5 w-3.5" />Past values
        </Button>
      </PopoverTrigger>
      {/* Beside the dialog where there is room, so the targets stay in view while they are typed in */}
      <PopoverContent {...(beside ? { side: 'right' as const, align: 'center' as const, sideOffset: 36 } : { align: 'end' as const })} collisionPadding={12}
        // Only a click next to it closes it — not the focus moving on (Tab, or the parameter picker closing)
        onFocusOutside={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => { if (beside && (e.target as HTMLElement | null)?.closest('input')) e.preventDefault(); }}
        className="w-[22rem] max-w-[calc(100vw-1.5rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto space-y-3">
        <p className="text-sm font-medium break-words">{measureLabel(param, measureId)}</p>
        {rows.length >= 2 && (
          <div className="h-36 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="t" type="number" scale="time" {...timeAxisProps(rows.map((r) => r.t), 5)} padding={{ left: 6, right: 6 }}
                  tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} />
                <YAxis domain={['auto', 'auto']} allowDecimals={measure.kind !== 'levels'}
                  tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false}
                  tickFormatter={(v: number) => (measure.kind === 'levels' ? String(v + 1) : String(v))} />
                <Tooltip content={({ active, payload }) => {
                  const row = active ? payload?.[0]?.payload as Row | undefined : undefined;
                  if (!row) return null;
                  return (
                    <div className="max-w-[14rem] rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-sm">
                      <p className="text-muted-foreground">{timeLabel(row.t)}</p>
                      {lines.map((s) => row[s.key] !== undefined && (
                        <p key={s.key}>{lines.length > 1 || s.key !== 'value' ? `${s.label}: ` : ''}{text(s.key, row[s.key]!)}</p>
                      ))}
                      {row.notes.map((n) => <p key={n} className="mt-0.5 italic break-words">{n}</p>)}
                    </div>
                  );
                }} />
                {lines.map((s) => (
                  <Line key={s.key} type="linear" dataKey={s.key} stroke={COLORS[s.key]} strokeWidth={2}
                    dot={{ r: 2.5, fill: COLORS[s.key] }} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="font-normal" />
              {known ? <th className="font-normal">Best</th> : <><th className="font-normal">Highest</th><th className="font-normal">Lowest</th></>}
              <th className="font-normal">Latest</th>
            </tr>
          </thead>
          <tbody>
            {series.map((s) => (
              <tr key={s.key} className="border-t">
                <td className="py-1 pr-3 align-top text-xs">
                  {s.key !== 'value' && (
                    <span className="flex items-center gap-1.5 pt-0.5">
                      {s.key !== 'lsi' && <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: COLORS[s.key] }} />}
                      {s.label}
                    </span>
                  )}
                </td>
                {known ? cell(s, s.best) : <>{cell(s, s.highest)}{cell(s, s.lowest)}</>}
                {cell(s, s.latest)}
              </tr>
            ))}
          </tbody>
        </table>
      </PopoverContent>
    </Popover>
  );
}
