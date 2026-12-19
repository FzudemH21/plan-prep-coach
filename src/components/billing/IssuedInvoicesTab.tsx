/**
 * Billing → Invoices: every invoice and cancellation written in the app (hooks/useIssuedInvoices) —
 * filter by text (number, recipient, athlete, package), date, amount and status, download each PDF,
 * export the list as CSV for the tax advisor (test invoices are never exported).
 * Status comes from the package invoice (paid / due date) and from the cancellations.
 */
import { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { InvoicePdfButton } from '@/components/billing/InvoiceActions';
import { INVOICE_SQL, useIssuedInvoices, type IssuedInvoiceRow } from '@/hooks/useInvoicing';
import { getAthleteDisplayName, type Athlete } from '@/types/athlete';
import { formatDate, formatMoney, parseMoney, todayStr, type BillingData, type PackageInvoice } from '@/utils/billing';

type RowStatus = 'open' | 'overdue' | 'paid' | 'cancelled' | 'cancellation';

const STATUS_LABEL: Record<RowStatus, string> = {
  open: 'Open', overdue: 'Overdue', paid: 'Paid', cancelled: 'Cancelled', cancellation: 'Cancellation',
};
const STATUS_CLASS: Record<RowStatus, string> = {
  open: 'bg-amber-100 text-amber-800 border-transparent',
  overdue: 'bg-red-100 text-red-800 border-transparent',
  paid: 'bg-emerald-100 text-emerald-800 border-transparent',
  cancelled: 'bg-muted text-muted-foreground border-transparent',
  cancellation: 'bg-muted text-muted-foreground border-transparent',
};

interface Entry {
  row: IssuedInvoiceRow;
  status: RowStatus;
  recipient: string;
  athlete: string;
  pkgTitle: string;
  packageInvoice?: PackageInvoice;
  /** Its cancellation's number / the invoice a cancellation cancels */
  related?: string;
}

const csvMoney = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');
const csvCell = (v: string) => (/[";\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function IssuedInvoicesTab({ data, athletes }: { data: BillingData; athletes: Athlete[] }) {
  const { rows, status } = useIssuedInvoices();
  const [query, setQuery] = useState('');
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [minAmount, setMinAmount] = useState('');
  const [maxAmount, setMaxAmount] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | RowStatus>('all');
  const [withTests, setWithTests] = useState(true);
  const today = todayStr();

  const entries = useMemo((): Entry[] => {
    const names = new Map(athletes.map(a => [a.id, getAthleteDisplayName(a)]));
    const byId = new Map(rows.map(r => [r.id, r]));
    const cancelledBy = new Map(rows.filter(r => r.cancels).map(r => [r.cancels as string, r]));
    return rows.map(row => {
      const client = data.clients[row.athleteId];
      const pkg = client?.packages.find(p => p.id === row.packageId);
      const packageInvoice = pkg?.invoices.find(i => i.documentId === row.id);
      let st: RowStatus;
      let related: string | undefined;
      if (row.kind === 'cancellation') {
        st = 'cancellation';
        related = row.cancels ? byId.get(row.cancels)?.number ?? row.document?.cancelsNumber : row.document?.cancelsNumber;
      } else if (cancelledBy.has(row.id)) {
        st = 'cancelled';
        related = cancelledBy.get(row.id)?.number;
      } else if (packageInvoice?.paidAt) {
        st = 'paid';
      } else {
        const due = packageInvoice?.dueDate ?? row.document?.dueOn;
        st = due && due < today ? 'overdue' : 'open';
      }
      return {
        row,
        status: st,
        recipient: row.document?.recipient.name ?? '',
        athlete: names.get(row.athleteId) ?? '',
        pkgTitle: pkg?.title || row.document?.title || '',
        packageInvoice,
        related,
      };
    });
  }, [rows, data.clients, athletes, today]);

  const hasTests = entries.some(e => e.row.test);
  const min = minAmount.trim() ? parseMoney(minAmount) : null;
  const max = maxAmount.trim() ? parseMoney(maxAmount) : null;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter(e => {
      if (!withTests && e.row.test) return false;
      if (statusFilter !== 'all' && e.status !== statusFilter) return false;
      if (from && e.row.issuedOn < from) return false;
      if (until && e.row.issuedOn > until) return false;
      const amount = Math.abs(e.row.total);
      if (min !== null && amount < min) return false;
      if (max !== null && amount > max) return false;
      if (q && ![e.row.number, e.recipient, e.athlete, e.pkgTitle].some(x => x.toLowerCase().includes(q))) return false;
      return true;
    });
  }, [entries, query, from, until, min, max, statusFilter, withTests]);

  const real = shown.filter(e => !e.row.test);
  const sum = real.reduce((s, e) => s + e.row.total, 0);

  const exportCsv = () => {
    const head = ['Number', 'Date', 'Type', 'Recipient', 'Athlete', 'Package', 'Net', 'VAT', 'Gross', 'Due', 'Paid on', 'Status', 'Cancels / cancelled by'];
    const lines = real.map(e => {
      const doc = e.row.document;
      const vat = doc ? doc.taxes.reduce((s, x) => s + x.tax, 0) : 0;
      return [
        e.row.number, e.row.issuedOn, e.row.kind === 'cancellation' ? 'Cancellation' : 'Invoice',
        e.recipient, e.athlete, e.pkgTitle,
        csvMoney(e.row.total - vat), csvMoney(vat), csvMoney(e.row.total),
        e.row.kind === 'invoice' ? (e.packageInvoice?.dueDate ?? doc?.dueOn ?? '') : '',
        e.packageInvoice?.paidAt ?? '',
        STATUS_LABEL[e.status], e.related ?? '',
      ].map(v => csvCell(String(v))).join(';');
    });
    // BOM: Excel opens umlauts correctly
    const blob = new Blob(['﻿' + [head.join(';'), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Invoices_${from || 'all'}_${until || today}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (status === 'loading') return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (status === 'missing-sql') {
    return <p className="text-sm text-muted-foreground">Invoices need the SQL <span className="font-mono">{INVOICE_SQL}</span> — run it in Supabase first.</p>;
  }
  if (status === 'failed') return <p className="text-sm text-destructive">The invoices could not be loaded. Try again in a moment.</p>;

  return (
    <div className="space-y-4 max-w-5xl pr-2">
      <Card>
        <CardContent className="p-3 space-y-3">
          <div className="grid grid-cols-[minmax(0,1.6fr)_repeat(2,minmax(0,1fr))_repeat(2,6.5rem)_minmax(0,1fr)] gap-2 items-end">
            <div className="space-y-1">
              <Label className="text-xs">Search</Label>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input className="pl-8" value={query} onChange={e => setQuery(e.target.value)} placeholder="Number, recipient, package" />
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">From</Label>
              <Input type="date" value={from} onChange={e => setFrom(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Until</Label>
              <Input type="date" value={until} min={from || undefined} onChange={e => setUntil(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Min €</Label>
              <Input inputMode="decimal" value={minAmount} onChange={e => setMinAmount(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Max €</Label>
              <Input inputMode="decimal" value={maxAmount} onChange={e => setMaxAmount(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Status</Label>
              <Select value={statusFilter} onValueChange={v => setStatusFilter(v as 'all' | RowStatus)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  {(Object.keys(STATUS_LABEL) as RowStatus[]).map(k => <SelectItem key={k} value={k}>{STATUS_LABEL[k]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3">
            {hasTests ? (
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={withTests} onCheckedChange={setWithTests} />
                Show test invoices
              </label>
            ) : <span />}
            <Button variant="outline" size="sm" onClick={exportCsv} disabled={real.length === 0}>
              <Download className="h-4 w-4 mr-1.5" />Export CSV
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {shown.length === 0 ? (
            <p className="text-sm text-muted-foreground p-4">
              {rows.length === 0 ? 'No invoices written in the app yet — "Create invoice" on a package invoice.' : 'No invoices match the filters.'}
            </p>
          ) : (
            <div className="divide-y">
              <div className="grid grid-cols-[8.5rem_6rem_minmax(0,1.4fr)_minmax(0,1fr)_7rem_6.5rem_2rem] gap-3 px-3 py-2 text-xs text-muted-foreground">
                <span>Number</span><span>Date</span><span>Recipient</span><span>Package</span>
                <span className="text-right">Amount</span><span>Status</span><span />
              </div>
              {shown.map(e => (
                <div key={e.row.id} className="grid grid-cols-[8.5rem_6rem_minmax(0,1.4fr)_minmax(0,1fr)_7rem_6.5rem_2rem] gap-3 px-3 py-2 items-center text-sm">
                  <div className="min-w-0">
                    <div className="font-medium tabular-nums truncate">{e.row.number}</div>
                    {e.row.test && <Badge variant="outline" className="h-4 px-1 text-[10px] border-amber-400 text-amber-700">Test</Badge>}
                  </div>
                  <span className="tabular-nums">{formatDate(e.row.issuedOn)}</span>
                  <div className="min-w-0">
                    <div className="truncate">{e.recipient}</div>
                    {e.athlete && e.athlete !== e.recipient && <div className="text-xs text-muted-foreground truncate">{e.athlete}</div>}
                  </div>
                  <div className="min-w-0 truncate text-muted-foreground">{e.pkgTitle || '—'}</div>
                  <span className={cn('text-right tabular-nums', e.row.total < 0 && 'text-muted-foreground')}>{formatMoney(e.row.total)}</span>
                  <div className="min-w-0">
                    <Badge variant="outline" className={cn('font-normal', STATUS_CLASS[e.status])}>{STATUS_LABEL[e.status]}</Badge>
                    {e.related && (
                      <div className="text-xs text-muted-foreground truncate">{e.status === 'cancellation' ? `of ${e.related}` : `by ${e.related}`}</div>
                    )}
                  </div>
                  <InvoicePdfButton documentId={e.row.id} />
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
      {real.length > 0 && (
        <p className="px-1 text-xs text-muted-foreground">
          {real.length} {real.length === 1 ? 'document' : 'documents'} · total {formatMoney(sum)} (cancellations counted negative{hasTests ? ', test invoices not counted' : ''})
        </p>
      )}
    </div>
  );
}
