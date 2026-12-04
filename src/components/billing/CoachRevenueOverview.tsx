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
import { formatMoney, type BillingData } from '@/utils/billing';
import { revenueByCoach } from '@/utils/coachRevenue';
import type { Appointment } from '@/utils/appointments';

const count = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });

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
  const nameOf = (id: string | null, stored?: string) =>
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
                      <span className="text-right text-muted-foreground">{total > 0 ? `${Math.round((r.total / total) * 100)} %` : '—'}</span>
                    </button>
                    {open && (
                      <div className="pb-2 pl-6">
                        {r.services.map(sv => (
                          <div key={sv.name} className={cn(cols, 'py-1.5 text-sm items-center tabular-nums')}>
                            <div className="min-w-0">
                              <div className="truncate">
                                {sv.appointments > 0 && <span className="text-muted-foreground">{count.format(sv.appointments)} × </span>}
                                {sv.name}
                              </div>
                              <div className="text-xs text-muted-foreground truncate">
                                {sv.athleteIds.map((id, i) => (
                                  <span key={id}>
                                    {i > 0 && ', '}
                                    {r.id === null ? (
                                      <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => onOpenClient(id)}>
                                        {athleteName(id)}
                                      </button>
                                    ) : athleteName(id)}
                                  </span>
                                ))}
                              </div>
                            </div>
                            <span className="text-right">{formatMoney(Math.round(sv.value))}</span>
                            <span />
                          </div>
                        ))}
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
