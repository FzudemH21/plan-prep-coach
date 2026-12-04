/**
 * Billing → By coach: what each coach delivered in a month or a year (utils/coachRevenue).
 */
import { useMemo, useState } from 'react';
import { endOfMonth, format, startOfMonth } from 'date-fns';
import { Card, CardContent } from '@/components/ui/card';
import { PeriodPicker, type Period } from '@/components/shared/PeriodPicker';
import { cn } from '@/lib/utils';
import { useOrgCoaches } from '@/hooks/useOrgCoaches';
import { useRecordStore } from '@/lib/recordStore';
import { athleteStore } from '@/hooks/useAthletes';
import type { Athlete } from '@/types/athlete';
import { formatMoney, type BillingData, type TeamMember } from '@/utils/billing';
import { revenueByCoach } from '@/utils/coachRevenue';
import type { Appointment } from '@/utils/appointments';

const count = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });

export function CoachRevenueOverview({ data, appointments }: { data: BillingData; appointments: Appointment[] }) {
  const { coaches } = useOrgCoaches();
  // This month at first
  const [period, setPeriod] = useState<Period>(() => ({
    from: format(startOfMonth(new Date()), 'yyyy-MM-dd'),
    to: format(endOfMonth(new Date()), 'yyyy-MM-dd'),
  }));
  const { from, to } = period;
  const [athleteData] = useRecordStore(athleteStore);
  const rows = useMemo(() => {
    // Without a coach on the appointment / package line: the athlete's assigned coaches
    const assigned = new Map<string, TeamMember[]>(((athleteData?.athletes ?? []) as Athlete[]).map(a => [
      a.id,
      (a.coachIds ?? []).map(id => {
        const coach = coaches.find(c => c.userId === id);
        return coach ? { id, name: coach.label } : { id };
      }),
    ]));
    return revenueByCoach(data.clients, data.prices, appointments, from, to, id => assigned.get(id) ?? []);
  }, [data, appointments, from, to, athleteData, coaches]);
  const total = rows.reduce((s, r) => s + r.total, 0);
  const nameOf = (id: string | null, stored?: string) =>
    id === null ? 'Not assigned' : coaches.find(c => c.userId === id)?.label ?? stored ?? 'Former coach';

  const cols = 'grid grid-cols-[1.4fr_90px_120px_120px_120px_60px] gap-3';

  return (
    <div className="space-y-4 max-w-4xl p-1 pr-2">
      <PeriodPicker value={period} onChange={setPeriod} />

      <Card>
        <CardContent className="pt-4">
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground py-2">Nothing delivered in this period.</p>
          ) : (
            <div className="divide-y">
              <div className={cn(cols, 'pb-2 text-xs text-muted-foreground')}>
                <span>Coach</span>
                <span className="text-right">Appointments</span>
                <span className="text-right">Appointment value</span>
                <span className="text-right">Other services</span>
                <span className="text-right">Total</span>
                <span className="text-right">Share</span>
              </div>
              {rows.map(r => (
                <div key={r.id ?? 'none'} className={cn(cols, 'py-2 text-sm items-center tabular-nums')}>
                  <span className={cn('truncate', r.id === null && 'text-muted-foreground')}>{nameOf(r.id, r.name)}</span>
                  <span className="text-right">{r.appointments ? count.format(r.appointments) : '—'}</span>
                  <span className="text-right">{r.appointmentValue ? formatMoney(Math.round(r.appointmentValue)) : '—'}</span>
                  <span className="text-right">{r.servicesValue ? formatMoney(Math.round(r.servicesValue)) : '—'}</span>
                  <span className="text-right font-medium">{formatMoney(Math.round(r.total))}</span>
                  <span className="text-right text-muted-foreground">{total > 0 ? `${Math.round((r.total / total) * 100)} %` : '—'}</span>
                </div>
              ))}
              <div className={cn(cols, 'pt-2 text-sm font-semibold tabular-nums')}>
                <span>Total</span>
                <span className="text-right">{count.format(rows.reduce((s, r) => s + r.appointments, 0))}</span>
                <span className="text-right">{formatMoney(Math.round(rows.reduce((s, r) => s + r.appointmentValue, 0)))}</span>
                <span className="text-right">{formatMoney(Math.round(rows.reduce((s, r) => s + r.servicesValue, 0)))}</span>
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
