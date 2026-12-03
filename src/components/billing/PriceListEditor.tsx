/**
 * The organization's price list — the building blocks a package is put together from. Changing a
 * price here doesn't change packages that already use it (they keep their own copy).
 */
import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { DEFAULT_TAX_RATE, moneyInput, newId, parseMoney, type PriceItem } from '@/utils/billing';

interface Row { id: string; name: string; unit: string; price: string; taxRate: string }

const toRow = (p: PriceItem): Row => ({ id: p.id, name: p.name, unit: p.unit, price: moneyInput(p.price), taxRate: String(p.taxRate) });

export function PriceListEditor({ prices, onSave }: { prices: PriceItem[]; onSave: (prices: PriceItem[]) => Promise<void> }) {
  const { toast } = useToast();
  const [rows, setRows] = useState<Row[]>(() => prices.map(toRow));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  // Changes by another coach show as long as nothing is being edited here
  useEffect(() => { if (!dirty) setRows(prices.map(toRow)); }, [prices, dirty]);

  const patch = (id: string, p: Partial<Row>) => {
    setDirty(true);
    setRows(prev => prev.map(r => (r.id === id ? { ...r, ...p } : r)));
  };

  const invalid = rows.some(r => !r.name.trim() || parseMoney(r.price) === null || !Number.isFinite(Number(r.taxRate)));

  const save = async () => {
    if (invalid) return;
    setSaving(true);
    try {
      await onSave(rows.map(r => ({
        id: r.id,
        name: r.name.trim(),
        unit: r.unit.trim(),
        price: parseMoney(r.price) ?? 0,
        taxRate: Number(r.taxRate),
      })));
      setDirty(false);
      toast({ title: 'Price list saved' });
    } catch (err) {
      toast({ title: 'Not saved', description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 max-w-3xl">
      {rows.length > 0 ? (
        <div className="rounded-md border divide-y">
          <div className="grid grid-cols-[1fr_120px_120px_72px_36px] gap-2 px-3 py-2 text-xs text-muted-foreground">
            <span>Service</span><span>Unit</span><span>Price (gross)</span><span>VAT %</span><span />
          </div>
          {rows.map(r => (
            <div key={r.id} className="grid grid-cols-[1fr_120px_120px_72px_36px] gap-2 px-3 py-1.5 items-center">
              <Input value={r.name} onChange={e => patch(r.id, { name: e.target.value })} placeholder="e.g. Personal training" className="h-8" />
              <Input value={r.unit} onChange={e => patch(r.id, { unit: e.target.value })} placeholder="session" className="h-8" />
              <Input value={r.price} inputMode="decimal" onChange={e => patch(r.id, { price: e.target.value })} className="h-8" />
              <Input value={r.taxRate} inputMode="numeric" onChange={e => patch(r.id, { taxRate: e.target.value })} className="h-8" />
              <Button
                variant="ghost" size="icon" className="h-8 w-8" aria-label="Remove"
                onClick={() => { setDirty(true); setRows(prev => prev.filter(x => x.id !== r.id)); }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground py-4">No prices yet.</p>
      )}
      <div className="flex items-center justify-between">
        <Button
          variant="outline" size="sm" className="gap-1.5"
          onClick={() => { setDirty(true); setRows(prev => [...prev, { id: newId('price'), name: '', unit: '', price: '0,00', taxRate: String(DEFAULT_TAX_RATE) }]); }}
        >
          <Plus className="h-3.5 w-3.5" />Add price
        </Button>
        {dirty && (
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => { setRows(prices.map(toRow)); setDirty(false); }}>Discard</Button>
            <Button size="sm" onClick={save} disabled={invalid || saving}>{saving ? 'Saving…' : 'Save price list'}</Button>
          </div>
        )}
      </div>
    </div>
  );
}
