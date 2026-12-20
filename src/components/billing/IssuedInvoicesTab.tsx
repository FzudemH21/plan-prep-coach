/**
 * Billing → Invoices: every invoice and cancellation written in the app (hooks/useIssuedInvoices) —
 * filter by text (number, recipient, athlete, package), date, amount and status, download each PDF,
 * sort by any column header, export the list as CSV for the tax advisor (test invoices are never exported)
 * or download every listed PDF as one ZIP, in a folder per month (with the CSV).
 * Status comes from the package invoice (paid / due date) and from the cancellations.
 */
import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Download, FileArchive, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { InvoicePdfButton } from '@/components/billing/InvoiceActions';
import { useToast } from '@/hooks/use-toast';
import { useOrgBranding } from '@/hooks/useOrgBranding';
import {
  INVOICE_SQL, fetchIssuedDocument, invoiceFileName, renderInvoicePdf, saveBlob, useIssuedInvoices, type IssuedInvoiceRow,
} from '@/hooks/useInvoicing';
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

type SortKey = 'number' | 'date' | 'recipient' | 'package' | 'amount' | 'status';
const STATUS_ORDER: Record<RowStatus, number> = { overdue: 0, open: 1, paid: 2, cancelled: 3, cancellation: 4 };
const byText = (a: string, b: string) => a.localeCompare(b, 'de', { numeric: true, sensitivity: 'base' });
const COMPARE: Record<SortKey, (a: Entry, b: Entry) => number> = {
  number: (a, b) => byText(a.row.number, b.row.number),
  date: (a, b) => a.row.issuedOn.localeCompare(b.row.issuedOn) || byText(a.row.number, b.row.number),
  recipient: (a, b) => byText(a.recipient, b.recipient),
  package: (a, b) => byText(a.pkgTitle, b.pkgTitle),
  amount: (a, b) => a.row.total - b.row.total,
  status: (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status],
};
const COLUMNS: { key: SortKey; label: string; right?: boolean }[] = [
  { key: 'number', label: 'Number' }, { key: 'date', label: 'Date' }, { key: 'recipient', label: 'Recipient' },
  { key: 'package', label: 'Package' }, { key: 'amount', label: 'Amount', right: true }, { key: 'status', label: 'Status' },
];
const GRID = 'grid grid-cols-[8.5rem_6rem_minmax(0,1.4fr)_minmax(0,1fr)_7rem_6.5rem_2rem] gap-3 px-3';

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
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'date', desc: true });
  /** ZIP being built: how many PDFs are done */
  const [zipping, setZipping] = useState<{ done: number; total: number } | null>(null);
  const { branding } = useOrgBranding();
  const { toast } = useToast();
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
    const list = entries.filter(e => {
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
    const cmp = COMPARE[sort.key];
    // Ties: newest first
    return list.sort((a, b) => (sort.desc ? -cmp(a, b) : cmp(a, b)) || -COMPARE.date(a, b));
  }, [entries, query, from, until, min, max, statusFilter, withTests, sort]);

  const sortBy = (key: SortKey) =>
    setSort(prev => (prev.key === key ? { key, desc: !prev.desc } : { key, desc: key === 'date' || key === 'amount' }));

  const real = shown.filter(e => !e.row.test);
  const sum = real.reduce((s, e) => s + e.row.total, 0);

  const csvText = () => {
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
    return '﻿' + [head.join(';'), ...lines].join('\r\n');
  };
  const baseName = `Invoices_${from || 'all'}_${until || today}`;

  const exportCsv = () => saveBlob(new Blob([csvText()], { type: 'text/csv;charset=utf-8' }), `${baseName}.csv`);

  /** Every listed PDF in one ZIP: a folder per month (2026-12/…), the CSV next to them */
  const downloadZip = async () => {
    const list = [...shown].sort((a, b) => COMPARE.date(a, b));
    setZipping({ done: 0, total: list.length });
    try {
      const { zipSync, strToU8 } = await import('fflate');
      const files: Record<string, Uint8Array> = {};
      for (const [n, e] of list.entries()) {
        const doc = e.row.document ?? await fetchIssuedDocument(e.row.id);
        const blob = await renderInvoicePdf(doc, branding);
        const folder = `${e.row.test ? 'Test/' : ''}${e.row.issuedOn.slice(0, 7)}`;
        let path = `${folder}/${invoiceFileName(doc)}`;
        if (files[path]) path = path.replace(/\.pdf$/, `_${e.row.id.slice(0, 6)}.pdf`);
        files[path] = new Uint8Array(await blob.arrayBuffer());
        setZipping({ done: n + 1, total: list.length });
      }
      if (real.length > 0) files[`${baseName}.csv`] = strToU8(csvText());
      // PDFs are compressed already
      const zip = zipSync(files, { level: 0 });
      saveBlob(new Blob([zip], { type: 'application/zip' }), `${baseName}.zip`);
    } catch (err) {
      toast({ title: 'The ZIP could not be created', description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
    } finally {
      setZipping(null);
    }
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
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={exportCsv} disabled={real.length === 0}>
                <Download className="h-4 w-4 mr-1.5" />Export CSV
              </Button>
              <Button variant="outline" size="sm" onClick={downloadZip} disabled={shown.length === 0 || !!zipping}>
                <FileArchive className="h-4 w-4 mr-1.5" />
                {zipping ? `Preparing ${zipping.done}/${zipping.total}…` : `Download PDFs (${shown.length})`}
              </Button>
            </div>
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
              <div className={cn(GRID, 'py-2 text-xs text-muted-foreground')}>
                {COLUMNS.map(c => {
                  const active = sort.key === c.key;
                  const Arrow = sort.desc ? ArrowDown : ArrowUp;
                  return (
                    <button
                      key={c.key}
                      type="button"
                      onClick={() => sortBy(c.key)}
                      className={cn('flex items-center gap-1 hover:text-foreground', c.right && 'justify-end', active && 'text-foreground font-medium')}
                      aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}
                    >
                      {c.label}
                      {active && <Arrow className="h-3 w-3" />}
                    </button>
                  );
                })}
                <span />
              </div>
              {shown.map(e => (
                <div key={e.row.id} className={cn(GRID, 'py-2 items-center text-sm')}>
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
