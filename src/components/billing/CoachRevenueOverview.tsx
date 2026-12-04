/**
 * Billing → By coach: what each coach delivered in a month or a year (utils/coachRevenue).
 */
import { useMemo, useState } from 'react';
import { format, lastDayOfMonth, subMonths } from 'date-fns';
import { Card, CardContent } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { useOrgCoaches } from '@/hooks/useOrgCoaches';
import { formatMoney, type BillingData } from '@/utils/billing';
import { revenueByCoach } from '@/utils/coachRevenue';
import type { Appointment } from '@/utils/appointments';

const MONTHS_BACK = 12;
const count = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });

/** "m:2026-12" → the month, "y:2026" → the year (yyyy-MM-dd, both ends included) */
function rangeOf(period: string): { from: string; to: string } {
  const [kind, value] = period.split(':');
  if (kind === 'y') return { from: `${value}-01-01`, to: `${value}-12-31` };
  const first = new Date(`${value}-01T12:00:00`);
  return { from: `${value}-01`, to: format(lastDayOfMonth(first), 'yyyy-MM-dd') };
}

export function CoachRevenueOverview({ data, appointments }: { data: BillingData; appointments: Appointment[] }) {
  const { coaches } = useOrgCoaches();
  const now = new Date();
  const [period, setPeriod] = useState(`m:${format(now, 'yyyy-MM')}`);

  const months = Array.from({ length: MONTHS_BACK }, (_, i) => subMonths(now, i));
  const years = [now.getFullYear(), now.getFullYear() - 1];

  const { from, to } = rangeOf(period);
  const rows = useMemo(
    () => revenueByCoach(data.clients, data.prices, appointments, from, to),
    [data, appointments, from, to],
  );
  const total = rows.reduce((s, r) => s + r.total, 0);
  const nameOf = (id: string | null, stored?: string) =>
    id === null ? 'Not assigned' : coaches.find(c => c.userId === id)?.label ?? stored ?? 'Former coach';

  const cols = 'grid grid-cols-[1.4fr_90px_120px_120px_120px_60px] gap-3';

  return (
    <div className="space-y-4 max-w-4xl pr-2">
      <Select value={period} onValueChange={setPeriod}>
        <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
        <SelectContent>
          {months.map(m => (
            <SelectItem key={format(m, 'yyyy-MM')} value={`m:${format(m, 'yyyy-MM')}`}>{format(m, 'MMMM yyyy')}</SelectItem>
          ))}
          <SelectSeparator />
          {years.map(y => <SelectItem key={y} value={`y:${y}`}>{y}</SelectItem>)}
        </SelectContent>
      </Select>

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
