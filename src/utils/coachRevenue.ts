/**
 * Revenue per coach for a period — who delivered how much of what clients pay for.
 *
 * - Appointments that are charged (done, cancelled late, no-show) on a day of the period: the price
 *   of the package line covering it (what the client agreed to), else the price list price. Split
 *   equally between the coaches delivering it.
 * - A package's other services (training plan, …): the line's total spread evenly over the days of
 *   the package period; the days inside the period count. Split equally between its coaches.
 * - A package discount lowers every line of that package by the same share.
 * - No coach set on the appointment or line: the athlete's assigned coaches; none either → "not
 *   assigned" (id null).
 */
import { differenceInCalendarDays, parseISO } from 'date-fns';
import { appointmentPrice, coverage, isCharged, type Appointment } from '@/utils/appointments';
import {
  itemTotal, livePackages, packageFactor, type ClientBilling, type PackageItem, type PriceItem, type TeamMember,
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
const day = (s: string) => parseISO(`${s}T12:00:00`);
/** Days from a to b, both included (0 when b is before a) */
const daysBetween = (a: string, b: string) => Math.max(0, differenceInCalendarDays(day(b), day(a)) + 1);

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
  /** The coaches assigned to an athlete (when an appointment or package line names none) */
  coachesOf: (athleteId: string) => TeamMember[] = () => [],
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
      add(a.team.length > 0 ? a.team : coachesOf(athleteId), price, 'appointment');
    });
  });

  // Other services, day by day over the package period
  Object.entries(clients).forEach(([athleteId, client]) => livePackages(client).forEach(pkg => {
    if (!pkg.accessFrom) return;
    const until = pkg.accessUntil && pkg.accessUntil >= pkg.accessFrom ? pkg.accessUntil : pkg.accessFrom;
    const days = daysBetween(pkg.accessFrom, until);
    const inPeriod = daysBetween(pkg.accessFrom > from ? pkg.accessFrom : from, until < to ? until : to);
    if (inPeriod === 0) return;
    const factor = packageFactor(pkg);
    pkg.items.filter(i => !isAppointmentLine(i, prices)).forEach(item => {
      const team = item.team?.length ? item.team : coachesOf(athleteId);
      add(team, (itemTotal(item) * factor * inPeriod) / days, 'service');
    });
  }));

  return [...rows.values()]
    .filter(r => r.total > 0 || r.appointments > 0)
    .sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : b.total - a.total));
}
