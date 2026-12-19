/**
 * Billing (2026-12-03): what a client gets and pays — the organization's price list, packages per
 * client (line items, the period the app access covers, the invoices to send) and the app access
 * that follows from them.
 *
 * Invoices are written by the app (utils/invoiceDocument, SQL 20261219_invoices.sql: running numbers,
 * issued invoices can't change) — or in another tool, then only their number is entered here.
 * Amounts are gross (incl. VAT), in cents.
 *
 * Access rule (the same in the database function app_access, supabase/migrations/20261203_billing.sql):
 * - no package with a period, or before the first one starts → open (as before)
 * - the coach's choice "Always on" / "Paused" wins
 * - otherwise paused GRACE_DAYS after the last started period ended, or GRACE_DAYS after an issued
 *   invoice's due date when it is still unpaid
 */
import { addDays, addMonths, differenceInCalendarMonths, format, parseISO } from 'date-fns';

export const GRACE_DAYS = 14;
/** Payment term suggested when an invoice is marked as sent */
export const PAYMENT_TERM_DAYS = 14;
/** An invoice shows under "To invoice" this many days before its date */
export const INVOICE_LEAD_DAYS = 7;
export const DEFAULT_TAX_RATE = 19;

export interface PriceItem {
  id: string;
  name: string;
  /** e.g. "session", "month", "plan" */
  unit: string;
  /** Gross per unit, cents */
  price: number;
  taxRate: number;
  archived?: boolean;
  /** Booked as an appointment in the athlete's calendar (personal training, physiotherapy, …) */
  appointment?: boolean;
  /** Default length of the appointment, minutes */
  durationMin?: number;
}

/** A coach delivering a service or an appointment (the name as it was then — never an e-mail address) */
export interface TeamMember { id: string; name?: string }

/** The ids as stored team members, with the coach's name (or the one stored before) — never an e-mail */
export function teamFromIds(ids: string[], coaches: { userId: string; label: string }[], before: TeamMember[] = []): TeamMember[] {
  return ids.map(id => {
    const label = coaches.find(c => c.userId === id)?.label;
    const name = (label && !label.includes('@') ? label : undefined) ?? before.find(m => m.id === id)?.name;
    return name ? { id, name } : { id };
  });
}

export interface PackageItem {
  id: string;
  priceItemId?: string;
  name: string;
  quantity: number;
  unit: string;
  /** Gross per unit, cents */
  price: number;
  taxRate: number;
  /** Who delivers it (services that aren't appointments — e.g. who writes the training plan) */
  team?: TeamMember[];
  /**
   * Added from the calendar: the appointments this line is for (its quantity is their number). Kept
   * up to date while the package isn't invoiced (utils/appointments syncCalendarPackage); a line
   * changed by hand loses it and stays as it is.
   */
  appointmentIds?: string[];
}

export interface PackageInvoice {
  id: string;
  label: string;
  /** Gross, cents */
  amount: number;
  /** When it should be sent (yyyy-MM-dd) */
  issueOn: string;
  /** Number from the invoicing tool — set when sent */
  number?: string;
  issuedAt?: string;
  dueDate?: string;
  paidAt?: string;
  /** Written by the app: the issued invoice (issued_invoices.id) — its number and date can't change */
  documentId?: string;
  /** Issued before and cancelled by a cancellation invoice (newest last) */
  cancelled?: CancelledInvoice[];
}

export interface CancelledInvoice {
  number: string;
  documentId: string;
  cancelNumber: string;
  cancelDocumentId: string;
}

/** Who the invoices go to when it isn't the athlete at their billing address (e.g. a parent) */
export interface InvoiceRecipient {
  name: string;
  street: string;
  postalCode: string;
  city: string;
  country: string;
}

/** Off the package's services: a percentage, or an amount (cents) */
export interface PackageDiscount { type: 'percent' | 'amount'; value: number }

export interface BillingPackage {
  id: string;
  title: string;
  /**
   * The period the app access covers (yyyy-MM-dd). Both empty: no app access — the package only
   * counts its services (e.g. a prescription's sessions, booked over time)
   */
  accessFrom: string;
  accessUntil: string;
  /** Created by the app for appointments no package covered (removed again while still empty and untouched) */
  fromCalendar?: true;
  items: PackageItem[];
  discount?: PackageDiscount;
  invoices: PackageInvoice[];
  note?: string;
  createdAt: string;
  deletedAt?: string;
}

export type AccessMode = 'auto' | 'on' | 'paused';

export interface ClientBilling {
  packages: BillingPackage[];
  accessMode?: AccessMode;
  /** Set when the invoice recipient was changed while writing an invoice */
  recipient?: InvoiceRecipient;
  /** Language of this client's invoices when it isn't the usual one */
  invoiceLang?: 'de' | 'en';
}

export interface BillingData {
  prices: PriceItem[];
  clients: Record<string, ClientBilling>;
}

export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export const todayStr = () => format(new Date(), 'yyyy-MM-dd');
const d = (s: string) => parseISO(`${s}T12:00:00`);
export const plusDays = (s: string, n: number) => format(addDays(d(s), n), 'yyyy-MM-dd');
export const formatDate = (s: string | undefined) => (s ? format(d(s), 'd MMM yyyy') : '');

const euro = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
export const formatMoney = (cents: number) => euro.format(cents / 100);

/** "12,50" / "12.5" → 1250 (null when not a number) */
export function parseMoney(text: string): number | null {
  const clean = text.trim().replace(/\s|€/g, '');
  if (!clean) return null;
  // "1.234,56" → "1234.56"; "1234,5" → "1234.5"
  const normalized = clean.includes(',') ? clean.replace(/\./g, '').replace(',', '.') : clean;
  const value = Number(normalized);
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : null;
}

export const moneyInput = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');

type Priced = Pick<BillingPackage, 'items'> & { discount?: PackageDiscount };

export const itemTotal = (item: PackageItem) => Math.round(item.quantity * item.price);
/** The services before the discount */
export const packageSubtotal = (pkg: Priced) => pkg.items.reduce((sum, i) => sum + itemTotal(i), 0);

/** The discount in cents (never more than the services) */
export function discountAmount(pkg: Priced): number {
  const sub = packageSubtotal(pkg);
  const d = pkg.discount;
  if (!d || !(d.value > 0)) return 0;
  return Math.min(sub, d.type === 'percent' ? Math.round((sub * Math.min(d.value, 100)) / 100) : Math.round(d.value));
}

/** What the client pays */
export const packageTotal = (pkg: Priced) => packageSubtotal(pkg) - discountAmount(pkg);

/** The share of the services' prices the client pays (1 without a discount) */
export function packageFactor(pkg: Priced): number {
  const sub = packageSubtotal(pkg);
  return sub > 0 ? packageTotal(pkg) / sub : 1;
}

/** The VAT contained in the package's gross total (after the discount) */
export function packageVat(pkg: Priced): number {
  const factor = packageFactor(pkg);
  return Math.round(pkg.items.reduce((sum, i) => {
    const gross = itemTotal(i) * factor;
    return sum + (gross - gross / (1 + i.taxRate / 100));
  }, 0));
}

/**
 * The lines with the VAT rate their service has in the price list now (same item, else same name) —
 * the agreed gross price stays, only its VAT share follows (e.g. switching to small business, 0 %).
 * Lines not in the price list keep their own rate.
 */
export function withCurrentTax(items: PackageItem[], prices: PriceItem[]): PackageItem[] {
  return items.map(i => {
    const p = prices.find(x => x.id === i.priceItemId)
      ?? prices.find(x => x.name.trim().toLowerCase() === i.name.trim().toLowerCase());
    return p && p.taxRate !== i.taxRate ? { ...i, taxRate: p.taxRate } : i;
  });
}

/** "10 %" / "50,00 €" */
export const discountLabel = (d: PackageDiscount) => (d.type === 'percent' ? `${String(d.value).replace('.', ',')} %` : formatMoney(d.value));

/** The VAT rate most of the price list uses (0 for a small business), else the standard rate */
export function usualTaxRate(prices: Pick<PriceItem, 'taxRate' | 'archived'>[]): number {
  const counts = new Map<number, number>();
  prices.filter(p => !p.archived).forEach(p => counts.set(p.taxRate, (counts.get(p.taxRate) ?? 0) + 1));
  let best = DEFAULT_TAX_RATE, most = 0;
  counts.forEach((n, rate) => { if (n > most) { best = rate; most = n; } });
  return best;
}

/** Months of a period, e.g. 1 Jan – 31 Mar → 3 (at least 1) */
export function monthsOf(from: string, until: string): number {
  if (!from || !until || until < from) return 1;
  const a = d(from), b = d(until);
  const full = differenceInCalendarMonths(b, a);
  return Math.max(1, full + (b.getDate() >= a.getDate() ? 1 : 0));
}

/** The invoices for a total: one, or one per month of the period (the cents left over on the first) */
/** An invoice's name from the package's invoice number: "RE-001" / "RE-001 Instalment 2" */
export function invoiceLabel(name: string, index: number, count: number): string {
  const base = name.trim();
  if (count <= 1) return base || 'Invoice';
  return `${base ? `${base} ` : ''}Instalment ${index + 1}`;
}

/** A name the app gave (from the invoice number, or the older "Invoice" / "Instalment 1 of 3") — not typed by hand */
export function isAutoInvoiceLabel(label: string, name: string): boolean {
  const l = label.trim(), base = name.trim();
  if (!l || l === 'Invoice' || (base && l === base)) return true;
  const rest = base && l.startsWith(`${base} `) ? l.slice(base.length + 1) : l;
  return /^Instalment \d+( of \d+)?$/.test(rest);
}

/** The invoices' names follow the invoice number (renamed by hand, sent: left as they are) */
export function relabelInvoices(invoices: PackageInvoice[], oldName: string, newName: string): PackageInvoice[] {
  return invoices.map((inv, i) => {
    if (inv.number || inv.issuedAt || inv.paidAt || !isAutoInvoiceLabel(inv.label, oldName)) return inv;
    const label = invoiceLabel(newName, i, invoices.length);
    return label === inv.label ? inv : { ...inv, label };
  });
}

export function buildInvoices(total: number, mode: 'single' | 'monthly', from: string, until: string, name = ''): PackageInvoice[] {
  const start = from || todayStr();
  if (mode === 'single') {
    return [{ id: newId('inv'), label: invoiceLabel(name, 0, 1), amount: total, issueOn: start }];
  }
  const n = monthsOf(start, until);
  const base = Math.floor(total / n);
  return Array.from({ length: n }, (_, i) => ({
    id: newId('inv'),
    label: invoiceLabel(name, i, n),
    amount: base + (i === 0 ? total - base * n : 0),
    issueOn: format(addMonths(d(start), i), 'yyyy-MM-dd'),
  }));
}

export type InvoiceStatus = 'planned' | 'to-invoice' | 'open' | 'overdue' | 'paid';

export function invoiceStatus(inv: PackageInvoice, today = todayStr()): InvoiceStatus {
  if (inv.paidAt) return 'paid';
  if (inv.number || inv.issuedAt) return inv.dueDate && inv.dueDate < today ? 'overdue' : 'open';
  return inv.issueOn <= plusDays(today, INVOICE_LEAD_DAYS) ? 'to-invoice' : 'planned';
}

export const INVOICE_STATUS_LABEL: Record<InvoiceStatus, string> = {
  planned: 'Planned',
  'to-invoice': 'To invoice',
  open: 'Sent',
  overdue: 'Overdue',
  paid: 'Paid',
};

export const livePackages = (client: ClientBilling | undefined) =>
  (client?.packages ?? []).filter(p => !p.deletedAt);

/** With app access for a period (else it only counts its services) */
export const hasAccessPeriod = (p: Pick<BillingPackage, 'accessFrom' | 'accessUntil'>) => !!p.accessFrom && !!p.accessUntil;

export const isSentInvoice = (i: PackageInvoice) => !!(i.number || i.issuedAt || i.paidAt);

/** An invoice of it has been sent (or paid): its services are fixed */
export const isInvoicedPackage = (p: BillingPackage) => p.invoices.some(isSentInvoice);

/** The day a package counts from: the start of its app access, else the day it was made */
export const packageDate = (p: BillingPackage) => p.accessFrom || p.createdAt.slice(0, 10);

/** The package's invoices are still the calculated ones (or empty amounts) — they keep following the services */
export function invoicesFollowTotal(pkg: BillingPackage, mode: 'single' | 'monthly'): boolean {
  if (pkg.invoices.some(isSentInvoice)) return false;
  if (pkg.invoices.every(i => i.amount === 0)) return true;
  const built = buildInvoices(packageTotal(pkg), mode, pkg.accessFrom, pkg.accessUntil);
  return built.length === pkg.invoices.length && built.every((b, n) =>
    b.amount === pkg.invoices[n].amount && b.issueOn === pkg.invoices[n].issueOn);
}

/** The package covering today, else the next one starting, else the last one */
export function currentPackage(client: ClientBilling | undefined, today = todayStr()): BillingPackage | null {
  const pkgs = livePackages(client).filter(hasAccessPeriod).sort((a, b) => a.accessFrom.localeCompare(b.accessFrom));
  return pkgs.find(p => p.accessFrom <= today && today <= p.accessUntil)
    ?? pkgs.find(p => p.accessFrom > today)
    ?? pkgs[pkgs.length - 1]
    // Only packages without app access: the newest
    ?? livePackages(client).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
    ?? null;
}

export type AccessState =
  /** Not tied to a package (none yet, or before the first one starts) */
  | { state: 'open' }
  | { state: 'on' }
  | { state: 'active'; until: string }
  /** Period ended or an invoice is overdue — paused on `pausesOn` */
  | { state: 'grace'; reason: 'ended' | 'unpaid'; until: string; pausesOn: string }
  | { state: 'paused'; reason: 'ended' | 'unpaid' | 'coach'; since?: string };

/** The client's app access today (mirrors the database function app_access) */
/** "No following package": active access ends within these days and no package starts later */
export const ENDING_SOON_DAYS = 30;

export function endsWithoutFollowing(client: ClientBilling | undefined, today = todayStr()): { until: string } | null {
  const access = accessState(client, today);
  if (access.state !== 'active') return null;
  if (livePackages(client).some(p => p.accessFrom > today)) return null;
  return access.until <= plusDays(today, ENDING_SOON_DAYS) ? { until: access.until } : null;
}

export function accessState(client: ClientBilling | undefined, today = todayStr()): AccessState {
  const mode = client?.accessMode ?? 'auto';
  if (mode === 'on') return { state: 'on' };
  if (mode === 'paused') return { state: 'paused', reason: 'coach' };
  const pkgs = livePackages(client).filter(p => p.accessFrom && p.accessUntil);
  if (pkgs.length === 0) return { state: 'open' };
  const firstFrom = pkgs.reduce((m, p) => (p.accessFrom < m ? p.accessFrom : m), pkgs[0].accessFrom);
  if (today < firstFrom) return { state: 'open' };
  const coverUntil = pkgs.filter(p => p.accessFrom <= today)
    .reduce((m, p) => (p.accessUntil > m ? p.accessUntil : m), '');

  // Unpaid: the earliest due date of an issued, unpaid invoice that has passed
  const dues = pkgs.flatMap(p => p.invoices)
    .filter(i => (i.number || i.issuedAt) && !i.paidAt && i.dueDate && i.dueDate < today)
    .map(i => i.dueDate as string)
    .sort();
  const endedPause = plusDays(coverUntil, GRACE_DAYS);
  const unpaidPause = dues.length ? plusDays(dues[0], GRACE_DAYS) : null;

  if (today > endedPause) return { state: 'paused', reason: 'ended', since: plusDays(endedPause, 1) };
  if (unpaidPause && today > unpaidPause) return { state: 'paused', reason: 'unpaid', since: plusDays(unpaidPause, 1) };
  if (unpaidPause) return { state: 'grace', reason: 'unpaid', until: coverUntil, pausesOn: plusDays(unpaidPause, 1) };
  if (today > coverUntil) return { state: 'grace', reason: 'ended', until: coverUntil, pausesOn: plusDays(endedPause, 1) };
  return { state: 'active', until: coverUntil };
}

/** Short text for the coach, e.g. "Active until 31 Mar 2027" */
export function accessLabel(a: AccessState): string {
  switch (a.state) {
    case 'open': return 'Not tied to a package';
    case 'on': return 'Always on';
    case 'active': return `Active until ${formatDate(a.until)}`;
    case 'grace': return a.reason === 'unpaid'
      ? `Invoice overdue · pauses on ${formatDate(a.pausesOn)}`
      : `Period ended · pauses on ${formatDate(a.pausesOn)}`;
    case 'paused': return a.reason === 'coach' ? 'Paused by you'
      : a.reason === 'unpaid' ? 'Paused · invoice overdue' : 'Paused · period ended';
  }
}

/** Badge colours for an access state */
export function accessBadgeClass(a: AccessState): string {
  switch (a.state) {
    case 'active': case 'on': return 'bg-emerald-100 text-emerald-800 border-transparent';
    case 'grace': return 'bg-amber-100 text-amber-800 border-transparent';
    case 'paused': return 'bg-red-100 text-red-800 border-transparent';
    default: return 'bg-muted text-muted-foreground border-transparent';
  }
}

/** "RE-001 · sent 3 Jan · due 17 Jan" / "planned for 1 Feb" */
export function invoiceDetail(inv: PackageInvoice): string {
  if (inv.paidAt) return [inv.number, `paid ${formatDate(inv.paidAt)}`].filter(Boolean).join(' · ');
  if (inv.number || inv.issuedAt) {
    return [inv.number, inv.issuedAt && `sent ${formatDate(inv.issuedAt)}`, inv.dueDate && `due ${formatDate(inv.dueDate)}`]
      .filter(Boolean).join(' · ');
  }
  return `to send on ${formatDate(inv.issueOn)}`;
}

/** The line items as text, for typing an invoice into the invoicing tool */
export function packageAsText(pkg: BillingPackage, athleteName: string): string {
  const lines = pkg.items.map(i =>
    `${i.quantity} × ${i.name}${i.unit ? ` (${i.unit})` : ''} à ${formatMoney(i.price)} = ${formatMoney(itemTotal(i))}`);
  return [
    `${athleteName} · ${pkg.title}`,
    ...(hasAccessPeriod(pkg) ? [`Period: ${formatDate(pkg.accessFrom)} – ${formatDate(pkg.accessUntil)}`] : []),
    ...lines,
    ...(pkg.discount && discountAmount(pkg) > 0
      ? [`Discount${pkg.discount.type === 'percent' ? ` ${discountLabel(pkg.discount)}` : ''} = −${formatMoney(discountAmount(pkg))}`]
      : []),
    `Total ${formatMoney(packageTotal(pkg))} (incl. ${formatMoney(packageVat(pkg))} VAT)`,
  ].join('\n');
}

// ── Stored format ────────────────────────────────────────────────────────────

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const optStr = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

export function normalizePrices(raw: unknown): PriceItem[] {
  return arr(raw).map(obj).filter(p => typeof p.id === 'string').map(p => ({
    id: p.id as string,
    name: str(p.name),
    unit: str(p.unit),
    price: num(p.price),
    taxRate: num(p.taxRate, DEFAULT_TAX_RATE),
    ...(p.archived === true ? { archived: true } : {}),
    ...(p.appointment === true ? { appointment: true } : {}),
    ...(typeof p.durationMin === 'number' && p.durationMin > 0 ? { durationMin: p.durationMin } : {}),
  }));
}

export function normalizeTeam(raw: unknown): TeamMember[] {
  return arr(raw).map(obj).flatMap(m => (optStr(m.id)
    ? [{ id: m.id as string, ...(optStr(m.name) ? { name: m.name as string } : {}) }]
    : []));
}

function normalizeDiscount(raw: unknown): PackageDiscount | undefined {
  const d = obj(raw);
  const value = num(d.value);
  if (!(value > 0)) return undefined;
  return d.type === 'amount' ? { type: 'amount', value: Math.round(value) } : { type: 'percent', value: Math.min(value, 100) };
}

/**
 * Invoices saved as 0,00 € although the package has a total (saved before its services had prices),
 * none sent yet: they get the amounts calculated from the total — kept per invoice id
 */
function fillEmptyInvoices(pkg: BillingPackage): BillingPackage {
  const total = packageTotal(pkg);
  const inv = pkg.invoices;
  if (total <= 0 || inv.length === 0 || inv.some(i => i.amount !== 0 || i.number || i.issuedAt || i.paidAt)) return pkg;
  const built = buildInvoices(total, inv.length > 1 && hasAccessPeriod(pkg) ? 'monthly' : 'single', pkg.accessFrom, pkg.accessUntil, pkg.title);
  if (built.length !== inv.length) return { ...pkg, invoices: built };
  return { ...pkg, invoices: inv.map((i, n) => ({ ...i, amount: built[n].amount })) };
}

export function normalizeClient(raw: unknown): ClientBilling {
  const c = obj(raw);
  const mode = c.accessMode === 'on' || c.accessMode === 'paused' ? c.accessMode : undefined;
  return {
    packages: arr(c.packages).map(obj).filter(p => typeof p.id === 'string').map((p): BillingPackage => ({
      id: p.id as string,
      title: str(p.title),
      accessFrom: str(p.accessFrom),
      accessUntil: str(p.accessUntil),
      items: arr(p.items).map(obj).map(i => ({
        id: str(i.id) || newId('item'),
        ...(optStr(i.priceItemId) ? { priceItemId: i.priceItemId as string } : {}),
        name: str(i.name),
        quantity: num(i.quantity, 1),
        unit: str(i.unit),
        price: num(i.price),
        taxRate: num(i.taxRate, DEFAULT_TAX_RATE),
        ...(normalizeTeam(i.team).length > 0 ? { team: normalizeTeam(i.team) } : {}),
        ...(Array.isArray(i.appointmentIds) ? { appointmentIds: arr(i.appointmentIds).filter((x): x is string => typeof x === 'string') } : {}),
      })),
      invoices: arr(p.invoices).map(obj).map(i => ({
        id: str(i.id) || newId('inv'),
        label: str(i.label, 'Invoice'),
        amount: num(i.amount),
        issueOn: str(i.issueOn),
        ...(optStr(i.number) ? { number: i.number as string } : {}),
        ...(optStr(i.issuedAt) ? { issuedAt: i.issuedAt as string } : {}),
        ...(optStr(i.dueDate) ? { dueDate: i.dueDate as string } : {}),
        ...(optStr(i.paidAt) ? { paidAt: i.paidAt as string } : {}),
        ...(optStr(i.documentId) ? { documentId: i.documentId as string } : {}),
        ...(normalizeCancelled(i.cancelled).length > 0 ? { cancelled: normalizeCancelled(i.cancelled) } : {}),
      })),
      ...(normalizeDiscount(p.discount) ? { discount: normalizeDiscount(p.discount) } : {}),
      ...(optStr(p.note) ? { note: p.note as string } : {}),
      createdAt: str(p.createdAt),
      ...(p.fromCalendar === true ? { fromCalendar: true as const } : {}),
      ...(optStr(p.deletedAt) ? { deletedAt: p.deletedAt as string } : {}),
    })).map(fillEmptyInvoices),
    ...(mode ? { accessMode: mode } : {}),
    ...(normalizeRecipient(c.recipient) ? { recipient: normalizeRecipient(c.recipient) } : {}),
    ...(c.invoiceLang === 'de' || c.invoiceLang === 'en' ? { invoiceLang: c.invoiceLang } : {}),
  };
}

function normalizeCancelled(raw: unknown): CancelledInvoice[] {
  return arr(raw).map(obj).flatMap(c => (optStr(c.documentId) && optStr(c.cancelDocumentId)
    ? [{ number: str(c.number), documentId: c.documentId as string, cancelNumber: str(c.cancelNumber), cancelDocumentId: c.cancelDocumentId as string }]
    : []));
}

function normalizeRecipient(raw: unknown): InvoiceRecipient | undefined {
  const r = obj(raw);
  if (!optStr(r.name)) return undefined;
  return { name: str(r.name), street: str(r.street), postalCode: str(r.postalCode), city: str(r.city), country: str(r.country) };
}
