/**
 * Coach Profile → Organization → Invoices: what every invoice the app writes needs (business name,
 * address, tax number or VAT ID, small business or not), plus contact and bank details for the
 * footer, and how invoices are numbered. Changed by the owner (or a coach without an organization);
 * every coach of the organization writes invoices with it. Data: hooks/useInvoicing.
 */
import { useEffect, useMemo, useState } from 'react';
import { Receipt } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { useOrgBranding } from '@/hooks/useOrgBranding';
import { useBilling } from '@/hooks/useBilling';
import { INVOICE_SQL, INVOICE_TEST_SQL, deleteTestInvoices, testModeReady, useInvoiceSettings, useIssuedInvoices } from '@/hooks/useInvoicing';
import { formatInvoiceNumber, missingIssuerFields, type InvoiceSettings } from '@/utils/invoiceDocument';

export function InvoiceSettingsCard() {
  const { toast } = useToast();
  const inv = useInvoiceSettings();
  const { businessName } = useOrgBranding();
  const [draft, setDraft] = useState<InvoiceSettings>(inv.settings);
  const [nextNumber, setNextNumber] = useState('');
  const [saving, setSaving] = useState(false);
  const issued = useIssuedInvoices();
  const { clearIssued } = useBilling();
  const testCount = issued.rows.filter(r => r.test).length;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Not saved yet: the business name from the branding as a start
  useEffect(() => {
    setDraft(inv.saved ? inv.settings : { ...inv.settings, name: inv.settings.name || businessName });
  }, [inv.settings, inv.saved, businessName]);
  useEffect(() => { setNextNumber(inv.numberState ? String(inv.numberState.next) : ''); }, [inv.numberState]);

  const changed = useMemo(() => !inv.saved || JSON.stringify(draft) !== JSON.stringify(inv.settings), [draft, inv.settings, inv.saved]);
  const year = new Date().getFullYear();
  const next = Number(nextNumber);
  const nextValid = Number.isInteger(next) && next >= 1 && (!inv.numberState || next > inv.numberState.lastIssued);
  const nextChanged = !!inv.numberState && nextValid && next !== inv.numberState.next;
  const missing = missingIssuerFields(draft);

  if (inv.status === 'ready' && !inv.mayEdit) return null;

  const set = <K extends keyof InvoiceSettings>(key: K, value: InvoiceSettings[K]) => setDraft(d => ({ ...d, [key]: value }));
  const text = (key: keyof InvoiceSettings, label: string, placeholder?: string) => (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input value={String(draft[key])} placeholder={placeholder} onChange={e => set(key, e.target.value as never)} />
    </div>
  );

  const save = async () => {
    setSaving(true);
    try {
      if (draft.testMode && !inv.settings.testMode && !(await testModeReady())) {
        throw new Error(`Test mode needs the SQL ${INVOICE_TEST_SQL} — run it in Supabase first.`);
      }
      await inv.save(draft);
      if (nextChanged) await inv.setNextNumber(next);
      toast({ title: 'Invoice details saved' });
    } catch (e) {
      toast({ title: 'Not saved', description: e instanceof Error ? e.message : undefined, variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const removeTests = async () => {
    setDeleting(true);
    try {
      const ids = await deleteTestInvoices();
      try {
        await clearIssued(ids);
      } catch (e) {
        toast({ title: 'Test invoices deleted — but the packages were not updated', description: e instanceof Error ? e.message : undefined, variant: 'destructive' });
      }
      await issued.reload();
      toast({ title: `${ids.length} test ${ids.length === 1 ? 'invoice' : 'invoices'} deleted` });
      setConfirmDelete(false);
    } catch (e) {
      toast({ title: 'Not deleted', description: e instanceof Error ? e.message : undefined, variant: 'destructive' });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Receipt className="h-4 w-4" />
          Invoices
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        {inv.status === 'loading' && <p className="text-sm text-muted-foreground">Loading…</p>}
        {inv.status === 'failed' && <p className="text-sm text-destructive">The invoice details could not be loaded.</p>}
        {inv.status === 'missing-sql' && (
          <p className="text-sm text-muted-foreground">Invoices need the SQL <span className="font-mono">{INVOICE_SQL}</span> — run it in Supabase first.</p>
        )}
        {inv.status === 'ready' && (
          <>
            <section className="space-y-2">
              <h3 className="text-sm font-medium">Business</h3>
              <div className="grid grid-cols-2 gap-2">
                {text('name', 'Name on invoices')}
                {text('ownerName', 'Owner (if not in the name)')}
              </div>
              {text('street', 'Street')}
              <div className="grid grid-cols-[7rem_1fr_1fr] gap-2">
                {text('postalCode', 'Postal code')}
                {text('city', 'City')}
                {text('country', 'Country')}
              </div>
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-medium">Tax</h3>
              <div className="grid grid-cols-2 gap-2">
                {text('taxNumber', 'Tax number')}
                {text('vatId', 'VAT ID')}
              </div>
              <label className="flex items-center justify-between gap-3 pt-1">
                <span className="text-sm">Small business (§ 19 UStG) — no VAT on invoices</span>
                <Switch checked={draft.smallBusiness} onCheckedChange={v => set('smallBusiness', v)} />
              </label>
              {!draft.smallBusiness && text('exemptNote', 'Note for VAT-free services (0 %)')}
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-medium">Contact and bank</h3>
              <div className="grid grid-cols-3 gap-2">
                {text('email', 'Email')}
                {text('phone', 'Phone')}
                {text('website', 'Website')}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {text('bankHolder', 'Account holder')}
                {text('bankName', 'Bank')}
              </div>
              <div className="grid grid-cols-[2fr_1fr] gap-2">
                {text('iban', 'IBAN')}
                {text('bic', 'BIC')}
              </div>
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-medium">Numbers and terms</h3>
              <div className="grid grid-cols-[1fr_1fr_1fr] gap-2 items-end">
                {text('numberPrefix', 'Prefix', 'e.g. RE-')}
                <div className="space-y-1">
                  <Label className="text-xs">Next number</Label>
                  <Input inputMode="numeric" value={nextNumber} onChange={e => setNextNumber(e.target.value.replace(/\D/g, ''))} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Payment term (days)</Label>
                  <Input
                    inputMode="numeric"
                    value={String(draft.termDays)}
                    onChange={e => set('termDays', Math.min(365, Number(e.target.value.replace(/\D/g, '')) || 0))}
                  />
                </div>
              </div>
              <label className="flex items-center justify-between gap-3">
                <span className="text-sm">Year in the number (starts again at 1 each year)</span>
                <Switch checked={draft.yearInNumber} onCheckedChange={v => set('yearInNumber', v)} />
              </label>
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm">Language of invoices</span>
                <Select value={draft.lang} onValueChange={v => set('lang', v === 'en' ? 'en' : 'de')}>
                  <SelectTrigger className="w-36 h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="de">German</SelectItem>
                    <SelectItem value="en">English</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <p className="text-xs text-muted-foreground">
                Next invoice: <span className="font-medium text-foreground">{formatInvoiceNumber(draft, year, nextValid ? next : (inv.numberState?.next ?? 1))}</span>
                {!nextValid && nextNumber !== '' && inv.numberState && ` — must be above ${inv.numberState.lastIssued}, the last number used`}
              </p>
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-medium">Try it out</h3>
              <label className="flex items-center justify-between gap-3">
                <span className="text-sm">Test mode — invoices get TEST numbers, are marked as not valid and can be deleted</span>
                <Switch checked={draft.testMode} onCheckedChange={v => set('testMode', v)} />
              </label>
              {testCount > 0 && (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm text-muted-foreground">{testCount} test {testCount === 1 ? 'invoice' : 'invoices'}</span>
                  <Button variant="outline" size="sm" onClick={() => setConfirmDelete(true)}>Delete test invoices</Button>
                </div>
              )}
            </section>

            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-muted-foreground">
                {missing.length > 0 ? `Needed for invoices: ${missing.join(', ')}.` : ''}
              </p>
              <Button onClick={save} disabled={saving || (!changed && !nextChanged) || (nextNumber !== '' && !nextValid)}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </>
        )}
      </CardContent>
      <AlertDialog open={confirmDelete} onOpenChange={o => { if (!deleting) setConfirmDelete(o); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {testCount} test {testCount === 1 ? 'invoice' : 'invoices'}?</AlertDialogTitle>
            <AlertDialogDescription>
              They are removed for good and their package invoices are "not sent" again. Real invoices are not touched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Keep them</AlertDialogCancel>
            <AlertDialogAction onClick={e => { e.preventDefault(); removeTests(); }} disabled={deleting}>
              {deleting ? 'Deleting…' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
