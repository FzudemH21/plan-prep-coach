/**
 * One invoice of a package: status and the steps "Mark as sent" (number, dates) → "Mark as paid"
 * ("Already paid" while sending does both at once).
 * Used in the athlete's Services tab and on the Billing page.
 */
import { useState, type ReactNode } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import {
  INVOICE_STATUS_LABEL, PAYMENT_TERM_DAYS, formatMoney, invoiceDetail, invoiceStatus, isAutoInvoiceLabel, plusDays, todayStr,
  type InvoiceStatus, type PackageInvoice,
} from '@/utils/billing';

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

function InvoiceEditor({ invoice, mode, onSave, onClose }: {
  invoice: PackageInvoice;
  mode: Mode;
  onSave: (next: PackageInvoice) => void;
  onClose: () => void;
}) {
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
    if (mode !== 'pay') {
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
      {mode !== 'pay' && (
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
        {mode === 'edit' && (invoice.number || invoice.issuedAt) ? (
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

/** The status badge, the next step and an edit button */
export function InvoiceActions({ invoice, onChange, compact = false }: {
  invoice: PackageInvoice;
  onChange: (next: PackageInvoice) => void;
  compact?: boolean;
}) {
  const status = invoiceStatus(invoice);
  const [open, setOpen] = useState<Mode | null>(null);
  const sent = !!(invoice.number || invoice.issuedAt);

  const popover = (mode: Mode, trigger: ReactNode) => (
    <Popover open={open === mode} onOpenChange={o => setOpen(o ? mode : null)}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        {open === mode && <InvoiceEditor invoice={invoice} mode={mode} onSave={onChange} onClose={() => setOpen(null)} />}
      </PopoverContent>
    </Popover>
  );

  return (
    <div className="flex items-center gap-1.5 shrink-0">
      {!compact && <InvoiceStatusBadge status={status} />}
      {!sent && popover('send', <Button variant="outline" size="sm" className="h-7">Mark as sent</Button>)}
      {sent && !invoice.paidAt && popover('pay', <Button variant="outline" size="sm" className="h-7">Mark as paid</Button>)}
      {sent && popover('edit',
        <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Edit invoice">
          <Pencil className="h-3.5 w-3.5" />
        </Button>,
      )}
    </div>
  );
}

export function InvoiceLine({ invoice, onChange }: { invoice: PackageInvoice; onChange: (next: PackageInvoice) => void }) {
  return (
    <div className="flex items-center gap-3 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="text-sm">{invoice.label} · <span className="font-medium tabular-nums">{formatMoney(invoice.amount)}</span></div>
        <div className="text-xs text-muted-foreground truncate">{invoiceDetail(invoice)}</div>
      </div>
      <InvoiceActions invoice={invoice} onChange={onChange} />
    </div>
  );
}
