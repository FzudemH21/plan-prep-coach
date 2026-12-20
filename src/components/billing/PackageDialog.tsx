/**
 * Create or change a client's package: title, the period the app access covers, line items (from
 * the price list or free) and the invoices to send (one, or one per month).
 *
 * A line from the price list keeps the name, unit and price it was added with (what was agreed with
 * the client — later price list changes don't touch it); only its quantity and who delivers it change
 * here. Appointment services are attributed per appointment instead.
 *
 * Closing it by clicking outside (or Esc / ×) saves it when something was changed and it is complete;
 * otherwise what was entered is kept as a draft and comes back when it is opened again. Nothing
 * changed: it just closes. Only "Cancel" discards.
 *
 * 2026-12-11: opening it once showed (and, on clicking outside, saved) the invoices of the package
 * opened before — the recalculation ran with the previous package's values in the same render as
 * the loading. It now waits until the package is loaded (`loadedKey`), and a save that would drop a
 * sent or paid invoice is refused.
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
import { Switch } from '@/components/ui/switch';
import { CoachPicker } from '@/components/shared/CoachPicker';
import { useOrgCoaches } from '@/hooks/useOrgCoaches';
import { useToast } from '@/hooks/use-toast';
import { isAppointmentLine } from '@/utils/coachRevenue';
import { addMonths, format, parseISO } from 'date-fns';
import {
  buildInvoices, discountAmount, formatMoney, hasAccessPeriod, invoiceLabel, invoicesFollowTotal, isSentInvoice, moneyInput, newId, packageTotal,
  packageVat, parseMoney, relabelInvoices, teamFromIds, todayStr, withCurrentTax,
  usualTaxRate, type BillingPackage, type PackageDiscount, type PackageInvoice, type PackageItem, type PriceItem,
} from '@/utils/billing';

type PayMode = 'single' | 'monthly';

interface Draft {
  title: string; withAccess: boolean; from: string; until: string; items: PackageItem[]; discount?: PackageDiscount;
  invoices: PackageInvoice[]; payMode: PayMode; customSchedule: boolean; note: string;
}
/** Unfinished packages closed by clicking outside (per client and package, until the page reloads) */
const drafts = new Map<string, Draft>();

const isSent = isSentInvoice;
const followsTotal = invoicesFollowTotal;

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

export function PackageDialog({ open, onOpenChange, initial, prices, onSave, draftKey = '' }: {
  open: boolean;
  /** Whose package (keeps unfinished ones apart) */
  draftKey?: string;
  onOpenChange: (open: boolean) => void;
  /** The package to change; null = a new one */
  initial: BillingPackage | null;
  prices: PriceItem[];
  onSave: (pkg: BillingPackage) => Promise<void> | void;
}) {
  const [title, setTitle] = useState('');
  /** App access for a period — off: the package only counts its services (e.g. a prescription's sessions) */
  const [withAccess, setWithAccess] = useState(true);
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
  /** Changed by the coach since it was opened (clicking outside only saves then) */
  const [dirty, setDirty] = useState(false);
  /** The package whose values the state holds — the invoices are only recalculated once it is loaded */
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const { coaches } = useOrgCoaches();
  const { toast } = useToast();
  const key = `${draftKey}:${initial?.id ?? 'new'}`;

  useEffect(() => {
    if (!open) { setLoadedKey(null); return; }
    setSaving(false);
    setLoadedKey(key);
    const draft = drafts.get(key);
    if (draft) {
      setTitle(draft.title); setWithAccess(draft.withAccess); setFrom(draft.from); setUntil(draft.until); setItems(draft.items);
      setDiscount(draft.discount); setInvoices(draft.invoices); setPayMode(draft.payMode);
      setCustomSchedule(draft.customSchedule); setNote(draft.note);
      setDirty(true);
      return;
    }
    setDirty(false);
    setTitle(initial?.title ?? '');
    setWithAccess(initial ? hasAccessPeriod(initial) : true);
    setFrom(initial?.accessFrom || todayStr());
    setUntil(initial?.accessUntil ?? '');
    // VAT rates as in the price list now (saved with the package)
    setItems(withCurrentTax(initial?.items ?? [], prices));
    setDiscount(initial?.discount);
    // Names the app gave follow the invoice number (also older ones like "Invoice")
    setInvoices(relabelInvoices(initial?.invoices ?? [], initial?.title ?? '', initial?.title ?? ''));
    const mode: PayMode = (initial?.invoices.length ?? 0) > 1 && (!initial || hasAccessPeriod(initial)) ? 'monthly' : 'single';
    setPayMode(mode);
    setCustomSchedule(!!initial && !followsTotal(initial, mode));
    setNote(initial?.note ?? '');
    // Only when it opens (or another package is opened)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial, draftKey]);

  const total = packageTotal({ items, discount });
  const vat = packageVat({ items, discount });
  const discounted = discountAmount({ items, discount });
  const anySent = invoices.some(isSent);
  // Without app access: no period — one invoice (or instalments by hand)
  const periodFrom = withAccess ? from : '';
  const periodUntil = withAccess ? until : '';
  const mode: PayMode = withAccess ? payMode : 'single';

  // The invoices follow total, period and payment until changed by hand or one has been sent.
  // Not in the render that loads the package: there the values are still the previous package's.
  useEffect(() => {
    if (!open || loadedKey !== key || customSchedule || anySent) return;
    // Invoices cancelled before keep their history (the cancelled invoice and its cancellation)
    setInvoices(prev => buildInvoices(total, mode, periodFrom, periodUntil, title)
      .map((inv, n) => (prev[n]?.cancelled ? { ...inv, cancelled: prev[n].cancelled } : inv)));
  }, [open, loadedKey, key, customSchedule, anySent, total, mode, periodFrom, periodUntil, title]);

  const editDiscount = (next: PackageDiscount | undefined) => { setDirty(true); setDiscount(next); };

  /** The package's name (printed on its invoices; numbers come from the app when an invoice is created) — the invoices' names follow it */
  const changeTitle = (next: string) => {
    setDirty(true);
    setInvoices(prev => relabelInvoices(prev, title, next));
    setTitle(next);
  };

  const invoiceSum = invoices.reduce((s, i) => s + i.amount, 0);
  const activePrices = useMemo(() => prices.filter(p => !p.archived), [prices]);
  const isAppointment = (item: PackageItem) => isAppointmentLine(item, prices);
  // Who delivers what: only when the organization has several coaches (or it was set before)
  const showTeam = coaches.length > 1 || items.some(i => i.team?.length);
  const cols = showTeam ? 'grid-cols-[1fr_64px_170px_96px_32px]' : 'grid-cols-[1fr_64px_96px_32px]';

  const addItem = (p?: PriceItem) => { setDirty(true); setItems(prev => [...prev, {
    id: newId('item'),
    ...(p ? { priceItemId: p.id } : {}),
    name: p?.name ?? '',
    quantity: 1,
    unit: p?.unit ?? '',
    price: p?.price ?? 0,
    taxRate: p?.taxRate ?? usualTaxRate(prices),
  }]); };
  const patchItem = (id: string, patch: Partial<PackageItem>) => {
    setDirty(true);
    setItems(prev => prev.map(i => {
      if (i.id !== id) return i;
      const next = { ...i, ...patch };
      // A line from the calendar changed by hand: from now on it stays as entered
      if (next.appointmentIds && (next.quantity !== i.quantity || next.price !== i.price)) delete next.appointmentIds;
      return next;
    }));
  };
  /**
   * Another instalment by hand, a month after the last one: what the invoices don't cover yet — or,
   * when they cover everything, the amount not sent yet shared equally with the unsent instalments
   */
  const addInvoice = () => {
    setDirty(true);
    setCustomSchedule(true);
    setInvoices(prev => {
      const last = prev[prev.length - 1];
      const issueOn = last?.issueOn ? format(addMonths(parseISO(`${last.issueOn}T12:00:00`), 1), 'yyyy-MM-dd') : (periodFrom || todayStr());
      const added: PackageInvoice = { id: newId('inv'), label: invoiceLabel(title, prev.length, prev.length + 1), amount: 0, issueOn };
      const remaining = total - prev.reduce((sum, i) => sum + i.amount, 0);
      if (remaining > 0) return relabelInvoices([...prev, { ...added, amount: remaining }], title, title);
      const pool = Math.max(0, total - prev.filter(isSent).reduce((sum, i) => sum + i.amount, 0));
      const unsent = prev.filter(i => !isSent(i)).length + 1;
      const base = Math.floor(pool / unsent);
      let first = true;
      const share = () => { const amount = base + (first ? pool - base * unsent : 0); first = false; return amount; };
      return relabelInvoices([...prev.map(i => (isSent(i) ? i : { ...i, amount: share() })), { ...added, amount: share() }], title, title);
    });
  };
  const removeInvoice = (id: string) => {
    setDirty(true);
    setCustomSchedule(true);
    setInvoices(prev => relabelInvoices(prev.filter(i => i.id !== id), title, title));
  };
  const patchInvoice = (id: string, patch: Partial<PackageInvoice>) => {
    setDirty(true);
    setCustomSchedule(true);
    setInvoices(prev => prev.map(i => (i.id === id ? { ...i, ...patch } : i)));
  };

  const periodOk = !withAccess || (!!from && !!until && until >= from);
  const canSave = periodOk && items.length > 0 && items.every(i => i.name.trim()) && !saving;

  const save = async () => {
    if (!canSave) return;
    // Sent / paid invoices can't be removed here — if one is missing, something went wrong: don't save
    const lost = (initial?.invoices ?? []).filter(i => isSent(i) && !invoices.some(n => n.id === i.id));
    if (lost.length > 0) {
      toast({
        title: 'Not saved',
        description: `${lost.map(i => i.label).join(', ')} would be lost (already sent or paid). Close with Cancel and open the package again.`,
        variant: 'destructive',
      });
      return;
    }
    setSaving(true);
    try {
      await onSave({
        id: initial?.id ?? newId('pkg'),
        title: title.trim() || 'Package',
        accessFrom: periodFrom,
        accessUntil: periodUntil,
        items: items.map(({ team, ...i }) => ({
          ...i, name: i.name.trim(), unit: i.unit.trim(), ...(team?.length ? { team } : {}),
        })),
        ...(discount && discount.value > 0 ? { discount } : {}),
        invoices,
        ...(note.trim() ? { note: note.trim() } : {}),
        createdAt: initial?.createdAt ?? new Date().toISOString(),
      });
      drafts.delete(key);
      onOpenChange(false);
    } catch {
      // Not saved: the dialog stays open (the caller shows why)
    } finally {
      setSaving(false);
    }
  };

  /** Cancel: what was entered is dropped */
  const discard = () => { drafts.delete(key); onOpenChange(false); };

  /** Clicked outside / Esc / ×: saved when complete, else kept as a draft */
  const dismiss = () => {
    if (saving) return;
    // Nothing changed: just close (never save what was only shown)
    if (!dirty) { onOpenChange(false); return; }
    if (canSave) { void save(); return; }
    const entered = !!initial || !!title.trim() || items.length > 0 || !!note.trim();
    if (entered) {
      drafts.set(key, { title, withAccess, from, until, items, discount, invoices, payMode, customSchedule, note });
      toast({ title: 'Package not complete yet', description: 'What you entered is kept — open it again to finish.' });
    }
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={o => { if (o) onOpenChange(true); else dismiss(); }}>
      <DialogContent className="max-w-2xl max-h-[90dvh] flex flex-col gap-0 p-0">
        <DialogHeader className="shrink-0 px-6 pt-6 pb-3">
          <DialogTitle>{initial ? 'Edit package' : 'New package'}</DialogTitle>
        </DialogHeader>
        <div className="flex-1 min-h-0 overflow-y-auto space-y-4 px-6 pt-1 pb-5">
          <div className="space-y-5">
            <div className="grid grid-cols-[1fr_auto] gap-3 items-end">
              <div className="space-y-1.5">
                <Label>Name</Label>
                <Input value={title} onChange={e => changeTitle(e.target.value)} placeholder="e.g. Knee rehab, Online coaching Q1" autoFocus={!initial} />
              </div>
              <label className="flex h-10 items-center gap-2 text-sm cursor-pointer">
                <Switch checked={withAccess} onCheckedChange={v => { setDirty(true); setWithAccess(v); }} />
                App access
              </label>
            </div>
            {withAccess && (
              <div className="grid grid-cols-[auto_auto] justify-start gap-3">
                <div className="space-y-1.5">
                  <Label>App access from</Label>
                  <Input type="date" value={from} onChange={e => { setDirty(true); setFrom(e.target.value); }} className="w-40" />
                </div>
                <div className="space-y-1.5">
                  <Label>until</Label>
                  <Input type="date" value={until} min={from || undefined} onChange={e => { setDirty(true); setUntil(e.target.value); }} className="w-40" />
                </div>
              </div>
            )}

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
                          <div className="text-xs text-muted-foreground tabular-nums">
                            {formatMoney(item.price)}{item.unit ? ` / ${item.unit}` : ''}{item.appointmentIds ? ' · from the calendar' : ''}
                          </div>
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
                      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Remove" onClick={() => { setDirty(true); setItems(prev => prev.filter(i => i.id !== item.id)); }}>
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
                      onChange={n => editDiscount({ type: 'percent', value: n })}
                      className="h-8 w-20" autoFocus
                    />
                  ) : (
                    <MoneyInput cents={discount.value} onChange={c => editDiscount({ type: 'amount', value: c })} className="h-8 w-24" />
                  )}
                  <Select value={discount.type} onValueChange={v => editDiscount({ type: v as PackageDiscount['type'], value: 0 })}>
                    <SelectTrigger className="h-8 w-16" aria-label="Percent or amount"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="percent">%</SelectItem>
                      <SelectItem value="amount">€</SelectItem>
                    </SelectContent>
                  </Select>
                  <span className="text-sm tabular-nums w-[96px] text-right">−{formatMoney(discounted)}</span>
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Remove discount" onClick={() => editDiscount(undefined)}>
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
                  </DropdownMenuContent>
                </DropdownMenu>
                {!discount && items.length > 0 && (
                  <Button variant="ghost" size="sm" className="gap-1.5 mr-auto ml-1 text-muted-foreground" onClick={() => editDiscount({ type: 'percent', value: 0 })}>
                    <Plus className="h-3.5 w-3.5" />Add discount
                  </Button>
                )}
                {items.length > 0 && (
                  <div className="text-right">
                    <div className="text-sm font-semibold tabular-nums">{formatMoney(total)}</div>
                    <div className="text-xs text-muted-foreground tabular-nums">incl. {formatMoney(vat)} VAT</div>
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
                      <Button variant="link" size="sm" className="h-auto px-0 text-xs" onClick={() => { setDirty(true); setCustomSchedule(false); }}>
                        Recalculate
                      </Button>
                    )}
                    {withAccess && <Select value={payMode} disabled={anySent} onValueChange={v => { setDirty(true); setPayMode(v as PayMode); setCustomSchedule(false); }}>
                      <SelectTrigger className="h-8 w-44"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="single">One invoice</SelectItem>
                        <SelectItem value="monthly">Monthly instalments</SelectItem>
                      </SelectContent>
                    </Select>}
                  </div>
                </div>
                <div className="rounded-md border divide-y">
                  {invoices.map(inv => (
                    <div key={inv.id} className="grid grid-cols-[1fr_160px_120px_32px] gap-2 px-2 py-1.5 items-center">
                      <Input value={inv.label} disabled={isSent(inv)} onChange={e => patchInvoice(inv.id, { label: e.target.value })} className="h-8" />
                      <Input type="date" value={inv.issueOn} disabled={isSent(inv)} onChange={e => patchInvoice(inv.id, { issueOn: e.target.value })} className="h-8" aria-label="Send on" />
                      <MoneyInput cents={inv.amount} onChange={c => patchInvoice(inv.id, { amount: c })} className="h-8" />
                      {!isSent(inv) && invoices.length > 1 ? (
                        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Remove instalment" onClick={() => removeInvoice(inv.id)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      ) : <span />}
                    </div>
                  ))}
                </div>
                <Button variant="outline" size="sm" className="gap-1.5" onClick={addInvoice}>
                  <Plus className="h-3.5 w-3.5" />Add instalment
                </Button>
                {invoiceSum !== total && (
                  <p className="text-xs text-amber-700">
                    The invoices add up to {formatMoney(invoiceSum)} — the services to {formatMoney(total)}.
                  </p>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <Label>Note</Label>
              <Textarea value={note} onChange={e => { setDirty(true); setNote(e.target.value); }} rows={2} placeholder="Optional" />
            </div>
          </div>
        </div>

        <DialogFooter className="shrink-0 border-t px-6 py-4">
          <Button variant="outline" onClick={discard}>Cancel</Button>
          <Button onClick={save} disabled={!canSave}>{saving ? 'Saving…' : 'Save package'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
