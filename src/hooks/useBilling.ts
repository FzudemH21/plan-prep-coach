/**
 * useBilling — the organization's price list and every client's packages (utils/billing.ts).
 *
 * Stored in Supabase, coach_records, store "billing": one row "_prices" (the price list) and one row
 * "_a:<athlete>" per client (packages, access setting). The "_" keeps these rows out of "Recent
 * changes". Members of the organization reach it with the rules of supabase/migrations/20261203_billing.sql:
 * the price list everyone, a client's row whoever reaches the athlete.
 */
import { useCallback } from 'react';
import { createRecordStore, useRecordStore } from '@/lib/recordStore';
import { joinMap } from '@/lib/recordSplit';
import {
  normalizeClient, normalizePrices,
  type AccessMode, type BillingData, type BillingPackage, type ClientBilling, type InvoiceRecipient, type PackageInvoice, type PriceItem,
} from '@/utils/billing';
import { syncCalendarPackage, type Appointment } from '@/utils/appointments';

const PRICES_ID = '_prices';
const CLIENT_PREFIX = '_a:';

function normalize(raw: unknown): BillingData {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const clients: Record<string, ClientBilling> = {};
  const rawClients = r.clients && typeof r.clients === 'object' ? r.clients as Record<string, unknown> : {};
  Object.entries(rawClients).forEach(([athleteId, c]) => { clients[athleteId] = normalizeClient(c); });
  return { prices: normalizePrices(r.prices), clients };
}

export const billingStore = createRecordStore<BillingData>({
  table: 'coach_records',
  store: 'billing',
  label: 'billing data',
  // Client data: the organization's for members; empty until the first price or package
  area: 'athletes',
  sharedMayBeEmpty: true,
  defaultValue: () => ({ prices: [], clients: {} }),
  migrate: normalize,
  split: data => {
    // No price list yet: no record — a copy that never saw the price list can't write an empty one
    const records: Record<string, unknown> = data.prices.length > 0 ? { [PRICES_ID]: { items: data.prices } } : {};
    Object.entries(data.clients).forEach(([athleteId, c]) => { records[CLIENT_PREFIX + athleteId] = c; });
    return records;
  },
  join: records => normalize({
    prices: (records[PRICES_ID] as { items?: unknown } | undefined)?.items,
    clients: joinMap(records, CLIENT_PREFIX),
  }),
  // The app never removes a client's billing (packages are only marked as deleted). Removing every
  // price marks the price list row as deleted (its last version is kept).
  guardedPrefix: id => id.startsWith(CLIENT_PREFIX),
  maxRemovalsPerSave: 0,
  cacheKey: 'coach_records_billing_sb_cache',
});

/** Applies a change to the newest stored data and saves it (nothing when not loaded yet) */
async function update(change: (data: BillingData) => BillingData): Promise<void> {
  if (billingStore.getState().status !== 'loaded') throw new Error('Billing data is still loading — nothing was saved');
  // First take over what others saved meanwhile (another coach, another device or tab)
  await billingStore.refresh().catch(() => false);
  const state = billingStore.getState();
  if (state.status !== 'loaded') throw new Error('Billing data is still loading — nothing was saved');
  await billingStore.save(change(state.data));
}

export function useBilling() {
  const [data, , isLoading] = useRecordStore(billingStore);
  // Loading failed: never shown as "nothing there" (saving is blocked until it loads)
  const failed = !isLoading && billingStore.getState().status === 'failed';
  // Something to show: loaded, or the browser's copy from the last visit while it loads
  const ready = (!isLoading && !failed) || data.prices.length > 0 || Object.keys(data.clients).length > 0;

  const savePrices = useCallback((prices: PriceItem[]) => update(d => ({ ...d, prices })), []);

  const updateClient = useCallback((athleteId: string, change: (c: ClientBilling) => ClientBilling) =>
    update(d => ({
      ...d,
      clients: { ...d.clients, [athleteId]: change(d.clients[athleteId] ?? { packages: [] }) },
    })), []);

  const savePackage = useCallback((athleteId: string, pkg: BillingPackage) =>
    updateClient(athleteId, c => ({
      ...c,
      packages: c.packages.some(p => p.id === pkg.id)
        ? c.packages.map(p => (p.id === pkg.id ? pkg : p))
        : [...c.packages, pkg],
    })), [updateClient]);

  /** Marked as deleted — kept in the data */
  const deletePackage = useCallback((athleteId: string, packageId: string) =>
    updateClient(athleteId, c => ({
      ...c,
      packages: c.packages.map(p => (p.id === packageId ? { ...p, deletedAt: new Date().toISOString() } : p)),
    })), [updateClient]);

  const setAccessMode = useCallback((athleteId: string, mode: AccessMode) =>
    updateClient(athleteId, c => {
      const next: ClientBilling = { ...c };
      if (mode === 'auto') delete next.accessMode; else next.accessMode = mode;
      return next;
    }), [updateClient]);

  /** Changes one invoice of a package on the newest stored data (nothing when the package or invoice is gone) */
  const updateInvoice = useCallback((athleteId: string, packageId: string, invoiceId: string, change: (inv: PackageInvoice) => PackageInvoice) =>
    updateClient(athleteId, c => ({
      ...c,
      packages: c.packages.map(p => (p.id !== packageId ? p : {
        ...p,
        invoices: p.invoices.map(i => (i.id === invoiceId ? change(i) : i)),
      })),
    })), [updateClient]);

  /**
   * Issued invoices that were deleted (test invoices): their package invoices are "not sent" again and
   * their cancellation history goes — across every client
   */
  const clearIssued = useCallback((ids: string[]) => {
    const gone = new Set(ids);
    if (gone.size === 0) return Promise.resolve();
    return update(d => {
      let changed = false;
      const clients = Object.fromEntries(Object.entries(d.clients).map(([athleteId, c]) => {
        let touched = false;
        const packages = c.packages.map(p => ({
          ...p,
          invoices: p.invoices.map(i => {
            const hit = (i.documentId && gone.has(i.documentId))
              || (i.cancelled ?? []).some(x => gone.has(x.documentId) || gone.has(x.cancelDocumentId));
            if (!hit) return i;
            touched = true;
            const next: PackageInvoice = { ...i };
            if (next.documentId && gone.has(next.documentId)) {
              delete next.documentId; delete next.number; delete next.issuedAt; delete next.dueDate; delete next.paidAt;
            }
            const kept = (i.cancelled ?? []).filter(x => !gone.has(x.documentId) && !gone.has(x.cancelDocumentId));
            if (kept.length > 0) next.cancelled = kept; else delete next.cancelled;
            return next;
          }),
        }));
        if (!touched) return [athleteId, c];
        changed = true;
        return [athleteId, { ...c, packages }];
      }));
      return changed ? { ...d, clients } : d;
    });
  }, []);

  /** The language of this client's invoices (null: the usual one from the invoice details) */
  const setInvoiceLang = useCallback((athleteId: string, lang: 'de' | 'en' | null) =>
    updateClient(athleteId, c => {
      const next: ClientBilling = { ...c };
      if (lang) next.invoiceLang = lang; else delete next.invoiceLang;
      return next;
    }), [updateClient]);

  /** The invoice recipient for this client (null: the athlete at their billing address again) */
  const setRecipient = useCallback((athleteId: string, recipient: InvoiceRecipient | null) =>
    updateClient(athleteId, c => {
      const next: ClientBilling = { ...c };
      if (recipient) next.recipient = recipient; else delete next.recipient;
      return next;
    }), [updateClient]);

  /**
   * The client's appointments into the open package (utils/appointments syncCalendarPackage) — after
   * an appointment was booked, changed or deleted. `appointments`: all of the client's, loaded.
   */
  const syncFromCalendar = useCallback(async (athleteId: string, appointments: Appointment[]) => {
    const state = billingStore.getState();
    if (state.status !== 'loaded') return;
    // Nothing to change on the data shown: no save
    if (!syncCalendarPackage(state.data.clients[athleteId], state.data.prices, appointments)) return;
    await update(d => {
      const next = syncCalendarPackage(d.clients[athleteId], d.prices, appointments);
      return next ? { ...d, clients: { ...d.clients, [athleteId]: next } } : d;
    });
  }, []);

  return { data, isLoading, failed, ready, savePrices, savePackage, deletePackage, setAccessMode, syncFromCalendar, updateInvoice, setRecipient, setInvoiceLang, clearIssued };
}

/** Loads the billing data in the background (app layout) — the Services tab and Billing page then open at once */
export function useBillingPreload(): void {
  useRecordStore(billingStore);
}
