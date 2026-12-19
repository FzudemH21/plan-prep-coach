/**
 * Invoices written by the app (2026-12-19): the organization's invoice details, and the content of an
 * invoice as it is issued — everything § 14 (4) UStG asks for:
 * - full name and address of the business and of the recipient
 * - tax number or VAT ID
 * - invoice date and a running number (given by the database: SQL 20261219_invoices.sql)
 * - quantity and kind of each service, and when it was delivered (date or period)
 * - net amount, VAT rate and VAT per rate — or the note that no VAT is charged (small business,
 *   § 19 UStG) / the reason a service is VAT-free (e.g. § 4 Nr. 14 a UStG)
 * - any discount
 *
 * An issued invoice is stored with this content (issued_invoices.document) and never changes; its PDF
 * is always printed from that copy (components/pdf/InvoicePDF). Prices are gross, in cents.
 */
import { addDays, differenceInCalendarDays, format, parseISO } from 'date-fns';
import {
  discountAmount, hasAccessPeriod, itemTotal, packageSubtotal, packageTotal,
  type BillingPackage, type InvoiceRecipient, type PackageDiscount, type PackageInvoice,
} from '@/utils/billing';
import { getAthleteDisplayName, type Athlete } from '@/types/athlete';

/** The athlete at their billing address, as an invoice recipient */
export const athleteRecipient = (athlete: Athlete): InvoiceRecipient => ({
  name: getAthleteDisplayName(athlete),
  street: athlete.billingAddress?.street ?? '',
  postalCode: athlete.billingAddress?.postalCode ?? '',
  city: athlete.billingAddress?.city ?? '',
  country: athlete.billingAddress?.country ?? '',
});

export type InvoiceLang = 'de' | 'en';

export interface InvoiceSettings {
  /** Business name (a sole trader: their full name, or the trade name with the name below) */
  name: string;
  /** The owner's full name when it isn't part of the business name */
  ownerName: string;
  street: string;
  postalCode: string;
  city: string;
  country: string;
  taxNumber: string;
  vatId: string;
  /** Small business (§ 19 UStG): no VAT on any invoice */
  smallBusiness: boolean;
  /** Printed when a service is VAT-free (0 %) and the business isn't a small business */
  exemptNote: string;
  email: string;
  phone: string;
  website: string;
  bankHolder: string;
  iban: string;
  bic: string;
  bankName: string;
  /** Days until an invoice is due */
  termDays: number;
  /** e.g. "RE-" → RE-2027-0001 */
  numberPrefix: string;
  /** The year in the number (numbers start again each year) */
  yearInNumber: boolean;
  lang: InvoiceLang;
  /** Trying it out: invoices get TEST numbers, say they aren't valid and can be deleted (SQL 20261219_invoice_test_mode.sql) */
  testMode: boolean;
}

export const DEFAULT_EXEMPT_NOTE = 'Steuerfrei nach § 4 Nr. 14 a UStG (Heilbehandlung)';

export const DEFAULT_INVOICE_SETTINGS: InvoiceSettings = {
  name: '', ownerName: '', street: '', postalCode: '', city: '', country: 'Deutschland',
  taxNumber: '', vatId: '', smallBusiness: false, exemptNote: DEFAULT_EXEMPT_NOTE,
  email: '', phone: '', website: '', bankHolder: '', iban: '', bic: '', bankName: '',
  termDays: 14, numberPrefix: 'RE-', yearInNumber: true, lang: 'de', testMode: false,
};

export function normalizeInvoiceSettings(raw: unknown): InvoiceSettings {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const s = (k: keyof InvoiceSettings) => (typeof r[k] === 'string' ? r[k] as string : DEFAULT_INVOICE_SETTINGS[k] as string);
  const term = typeof r.termDays === 'number' && Number.isFinite(r.termDays) ? Math.min(365, Math.max(0, Math.round(r.termDays))) : 14;
  return {
    name: s('name'), ownerName: s('ownerName'), street: s('street'), postalCode: s('postalCode'), city: s('city'),
    country: s('country'), taxNumber: s('taxNumber'), vatId: s('vatId'),
    smallBusiness: r.smallBusiness === true,
    exemptNote: s('exemptNote'),
    email: s('email'), phone: s('phone'), website: s('website'),
    bankHolder: s('bankHolder'), iban: s('iban'), bic: s('bic'), bankName: s('bankName'),
    termDays: term,
    numberPrefix: s('numberPrefix'),
    yearInNumber: r.yearInNumber !== false,
    lang: r.lang === 'en' ? 'en' : 'de',
    testMode: r.testMode === true,
  };
}

/** The invoice number the settings give, e.g. RE-2027-0042 (the database makes the real one the same way) */
export function formatInvoiceNumber(settings: Pick<InvoiceSettings, 'numberPrefix' | 'yearInNumber'>, year: number, n: number): string {
  const digits = String(n).length >= 4 ? String(n) : String(n).padStart(4, '0');
  return `${settings.numberPrefix}${settings.yearInNumber ? `${year}-` : ''}${digits}`;
}

/** What is missing for an invoice to be valid (labels for the coach) */
export function missingIssuerFields(s: InvoiceSettings): string[] {
  const missing: string[] = [];
  if (!s.name.trim()) missing.push('business name');
  if (!s.street.trim() || !s.postalCode.trim() || !s.city.trim()) missing.push('address');
  if (!s.taxNumber.trim() && !s.vatId.trim()) missing.push('tax number or VAT ID');
  return missing;
}

export function missingRecipientFields(r: InvoiceRecipient): string[] {
  const missing: string[] = [];
  if (!r.name.trim()) missing.push('name');
  if (!r.street.trim() || !r.postalCode.trim() || !r.city.trim()) missing.push('address');
  return missing;
}

// ── The issued content ───────────────────────────────────────────────────────────────────────────

export interface InvoiceDocLine {
  description: string;
  /** e.g. the appointment dates, or what an instalment covers */
  detail?: string;
  quantity: number;
  unit: string;
  /** Gross per unit, cents */
  unitPrice: number;
  /** Gross, cents */
  total: number;
  taxRate: number;
}

export interface InvoiceDocTax { rate: number; net: number; tax: number; gross: number }

export interface InvoiceIssuer {
  name: string; ownerName: string; street: string; postalCode: string; city: string; country: string;
  taxNumber: string; vatId: string; email: string; phone: string; website: string;
  bankHolder: string; iban: string; bic: string; bankName: string;
}

export interface InvoiceDocument {
  version: 1;
  /** estimate: a cost estimate (Kostenvoranschlag) — never stored, no number */
  kind: 'invoice' | 'cancellation' | 'estimate';
  /** Issued in test mode: not a valid invoice */
  test?: boolean;
  /** An estimate: valid until (yyyy-MM-dd) */
  validUntil?: string;
  /** An estimate of a package paid in instalments: when what is due */
  schedule?: { date: string; amount: number }[];
  /** An estimate: a note for the client */
  note?: string;
  lang: InvoiceLang;
  /** Set by the database when issued */
  number?: string;
  issuedOn?: string;
  dueOn?: string;
  termDays: number;
  /** A cancellation: the invoice it cancels */
  cancelsNumber?: string;
  cancelsIssuedOn?: string;
  issuer: InvoiceIssuer;
  recipient: InvoiceRecipient;
  /** When the services were delivered (yyyy-MM-dd); none: on the invoice date */
  serviceFrom?: string;
  serviceUntil?: string;
  /** The package's name */
  title?: string;
  /** One of several instalments: which, and the package's whole price (cents) */
  instalment?: { index: number; count: number; packageTotal: number };
  lines: InvoiceDocLine[];
  /** Off the services (cents, positive; negative on a cancellation) */
  discount?: { label: string; amount: number };
  subtotal: number;
  total: number;
  smallBusiness: boolean;
  /** Printed when a line is VAT-free */
  exemptNote?: string;
  taxes: InvoiceDocTax[];
}

const d = (s: string) => parseISO(`${s}T12:00:00`);
const dayBefore = (s: string) => format(addDays(d(s), -1), 'yyyy-MM-dd');

/** "17.12., 22.12.2026" — the year once, at the end (several years: each date with its year) */
export function shortDates(dates: string[], lang: InvoiceLang): string {
  const sorted = [...new Set(dates)].sort();
  if (sorted.length === 0) return '';
  const oneYear = sorted.every(x => x.slice(0, 4) === sorted[0].slice(0, 4));
  if (lang === 'en') {
    return sorted.map((x, i) => format(d(x), oneYear && i < sorted.length - 1 ? 'd MMM' : 'd MMM yyyy')).join(', ');
  }
  return sorted.map((x, i) => format(d(x), oneYear && i < sorted.length - 1 ? 'dd.MM.' : 'dd.MM.yyyy')).join(', ');
}

/** Splits `total` over parts in proportion to `weights` (the cents left over go to the largest parts) */
export function splitProportional(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? total : 0));
  const raw = weights.map(w => (total * w) / sum);
  const out = raw.map(Math.floor);
  let rest = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac);
  for (let k = 0; rest > 0 && order.length > 0; k = (k + 1) % order.length, rest--) out[order[k].i]++;
  return out;
}

/** Net and VAT per rate of the gross amounts (the discount taken off each rate in proportion) */
export function computeTaxes(lines: InvoiceDocLine[], discount: number, smallBusiness: boolean): InvoiceDocTax[] {
  if (smallBusiness) return [];
  const rates = [...new Set(lines.map(l => l.taxRate))].sort((a, b) => b - a);
  const gross = rates.map(r => lines.filter(l => l.taxRate === r).reduce((s, l) => s + l.total, 0));
  const off = splitProportional(discount, gross);
  return rates.map((rate, i) => {
    const g = gross[i] - off[i];
    const tax = Math.round((g * rate) / (100 + rate));
    return { rate, net: g - tax, tax, gross: g };
  });
}

const L10N = {
  de: { services: 'Leistungen', instalment: (i: number, n: number) => `Rate ${i} von ${n}`, discount: 'Rabatt' },
  en: { services: 'Services', instalment: (i: number, n: number) => `Instalment ${i} of ${n}`, discount: 'Discount' },
};

function discountText(dsc: PackageDiscount | undefined, lang: InvoiceLang): string {
  const base = L10N[lang].discount;
  return dsc?.type === 'percent' ? `${base} ${String(dsc.value).replace('.', lang === 'de' ? ',' : '.')} %` : base;
}

/** When the invoice's services were delivered: its part of the access period, else the appointments' days */
export function defaultServicePeriod(pkg: BillingPackage, invoice: PackageInvoice, dateOf: Map<string, string>): { from?: string; until?: string } {
  if (hasAccessPeriod(pkg)) {
    const sorted = [...pkg.invoices].sort((a, b) => a.issueOn.localeCompare(b.issueOn));
    if (sorted.length <= 1) return { from: pkg.accessFrom, until: pkg.accessUntil };
    const i = sorted.findIndex(x => x.id === invoice.id);
    const from = i <= 0 ? pkg.accessFrom : (sorted[i].issueOn > pkg.accessFrom ? sorted[i].issueOn : pkg.accessFrom);
    const next = sorted[i + 1];
    const until = next ? dayBefore(next.issueOn) : pkg.accessUntil;
    return { from, until: until < from ? from : until > pkg.accessUntil ? pkg.accessUntil : until };
  }
  const days = pkg.items.flatMap(i => (i.appointmentIds ?? []).map(id => dateOf.get(id)).filter((x): x is string => !!x)).sort();
  return days.length > 0 ? { from: days[0], until: days[days.length - 1] } : {};
}

const issuerOf = (s: InvoiceSettings): InvoiceIssuer => ({
  name: s.name.trim(), ownerName: s.ownerName.trim(), street: s.street.trim(), postalCode: s.postalCode.trim(),
  city: s.city.trim(), country: s.country.trim(), taxNumber: s.taxNumber.trim(), vatId: s.vatId.trim(),
  email: s.email.trim(), phone: s.phone.trim(), website: s.website.trim(),
  bankHolder: s.bankHolder.trim(), iban: s.iban.trim(), bic: s.bic.trim(), bankName: s.bankName.trim(),
});

/**
 * The content of one of a package's invoices. Its only invoice for the whole total: every service on
 * its own line (with the appointment dates) and the discount. An instalment or an amount set by hand:
 * one line per VAT rate for its share, saying what the package holds.
 */
export function buildInvoiceDocument(input: {
  settings: InvoiceSettings;
  recipient: InvoiceRecipient;
  /** With the VAT rates of the price list (billing withCurrentTax) */
  pkg: BillingPackage;
  invoice: PackageInvoice;
  /** Appointment id → its day (lines added from the calendar) */
  dateOf: Map<string, string>;
  serviceFrom?: string;
  serviceUntil?: string;
  /** yyyy-MM-dd (default: today) — for the payment term */
  today?: string;
}): InvoiceDocument {
  const { settings, pkg, invoice, dateOf } = input;
  const lang = settings.lang;
  const t = L10N[lang];
  const items = pkg.items.filter(i => i.quantity > 0 && itemTotal(i) !== 0);
  const total = packageTotal(pkg);
  const whole = pkg.invoices.length === 1 && invoice.amount === total;

  let lines: InvoiceDocLine[];
  let discount: InvoiceDocument['discount'];
  let subtotal: number;
  let instalment: InvoiceDocument['instalment'];
  if (whole) {
    lines = items.map(i => {
      const days = (i.appointmentIds ?? []).map(id => dateOf.get(id)).filter((x): x is string => !!x);
      return {
        description: i.name.trim() || t.services,
        ...(days.length > 0 ? { detail: shortDates(days, lang) } : {}),
        quantity: i.quantity,
        unit: i.unit,
        unitPrice: i.price,
        total: itemTotal(i),
        taxRate: settings.smallBusiness ? 0 : i.taxRate,
      };
    });
    const off = discountAmount(pkg);
    if (off > 0) discount = { label: discountText(pkg.discount, lang), amount: off };
    subtotal = packageSubtotal(pkg);
  } else {
    const sorted = [...pkg.invoices].sort((a, b) => a.issueOn.localeCompare(b.issueOn));
    const n = sorted.length;
    const idx = sorted.findIndex(x => x.id === invoice.id) + 1;
    const head = [pkg.title.trim() || t.services, n > 1 && idx > 0 ? t.instalment(idx, n) : ''].filter(Boolean).join(' – ');
    if (n > 1 && idx > 0) instalment = { index: idx, count: n, packageTotal: total };
    const holds = items.map(i => `${String(i.quantity).replace('.', lang === 'de' ? ',' : '.')} × ${i.name.trim()}`).join(', ');
    const rates = settings.smallBusiness ? [0] : [...new Set(items.map(i => i.taxRate))].sort((a, b) => b - a);
    const weights = settings.smallBusiness ? [1] : rates.map(r => items.filter(i => i.taxRate === r).reduce((s, i) => s + itemTotal(i), 0));
    const shares = splitProportional(invoice.amount, rates.length > 0 ? weights : [1]);
    lines = (rates.length > 0 ? rates : [0]).map((rate, k) => ({
      description: head,
      ...(holds ? { detail: holds } : {}),
      quantity: 1,
      unit: '',
      unitPrice: shares[k],
      total: shares[k],
      taxRate: rate,
    })).filter(l => l.total !== 0 || rates.length <= 1);
    subtotal = invoice.amount;
  }

  const sum = whole ? total : invoice.amount;
  const taxes = computeTaxes(lines, discount?.amount ?? 0, settings.smallBusiness);
  const exempt = !settings.smallBusiness && lines.some(l => l.taxRate === 0) && settings.exemptNote.trim();
  return {
    version: 1,
    kind: 'invoice',
    lang,
    termDays: paymentTermDays(invoice, settings.termDays, input.today ?? format(new Date(), 'yyyy-MM-dd')),
    ...(instalment ? { instalment } : {}),
    issuer: issuerOf(settings),
    recipient: {
      name: input.recipient.name.trim(), street: input.recipient.street.trim(), postalCode: input.recipient.postalCode.trim(),
      city: input.recipient.city.trim(), country: input.recipient.country.trim(),
    },
    ...(input.serviceFrom ? { serviceFrom: input.serviceFrom } : {}),
    ...(input.serviceUntil || input.serviceFrom ? { serviceUntil: input.serviceUntil || input.serviceFrom } : {}),
    ...(pkg.title.trim() ? { title: pkg.title.trim() } : {}),
    lines,
    ...(discount ? { discount } : {}),
    subtotal,
    total: sum,
    smallBusiness: settings.smallBusiness,
    ...(exempt ? { exemptNote: settings.exemptNote.trim() } : {}),
    taxes,
  };
}

/**
 * A cost estimate (Kostenvoranschlag) for a package: every service and the discount, the period, and
 * the instalments when it is paid in several. Dated today, no number, not stored.
 */
export function buildEstimateDocument(input: {
  settings: InvoiceSettings;
  recipient: InvoiceRecipient;
  pkg: BillingPackage;
  dateOf: Map<string, string>;
  today: string;
  validUntil: string;
  note?: string;
}): InvoiceDocument {
  const { pkg } = input;
  const total = packageTotal(pkg);
  // As if invoiced whole: every service on its own line
  const one: PackageInvoice = { id: '_estimate', label: '', amount: total, issueOn: input.today };
  const base = buildInvoiceDocument({
    settings: input.settings, recipient: input.recipient, pkg: { ...pkg, invoices: [one] }, invoice: one, dateOf: input.dateOf,
    ...(hasAccessPeriod(pkg) ? { serviceFrom: pkg.accessFrom, serviceUntil: pkg.accessUntil } : {}),
    today: input.today,
  });
  const live = pkg.invoices.filter(i => i.amount !== 0).sort((a, b) => a.issueOn.localeCompare(b.issueOn));
  return {
    ...base,
    kind: 'estimate',
    issuedOn: input.today,
    validUntil: input.validUntil,
    ...(live.length > 1 ? { schedule: live.map(i => ({ date: i.issueOn, amount: i.amount })) } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
  };
}

/** The cancellation of an issued invoice: the same content with every amount negative */
export function buildCancellationDocument(original: InvoiceDocument): InvoiceDocument {
  const neg = (n: number) => (n === 0 ? 0 : -n);
  const rest: InvoiceDocument = { ...original };
  delete rest.number; delete rest.issuedOn; delete rest.dueOn;
  return {
    ...rest,
    kind: 'cancellation',
    lines: original.lines.map(l => ({ ...l, unitPrice: neg(l.unitPrice), total: neg(l.total) })),
    ...(original.discount ? { discount: { ...original.discount, amount: neg(original.discount.amount) } } : {}),
    subtotal: neg(original.subtotal),
    total: neg(original.total),
    taxes: original.taxes.map(x => ({ rate: x.rate, net: neg(x.net), tax: neg(x.tax), gross: neg(x.gross) })),
    cancelsNumber: original.number,
    cancelsIssuedOn: original.issuedOn,
  };
}

/**
 * Days until an invoice issued today is due: the payment term — or until the day it was planned for
 * when that is later (an instalment invoiced before its month is due on its own date, not early)
 */
export function paymentTermDays(invoice: Pick<PackageInvoice, 'issueOn'>, termDays: number, today: string): number {
  const untilPlanned = invoice.issueOn ? differenceInCalendarDays(d(invoice.issueOn), d(today)) : 0;
  return Math.min(365, Math.max(termDays, untilPlanned));
}

/** A stored document (as the database returns it) — only what the PDF needs is checked */
export function asInvoiceDocument(raw: unknown): InvoiceDocument | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<InvoiceDocument>;
  if (!Array.isArray(r.lines) || !r.issuer || !r.recipient || typeof r.total !== 'number') return null;
  return { ...r, taxes: Array.isArray(r.taxes) ? r.taxes : [] } as InvoiceDocument;
}
