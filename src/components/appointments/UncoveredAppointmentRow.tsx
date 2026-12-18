/**
 * A charged appointment no package covers — to invoice on its own. "Mark as invoiced" keeps the
 * invoice number with it, and it leaves the list.
 */
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatDate, formatMoney, todayStr } from '@/utils/billing';
import { APPOINTMENT_STATUS_LABEL, type Appointment } from '@/utils/appointments';

export function UncoveredAppointmentRow({ appointment: a, price, name, onInvoiced }: {
  appointment: Appointment;
  /** Price list price (null: not in the price list) */
  price: number | null;
  /** Shown before the details (e.g. the client's name on the Billing page) */
  name?: ReactNode;
  /** Saves it (shows an error itself and rejects when not saved) */
  onInvoiced: (a: Appointment) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [number, setNumber] = useState('');
  const [saving, setSaving] = useState(false);

  const mark = async () => {
    setSaving(true);
    try {
      await onInvoiced({ ...a, invoiceNumber: number.trim() || '—', invoicedAt: todayStr() });
      setOpen(false);
      setNumber('');
    } catch {
      // Not saved — onInvoiced shows why; the popover stays open
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        {name}
        <div className={name ? 'text-xs text-muted-foreground truncate' : 'text-sm truncate'}>
          {a.serviceName} · {formatDate(a.date)}
          {a.status !== 'done' && <span className="text-muted-foreground"> · {APPOINTMENT_STATUS_LABEL[a.status]}</span>}
        </div>
      </div>
      <span className="text-sm tabular-nums shrink-0">{price === null ? '—' : formatMoney(price)}</span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className="h-8 shrink-0">Mark as invoiced</Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-64 space-y-2">
          <Input value={number} onChange={e => setNumber(e.target.value)} placeholder="Invoice number" autoFocus
            onKeyDown={e => { if (e.key === 'Enter') void mark(); }} />
          <Button size="sm" className="w-full" onClick={mark} disabled={saving}>{saving ? 'Saving…' : 'Mark as invoiced'}</Button>
        </PopoverContent>
      </Popover>
    </div>
  );
}
