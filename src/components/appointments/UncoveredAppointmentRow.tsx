/**
 * A charged appointment no package covers — to invoice on its own. "Discount" gives it a discount of
 * its own (% or €, no package needed); "Mark as invoiced" keeps the invoice number with it, and it
 * leaves the list.
 */
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { discountLabel, formatDate, formatMoney, moneyInput, parseMoney, todayStr, type PackageDiscount } from '@/utils/billing';
import { APPOINTMENT_STATUS_LABEL, appointmentDiscountAmount, type Appointment } from '@/utils/appointments';

export function UncoveredAppointmentRow({ appointment: a, price, name, onInvoiced, onDiscount }: {
  appointment: Appointment;
  /** Price list price (null: not in the price list) */
  price: number | null;
  /** Shown before the details (e.g. the client's name on the Billing page) */
  name?: ReactNode;
  /** Saves it (shows an error itself and rejects when not saved) */
  onInvoiced: (a: Appointment) => Promise<void>;
  /** Saves a changed discount (shows an error itself and rejects when not saved) */
  onDiscount?: (a: Appointment) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [number, setNumber] = useState('');
  const [saving, setSaving] = useState(false);
  const [discountOpen, setDiscountOpen] = useState(false);
  const [discountType, setDiscountType] = useState<PackageDiscount['type']>('percent');
  const [discountText, setDiscountText] = useState('');

  const discounted = price === null ? 0 : appointmentDiscountAmount(price, a.discount);
  const openDiscount = (next: boolean) => {
    if (next) {
      const d = a.discount;
      setDiscountType(d?.type ?? 'percent');
      setDiscountText(!d ? '' : d.type === 'amount' ? moneyInput(d.value) : String(d.value).replace('.', ','));
    }
    setDiscountOpen(next);
  };
  const parsedDiscount = (): number | null => {
    if (discountType === 'amount') return parseMoney(discountText);
    const n = Number(discountText.trim().replace(',', '.'));
    return discountText.trim() && Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : null;
  };
  const saveDiscount = async (remove = false) => {
    if (!onDiscount) return;
    const value = remove ? 0 : parsedDiscount() ?? 0;
    const { discount: _old, ...rest } = a;
    setSaving(true);
    try {
      await onDiscount(value > 0 ? { ...rest, discount: { type: discountType, value } } : rest);
      setDiscountOpen(false);
    } catch {
      // Not saved — onDiscount shows why; the popover stays open
    } finally {
      setSaving(false);
    }
  };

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
      {onDiscount && price !== null && (
        <Popover open={discountOpen} onOpenChange={openDiscount}>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="sm" className="h-8 shrink-0 text-muted-foreground">
              {a.discount ? `−${discountLabel(a.discount)}` : 'Discount'}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-64 space-y-2">
            <div className="flex gap-2">
              <Input value={discountText} onChange={e => setDiscountText(e.target.value)} inputMode="decimal" autoFocus
                aria-label={discountType === 'percent' ? 'Discount in percent' : 'Discount amount'}
                onKeyDown={e => { if (e.key === 'Enter') void saveDiscount(); }} />
              <Select value={discountType} onValueChange={v => setDiscountType(v as PackageDiscount['type'])}>
                <SelectTrigger className="w-16 shrink-0" aria-label="Percent or amount"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="percent">%</SelectItem>
                  <SelectItem value="amount">€</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex gap-2">
              {a.discount && (
                <Button variant="outline" size="sm" className="flex-1" onClick={() => saveDiscount(true)} disabled={saving}>Remove</Button>
              )}
              <Button size="sm" className="flex-1" onClick={() => saveDiscount()} disabled={saving}>{saving ? 'Saving…' : 'Apply'}</Button>
            </div>
          </PopoverContent>
        </Popover>
      )}
      <span className="text-sm tabular-nums shrink-0 text-right">
        {price === null ? '—' : discounted > 0 ? (
          <>
            <span className="text-xs text-muted-foreground line-through mr-1.5">{formatMoney(price)}</span>
            {formatMoney(price - discounted)}
          </>
        ) : formatMoney(price)}
      </span>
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
