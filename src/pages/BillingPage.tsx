/**
 * Billing — what is due across all clients (invoices to send, payments outstanding, app access
 * ending) and the organization's price list. Data: hooks/useBilling, utils/billing.
 */
import { useMemo, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Receipt } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { useBilling } from '@/hooks/useBilling';
import { useRecordStore } from '@/lib/recordStore';
import { athleteStore } from '@/hooks/useAthletes';
import { InvoiceActions, InvoiceStatusBadge } from '@/components/billing/InvoiceActions';
import { PriceListEditor } from '@/components/billing/PriceListEditor';
import { BillingLoadFailed } from '@/components/billing/BillingLoadFailed';
import { CoachRevenueOverview } from '@/components/billing/CoachRevenueOverview';
import { UncoveredAppointmentRow } from '@/components/appointments/UncoveredAppointmentRow';
import { useAppointments } from '@/hooks/useAppointments';
import { appointmentPrice, coverage, type Appointment } from '@/utils/appointments';
import { getAthleteDisplayName, type Athlete } from '@/types/athlete';
import {
  accessBadgeClass, accessLabel, accessState, currentPackage, formatDate, formatMoney, invoiceDetail, invoiceStatus, livePackages, plusDays,
  todayStr, type AccessState, type BillingPackage, type InvoiceStatus, type PackageInvoice,
} from '@/utils/billing';

/** Access ending within this many days without a following package → listed */
const ENDING_SOON_DAYS = 30;

interface InvoiceEntry {
  athlete: Athlete;
  pkg: BillingPackage;
  invoice: PackageInvoice;
  status: InvoiceStatus;
}

interface ClientRow {
  athlete: Athlete;
  pkg: BillingPackage | null;
  access: AccessState;
  /** Sent, not paid */
  outstanding: number;
  endingSoon: boolean;
}

function Section({ title, count, children, empty }: { title: string; count: number; children: ReactNode; empty: string }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2">
          {title}
          {count > 0 && <Badge variant="secondary" className="font-normal">{count}</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-0">
        {count === 0 ? <p className="text-sm text-muted-foreground py-2">{empty}</p> : <div className="divide-y">{children}</div>}
      </CardContent>
    </Card>
  );
}

export default function BillingPage() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { data, ready, failed, savePrices, savePackage } = useBilling();
  const [athleteData, , athletesLoading] = useRecordStore(athleteStore);
  const { appointments, saveAppointment } = useAppointments();
  const today = todayStr();

  const openServices = (athleteId: string) =>
    navigate('/athletes', { state: { openAthleteId: athleteId, defaultTab: 'services' } });

  const { toInvoice, awaiting, attention, clients } = useMemo(() => {
    const athletes = ((athleteData?.athletes ?? []) as Athlete[]);
    const byId = new Map(athletes.map(a => [a.id, a]));
    const invoices: InvoiceEntry[] = [];
    const rows: ClientRow[] = [];
    Object.entries(data.clients).forEach(([athleteId, client]) => {
      const athlete = byId.get(athleteId);
      const pkgs = livePackages(client);
      if (!athlete || pkgs.length === 0) return;
      pkgs.forEach(pkg => pkg.invoices.forEach(invoice =>
        invoices.push({ athlete, pkg, invoice, status: invoiceStatus(invoice, today) })));
      const access = accessState(client, today);
      const hasNext = pkgs.some(p => p.accessFrom > today);
      rows.push({
        athlete,
        pkg: currentPackage(client, today),
        access,
        outstanding: pkgs.flatMap(p => p.invoices)
          .filter(i => (i.number || i.issuedAt) && !i.paidAt)
          .reduce((s, i) => s + i.amount, 0),
        endingSoon: access.state === 'active' && !hasNext && access.until <= plusDays(today, ENDING_SOON_DAYS),
      });
    });
    const byDate = (key: (e: InvoiceEntry) => string) => (a: InvoiceEntry, b: InvoiceEntry) => key(a).localeCompare(key(b));
    rows.sort((a, b) => getAthleteDisplayName(a.athlete).localeCompare(getAthleteDisplayName(b.athlete)));
    return {
      toInvoice: invoices.filter(e => e.status === 'to-invoice').sort(byDate(e => e.invoice.issueOn)),
      awaiting: invoices.filter(e => e.status === 'overdue' || e.status === 'open')
        .sort((a, b) => (a.status === b.status ? (a.invoice.dueDate ?? '').localeCompare(b.invoice.dueDate ?? '') : a.status === 'overdue' ? -1 : 1)),
      attention: rows.filter(r => r.endingSoon || r.access.state === 'grace' || r.access.state === 'paused'),
      clients: rows,
    };
  }, [data, athleteData, today]);

  // Charged appointments no package covers, per client
  const uncovered = useMemo(() => {
    const athletes = ((athleteData?.athletes ?? []) as Athlete[]);
    const byAthlete = new Map<string, Appointment[]>();
    appointments.forEach(a => byAthlete.set(a.athleteId, [...(byAthlete.get(a.athleteId) ?? []), a]));
    const list: { athlete: Athlete; appointment: Appointment }[] = [];
    athletes.forEach(athlete => {
      const own = byAthlete.get(athlete.id);
      if (!own) return;
      coverage(livePackages(data.clients[athlete.id]), own).uncovered
        .forEach(appointment => list.push({ athlete, appointment }));
    });
    return list.sort((a, b) => a.appointment.date.localeCompare(b.appointment.date));
  }, [appointments, athleteData, data.clients]);

  const changeInvoice = (e: InvoiceEntry, invoice: PackageInvoice) =>
    savePackage(e.athlete.id, { ...e.pkg, invoices: e.pkg.invoices.map(i => (i.id === invoice.id ? invoice : i)) })
      .catch(err => toast({ title: 'Not saved', description: err instanceof Error ? err.message : undefined, variant: 'destructive' }));

  const invoiceRow = (e: InvoiceEntry, showStatus: boolean) => (
    <div key={e.invoice.id} className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <button className="text-sm font-medium hover:underline text-left" onClick={() => openServices(e.athlete.id)}>
          {getAthleteDisplayName(e.athlete)}
        </button>
        <div className="text-xs text-muted-foreground truncate">
          {e.pkg.title} · {e.invoice.label} · {invoiceDetail(e.invoice)}
        </div>
      </div>
      <span className="text-sm tabular-nums shrink-0">{formatMoney(e.invoice.amount)}</span>
      {showStatus && <InvoiceStatusBadge status={e.status} />}
      <InvoiceActions invoice={e.invoice} onChange={inv => changeInvoice(e, inv)} compact />
    </div>
  );

  const loading = !ready || athletesLoading;

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-2 mb-4">
        <Receipt className="h-5 w-5" />
        <h1 className="text-2xl font-bold">Billing</h1>
      </div>
      <Tabs defaultValue="overview" className="flex-1 min-h-0 flex flex-col">
        <TabsList className="w-fit">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="coaches">By coach</TabsTrigger>
          <TabsTrigger value="prices">Price list</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="flex-1 min-h-0 overflow-y-auto mt-4">
          {failed && <div className="mb-4"><BillingLoadFailed /></div>}
          {failed && !ready ? null : loading ? <p className="text-sm text-muted-foreground">Loading…</p> : (
            <div className="space-y-4 max-w-4xl pr-2">
              <Section title="To invoice" count={toInvoice.length + uncovered.length} empty="Nothing to invoice right now.">
                {toInvoice.map(e => invoiceRow(e, false))}
                {uncovered.map(({ athlete, appointment }) => (
                  <UncoveredAppointmentRow
                    key={appointment.id}
                    appointment={appointment}
                    price={appointmentPrice(data.prices, appointment)}
                    name={(
                      <button className="text-sm font-medium hover:underline text-left" onClick={() => openServices(athlete.id)}>
                        {getAthleteDisplayName(athlete)}
                      </button>
                    )}
                    onInvoiced={a => saveAppointment(a).catch(err => {
                      toast({ title: 'Not saved', description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
                      throw err;
                    })}
                  />
                ))}
              </Section>
              <Section title="Awaiting payment" count={awaiting.length} empty="No open invoices.">
                {awaiting.map(e => invoiceRow(e, true))}
              </Section>
              <Section title="App access" count={attention.length} empty="No access ending or paused.">
                {attention.map(r => (
                  <div key={r.athlete.id} className="flex items-center gap-3 py-2">
                    <button className="text-sm font-medium hover:underline text-left flex-1 min-w-0 truncate" onClick={() => openServices(r.athlete.id)}>
                      {getAthleteDisplayName(r.athlete)}
                    </button>
                    {r.endingSoon && r.access.state === 'active' && (
                      <span className="text-xs text-muted-foreground">no following package</span>
                    )}
                    <Badge variant="outline" className={cn('font-normal', accessBadgeClass(r.access))}>{accessLabel(r.access)}</Badge>
                  </div>
                ))}
              </Section>

              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">Clients</CardTitle></CardHeader>
                <CardContent className="pt-0">
                  {clients.length === 0 ? (
                    <p className="text-sm text-muted-foreground py-2">
                      No packages yet — add one in an athlete's Services tab.
                    </p>
                  ) : (
                    <div className="divide-y">
                      <div className="grid grid-cols-[1.2fr_1.5fr_1.3fr_110px] gap-3 py-2 text-xs text-muted-foreground">
                        <span>Client</span><span>Package</span><span>App access</span><span className="text-right">Outstanding</span>
                      </div>
                      {clients.map(r => (
                        <div key={r.athlete.id} className="grid grid-cols-[1.2fr_1.5fr_1.3fr_110px] gap-3 py-2 items-center">
                          <button className="text-sm font-medium hover:underline text-left truncate" onClick={() => openServices(r.athlete.id)}>
                            {getAthleteDisplayName(r.athlete)}
                          </button>
                          <div className="text-sm min-w-0">
                            <div className="truncate">{r.pkg?.title ?? '—'}</div>
                            {r.pkg && <div className="text-xs text-muted-foreground">{formatDate(r.pkg.accessFrom)} – {formatDate(r.pkg.accessUntil)}</div>}
                          </div>
                          <div><Badge variant="outline" className={cn('font-normal', accessBadgeClass(r.access))}>{accessLabel(r.access)}</Badge></div>
                          <span className={cn('text-sm text-right tabular-nums', r.outstanding === 0 && 'text-muted-foreground')}>
                            {r.outstanding ? formatMoney(r.outstanding) : '—'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </TabsContent>

        <TabsContent value="coaches" className="flex-1 min-h-0 overflow-y-auto mt-4">
          {failed && <div className="mb-4"><BillingLoadFailed /></div>}
          {failed && !ready ? null : !ready ? <p className="text-sm text-muted-foreground">Loading…</p> : (
            <CoachRevenueOverview data={data} appointments={appointments} />
          )}
        </TabsContent>

        <TabsContent value="prices" className="flex-1 min-h-0 overflow-y-auto mt-4">
          {failed && <div className="mb-4"><BillingLoadFailed /></div>}
          {failed && !ready ? null : !ready ? <p className="text-sm text-muted-foreground">Loading…</p> : (
            <PriceListEditor prices={data.prices} onSave={savePrices} />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
