/**
 * Revenue per coach for a period — who delivered how much of what clients pay for.
 *
 * - Appointments that are charged (done, cancelled late, no-show) on a day of the period: the price
 *   of the package line covering it (what the client agreed to), else the price list price. Split
 *   equally between the coaches delivering it.
 * - A package's other services (training plan, planned sessions, …): the whole line when the
 *   package starts in the period. Split equally between its coaches.
 * - A package discount lowers every line of that package by the same share.
 * - No coach set on the appointment or line: "not assigned" (id null) — to be set there.
 */
import { appointmentCharge, coverage, isCharged, type Appointment } from '@/utils/appointments';
import {
  itemTotal, livePackages, packageDate, packageFactor, type ClientBilling, type PackageItem, type PriceItem, type TeamMember,
} from '@/utils/billing';

/** One time a service was delivered: an appointment, or a package line */
export interface RevenueEntry {
  /** The appointment's day / the package's start */
  date: string;
  athleteId: string;
  /** The invoice it is billed with: the package's invoice number, or the one an appointment was invoiced with on its own */
  invoice?: string;
  /** This coach's share */
  count: number;
  value: number;
  /** The other coaches it is shared with */
  with: string[];
}

/** One service a coach delivered in the period */
export interface ServiceShare {
  name: string;
  /** How many: appointments, or the quantity of package lines (a shared one counts as its share, e.g. 0.5) */
  count: number;
  /** For whom */
  athleteIds: string[];
  /** Cents (not rounded) */
  value: number;
  /** Each time, in date order */
  entries: RevenueEntry[];
}

export interface CoachRevenue {
  /** null: not assigned to a coach */
  id: string | null;
  /** The name stored with the entries (for coaches no longer in the organization) */
  name?: string;
  /** Cents (not rounded) */
  total: number;
  /** Most valuable first */
  services: ServiceShare[];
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
  const rows = new Map<string, CoachRevenue & { byService: Map<string, ServiceShare> }>();
  const add = (
    team: TeamMember[], value: number, service: string, athleteId: string, count: number,
    at: { date: string; invoice?: string },
  ) => {
    const members = team.length > 0 ? team : [null];
    members.forEach(m => {
      const key = m?.id ?? '';
      const row = rows.get(key) ?? { id: m?.id ?? null, total: 0, services: [], byService: new Map<string, ServiceShare>() };
      if (m?.name && !row.name) row.name = m.name;
      const share = value / members.length;
      row.total += share;
      const name = service.trim() || 'Service';
      const line = row.byService.get(name.toLowerCase()) ?? { name, count: 0, athleteIds: [], value: 0, entries: [] };
      line.value += share;
      line.count += count / members.length;
      if (!line.athleteIds.includes(athleteId)) line.athleteIds.push(athleteId);
      line.entries.push({
        date: at.date,
        athleteId,
        ...(at.invoice ? { invoice: at.invoice } : {}),
        count: count / members.length,
        value: share,
        with: team.filter(o => o.id !== m?.id).map(o => o.id),
      });
      row.byService.set(name.toLowerCase(), line);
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
      const price = line ? line.price * (pkg ? packageFactor(pkg) : 1) : appointmentCharge(prices, a) ?? 0;
      const invoice = pkg ? pkg.title : a.invoiceNumber && a.invoiceNumber !== '—' ? a.invoiceNumber : undefined;
      add(a.team, price, a.serviceName, athleteId, 1, { date: a.date, invoice });
    });
  });

  // Other services: in full when the package starts
  Object.entries(clients).forEach(([athleteId, client]) => livePackages(client).forEach(pkg => {
    const day = packageDate(pkg);
    if (!day || day < from || day > to) return;
    const factor = packageFactor(pkg);
    pkg.items.filter(i => !isAppointmentLine(i, prices)).forEach(item => {
      add(item.team ?? [], itemTotal(item) * factor, item.name, athleteId, item.quantity, { date: day, invoice: pkg.title });
    });
  }));

  return [...rows.values()]
    .map(({ byService, ...r }) => ({
      ...r,
      services: [...byService.values()]
        .map(sv => ({ ...sv, entries: sv.entries.sort((a, b) => a.date.localeCompare(b.date)) }))
        .sort((a, b) => b.value - a.value),
    }))
    .filter(r => r.total > 0 || r.services.some(sv => sv.count > 0))
    .sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : b.total - a.total));
}
