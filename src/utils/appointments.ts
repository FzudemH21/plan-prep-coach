/**
 * Appointments (2026-12-04): in-person services in the athlete's calendar — any price list item
 * marked as an appointment (personal training, physiotherapy, …). Stored in the table
 * `appointments` (supabase/migrations/20261204_appointments.sql).
 *
 * Billing: appointments are counted against the client's packages — the package of their date with
 * that service, in date order up to its quantity. What no package covers and has been charged
 * (done, cancelled late, no-show) is to be invoiced on its own.
 */
import {
  buildInvoices, hasAccessPeriod, invoicesFollowTotal, isInvoicedPackage, livePackages, newId, packageTotal, todayStr,
  normalizeTeam, usualTaxRate,
  type BillingPackage, type ClientBilling, type PackageDiscount, type PackageItem, type PriceItem, type TeamMember,
} from '@/utils/billing';

export type { TeamMember };

export type AppointmentStatus = 'planned' | 'done' | 'cancelled' | 'cancelled_charged' | 'no_show';

export interface Appointment {
  id: string;
  athleteId: string;
  serviceId?: string;
  serviceName: string;
  /** yyyy-MM-dd */
  date: string;
  /** HH:mm */
  startTime?: string;
  durationMin?: number;
  place?: string;
  /** Who delivers it — one coach or several (the first one leads) */
  team: TeamMember[];
  /** Their names for display: "Felix" / "Felix & Anna" */
  deliveredByName?: string;
  /** The training session of that day it belongs to (by name) */
  sessionName?: string;
  status: AppointmentStatus;
  note?: string;
  invoiceNumber?: string;
  invoicedAt?: string;
  /** A discount of its own — only for an appointment no package covers (SQL 20261218_appointment_discount) */
  discount?: PackageDiscount;
  bookedBy: 'coach' | 'athlete';
}

export const APPOINTMENT_STATUS_LABEL: Record<AppointmentStatus, string> = {
  planned: 'Planned',
  done: 'Done',
  cancelled: 'Cancelled',
  cancelled_charged: 'Cancelled late (charged)',
  no_show: 'No-show (charged)',
};

/** Statuses the client pays for */
/** "Felix" / "Felix & Anna" / "Felix, Anna & Max" */
export function joinNames(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
}

export const isCharged = (s: AppointmentStatus) => s === 'done' || s === 'cancelled_charged' || s === 'no_show';

export const DEFAULT_APPOINTMENT_MINUTES = 60;

/** Cancelled less than this before the start: the full price is charged */
export const CANCEL_NOTICE_HOURS = 24;

/** Whether cancelling now is late (within the notice period, or after the start) */
export function isLateCancellation(a: Pick<Appointment, 'date' | 'startTime'>, now = new Date()): boolean {
  const start = new Date(`${a.date}T${a.startTime ?? '00:00'}:00`);
  return start.getTime() - now.getTime() < CANCEL_NOTICE_HOURS * 3600_000;
}

/** "14:00–15:00" / "14:00" / "" */
export function timeRange(a: Pick<Appointment, 'startTime' | 'durationMin'>): string {
  if (!a.startTime) return '';
  if (!a.durationMin) return a.startTime;
  const [h, m] = a.startTime.split(':').map(Number);
  const end = h * 60 + m + a.durationMin;
  const hh = String(Math.floor(end / 60) % 24).padStart(2, '0');
  const mm = String(end % 60).padStart(2, '0');
  return `${a.startTime}–${hh}:${mm}`;
}

/** The price list items that are appointments */
export const appointmentServices = (prices: PriceItem[]) => prices.filter(p => p.appointment && !p.archived);

/**
 * Whether a package line is this appointment's service: the same price list item, or the same name
 * (free lines, and lines whose price list item was replaced — e.g. re-added after the price list
 * was lost)
 */
export function itemMatches(item: PackageItem, a: Pick<Appointment, 'serviceId' | 'serviceName'>): boolean {
  if (item.priceItemId && a.serviceId && item.priceItemId === a.serviceId) return true;
  return item.name.trim().toLowerCase() === a.serviceName.trim().toLowerCase();
}

export interface LineUsage {
  /** Charged (done, cancelled late, no-show) */
  used: number;
  planned: number;
  quantity: number;
}

export interface Coverage {
  /** Per package line (key `${packageId}/${itemId}`) */
  usage: Map<string, LineUsage>;
  /** Charged, not covered by a package, not invoiced yet */
  uncovered: Appointment[];
  /** Planned beyond what the packages cover */
  plannedUncovered: Appointment[];
  /** Appointment id → the package covering it */
  coveredBy: Map<string, string>;
  /** Appointment id → the package line covering it (its price is what the client pays for it) */
  lineOf: Map<string, PackageItem>;
}

export const lineKey = (packageId: string, itemId: string) => `${packageId}/${itemId}`;

/**
 * Which appointments the packages cover (in date order, up to each line's quantity). An appointment
 * added to a line from the calendar (appointmentIds) counts there. Others: a package running that
 * day; on a day none runs (e.g. the anamnesis before the package starts) the next package; then a
 * package without app access (it counts its services whenever they happen, oldest first).
 */
export function coverage(packages: BillingPackage[], appointments: Appointment[]): Coverage {
  const all = packages.filter(p => !p.deletedAt);
  const live = all.filter(hasAccessPeriod).sort((a, b) => a.accessFrom.localeCompare(b.accessFrom));
  const undated = all.filter(p => !hasAccessPeriod(p)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const usage = new Map<string, LineUsage>();
  all.forEach(p => p.items.forEach(i => usage.set(lineKey(p.id, i.id), { used: 0, planned: 0, quantity: i.quantity })));
  const uncovered: Appointment[] = [];
  const plannedUncovered: Appointment[] = [];
  const coveredBy = new Map<string, string>();
  const lineOf = new Map<string, PackageItem>();

  const counted = appointments
    .filter(a => a.status !== 'cancelled' && !a.invoiceNumber)
    .sort((a, b) => (a.date + (a.startTime ?? '')).localeCompare(b.date + (b.startTime ?? '')));
  const place = (a: Appointment, p: BillingPackage, only?: PackageItem): boolean => {
    const item = (only ? [only] : p.items).find(i => itemMatches(i, a) && (() => {
      const u = usage.get(lineKey(p.id, i.id))!;
      return u.used + u.planned < u.quantity;
    })());
    if (!item) return false;
    const u = usage.get(lineKey(p.id, item.id))!;
    if (isCharged(a.status)) u.used++; else u.planned++;
    coveredBy.set(a.id, p.id);
    lineOf.set(a.id, item);
    return true;
  };
  // Added to a line from the calendar: counts there first
  const placedIds = new Set<string>();
  for (const a of counted) {
    for (const p of all) {
      const line = p.items.find(i => i.appointmentIds?.includes(a.id));
      if (line && place(a, p, line)) { placedIds.add(a.id); break; }
    }
  }
  for (const a of counted) {
    if (placedIds.has(a.id)) continue;
    const running = live.filter(p => p.accessFrom <= a.date && a.date <= p.accessUntil);
    let placed = running.some(p => place(a, p));
    // Before a package starts (e.g. the anamnesis ahead of it) on a day no package runs: the next package
    if (!placed && running.length === 0) {
      const next = live.find(p => p.accessFrom > a.date);
      placed = !!next && place(a, next);
    }
    // A package without app access counts its services on any day
    if (!placed) placed = undated.some(p => place(a, p));
    if (!placed) (isCharged(a.status) ? uncovered : plannedUncovered).push(a);
  }
  return { usage, uncovered, plannedUncovered, coveredBy, lineOf };
}

/** Left in the client's packages for a service on a date (null: no package line for it) */
export function leftOn(packages: BillingPackage[], c: Coverage, service: Pick<Appointment, 'serviceId' | 'serviceName'>, date: string): number | null {
  let left: number | null = null;
  const live = packages.filter(p => !p.deletedAt && hasAccessPeriod(p));
  const running = live.filter(p => p.accessFrom <= date && date <= p.accessUntil);
  // No package that day: the next one (as in coverage); packages without app access on any day
  const next = live.filter(p => p.accessFrom > date).sort((a, b) => a.accessFrom.localeCompare(b.accessFrom))[0];
  const undated = packages.filter(p => !p.deletedAt && !hasAccessPeriod(p));
  [...(running.length > 0 ? running : next ? [next] : []), ...undated].forEach(p =>
    p.items.filter(i => itemMatches(i, service)).forEach(i => {
      const u = c.usage.get(lineKey(p.id, i.id));
      if (u) left = (left ?? 0) + Math.max(0, u.quantity - u.used - u.planned);
    }));
  return left;
}

/** The price of an appointment's service from the price list (null: not in it any more) */
export function appointmentPrice(prices: PriceItem[], a: Pick<Appointment, 'serviceId' | 'serviceName'>): number | null {
  const p = prices.find(x => x.id === a.serviceId)
    ?? prices.find(x => x.name.trim().toLowerCase() === a.serviceName.trim().toLowerCase());
  return p ? p.price : null;
}

/** The appointment's discount in cents, from its full price (never more than the price) */
export function appointmentDiscountAmount(price: number, discount: PackageDiscount | undefined): number {
  if (!discount || !(discount.value > 0)) return 0;
  return Math.min(price, discount.type === 'percent'
    ? Math.round((price * Math.min(discount.value, 100)) / 100)
    : Math.round(discount.value));
}

/** What the client pays for an appointment no package covers: the price list price less its discount */
export function appointmentCharge(prices: PriceItem[], a: Pick<Appointment, 'serviceId' | 'serviceName' | 'discount'>): number | null {
  const price = appointmentPrice(prices, a);
  return price === null ? null : price - appointmentDiscountAmount(price, a.discount);
}

/**
 * The package appointments go into by themselves: the newest one not invoiced yet that still runs
 * (or has no app access period). Null: none — one is made when needed.
 */
export function openCalendarPackage(client: ClientBilling | undefined, today = todayStr()): BillingPackage | null {
  return livePackages(client)
    .filter(p => !isInvoicedPackage(p) && (!hasAccessPeriod(p) || p.accessUntil >= today))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}

const sameLines = (a: PackageItem[], b: PackageItem[]) =>
  a.length === b.length && a.every((x, n) => x.id === b[n].id && x.quantity === b[n].quantity && x.price === b[n].price
    && (x.appointmentIds ?? []).join(',') === (b[n].appointmentIds ?? []).join(','));

/**
 * Brings the open package up to date with the calendar: every appointment no package covers (held,
 * charged or booked — not cancelled in time, not invoiced on its own) gets a line there, per service
 * and price; appointments no longer needing it (cancelled, deleted, covered elsewhere) come out again.
 * Lines entered by hand are never changed. No open package: one without app access is made. Only
 * packages not invoiced yet change — a sent invoice stays as it was. Null: nothing to change.
 *
 * `appointments`: all of the client's appointments (only call it once they are loaded).
 */
export function syncCalendarPackage(
  client: ClientBilling | undefined, prices: PriceItem[], appointments: Appointment[],
  today = todayStr(), now = new Date().toISOString(),
): ClientBilling | null {
  const base: ClientBilling = client ?? { packages: [] };
  const open = openCalendarPackage(base, today);
  // What no package covers without the open package's calendar lines
  const others = livePackages(base).map(p => (open && p.id === open.id ? { ...p, items: p.items.filter(i => !i.appointmentIds) } : p));
  const cov = coverage(others, appointments);
  const pending = [...cov.uncovered, ...cov.plannedUncovered]
    .sort((a, b) => (a.date + (a.startTime ?? '')).localeCompare(b.date + (b.startTime ?? '')));

  const previous = open?.items.filter(i => i.appointmentIds) ?? [];
  const lines = new Map<string, PackageItem>();
  for (const a of pending) {
    const priceItem = prices.find(x => x.id === a.serviceId)
      ?? prices.find(x => x.name.trim().toLowerCase() === a.serviceName.trim().toLowerCase());
    const full = priceItem?.price ?? 0;
    const price = full - appointmentDiscountAmount(full, a.discount);
    const name = priceItem?.name ?? a.serviceName;
    const key = `${priceItem?.id ?? name.trim().toLowerCase()}|${price}`;
    let line = lines.get(key);
    if (!line) {
      const before = previous.find(i => `${i.priceItemId ?? i.name.trim().toLowerCase()}|${i.price}` === key);
      line = {
        id: before?.id ?? newId('item'),
        ...(priceItem ? { priceItemId: priceItem.id } : {}),
        name,
        quantity: 0,
        unit: priceItem?.unit ?? before?.unit ?? '',
        price,
        taxRate: priceItem?.taxRate ?? before?.taxRate ?? usualTaxRate(prices),
        appointmentIds: [],
      };
      lines.set(key, line);
    }
    line.quantity += 1;
    line.appointmentIds = [...(line.appointmentIds ?? []), a.id];
  }
  const next = [...lines.values()];
  if (sameLines(previous, next)) return null;

  if (!open) {
    if (next.length === 0) return null;
    const pkg: BillingPackage = {
      id: newId('pkg'), title: '', accessFrom: '', accessUntil: '', items: next, invoices: [],
      createdAt: now, fromCalendar: true,
    };
    pkg.invoices = buildInvoices(packageTotal(pkg), 'single', '', '', '');
    return { ...base, packages: [...base.packages, pkg] };
  }

  const items = [...open.items.filter(i => !i.appointmentIds), ...next];
  const mode = open.invoices.length > 1 && hasAccessPeriod(open) ? 'monthly' : 'single';
  let updated: BillingPackage = { ...open, items };
  // Invoices still calculated from the services: they follow the new total
  if (invoicesFollowTotal(open, mode)) {
    const built = buildInvoices(packageTotal(updated), mode, open.accessFrom, open.accessUntil, open.title);
    updated = {
      ...updated,
      invoices: built.length === open.invoices.length
        ? open.invoices.map((inv, n) => ({ ...inv, amount: built[n].amount }))
        : built,
    };
  }
  // Made by the app and nothing left in it: removed again
  if (items.length === 0 && open.fromCalendar) updated = { ...updated, deletedAt: now };
  return { ...base, packages: base.packages.map(p => (p.id === open.id ? updated : p)) };
}

function parseDiscount(v: unknown): PackageDiscount | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const d = v as { type?: unknown; value?: unknown };
  if ((d.type !== 'percent' && d.type !== 'amount') || typeof d.value !== 'number' || !(d.value > 0)) return undefined;
  return { type: d.type, value: d.value };
}

// ── Stored format ────────────────────────────────────────────────────────────

const STATUSES: AppointmentStatus[] = ['planned', 'done', 'cancelled', 'cancelled_charged', 'no_show'];
const opt = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

/** delivered_by_team (SQL 20261204_appointment_team) — before it: the one delivered_by */
function teamOf(r: Record<string, unknown>): TeamMember[] {
  const team = normalizeTeam(r.delivered_by_team);
  if (team.length > 0) return team;
  const id = opt(r.delivered_by);
  return id ? [{ id, ...(opt(r.delivered_by_name) ? { name: r.delivered_by_name as string } : {}) }] : [];
}

export function rowToAppointment(r: Record<string, unknown>): Appointment {
  const status = STATUSES.includes(r.status as AppointmentStatus) ? r.status as AppointmentStatus : 'planned';
  return {
    id: r.id as string,
    athleteId: r.athlete_id as string,
    serviceId: opt(r.service_id),
    serviceName: (r.service_name as string) ?? '',
    date: r.date as string,
    startTime: opt(r.start_time)?.slice(0, 5),
    durationMin: typeof r.duration_min === 'number' ? r.duration_min : undefined,
    place: opt(r.place),
    team: teamOf(r),
    deliveredByName: opt(r.delivered_by_name),
    sessionName: opt(r.session_name),
    status,
    note: opt(r.note),
    invoiceNumber: opt(r.invoice_number),
    invoicedAt: opt(r.invoiced_at),
    ...(parseDiscount(r.discount) ? { discount: parseDiscount(r.discount) } : {}),
    bookedBy: r.booked_by === 'athlete' ? 'athlete' : 'coach',
  };
}

export function appointmentToRow(a: Appointment) {
  return {
    id: a.id,
    athlete_id: a.athleteId,
    service_id: a.serviceId ?? null,
    service_name: a.serviceName,
    date: a.date,
    start_time: a.startTime ?? null,
    duration_min: a.durationMin ?? null,
    place: a.place ?? null,
    delivered_by: a.team[0]?.id ?? null,
    delivered_by_name: a.deliveredByName ?? null,
    delivered_by_team: a.team,
    session_name: a.sessionName ?? null,
    status: a.status,
    note: a.note ?? null,
    invoice_number: a.invoiceNumber ?? null,
    invoiced_at: a.invoicedAt ?? null,
    discount: a.discount ?? null,
    booked_by: a.bookedBy,
  };
}
