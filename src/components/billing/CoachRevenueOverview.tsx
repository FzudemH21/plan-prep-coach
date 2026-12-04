/**
 * Billing → By coach: what each coach delivered in a period (utils/coachRevenue) — one value per
 * coach, opened up into the services behind it.
 */
import { useMemo, useState } from 'react';
import { endOfMonth, format, startOfMonth } from 'date-fns';
import { ChevronRight } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { PeriodPicker, type Period } from '@/components/shared/PeriodPicker';
import { cn } from '@/lib/utils';
import { useOrgCoaches } from '@/hooks/useOrgCoaches';
import { useRecordStore } from '@/lib/recordStore';
import { athleteStore } from '@/hooks/useAthletes';
import { getAthleteDisplayName, type Athlete } from '@/types/athlete';
import { formatDate, formatMoney, type BillingData } from '@/utils/billing';
import { revenueByCoach } from '@/utils/coachRevenue';
import type { Appointment } from '@/utils/appointments';

const count = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });

const percent = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Percentages to one decimal that add up to 100 (the tenths left after rounding down go to the largest remainders) */
function sharesOf100(values: number[]): number[] {
  const sum = values.reduce((s, v) => s + v, 0);
  if (sum <= 0) return values.map(() => 0);
  const exact = values.map(v => (v / sum) * 1000);
  const shares = exact.map(Math.floor);
  const left = 1000 - shares.reduce((s, v) => s + v, 0);
  exact.map((v, i) => ({ i, rest: v - Math.floor(v) }))
    .sort((a, b) => b.rest - a.rest)
    .slice(0, left)
    .forEach(({ i }) => { shares[i] += 1; });
  return shares.map(t => t / 10);
}

export function CoachRevenueOverview({ data, appointments, onOpenClient }: {
  data: BillingData;
  appointments: Appointment[];
  /** Opens a client's Services tab (to set who delivered a service) */
  onOpenClient: (athleteId: string) => void;
}) {
  const { coaches } = useOrgCoaches();
  // This month at first
  const [period, setPeriod] = useState<Period>(() => ({
    from: format(startOfMonth(new Date()), 'yyyy-MM-dd'),
    to: format(endOfMonth(new Date()), 'yyyy-MM-dd'),
  }));
  const { from, to } = period;
  const [athleteData] = useRecordStore(athleteStore);
  // "Not assigned" open from the start: it is what needs fixing
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['none']));
  const athleteName = useMemo(() => {
    const names = new Map(((athleteData?.athletes ?? []) as Athlete[]).map(a => [a.id, getAthleteDisplayName(a)]));
    return (id: string) => names.get(id) ?? 'Former client';
  }, [athleteData]);
  const rows = useMemo(
    () => revenueByCoach(data.clients, data.prices, appointments, from, to),
    [data, appointments, from, to],
  );
  const total = rows.reduce((s, r) => s + r.total, 0);
  const shares = useMemo(() => sharesOf100(rows.map(r => r.total)), [rows]);
  const nameOf = (id: string | null, stored?: string): string =>
    id === null ? 'Not assigned' : coaches.find(c => c.userId === id)?.label ?? stored ?? 'Former coach';

  const cols = 'grid grid-cols-[1fr_120px_60px] gap-3';
  const toggle = (key: string) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  return (
    <div className="space-y-4 max-w-3xl p-1 pr-2">
      <PeriodPicker value={period} onChange={setPeriod} />

      <Card>
        <CardContent className="pt-4">
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground py-2">Nothing delivered in this period.</p>
          ) : (
            <div className="divide-y">
              <div className={cn(cols, 'pb-2 text-xs text-muted-foreground')}>
                <span>Coach</span>
                <span className="text-right">Value</span>
                <span className="text-right">Share</span>
              </div>
              {rows.map(r => {
                const key = r.id ?? 'none';
                const open = expanded.has(key);
                return (
                  <div key={key}>
                    <button
                      type="button"
                      onClick={() => toggle(key)}
                      aria-expanded={open}
                      className={cn(cols, 'w-full py-2 text-left text-sm items-center tabular-nums hover:bg-muted/50 rounded-sm')}
                    >
                      <span className={cn('flex items-center gap-1.5 min-w-0', r.id === null && 'text-muted-foreground')}>
                        <ChevronRight className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
                        <span className="truncate">{nameOf(r.id, r.name)}</span>
                      </span>
                      <span className="text-right font-medium">{formatMoney(Math.round(r.total))}</span>
                      <span className="text-right text-muted-foreground">{total > 0 ? `${percent.format(shares[rows.indexOf(r)])} %` : '—'}</span>
                    </button>
                    {open && (
                      <div className="pb-2 pl-6">
                        {r.services.map(sv => {
                          const svKey = `${key}/${sv.name}`;
                          const svOpen = expanded.has(svKey);
                          return (
                            <div key={sv.name}>
                              <button
                                type="button"
                                onClick={() => toggle(svKey)}
                                aria-expanded={svOpen}
                                className={cn(cols, 'w-full py-1.5 text-left text-sm items-center tabular-nums hover:bg-muted/50 rounded-sm')}
                              >
                                <div className="flex items-start gap-1.5 min-w-0">
                                  <ChevronRight className={cn('mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform', svOpen && 'rotate-90')} />
                                  <div className="min-w-0">
                                    <div className="truncate">
                                      {sv.count > 0 && <span className="text-muted-foreground">{count.format(sv.count)} × </span>}
                                      {sv.name}
                                    </div>
                                    <div className="text-xs text-muted-foreground truncate">{sv.athleteIds.map(athleteName).join(', ')}</div>
                                  </div>
                                </div>
                                <span className="text-right">{formatMoney(Math.round(sv.value))}</span>
                                <span />
                              </button>
                              {svOpen && (
                                <div className="pb-1 pl-5">
                                  {sv.entries.map((e, i) => (
                                    <div key={i} className={cn(cols, 'py-1 text-xs items-center tabular-nums')}>
                                      <div className="min-w-0 truncate text-muted-foreground">
                                        <span className="text-foreground">{formatDate(e.date)}</span>
                                        {' · '}
                                        <button type="button" className="underline-offset-2 hover:underline hover:text-foreground" onClick={() => onOpenClient(e.athleteId)}>
                                          {athleteName(e.athleteId)}
                                        </button>
                                        {/* The quantity (a shared one: "with …" says it) */}
                                        {e.count * (e.with.length + 1) !== 1 && ` · ${count.format(e.count * (e.with.length + 1))} ×`}
                                        {' · '}
                                        {e.invoice ?? <span className="text-amber-700">not invoiced yet</span>}
                                        {e.with.length > 0 && ` · with ${e.with.map(id => nameOf(id)).join(', ')}`}
                                      </div>
                                      <span className="text-right">{formatMoney(Math.round(e.value))}</span>
                                      <span />
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
              <div className={cn(cols, 'pt-2 text-sm font-semibold tabular-nums')}>
                <span className="pl-[22px]">Total</span>
                <span className="text-right">{formatMoney(Math.round(total))}</span>
                <span />
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
