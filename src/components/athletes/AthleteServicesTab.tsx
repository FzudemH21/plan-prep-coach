/**
 * Services tab of an athlete: the client's packages (what they get, the period the app access
 * covers, the invoices, how many appointments are used), their app access, and appointments no
 * package covers. Data: hooks/useBilling, hooks/useAppointments.
 */
import { useMemo, useState } from 'react';
import { Copy, FileText, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { useBilling } from '@/hooks/useBilling';
import { PackageDialog } from '@/components/billing/PackageDialog';
import { EstimateDialog } from '@/components/billing/EstimateDialog';
import { BillingLoadFailed } from '@/components/billing/BillingLoadFailed';
import { InvoiceLine } from '@/components/billing/InvoiceActions';
import { UncoveredAppointmentRow } from '@/components/appointments/UncoveredAppointmentRow';
import { useAppointments } from '@/hooks/useAppointments';
import { isAppointmentLine } from '@/utils/coachRevenue';
import {
  appointmentCharge, coverage, lineKey, timeRange,
  type Appointment, type Coverage,
} from '@/utils/appointments';
import { getAthleteDisplayName, type Athlete } from '@/types/athlete';
import {
  accessBadgeClass, accessLabel, accessState, discountAmount, discountLabel, formatDate, formatMoney, hasAccessPeriod,
  isInvoicedPackage, itemTotal, livePackages, packageAsText, packageDate, packageTotal,
  packageVat, todayStr, withCurrentTax, type AccessMode, type BillingPackage, type PackageInvoice, type PriceItem,
} from '@/utils/billing';

function PackageCard({ pkg, athlete, athleteName, usage, dateOf, prices, onEdit, onDelete, onInvoiceChange }: {
  pkg: BillingPackage;
  athlete: Athlete;
  athleteName: string;
  usage: Coverage['usage'];
  /** Appointment id → its day (for the lines added from the calendar) */
  dateOf: Map<string, string>;
  /** To tell the appointment services (counted per appointment) */
  prices: PriceItem[];
  onEdit: () => void;
  onDelete: () => void;
  onInvoiceChange: (inv: PackageInvoice) => void;
}) {
  const { toast } = useToast();
  const [estimating, setEstimating] = useState(false);
  const today = todayStr();
  const dated = hasAccessPeriod(pkg);
  const invoiced = isInvoicedPackage(pkg);
  const phase = !dated ? (invoiced ? 'Invoiced' : 'Not invoiced yet')
    : pkg.accessUntil < today ? 'Ended' : pkg.accessFrom > today ? 'Upcoming' : 'Current';

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(packageAsText({ ...pkg, items: withCurrentTax(pkg.items, prices) }, athleteName));
      toast({ title: 'Line items copied' });
    } catch {
      toast({ title: 'Could not copy', variant: 'destructive' });
    }
  };

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="font-semibold truncate">{pkg.title || 'Package'}</h3>
              <Badge variant="outline" className={cn('font-normal',
                phase === 'Current' ? 'border-primary/40 text-primary'
                  : phase === 'Not invoiced yet' ? 'border-amber-500/40 text-amber-700' : 'text-muted-foreground')}>
                {phase}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              {dated ? `App access ${formatDate(pkg.accessFrom)} – ${formatDate(pkg.accessUntil)}` : 'No app access'}
            </p>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="Package actions">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={onEdit}><Pencil className="h-4 w-4 mr-2" />Edit</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setEstimating(true)}><FileText className="h-4 w-4 mr-2" />Cost estimate</DropdownMenuItem>
              <DropdownMenuItem onClick={copy}><Copy className="h-4 w-4 mr-2" />Copy line items</DropdownMenuItem>
              <DropdownMenuItem onClick={onDelete} className="text-destructive"><Trash2 className="h-4 w-4 mr-2" />Delete</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="space-y-1">
          {pkg.items.map(i => {
            const u = usage.get(lineKey(pkg.id, i.id));
            // Appointment services always show what is left; other lines once appointments count against them
            const counted = u && (isAppointmentLine(i, prices) || u.used > 0 || u.planned > 0);
            const left = u ? Math.max(0, u.quantity - u.used - u.planned) : 0;
            return (
              <div key={i.id} className="flex justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">
                  <span className="tabular-nums text-muted-foreground">{i.quantity} ×</span> {i.name}
                  {i.unit && <span className="text-muted-foreground"> · {formatMoney(i.price)} / {i.unit}</span>}
                  {i.appointmentIds ? (
                    // Added from the calendar: the appointments it is for
                    <span className="ml-2 text-xs text-muted-foreground">
                      {i.appointmentIds.map(id => dateOf.get(id)).filter((x): x is string => !!x).sort().map(formatDate).join(', ')}
                    </span>
                  ) : counted && (
                    <span className={cn('ml-2 text-xs tabular-nums', left === 0 ? 'text-amber-700' : 'text-primary')}>
                      {left} of {u.quantity} left{u.planned > 0 ? ` · ${u.planned} planned` : ''}
                    </span>
                  )}
                </span>
                <span className="tabular-nums shrink-0">{formatMoney(itemTotal(i))}</span>
              </div>
            );
          })}
          {pkg.discount && discountAmount(pkg) > 0 && (
            <div className="flex justify-between gap-3 text-sm">
              <span className="text-muted-foreground">Discount{pkg.discount.type === 'percent' ? ` ${discountLabel(pkg.discount)}` : ''}</span>
              <span className="tabular-nums shrink-0">−{formatMoney(discountAmount(pkg))}</span>
            </div>
          )}
          <div className="flex justify-between gap-3 text-sm pt-1 border-t">
            <span className="font-medium">Total</span>
            <span className="text-right">
              <span className="font-semibold tabular-nums">{formatMoney(packageTotal(pkg))}</span>
              <span className="text-xs text-muted-foreground tabular-nums"> · incl. {formatMoney(packageVat({ ...pkg, items: withCurrentTax(pkg.items, prices) }))} VAT</span>
            </span>
          </div>
        </div>

        {pkg.invoices.length > 0 && (
          <div className="rounded-md bg-muted/40 px-3 py-1 divide-y">
            {pkg.invoices.map(inv => <InvoiceLine key={inv.id} invoice={inv} onChange={onInvoiceChange} context={{ athlete, pkg }} />)}
          </div>
        )}

        {pkg.note && <p className="text-sm text-muted-foreground whitespace-pre-wrap">{pkg.note}</p>}
        {estimating && <EstimateDialog open onOpenChange={o => { if (!o) setEstimating(false); }} athlete={athlete} pkg={pkg} />}
      </CardContent>
    </Card>
  );
}

function UpcomingRow({ appointment: a, covered }: { appointment: Appointment; covered: boolean }) {
  return (
    <div className="flex items-center gap-3 py-2 text-sm">
      <span className="tabular-nums w-24 shrink-0">{formatDate(a.date)}</span>
      <span className="tabular-nums w-24 shrink-0 text-muted-foreground">{timeRange(a) || '—'}</span>
      <span className="min-w-0 flex-1 truncate">
        {a.serviceName}
        {a.deliveredByName && <span className="text-muted-foreground"> · {a.deliveredByName}</span>}
      </span>
      {!covered && <Badge variant="outline" className="font-normal text-amber-700 border-amber-500/40">Not in a package</Badge>}
    </div>
  );
}

export function AthleteServicesTab({ athlete }: { athlete: Athlete }) {
  const { data, ready, failed: loadFailed, savePackage, deletePackage, setAccessMode, syncFromCalendar } = useBilling();
  const { appointments, loaded: appointmentsLoaded, saveAppointment } = useAppointments(athlete.id);
  const [adding, setAdding] = useState(false);
  const { toast } = useToast();
  const client = data.clients[athlete.id];
  const athleteName = getAthleteDisplayName(athlete);
  const [editing, setEditing] = useState<BillingPackage | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deleting, setDeleting] = useState<BillingPackage | null>(null);

  const today = todayStr();
  const access = accessState(client);
  const cov = useMemo(() => coverage(livePackages(client), appointments), [client, appointments]);
  const dateOf = useMemo(() => new Map(appointments.map(a => [a.id, a.date])), [appointments]);
  // Held or booked, no package covers it (normally added by itself when booked — e.g. booked before)
  const notInPackage = useMemo(() => [...cov.uncovered, ...cov.plannedUncovered]
    .sort((a, b) => (a.date + (a.startTime ?? '')).localeCompare(b.date + (b.startTime ?? ''))), [cov]);
  const { current, earlier } = useMemo(() => {
    const pkgs = livePackages(client).slice().sort((a, b) => packageDate(b).localeCompare(packageDate(a)));
    // Without app access: over once every invoice is paid and its sessions are used
    const over = (p: BillingPackage) => (hasAccessPeriod(p)
      ? p.accessUntil < today
      : p.invoices.length > 0 && p.invoices.every(i => i.paidAt)
        && p.items.every(i => { const u = cov.usage.get(lineKey(p.id, i.id)); return !u || u.used >= u.quantity; }));
    return { current: pkgs.filter(p => !over(p)), earlier: pkgs.filter(over) };
  }, [client, today, cov]);

  /** Appointments no package covers yet into the open package (or a new one) */
  const addToPackage = async () => {
    if (!appointmentsLoaded) return;
    setAdding(true);
    try {
      await syncFromCalendar(athlete.id, appointments);
    } catch (err) {
      failed(err);
    } finally {
      setAdding(false);
    }
  };
  const upcoming = useMemo(
    () => appointments.filter(a => a.date >= today && a.status === 'planned')
      .sort((a, b) => (a.date + (a.startTime ?? '')).localeCompare(b.date + (b.startTime ?? ''))).slice(0, 5),
    [appointments, today],
  );

  const failed = (err: unknown) => toast({
    title: 'Not saved', description: err instanceof Error ? err.message : undefined, variant: 'destructive',
  });

  const changeInvoice = (pkg: BillingPackage, inv: PackageInvoice) =>
    savePackage(athlete.id, { ...pkg, invoices: pkg.invoices.map(i => (i.id === inv.id ? inv : i)) }).catch(failed);

  const card = (pkg: BillingPackage) => (
    <PackageCard
      key={pkg.id}
      pkg={pkg}
      athlete={athlete}
      athleteName={athleteName}
      usage={cov.usage}
      dateOf={dateOf}
      prices={data.prices}
      onEdit={() => { setEditing(pkg); setDialogOpen(true); }}
      onDelete={() => setDeleting(pkg)}
      onInvoiceChange={inv => changeInvoice(pkg, inv)}
    />
  );

  if (loadFailed && !ready) return <div className="p-1 pr-4"><BillingLoadFailed /></div>;
  if (!ready) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;

  return (
    <div className="space-y-4 p-1 pr-4 max-w-3xl">
      {loadFailed && <BillingLoadFailed />}
      <Card>
        <CardContent className="p-4 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-sm font-medium">App access</div>
            <Badge variant="outline" className={cn('mt-1 font-normal', accessBadgeClass(access))}>{accessLabel(access)}</Badge>
          </div>
          <Select
            value={client?.accessMode ?? 'auto'}
            onValueChange={v => setAccessMode(athlete.id, v as AccessMode).catch(failed)}
          >
            <SelectTrigger className="w-48 h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">Follows packages</SelectItem>
              <SelectItem value="on">Always on</SelectItem>
              <SelectItem value="paused">Paused</SelectItem>
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">Packages</h2>
        <Button size="sm" className="gap-1.5" onClick={() => { setEditing(null); setDialogOpen(true); }}>
          <Plus className="h-4 w-4" />New package
        </Button>
      </div>

      {current.length === 0 && earlier.length === 0 && (
        <p className="text-sm text-muted-foreground py-6 text-center">No packages yet.</p>
      )}
      {current.map(card)}

      {(notInPackage.length > 0 || upcoming.length > 0) && (
        <Card>
          <CardContent className="p-4 space-y-3">
            {notInPackage.length > 0 && (
              <div>
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold">Not in a package yet</h3>
                  <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={addToPackage} disabled={adding || !appointmentsLoaded}>
                    <Plus className="h-3.5 w-3.5" />{adding ? 'Adding…' : 'Add to package'}
                  </Button>
                </div>
                <div className="divide-y">
                  {notInPackage.map(a => (
                    <UncoveredAppointmentRow
                      key={a.id}
                      appointment={a}
                      price={appointmentCharge(data.prices, a)}
                      onInvoiced={x => saveAppointment(x).catch(err => { failed(err); throw err; })}
                    />
                  ))}
                </div>
              </div>
            )}
            {upcoming.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold">Upcoming appointments</h3>
                <div className="divide-y">
                  {upcoming.map(a => <UpcomingRow key={a.id} appointment={a} covered={cov.coveredBy.has(a.id)} />)}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {earlier.length > 0 && (
        <Collapsible defaultOpen={current.length === 0}>
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" className="text-muted-foreground">Earlier packages ({earlier.length})</Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-4 pt-2">{earlier.map(card)}</CollapsibleContent>
        </Collapsible>
      )}

      <PackageDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        initial={editing}
        prices={data.prices}
        draftKey={athlete.id}
        onSave={pkg => savePackage(athlete.id, pkg).catch(err => { failed(err); throw err; })}
      />

      <AlertDialog open={!!deleting} onOpenChange={o => { if (!o) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleting?.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              The package and its invoice list are removed from the app. Invoices in your invoicing tool are not affected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { if (deleting) deletePackage(athlete.id, deleting.id).catch(failed); setDeleting(null); }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
