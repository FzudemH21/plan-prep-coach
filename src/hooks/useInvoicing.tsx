/**
 * useInvoicing — invoices written by the app (SQL 20261219_invoices.sql, utils/invoiceDocument).
 *
 * - useInvoiceSettings: the organization's invoice details (read by every member, changed by the
 *   owner or a coach without an organization) and the number the next invoice gets.
 * - issueInvoice / cancelIssuedInvoice: the database gives the number and the date and keeps the
 *   invoice unchangeable; the package invoice then holds its number and id (useBilling updateInvoice).
 * - downloadInvoicePdf: the PDF of an issued invoice, always printed from its stored content.
 *
 * Before the SQL has run nothing here works — the screens say so; nothing else of billing changes.
 */
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import type { CoachBranding } from '@/hooks/useCoachProfile';
import {
  DEFAULT_INVOICE_SETTINGS, asInvoiceDocument, buildCancellationDocument, normalizeInvoiceSettings,
  type InvoiceDocument, type InvoiceSettings,
} from '@/utils/invoiceDocument';

export const INVOICE_SQL = '20261219_invoices.sql';
export const INVOICE_TEST_SQL = '20261219_invoice_test_mode.sql';

/** The database's short error keys as a sentence for the coach */
export function invoiceErrorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : String(e);
  if (/issue_invoice|invoice_settings|invoice_number_state|schema cache|does not exist|PGRST20/.test(msg) && !/_missing/.test(msg)) {
    return `Invoices need the SQL ${INVOICE_SQL} — run it in Supabase first.`;
  }
  if (msg.includes('invoice_settings_missing')) return 'Add your invoice details first (Coach Profile → Organization → Invoices).';
  if (msg.includes('not_owner')) return 'Only the owner of the organization can change the invoice details.';
  if (msg.includes('no_access')) return 'You have no access to this athlete.';
  if (msg.includes('already_cancelled')) return 'This invoice has already been cancelled.';
  if (msg.includes('invoice_number_used')) return 'That number has already been used — choose a higher one.';
  if (msg.includes('invalid_total')) return 'The invoice has no amount.';
  return msg || 'Something went wrong';
}

const isMissingSql = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || e.code === 'PGRST202' || /schema cache|does not exist/.test(e.message ?? ''));

export interface NumberState { next: number; lastIssued: number; number: string }

type SettingsStatus = 'loading' | 'ready' | 'missing-sql' | 'failed';

export function useInvoiceSettings() {
  const { user } = useAuth();
  const [settings, setSettings] = useState<InvoiceSettings>(DEFAULT_INVOICE_SETTINGS);
  /** A row exists (the details were saved once) */
  const [saved, setSaved] = useState(false);
  const [status, setStatus] = useState<SettingsStatus>('loading');
  const [mayEdit, setMayEdit] = useState(false);
  const [numberState, setNumberState] = useState<NumberState | null>(null);

  const load = useCallback(async () => {
    const [row, edit, num] = await Promise.all([
      supabase.from('invoice_settings').select('data').maybeSingle(),
      supabase.rpc('may_edit_invoice_settings'),
      supabase.rpc('invoice_number_state'),
    ]);
    if (isMissingSql(row.error)) { setStatus('missing-sql'); return; }
    if (row.error) { console.warn('[invoice settings]', row.error); setStatus('failed'); return; }
    setSettings(normalizeInvoiceSettings((row.data as { data?: unknown } | null)?.data));
    setSaved(!!row.data);
    setMayEdit(edit.data === true);
    setNumberState((num.data as NumberState | null) ?? null);
    setStatus('ready');
  }, []);

  useEffect(() => {
    if (!user?.id) return;
    load().catch(e => { console.warn('[invoice settings]', e); setStatus('failed'); });
  }, [user?.id, load]);

  const save = useCallback(async (next: InvoiceSettings) => {
    const { error } = await supabase.rpc('save_invoice_settings', { p_data: next });
    if (error) throw new Error(invoiceErrorText(error));
    setSettings(next);
    setSaved(true);
    const num = await supabase.rpc('invoice_number_state');
    if (!num.error) setNumberState(num.data as NumberState);
  }, []);

  const setNextNumber = useCallback(async (n: number) => {
    const { data, error } = await supabase.rpc('set_next_invoice_number', { p_next: n });
    if (error) throw new Error(invoiceErrorText(error));
    setNumberState(data as NumberState);
  }, []);

  return { settings, saved, status, mayEdit, numberState, save, setNextNumber, reload: load };
}

export interface IssuedResult { id: string; number: string; issuedOn: string; dueOn?: string; existing?: boolean; test?: boolean }

/** Issues the invoice of a package (the same one twice: the one already issued comes back) */
export async function issueInvoice(args: { athleteId: string; packageId: string; invoiceId: string; document: InvoiceDocument }): Promise<IssuedResult> {
  const { data, error } = await supabase.rpc('issue_invoice', {
    p_athlete: args.athleteId, p_package: args.packageId, p_invoice: args.invoiceId, p_document: args.document,
  });
  if (error) throw new Error(invoiceErrorText(error));
  return data as IssuedResult;
}

export async function fetchIssuedDocument(id: string): Promise<InvoiceDocument> {
  const { data, error } = await supabase.from('issued_invoices').select('document').eq('id', id).maybeSingle();
  if (error) throw new Error(invoiceErrorText(error));
  const doc = asInvoiceDocument((data as { document?: unknown } | null)?.document);
  if (!doc) throw new Error('The issued invoice could not be found');
  return doc;
}

/** Issues the cancellation of an issued invoice; returns it with its stored content */
export async function cancelIssuedInvoice(athleteId: string, documentId: string): Promise<IssuedResult & { document: InvoiceDocument }> {
  const original = await fetchIssuedDocument(documentId);
  const document = buildCancellationDocument(original);
  const { data, error } = await supabase.rpc('issue_invoice', {
    p_athlete: athleteId, p_package: null, p_invoice: null, p_document: document, p_cancels: documentId,
  });
  if (error) throw new Error(invoiceErrorText(error));
  const res = data as IssuedResult;
  return { ...res, document: { ...document, number: res.number, issuedOn: res.issuedOn, ...(res.test ? { test: true } : {}) } };
}

/** The test-mode SQL has run (else issuing in test mode would give a real number) */
export async function testModeReady(): Promise<boolean> {
  const { error } = await supabase.from('issued_invoices').select('test').limit(1);
  return !error;
}

/** Deletes the test invoices (owner only); returns their ids */
export async function deleteTestInvoices(): Promise<string[]> {
  const { data, error } = await supabase.rpc('delete_test_invoices');
  if (error) {
    if (/delete_test_invoices|schema cache|PGRST202/.test(error.message ?? '') || error.code === 'PGRST202') {
      throw new Error(`Test invoices need the SQL ${INVOICE_TEST_SQL} — run it in Supabase first.`);
    }
    throw new Error(invoiceErrorText(error));
  }
  return Array.isArray(data) ? (data as unknown[]).filter((x): x is string => typeof x === 'string') : [];
}

/** One issued invoice or cancellation as listed (Billing → Invoices) */
export interface IssuedInvoiceRow {
  id: string;
  number: string;
  kind: 'invoice' | 'cancellation';
  athleteId: string;
  packageId: string | null;
  invoiceId: string | null;
  cancels: string | null;
  issuedOn: string;
  total: number;
  test: boolean;
  document: InvoiceDocument | null;
}

/** Every issued invoice the coach may see (owners all, coaches their athletes'), newest first */
export function useIssuedInvoices() {
  const { user } = useAuth();
  const [rows, setRows] = useState<IssuedInvoiceRow[]>([]);
  const [status, setStatus] = useState<SettingsStatus>('loading');

  const load = useCallback(async () => {
    // All columns: "test" only exists once the test-mode SQL has run
    const res = await supabase.from('issued_invoices').select('*')
      .order('issued_on', { ascending: false }).order('number', { ascending: false });
    if (isMissingSql(res.error)) { setStatus('missing-sql'); return; }
    if (res.error) { console.warn('[issued invoices]', res.error); setStatus('failed'); return; }
    setRows(((res.data ?? []) as Record<string, unknown>[]).map(r => ({
      id: r.id as string,
      number: r.number as string,
      kind: r.kind === 'cancellation' ? 'cancellation' : 'invoice',
      athleteId: r.athlete_id as string,
      packageId: (r.package_id as string | null) ?? null,
      invoiceId: (r.invoice_id as string | null) ?? null,
      cancels: (r.cancels as string | null) ?? null,
      issuedOn: r.issued_on as string,
      total: Number(r.total_cents),
      test: r.test === true,
      document: asInvoiceDocument(r.document),
    })));
    setStatus('ready');
  }, []);

  useEffect(() => {
    if (!user?.id) return;
    load().catch(e => { console.warn('[issued invoices]', e); setStatus('failed'); });
    const onVisible = () => { if (document.visibilityState === 'visible') load().catch(() => undefined); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [user?.id, load]);

  return { rows, status, reload: load };
}

/** The PDF of an invoice / cancellation / cost estimate (renderer and layout loaded on demand) */
export async function renderInvoicePdf(doc: InvoiceDocument, branding?: CoachBranding): Promise<Blob> {
  const [{ pdf }, { InvoicePDF }] = await Promise.all([
    import('@react-pdf/renderer'),
    import('@/components/pdf/InvoicePDF'),
  ]);
  return pdf(<InvoicePDF doc={doc} branding={branding} />).toBlob();
}

/** e.g. Rechnung_RE-2026-0001_Erika_Mustermann.pdf */
export function invoiceFileName(doc: InvoiceDocument): string {
  const who = doc.recipient.name.replace(/[^a-z0-9äöüß]+/gi, '_').replace(/^_|_$/g, '');
  const words = doc.lang === 'en'
    ? { invoice: 'Invoice', cancellation: 'Cancellation', estimate: 'Cost_estimate' }
    : { invoice: 'Rechnung', cancellation: 'Storno', estimate: 'Kostenvoranschlag' };
  const ref = doc.kind === 'estimate' ? doc.issuedOn ?? '' : doc.number ?? '';
  return `${words[doc.kind]}_${ref}${who ? `_${who}` : ''}.pdf`;
}

/** Hands a file to the browser's download */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Downloads the PDF of an issued invoice */
export async function downloadInvoicePdf(doc: InvoiceDocument, branding?: CoachBranding): Promise<void> {
  saveBlob(await renderInvoicePdf(doc, branding), invoiceFileName(doc));
}
