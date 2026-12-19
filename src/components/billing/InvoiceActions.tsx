/**
 * One invoice of a package: status and the steps "Create invoice" (written by the app: number, PDF —
 * CreateInvoiceDialog) or "Mark as sent" (written elsewhere: its number by hand) → "Mark as paid"
 * ("Already paid" while sending does both at once). An invoice written by the app can't be changed:
 * it is cancelled with a cancellation invoice and can then be written again.
 * Used in the athlete's Services tab and on the Billing page.
 */
import { useState } from 'react';
import { FileDown, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { useBilling } from '@/hooks/useBilling';
import { useOrgBranding } from '@/hooks/useOrgBranding';
import { cancelIssuedInvoice, downloadInvoicePdf, fetchIssuedDocument, invoiceErrorText } from '@/hooks/useInvoicing';
import { CreateInvoiceDialog } from '@/components/billing/CreateInvoiceDialog';
import type { Athlete } from '@/types/athlete';
import {
  INVOICE_STATUS_LABEL, PAYMENT_TERM_DAYS, formatMoney, invoiceDetail, invoiceStatus, isAutoInvoiceLabel, plusDays, todayStr,
  type BillingPackage, type InvoiceStatus, type PackageInvoice,
} from '@/utils/billing';

/** The client and package the invoice belongs to — needed to write it in the app */
export interface InvoiceContext { athlete: Athlete; pkg: BillingPackage }

const STATUS_CLASS: Record<InvoiceStatus, string> = {
  planned: 'bg-muted text-muted-foreground border-transparent',
  'to-invoice': 'bg-blue-100 text-blue-800 border-transparent',
  open: 'bg-amber-100 text-amber-800 border-transparent',
  overdue: 'bg-red-100 text-red-800 border-transparent',
  paid: 'bg-emerald-100 text-emerald-800 border-transparent',
};

export function InvoiceStatusBadge({ status }: { status: InvoiceStatus }) {
  return <Badge variant="outline" className={cn('font-normal', STATUS_CLASS[status])}>{INVOICE_STATUS_LABEL[status]}</Badge>;
}

type Mode = 'send' | 'pay' | 'edit';

function InvoiceEditor({ invoice, mode, onSave, onClose, onCancelIssued }: {
  invoice: PackageInvoice;
  mode: Mode;
  onSave: (next: PackageInvoice) => void;
  onClose: () => void;
  /** Written by the app: cancel it with a cancellation invoice (instead of "Set back to not sent") */
  onCancelIssued?: () => void;
}) {
  const issued = !!invoice.documentId;
  const today = todayStr();
  // The invoice's name is its number unless it is a generic one
  const [number, setNumber] = useState(invoice.number ?? (isAutoInvoiceLabel(invoice.label, '') ? '' : invoice.label));
  const [issuedAt, setIssuedAt] = useState(invoice.issuedAt ?? today);
  const [dueDate, setDueDate] = useState(invoice.dueDate ?? plusDays(invoice.issuedAt ?? today, PAYMENT_TERM_DAYS));
  const [paidAt, setPaidAt] = useState(invoice.paidAt ?? (mode === 'pay' ? today : ''));
  /** Sending: "Already paid" adds the payment in the same step */
  const [withPaid, setWithPaid] = useState(mode !== 'send' || !!invoice.paidAt);

  const save = () => {
    const next: PackageInvoice = { ...invoice };
    if (mode !== 'pay' && !issued) {
      if (number.trim()) next.number = number.trim(); else delete next.number;
      if (issuedAt) next.issuedAt = issuedAt; else delete next.issuedAt;
      if (dueDate) next.dueDate = dueDate; else delete next.dueDate;
    }
    if (withPaid) {
      if (paidAt) next.paidAt = paidAt; else delete next.paidAt;
    }
    onSave(next);
    onClose();
  };

  const unsend = () => {
    const next: PackageInvoice = { ...invoice };
    delete next.number; delete next.issuedAt; delete next.dueDate; delete next.paidAt;
    onSave(next);
    onClose();
  };

  return (
    <div className="space-y-3">
      {mode !== 'pay' && issued && (
        <p className="text-xs text-muted-foreground">
          {invoice.number} · written in the app — its number and dates can't be changed.
        </p>
      )}
      {mode !== 'pay' && !issued && (
        <>
          <div className="space-y-1">
            <Label className="text-xs">Invoice number</Label>
            <Input value={number} onChange={e => setNumber(e.target.value)} placeholder="e.g. RE-2027-001" autoFocus />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Invoice date</Label>
              <Input
                type="date"
                value={issuedAt}
                onChange={e => {
                  const v = e.target.value;
                  // The due date moves along while it is still the default term
                  if (v && dueDate === plusDays(issuedAt, PAYMENT_TERM_DAYS)) setDueDate(plusDays(v, PAYMENT_TERM_DAYS));
                  setIssuedAt(v);
                }}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Due</Label>
              <Input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} />
            </div>
          </div>
        </>
      )}
      {withPaid && (
        <div className="space-y-1">
          <Label className="text-xs">Paid on</Label>
          <Input type="date" value={paidAt} onChange={e => setPaidAt(e.target.value)} autoFocus={mode === 'pay'} />
        </div>
      )}
      <div className="flex items-center justify-between gap-2 pt-1">
        {mode === 'edit' && issued && onCancelIssued ? (
          <Button variant="link" size="sm" className="px-0 h-auto text-muted-foreground" onClick={() => { onClose(); onCancelIssued(); }}>
            Cancel invoice…
          </Button>
        ) : mode === 'edit' && !issued && (invoice.number || invoice.issuedAt) ? (
          <Button variant="link" size="sm" className="px-0 h-auto text-muted-foreground" onClick={unsend}>
            Set back to not sent
          </Button>
        ) : !withPaid ? (
          <Button variant="link" size="sm" className="px-0 h-auto text-muted-foreground" onClick={() => { setWithPaid(true); setPaidAt(today); }}>
            Already paid
          </Button>
        ) : <span />}
        <Button size="sm" onClick={save} disabled={mode === 'send' && !issuedAt}>Save</Button>
      </div>
    </div>
  );
}

/** Downloads the PDF of an issued invoice (or cancellation) */
export function InvoicePdfButton({ documentId, label }: { documentId: string; label?: string }) {
  const { toast } = useToast();
  const { branding } = useOrgBranding();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      await downloadInvoicePdf(await fetchIssuedDocument(documentId), branding);
    } catch (e) {
      toast({ title: 'The PDF could not be made', description: invoiceErrorText(e), variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };
  return label ? (
    <Button variant="link" size="sm" className="h-auto px-0 text-xs text-muted-foreground" onClick={download} disabled={busy}>{label}</Button>
  ) : (
    <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Download PDF" title="Download PDF" onClick={download} disabled={busy}>
      <FileDown className="h-3.5 w-3.5" />
    </Button>
  );
}

/** Confirms and issues the cancellation of an invoice written in the app; the package invoice can then be written again */
function CancelIssuedDialog({ context, invoice, onClose }: { context: InvoiceContext; invoice: PackageInvoice; onClose: () => void }) {
  const { toast } = useToast();
  const { updateInvoice } = useBilling();
  const { branding } = useOrgBranding();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!invoice.documentId) return;
    setBusy(true);
    try {
      const res = await cancelIssuedInvoice(context.athlete.id, invoice.documentId);
      const entry = { number: invoice.number ?? '', documentId: invoice.documentId, cancelNumber: res.number, cancelDocumentId: res.id };
      try {
        await updateInvoice(context.athlete.id, context.pkg.id, invoice.id, i => {
          const next: PackageInvoice = { ...i, cancelled: [...(i.cancelled ?? []), entry] };
          delete next.number; delete next.issuedAt; delete next.dueDate; delete next.paidAt; delete next.documentId;
          return next;
        });
      } catch (e) {
        toast({ title: `Cancellation ${res.number} issued — but the package was not updated`, description: e instanceof Error ? e.message : undefined, variant: 'destructive' });
      }
      toast({ title: `Invoice ${invoice.number} cancelled by ${res.number}` });
      onClose();
      await downloadInvoicePdf(res.document, branding).catch(() => undefined);
    } catch (e) {
      toast({ title: 'Not cancelled', description: invoiceErrorText(e), variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <AlertDialog open onOpenChange={o => { if (!o && !busy) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel invoice {invoice.number}?</AlertDialogTitle>
          <AlertDialogDescription>
            A cancellation invoice with its own number is issued and downloaded — send it to the client.
            The invoice stays on record; afterwards you can write this invoice again.
            {invoice.paidAt ? ' It has been paid: refund the amount or keep it for the new invoice.' : ''}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Keep it</AlertDialogCancel>
          <AlertDialogAction onClick={e => { e.preventDefault(); run(); }} disabled={busy}>
            {busy ? 'Cancelling…' : 'Issue cancellation'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The status badge, the next step and an edit button */
export function InvoiceActions({ invoice, onChange, compact = false, context }: {
  invoice: PackageInvoice;
  onChange: (next: PackageInvoice) => void;
  compact?: boolean;
  /** Given: the invoice can be written in the app ("Create invoice") */
  context?: InvoiceContext;
}) {
  const status = invoiceStatus(invoice);
  const [open, setOpen] = useState<Mode | null>(null);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const sent = !!(invoice.number || invoice.issuedAt);

  return (
    <>
      <Popover open={open !== null} onOpenChange={o => { if (!o) setOpen(null); }}>
        <PopoverAnchor asChild>
          <div className="flex items-center gap-1.5 shrink-0">
            {!compact && <InvoiceStatusBadge status={status} />}
            {!sent && context && <Button size="sm" className="h-7" onClick={() => setCreating(true)}>Create invoice</Button>}
            {!sent && !context && <Button variant="outline" size="sm" className="h-7" onClick={() => setOpen('send')}>Mark as sent</Button>}
            {sent && !invoice.paidAt && <Button variant="outline" size="sm" className="h-7" onClick={() => setOpen('pay')}>Mark as paid</Button>}
            {invoice.documentId && <InvoicePdfButton documentId={invoice.documentId} />}
            {sent && (
              <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Edit invoice" onClick={() => setOpen('edit')}>
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </PopoverAnchor>
        <PopoverContent align="end" className="w-72">
          {open && (
            <InvoiceEditor
              invoice={invoice}
              mode={open}
              onSave={onChange}
              onClose={() => setOpen(null)}
              onCancelIssued={context && invoice.documentId ? () => setCancelling(true) : undefined}
            />
          )}
        </PopoverContent>
      </Popover>
      {context && creating && (
        <CreateInvoiceDialog
          open
          onOpenChange={o => { if (!o) setCreating(false); }}
          athlete={context.athlete}
          pkg={context.pkg}
          invoice={invoice}
          onManual={() => { setCreating(false); setTimeout(() => setOpen('send'), 0); }}
        />
      )}
      {context && cancelling && <CancelIssuedDialog context={context} invoice={invoice} onClose={() => setCancelling(false)} />}
    </>
  );
}

export function InvoiceLine({ invoice, onChange, context }: { invoice: PackageInvoice; onChange: (next: PackageInvoice) => void; context?: InvoiceContext }) {
  return (
    <div className="py-1.5">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm">{invoice.label} · <span className="font-medium tabular-nums">{formatMoney(invoice.amount)}</span></div>
          <div className="text-xs text-muted-foreground truncate">{invoiceDetail(invoice)}</div>
        </div>
        <InvoiceActions invoice={invoice} onChange={onChange} context={context} />
      </div>
      {(invoice.cancelled ?? []).map(c => (
        <div key={c.cancelDocumentId} className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span>Cancelled:</span>
          <InvoicePdfButton documentId={c.documentId} label={c.number} />
          <span>by</span>
          <InvoicePdfButton documentId={c.cancelDocumentId} label={c.cancelNumber} />
        </div>
      ))}
    </div>
  );
}
