/**
 * Create invoice — writes one of a package's invoices: who it goes to, when the services were
 * delivered, a preview of the lines and totals, then "Issue invoice": the database gives the next
 * number and today's date and keeps it unchangeable (hooks/useInvoicing); the package invoice gets
 * its number and the PDF downloads. "Invoiced elsewhere?" goes back to entering a number by hand.
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { InvoiceLangSelect } from '@/components/billing/InvoiceLangSelect';
import { useToast } from '@/hooks/use-toast';
import { useBilling } from '@/hooks/useBilling';
import { useAppointments } from '@/hooks/useAppointments';
import { useOrgBranding } from '@/hooks/useOrgBranding';
import {
  INVOICE_SQL, INVOICE_TEST_SQL, downloadInvoicePdf, fetchIssuedDocument, invoiceErrorText, issueInvoice, testModeReady, useInvoiceSettings,
} from '@/hooks/useInvoicing';
import { getAthleteDisplayName, type Athlete } from '@/types/athlete';
import {
  INVOICE_LEAD_DAYS, formatDate, formatMoney, plusDays, todayStr, withCurrentTax,
  type BillingPackage, type InvoiceRecipient, type PackageInvoice,
} from '@/utils/billing';
import {
  athleteRecipient, buildInvoiceDocument, defaultServicePeriod, missingIssuerFields, missingRecipientFields,
  type InvoiceLang,
} from '@/utils/invoiceDocument';

const sameRecipient = (a: InvoiceRecipient, b: InvoiceRecipient) =>
  (['name', 'street', 'postalCode', 'city', 'country'] as const).every(k => a[k].trim() === b[k].trim());

export function CreateInvoiceDialog({ open, onOpenChange, athlete, pkg, invoice, onManual }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  athlete: Athlete;
  pkg: BillingPackage;
  invoice: PackageInvoice;
  /** "Invoiced elsewhere?" — enter its number by hand instead */
  onManual: () => void;
}) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const inv = useInvoiceSettings();
  const { data, updateInvoice, setRecipient, setInvoiceLang } = useBilling();
  const { appointments } = useAppointments(athlete.id);
  const { branding } = useOrgBranding();
  const client = data.clients[athlete.id];

  const athleteAddress = useMemo(() => athleteRecipient(athlete), [athlete]);

  // The newest package and invoice (the calendar may have changed them), with the price list's VAT
  const current = client?.packages.find(p => p.id === pkg.id) ?? pkg;
  const livePkg = useMemo(() => ({ ...current, items: withCurrentTax(current.items, data.prices) }), [current, data.prices]);
  const liveInvoice = livePkg.invoices.find(i => i.id === invoice.id) ?? invoice;
  const dateOf = useMemo(() => new Map(appointments.map(a => [a.id, a.date])), [appointments]);

  const [recipient, setRecipientDraft] = useState<InvoiceRecipient>(athleteAddress);
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);
  /** Chosen here (else the client's, else the usual one) */
  const [langChoice, setLangChoice] = useState<InvoiceLang | null>(null);
  const lang: InvoiceLang = langChoice ?? client?.invoiceLang ?? inv.settings.lang;

  // Fresh values each time it opens
  useEffect(() => {
    if (!open) return;
    setLangChoice(null);
    setRecipientDraft(client?.recipient ?? athleteAddress);
    const period = defaultServicePeriod(livePkg, liveInvoice, dateOf);
    setFrom(period.from ?? '');
    setUntil(period.until ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
  }, [open]);

  const today = todayStr();
  const doc = useMemo(() => buildInvoiceDocument({
    settings: { ...inv.settings, lang }, recipient, pkg: livePkg, invoice: liveInvoice, dateOf,
    serviceFrom: from || undefined, serviceUntil: until || undefined, today,
  }), [inv.settings, lang, recipient, livePkg, liveInvoice, dateOf, from, until, today]);
  /** Planned for later than invoices are usually written (e.g. next month's instalment) */
  const early = !!liveInvoice.issueOn && liveInvoice.issueOn > plusDays(today, INVOICE_LEAD_DAYS);

  const missingIssuer = inv.status === 'ready' ? missingIssuerFields(inv.settings) : [];
  const missingRecipient = missingRecipientFields(recipient);
  const canIssue = inv.status === 'ready' && inv.saved && missingIssuer.length === 0 && missingRecipient.length === 0
    && doc.total > 0 && (!until || !from || until >= from) && !busy;

  const issue = async () => {
    setBusy(true);
    try {
      // Test mode without its SQL would issue a real invoice
      if (inv.settings.testMode && !(await testModeReady())) {
        throw new Error(`Test mode needs the SQL ${INVOICE_TEST_SQL} — run it in Supabase first. Nothing was issued.`);
      }
      const res = await issueInvoice({ athleteId: athlete.id, packageId: pkg.id, invoiceId: invoice.id, document: doc });
      try {
        await updateInvoice(athlete.id, pkg.id, invoice.id, i => {
          const next: PackageInvoice = { ...i, number: res.number, issuedAt: res.issuedOn, documentId: res.id };
          if (res.dueOn) next.dueDate = res.dueOn; else delete next.dueDate;
          return next;
        });
      } catch (e) {
        toast({
          title: `Invoice ${res.number} issued — but the package was not updated`,
          description: `${e instanceof Error ? e.message : ''} Click "Create invoice" again to link it.`.trim(),
          variant: 'destructive',
        });
      }
      // The recipient for next time (only when it isn't the athlete at their billing address)
      const keep = sameRecipient(recipient, athleteAddress) ? null : recipient;
      const before = client?.recipient ?? null;
      if ((keep === null) !== (before === null) || (keep && before && !sameRecipient(keep, before))) {
        setRecipient(athlete.id, keep).catch(e => console.warn('[invoice recipient]', e));
      }
      // The language for next time (only when it isn't the usual one)
      const keepLang = lang === inv.settings.lang ? null : lang;
      if (keepLang !== (client?.invoiceLang ?? null)) {
        setInvoiceLang(athlete.id, keepLang).catch(e => console.warn('[invoice language]', e));
      }
      const printed = res.existing
        ? await fetchIssuedDocument(res.id)
        : { ...doc, number: res.number, issuedOn: res.issuedOn, ...(res.dueOn ? { dueOn: res.dueOn } : {}), ...(res.test ? { test: true } : {}) };
      toast({ title: res.existing ? `Invoice ${res.number} was already issued` : `${res.test ? 'Test invoice' : 'Invoice'} ${res.number} issued` });
      onOpenChange(false);
      await downloadInvoicePdf(printed, branding).catch(e =>
        toast({ title: 'The PDF could not be made', description: e instanceof Error ? e.message : undefined, variant: 'destructive' }));
    } catch (e) {
      toast({ title: 'Not issued', description: invoiceErrorText(e), variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  const field = (key: keyof InvoiceRecipient, label: string, className = '') => (
    <div className={`space-y-1 ${className}`}>
      <Label className="text-xs">{label}</Label>
      <Input value={recipient[key]} onChange={e => setRecipientDraft(r => ({ ...r, [key]: e.target.value }))} />
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={o => { if (!busy) onOpenChange(o); }}>
      <DialogContent className="max-w-xl max-h-[90dvh] flex flex-col gap-0 p-0">
        <DialogHeader className="shrink-0 px-6 pt-6 pb-3">
          <DialogTitle>Create invoice</DialogTitle>
        </DialogHeader>
        <div className="flex-1 min-h-0 overflow-y-auto space-y-4 px-6 pt-1 pb-5">
          {inv.status === 'loading' && <p className="text-sm text-muted-foreground py-4">Loading…</p>}
          {inv.status === 'failed' && <p className="text-sm text-destructive py-4">The invoice details could not be loaded. Try again in a moment.</p>}
          {inv.status === 'missing-sql' && (
            <p className="text-sm text-muted-foreground py-4">Invoices need the SQL <span className="font-mono">{INVOICE_SQL}</span> — run it in Supabase first.</p>
          )}

          {inv.status === 'ready' && (!inv.saved || missingIssuer.length > 0) && (
            <div className="rounded-md border bg-muted/40 p-3 text-sm space-y-2">
              <p>
                {inv.saved ? `Your invoice details are missing: ${missingIssuer.join(', ')}.` : 'Add your invoice details first (business name, address, tax number).'}
                {!inv.mayEdit && ' The owner of the organization adds them.'}
              </p>
              {inv.mayEdit && (
                <Button size="sm" variant="outline" onClick={() => { onOpenChange(false); navigate('/coach-profile', { state: { tab: 'organization' } }); }}>
                  Open invoice details
                </Button>
              )}
            </div>
          )}

          {inv.status === 'ready' && (
            <div className="space-y-5">
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-medium">To</h3>
                  <InvoiceLangSelect value={lang} onChange={setLangChoice} />
                </div>
                {field('name', 'Name')}
                {field('street', 'Street')}
                <div className="grid grid-cols-[7rem_1fr_1fr] gap-2">
                  {field('postalCode', 'Postal code')}
                  {field('city', 'City')}
                  {field('country', 'Country')}
                </div>
                {missingRecipient.length > 0 && (
                  <p className="text-xs text-amber-700">An invoice needs the recipient's {missingRecipient.join(' and ')}.</p>
                )}
              </section>

              <section className="space-y-2">
                <h3 className="text-sm font-medium">Services delivered</h3>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label className="text-xs">From</Label>
                    <Input type="date" value={from} onChange={e => setFrom(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Until</Label>
                    <Input type="date" value={until} min={from || undefined} onChange={e => setUntil(e.target.value)} />
                  </div>
                </div>
                {!from && <p className="text-xs text-muted-foreground">Empty: delivered on the invoice date.</p>}
              </section>

              <section className="rounded-md border">
                <div className="divide-y text-sm">
                  {doc.lines.map((l, i) => (
                    <div key={i} className="flex gap-3 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <div>{l.description}</div>
                        {l.detail && <div className="text-xs text-muted-foreground">{l.detail}</div>}
                      </div>
                      <div className="text-xs text-muted-foreground tabular-nums shrink-0 pt-0.5">
                        {l.quantity !== 1 || l.unit ? `${String(l.quantity).replace('.', ',')} × ${formatMoney(l.unitPrice)}` : ''}
                      </div>
                      <div className="tabular-nums shrink-0 w-24 text-right">{formatMoney(l.total)}</div>
                    </div>
                  ))}
                  {doc.discount && (
                    <div className="flex gap-3 px-3 py-2 text-muted-foreground">
                      <div className="flex-1">{doc.discount.label}</div>
                      <div className="tabular-nums w-24 text-right">−{formatMoney(doc.discount.amount)}</div>
                    </div>
                  )}
                  <div className="flex gap-3 px-3 py-2 font-medium">
                    <div className="flex-1">Total</div>
                    <div className="tabular-nums w-24 text-right">{formatMoney(doc.total)}</div>
                  </div>
                </div>
                <p className="px-3 pb-2 text-xs text-muted-foreground">
                  {doc.smallBusiness
                    ? 'No VAT (small business, § 19 UStG)'
                    : doc.taxes.filter(x => x.rate > 0).map(x => `incl. ${formatMoney(x.tax)} VAT (${x.rate} %)`).join(' · ') || 'VAT-free'}
                </p>
              </section>

              {early && (
                <p className="text-xs text-amber-700">
                  {doc.instalment ? `Instalment ${doc.instalment.index} of ${doc.instalment.count}` : 'This invoice'} is planned for {formatDate(liveInvoice.issueOn)}.
                  {' '}Issued now, it is still due on {formatDate(plusDays(today, doc.termDays))} — but it counts as written today.
                </p>
              )}
              {inv.settings.testMode && (
                <p className="text-xs rounded-md border border-amber-300 bg-amber-50 text-amber-800 px-2 py-1.5">
                  Test mode: this gets a TEST number, says it isn't valid, and can be deleted later (Organization → Invoices).
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {inv.numberState && !inv.settings.testMode ? <>Number <span className="font-medium text-foreground">{inv.numberState.number}</span> · </> : null}
                dated {formatDate(today)} · due {formatDate(plusDays(today, doc.termDays))}.
                {' '}Once issued, an invoice can't be changed — only cancelled with a cancellation invoice.
              </p>
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 border-t px-6 py-4 sm:justify-between gap-2">
          <Button variant="link" size="sm" className="px-0 text-muted-foreground" onClick={() => { onOpenChange(false); onManual(); }}>
            Invoiced elsewhere? Enter its number
          </Button>
          <Button onClick={issue} disabled={!canIssue}>
            {busy ? 'Issuing…' : inv.settings.testMode ? 'Issue test invoice' : early ? 'Issue early' : 'Issue invoice'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
