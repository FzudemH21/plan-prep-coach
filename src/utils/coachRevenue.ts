/**
 * Revenue per coach for a period — who delivered how much of what clients pay for.
 *
 * - Appointments that are charged (done, cancelled late, no-show) on a day of the period: the price
 *   of the package line covering it (what the client agreed to), else the price list price. Split
 *   equally between the coaches delivering it.
 * - A package's other services (training plan, …): the line's total spread equally over the months
 *   of the package period; each month in the period counts. Split equally between its coaches.
 * - A package discount lowers every line of that package by the same share.
 * - Without a coach: "not assigned" (id null).
 */
import { addMonths, format, parseISO } from 'date-fns';
import { appointmentPrice, coverage, isCharged, type Appointment } from '@/utils/appointments';
import {
  itemTotal, livePackages, monthsOf, packageFactor, type ClientBilling, type PackageItem, type PriceItem, type TeamMember,
} from '@/utils/billing';

export interface CoachRevenue {
  /** null: not assigned to a coach */
  id: string | null;
  /** The name stored with the entries (for coaches no longer in the organization) */
  name?: string;
  /** Appointments delivered (a shared one counts as its share, e.g. 0.5) */
  appointments: number;
  /** Cents (not rounded) */
  appointmentValue: number;
  servicesValue: number;
  total: number;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A package line that is counted per appointment (an appointment service of the price list — same item or same name) */
export function isAppointmentLine(item: PackageItem, prices: PriceItem[]): boolean {
  return prices.some(p => p.appointment && (p.id === item.priceItemId || same(p.name, item.name)));
}

export function revenueByCoach(
  clients: Record<string, ClientBilling>,
  prices: PriceItem[],
  appointments: Appointment[],
  from: string,
  to: string,
): CoachRevenue[] {
  const rows = new Map<string, CoachRevenue>();
  const add = (team: TeamMember[], value: number, kind: 'appointment' | 'service') => {
    const members = team.length > 0 ? team : [null];
    members.forEach(m => {
      const key = m?.id ?? '';
      const row = rows.get(key) ?? { id: m?.id ?? null, appointments: 0, appointmentValue: 0, servicesValue: 0, total: 0 };
      if (m?.name && !row.name) row.name = m.name;
      const share = value / members.length;
      if (kind === 'appointment') { row.appointments += 1 / members.length; row.appointmentValue += share; }
      else row.servicesValue += share;
      row.total += share;
      rows.set(key, row);
    });
  };

  // Appointments, priced by the package line covering them
  const byAthlete = new Map<string, Appointment[]>();
  appointments.forEach(a => byAthlete.set(a.athleteId, [...(byAthlete.get(a.athleteId) ?? []), a]));
  byAthlete.forEach((own, athleteId) => {
    const packages = livePackages(clients[athleteId]);
    const cov = coverage(packages, own);
    own.filter(a => isCharged(a.status) && a.date >= from && a.date <= to).forEach(a => {
      const line = cov.lineOf.get(a.id);
      const pkg = packages.find(p => p.id === cov.coveredBy.get(a.id));
      const price = line ? line.price * (pkg ? packageFactor(pkg) : 1) : appointmentPrice(prices, a) ?? 0;
      add(a.team, price, 'appointment');
    });
  });

  // Other services, month by month over the package period
  Object.values(clients).forEach(client => livePackages(client).forEach(pkg => {
    if (!pkg.accessFrom) return;
    const months = monthsOf(pkg.accessFrom, pkg.accessUntil);
    const start = parseISO(`${pkg.accessFrom}T12:00:00`);
    const inPeriod = Array.from({ length: months }, (_, k) => format(addMonths(start, k), 'yyyy-MM-dd'))
      .filter(day => day >= from && day <= to).length;
    if (inPeriod === 0) return;
    const factor = packageFactor(pkg);
    pkg.items.filter(i => !isAppointmentLine(i, prices)).forEach(item => {
      add(item.team ?? [], (itemTotal(item) * factor * inPeriod) / months, 'service');
    });
  }));

  return [...rows.values()]
    .filter(r => r.total > 0 || r.appointments > 0)
    .sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : b.total - a.total));
}
