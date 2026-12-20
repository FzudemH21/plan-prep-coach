/**
 * Cost estimate (Kostenvoranschlag) for a package — to send to the client before they book: every
 * service, the discount, the total, the period and (paid in instalments) the payment plan; dated
 * today and valid until a chosen day. Downloaded as a PDF in the invoice layout; nothing is stored
 * and no invoice number is used (utils/invoiceDocument buildEstimateDocument).
 */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { InvoiceLangSelect } from '@/components/billing/InvoiceLangSelect';
import { useToast } from '@/hooks/use-toast';
import { useBilling } from '@/hooks/useBilling';
import { useAppointments } from '@/hooks/useAppointments';
import { useOrgBranding } from '@/hooks/useOrgBranding';
import { INVOICE_SQL, downloadInvoicePdf, useInvoiceSettings } from '@/hooks/useInvoicing';
import type { Athlete } from '@/types/athlete';
import { formatDate, formatMoney, plusDays, todayStr, withCurrentTax, type BillingPackage, type InvoiceRecipient } from '@/utils/billing';
import { athleteRecipient, buildEstimateDocument, missingRecipientFields, type InvoiceLang } from '@/utils/invoiceDocument';

const VALID_DAYS = 30;

export function EstimateDialog({ open, onOpenChange, athlete, pkg }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  athlete: Athlete;
  pkg: BillingPackage;
}) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const inv = useInvoiceSettings();
  const { data } = useBilling();
  const { appointments } = useAppointments(athlete.id);
  const { branding } = useOrgBranding();
  const today = todayStr();
  const [recipient, setRecipient] = useState<InvoiceRecipient>(() => athleteRecipient(athlete));
  const [validUntil, setValidUntil] = useState(plusDays(today, VALID_DAYS));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [langChoice, setLangChoice] = useState<InvoiceLang | null>(null);
  const lang: InvoiceLang = langChoice ?? data.clients[athlete.id]?.invoiceLang ?? inv.settings.lang;

  useEffect(() => {
    if (!open) return;
    setLangChoice(null);
    setRecipient(data.clients[athlete.id]?.recipient ?? athleteRecipient(athlete));
    setValidUntil(plusDays(todayStr(), VALID_DAYS));
    setNote('');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
  }, [open]);

  const livePkg = useMemo(() => ({ ...pkg, items: withCurrentTax(pkg.items, data.prices) }), [pkg, data.prices]);
  const dateOf = useMemo(() => new Map(appointments.map(a => [a.id, a.date])), [appointments]);
  const doc = useMemo(() => buildEstimateDocument({
    settings: { ...inv.settings, lang }, recipient, pkg: livePkg, dateOf, today, validUntil, note,
  }), [inv.settings, lang, recipient, livePkg, dateOf, today, validUntil, note]);

  const s = inv.settings;
  const issuerOk = inv.saved && !!s.name.trim() && !!s.street.trim() && !!s.postalCode.trim() && !!s.city.trim();
  const canMake = inv.status === 'ready' && issuerOk && !!recipient.name.trim() && doc.total > 0 && !busy;
  const missingRecipient = missingRecipientFields(recipient);

  const make = async () => {
    setBusy(true);
    try {
      await downloadInvoicePdf(doc, branding);
      onOpenChange(false);
    } catch (e) {
      toast({ title: 'The PDF could not be made', description: e instanceof Error ? e.message : undefined, variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  const field = (key: keyof InvoiceRecipient, label: string) => (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input value={recipient[key]} onChange={e => setRecipient(r => ({ ...r, [key]: e.target.value }))} />
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={o => { if (!busy) onOpenChange(o); }}>
      <DialogContent className="max-w-xl max-h-[90dvh] flex flex-col gap-0 p-0">
        <DialogHeader className="shrink-0 px-6 pt-6 pb-3">
          <DialogTitle>Cost estimate</DialogTitle>
        </DialogHeader>
        <div className="flex-1 min-h-0 overflow-y-auto space-y-4 px-6 pt-1 pb-5">
          {inv.status === 'loading' && <p className="text-sm text-muted-foreground py-4">Loading…</p>}
          {inv.status === 'failed' && <p className="text-sm text-destructive py-4">The invoice details could not be loaded. Try again in a moment.</p>}
          {inv.status === 'missing-sql' && (
            <p className="text-sm text-muted-foreground py-4">Cost estimates use the invoice details — they need the SQL <span className="font-mono">{INVOICE_SQL}</span>.</p>
          )}
          {inv.status === 'ready' && !issuerOk && (
            <div className="rounded-md border bg-muted/40 p-3 text-sm space-y-2">
              <p>Add your business name and address first (Organization → Invoices).</p>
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
                {missingRecipient.includes('address') && <p className="text-xs text-muted-foreground">No address — it is left out.</p>}
              </section>

              <section className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label className="text-xs">Valid until</Label>
                  <Input type="date" value={validUntil} min={today} onChange={e => setValidUntil(e.target.value)} />
                </div>
              </section>

              <section className="space-y-1">
                <Label className="text-xs">Note (optional)</Label>
                <Textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. what the sessions include" />
              </section>

              <p className="text-sm">
                {doc.lines.length} {doc.lines.length === 1 ? 'service' : 'services'}
                {doc.discount ? `, ${doc.discount.label}` : ''} · total <span className="font-medium">{formatMoney(doc.total)}</span>
                {doc.schedule ? ` in ${doc.schedule.length} instalments` : ''}
                {validUntil ? ` · valid until ${formatDate(validUntil)}` : ''}
              </p>
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 border-t px-6 py-4">
          <Button onClick={make} disabled={!canMake}>{busy ? 'Making PDF…' : 'Download PDF'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
