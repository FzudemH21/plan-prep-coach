/**
 * Create or change a client's package: title, the period the app access covers, line items (from
 * the price list or free) and the invoices to send (one, or one per month).
 *
 * A line from the price list keeps the name, unit and price it was added with (what was agreed with
 * the client — later price list changes don't touch it); only its quantity and who delivers it change
 * here. Appointment services are attributed per appointment instead.
 */
import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CoachPicker } from '@/components/shared/CoachPicker';
import { useOrgCoaches } from '@/hooks/useOrgCoaches';
import {
  buildInvoices, discountAmount, formatMoney, moneyInput, newId, packageTotal, packageVat, parseMoney, teamFromIds, todayStr,
  usualTaxRate, type BillingPackage, type PackageDiscount, type PackageInvoice, type PackageItem, type PriceItem,
} from '@/utils/billing';

type PayMode = 'single' | 'monthly';

const isSent = (i: PackageInvoice) => !!(i.number || i.issuedAt || i.paidAt);

/** The package's invoices are still the calculated ones (or empty amounts) — they keep following the services */
function followsTotal(pkg: BillingPackage, mode: PayMode): boolean {
  if (pkg.invoices.some(isSent)) return false;
  if (pkg.invoices.every(i => i.amount === 0)) return true;
  const built = buildInvoices(packageTotal(pkg), mode, pkg.accessFrom, pkg.accessUntil);
  return built.length === pkg.invoices.length && built.every((b, n) =>
    b.amount === pkg.invoices[n].amount && b.issueOn === pkg.invoices[n].issueOn && b.label === pkg.invoices[n].label);
}

/** A money input that keeps what is typed until it leaves the field */
function MoneyInput({ cents, onChange, className }: { cents: number; onChange: (c: number) => void; className?: string }) {
  const [text, setText] = useState(moneyInput(cents));
  useEffect(() => { setText(t => (parseMoney(t) === cents ? t : moneyInput(cents))); }, [cents]);
  return (
    <Input
      inputMode="decimal"
      value={text}
      className={className}
      onChange={e => {
        setText(e.target.value);
        const v = parseMoney(e.target.value);
        if (v !== null) onChange(v);
      }}
      onBlur={() => setText(moneyInput(cents))}
    />
  );
}

/** A number input that can be emptied while typing (e.g. Backspace on "0"); the number is kept on leaving */
function NumberInput({ value, onChange, min = 0, max, className, ...rest }: {
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
  className?: string;
  placeholder?: string;
  autoFocus?: boolean;
  'aria-label'?: string;
}) {
  const show = (n: number) => String(n).replace('.', ',');
  const [text, setText] = useState(show(value));
  const parse = (t: string) => {
    const n = Number(t.trim().replace(',', '.'));
    return t.trim() && Number.isFinite(n) ? Math.min(max ?? Infinity, Math.max(min, n)) : null;
  };
  useEffect(() => { setText(t => (parse(t) === value ? t : show(value))); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Input
      {...rest}
      inputMode="decimal"
      value={text}
      className={className}
      onChange={e => {
        setText(e.target.value);
        const n = parse(e.target.value);
        onChange(n ?? min);
      }}
      onBlur={() => setText(show(value))}
    />
  );
}

export function PackageDialog({ open, onOpenChange, initial, prices, onSave }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The package to change; null = a new one */
  initial: BillingPackage | null;
  prices: PriceItem[];
  onSave: (pkg: BillingPackage) => Promise<void> | void;
}) {
  const [title, setTitle] = useState('');
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [items, setItems] = useState<PackageItem[]>([]);
  const [discount, setDiscount] = useState<PackageDiscount | undefined>();
  const [invoices, setInvoices] = useState<PackageInvoice[]>([]);
  const [payMode, setPayMode] = useState<PayMode>('single');
  /** Invoices changed by hand: no longer recalculated by themselves */
  const [customSchedule, setCustomSchedule] = useState(false);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const { coaches } = useOrgCoaches();

  useEffect(() => {
    if (!open) return;
    setTitle(initial?.title ?? '');
    setFrom(initial?.accessFrom ?? todayStr());
    setUntil(initial?.accessUntil ?? '');
    setItems(initial?.items ?? []);
    setDiscount(initial?.discount);
    setInvoices(initial?.invoices ?? []);
    const mode: PayMode = (initial?.invoices.length ?? 0) > 1 ? 'monthly' : 'single';
    setPayMode(mode);
    setCustomSchedule(!!initial && !followsTotal(initial, mode));
    setNote(initial?.note ?? '');
    setSaving(false);
  }, [open, initial]);

  const total = packageTotal({ items, discount });
  const vat = packageVat({ items, discount });
  const discounted = discountAmount({ items, discount });
  const anySent = invoices.some(isSent);

  // The invoices follow total, period and payment until changed by hand or one has been sent
  useEffect(() => {
    if (!open || customSchedule || anySent) return;
    setInvoices(buildInvoices(total, payMode, from, until));
  }, [open, customSchedule, anySent, total, payMode, from, until]);

  const invoiceSum = invoices.reduce((s, i) => s + i.amount, 0);
  const activePrices = useMemo(() => prices.filter(p => !p.archived), [prices]);
  const isAppointment = (item: PackageItem) => !!item.priceItemId && !!prices.find(p => p.id === item.priceItemId)?.appointment;
  // Who delivers what: only when the organization has several coaches (or it was set before)
  const showTeam = coaches.length > 1 || items.some(i => i.team?.length);
  const cols = showTeam ? 'grid-cols-[1fr_64px_170px_96px_32px]' : 'grid-cols-[1fr_64px_96px_32px]';

  const addItem = (p?: PriceItem) => setItems(prev => [...prev, {
    id: newId('item'),
    ...(p ? { priceItemId: p.id } : {}),
    name: p?.name ?? '',
    quantity: 1,
    unit: p?.unit ?? '',
    price: p?.price ?? 0,
    taxRate: p?.taxRate ?? usualTaxRate(prices),
  }]);
  const patchItem = (id: string, patch: Partial<PackageItem>) =>
    setItems(prev => prev.map(i => (i.id === id ? { ...i, ...patch } : i)));
  const patchInvoice = (id: string, patch: Partial<PackageInvoice>) => {
    setCustomSchedule(true);
    setInvoices(prev => prev.map(i => (i.id === id ? { ...i, ...patch } : i)));
  };

  const periodOk = !!from && !!until && until >= from;
  const canSave = periodOk && items.length > 0 && items.every(i => i.name.trim()) && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      await onSave({
        id: initial?.id ?? newId('pkg'),
        title: title.trim() || 'Package',
        accessFrom: from,
        accessUntil: until,
        items: items.map(({ team, ...i }) => ({
          ...i, name: i.name.trim(), unit: i.unit.trim(), ...(team?.length ? { team } : {}),
        })),
        ...(discount && discount.value > 0 ? { discount } : {}),
        invoices,
        ...(note.trim() ? { note: note.trim() } : {}),
        createdAt: initial?.createdAt ?? new Date().toISOString(),
      });
      onOpenChange(false);
    } catch {
      // Not saved: the dialog stays open (the caller shows why)
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{initial ? 'Edit package' : 'New package'}</DialogTitle>
        </DialogHeader>

        <div className="space-y-5">
          <div className="grid grid-cols-[1fr_auto_auto] gap-3 items-end">
            <div className="space-y-1.5">
              <Label>Title</Label>
              <Input value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Training plan Q1 2027" autoFocus={!initial} />
            </div>
            <div className="space-y-1.5">
              <Label>App access from</Label>
              <Input type="date" value={from} onChange={e => setFrom(e.target.value)} className="w-40" />
            </div>
            <div className="space-y-1.5">
              <Label>until</Label>
              <Input type="date" value={until} min={from || undefined} onChange={e => setUntil(e.target.value)} className="w-40" />
            </div>
          </div>

          {/* Line items */}
          <div className="space-y-2">
            <Label>Services</Label>
            {items.length > 0 && (
              <div className="rounded-md border divide-y">
                <div className={`grid ${cols} gap-2 px-2 py-1.5 text-xs text-muted-foreground`}>
                  <span>Service</span><span>Qty</span>{showTeam && <span>Delivered by</span>}<span className="text-right">Total</span><span />
                </div>
                {items.map(item => (
                  <div key={item.id} className={`grid ${cols} gap-2 px-2 py-1.5 items-center`}>
                    {item.priceItemId ? (
                      <div className="min-w-0 px-1">
                        <div className="text-sm truncate">{item.name}</div>
                        <div className="text-xs text-muted-foreground tabular-nums">{formatMoney(item.price)}{item.unit ? ` / ${item.unit}` : ''}</div>
                      </div>
                    ) : (
                      <div className="min-w-0 space-y-1">
                        <Input value={item.name} onChange={e => patchItem(item.id, { name: e.target.value })} placeholder="Service" className="h-8" />
                        <div className="flex gap-1">
                          <MoneyInput cents={item.price} onChange={c => patchItem(item.id, { price: c })} className="h-7 w-24 text-xs" />
                          <Input value={item.unit} onChange={e => patchItem(item.id, { unit: e.target.value })} placeholder="unit" className="h-7 w-24 text-xs" />
                        </div>
                      </div>
                    )}
                    <NumberInput
                      value={item.quantity} className="h-8" aria-label="Quantity"
                      onChange={n => patchItem(item.id, { quantity: n })}
                    />
                    {showTeam && (isAppointment(item) ? (
                      <span className="text-xs text-muted-foreground px-1">Per appointment</span>
                    ) : (
                      <CoachPicker
                        value={item.team?.map(m => m.id) ?? []}
                        known={item.team}
                        onChange={ids => patchItem(item.id, { team: teamFromIds(ids, coaches, item.team) })}
                        className="h-8"
                      />
                    ))}
                    <span className="text-sm text-right tabular-nums">{formatMoney(Math.round(item.quantity * item.price))}</span>
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Remove" onClick={() => setItems(prev => prev.filter(i => i.id !== item.id))}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
            {discount && (
              <div className="flex items-center gap-2 rounded-md border px-2 py-1.5">
                <span className="text-sm flex-1 px-1">Discount</span>
                {discount.type === 'percent' ? (
                  <NumberInput
                    value={discount.value} max={100} aria-label="Discount in percent"
                    onChange={n => setDiscount({ type: 'percent', value: n })}
                    className="h-8 w-20" autoFocus
                  />
                ) : (
                  <MoneyInput cents={discount.value} onChange={c => setDiscount({ type: 'amount', value: c })} className="h-8 w-24" />
                )}
                <Select value={discount.type} onValueChange={v => setDiscount({ type: v as PackageDiscount['type'], value: 0 })}>
                  <SelectTrigger className="h-8 w-16" aria-label="Percent or amount"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="percent">%</SelectItem>
                    <SelectItem value="amount">€</SelectItem>
                  </SelectContent>
                </Select>
                <span className="text-sm tabular-nums w-[96px] text-right">−{formatMoney(discounted)}</span>
                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Remove discount" onClick={() => setDiscount(undefined)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            )}
            <div className="flex items-center justify-between">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5"><Plus className="h-3.5 w-3.5" />Add service</Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-64">
                  {activePrices.map(p => (
                    <DropdownMenuItem key={p.id} onClick={() => addItem(p)} className="flex justify-between gap-3">
                      <span className="truncate">{p.name}</span>
                      <span className="text-xs text-muted-foreground tabular-nums shrink-0">{formatMoney(p.price)}{p.unit ? ` / ${p.unit}` : ''}</span>
                    </DropdownMenuItem>
                  ))}
                  {activePrices.length > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuItem onClick={() => addItem()}>Custom service</DropdownMenuItem>
                  {!discount && items.length > 0 && (
                    <DropdownMenuItem onClick={() => setDiscount({ type: 'percent', value: 0 })}>Discount</DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
              {items.length > 0 && (
                <div className="text-right">
                  <div className="text-sm font-semibold tabular-nums">{formatMoney(total)}</div>
                  {vat > 0 && <div className="text-xs text-muted-foreground tabular-nums">incl. {formatMoney(vat)} VAT</div>}
                </div>
              )}
            </div>
          </div>

          {/* Invoices */}
          {items.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <Label>Invoices</Label>
                <div className="flex items-center gap-2">
                  {customSchedule && !anySent && (
                    <Button variant="link" size="sm" className="h-auto px-0 text-xs" onClick={() => setCustomSchedule(false)}>
                      Recalculate
                    </Button>
                  )}
                  <Select value={payMode} disabled={anySent} onValueChange={v => { setPayMode(v as PayMode); setCustomSchedule(false); }}>
                    <SelectTrigger className="h-8 w-44"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="single">One invoice</SelectItem>
                      <SelectItem value="monthly">Monthly instalments</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="rounded-md border divide-y">
                {invoices.map(inv => (
                  <div key={inv.id} className="grid grid-cols-[1fr_160px_120px] gap-2 px-2 py-1.5 items-center">
                    <Input value={inv.label} disabled={isSent(inv)} onChange={e => patchInvoice(inv.id, { label: e.target.value })} className="h-8" />
                    <Input type="date" value={inv.issueOn} disabled={isSent(inv)} onChange={e => patchInvoice(inv.id, { issueOn: e.target.value })} className="h-8" aria-label="Send on" />
                    <MoneyInput cents={inv.amount} onChange={c => patchInvoice(inv.id, { amount: c })} className="h-8" />
                  </div>
                ))}
              </div>
              {invoiceSum !== total && (
                <p className="text-xs text-amber-700">
                  The invoices add up to {formatMoney(invoiceSum)} — the services to {formatMoney(total)}.
                </p>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <Label>Note</Label>
            <Textarea value={note} onChange={e => setNote(e.target.value)} rows={2} placeholder="Optional" />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={!canSave}>{saving ? 'Saving…' : 'Save package'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
