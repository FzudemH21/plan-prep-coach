/**
 * Add or change an appointment of an athlete: service (the price list's appointment services — the
 * ones in the client's package first, with what is left), date, time, length, place, who delivers
 * it, the training session it belongs to, status and a note.
 */
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { CoachPicker } from '@/components/shared/CoachPicker';
import { PlaceInput } from '@/components/appointments/PlaceInput';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { useBilling } from '@/hooks/useBilling';
import { useOrgCoaches } from '@/hooks/useOrgCoaches';
import { newAppointmentId, useAppointments } from '@/hooks/useAppointments';
import { formatDate, livePackages, teamFromIds } from '@/utils/billing';
import {
  APPOINTMENT_STATUS_LABEL, DEFAULT_APPOINTMENT_MINUTES, appointmentServices, coverage, isLateCancellation, joinNames, leftOn,
  type Appointment, type AppointmentStatus,
} from '@/utils/appointments';

const NONE = '__none';
const STATUSES = Object.keys(APPOINTMENT_STATUS_LABEL) as AppointmentStatus[];

export interface AppointmentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  athleteId: string;
  /** The appointment to change; null = a new one */
  initial: Appointment | null;
  /** For a new one: the day and (optionally) the session it belongs to */
  defaultDate?: string;
  defaultSessionName?: string;
  /** The training sessions of a day (to link the appointment to) */
  sessionNamesOn?: (date: string) => string[];
}

export function AppointmentDialog({
  open, onOpenChange, athleteId, initial, defaultDate, defaultSessionName, sessionNamesOn,
}: AppointmentDialogProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  const { data, syncFromCalendar } = useBilling();
  const { coaches } = useOrgCoaches();
  const { appointments, loaded, saveAppointment, deleteAppointment } = useAppointments(athleteId);
  // Every athlete's appointments: the places used before, as suggestions
  const { appointments: allAppointments } = useAppointments();

  const [serviceId, setServiceId] = useState('');
  const [serviceName, setServiceName] = useState('');
  const [date, setDate] = useState('');
  const [startTime, setStartTime] = useState('');
  const [duration, setDuration] = useState('');
  const [place, setPlace] = useState('');
  /** The coaches delivering it, in the order ticked (the first one leads) */
  const [team, setTeam] = useState<string[]>([]);
  const [sessionName, setSessionName] = useState(NONE);
  const [status, setStatus] = useState<AppointmentStatus>('planned');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const services = useMemo(() => appointmentServices(data.prices), [data.prices]);

  useEffect(() => {
    if (!open) return;
    setConfirmDelete(false);
    if (initial) {
      setServiceId(initial.serviceId ?? '');
      setServiceName(initial.serviceName);
      setDate(initial.date);
      setStartTime(initial.startTime ?? '');
      setDuration(initial.durationMin ? String(initial.durationMin) : '');
      setPlace(initial.place ?? '');
      setTeam(initial.team.map(m => m.id));
      setSessionName(initial.sessionName ?? NONE);
      setStatus(initial.status);
      setNote(initial.note ?? '');
    } else {
      setServiceId('');
      setServiceName('');
      setDate(defaultDate ?? '');
      setStartTime('');
      setDuration('');
      setPlace('');
      setTeam(user ? [user.id] : []);
      setSessionName(defaultSessionName ?? NONE);
      setStatus('planned');
      setNote('');
    }
    // Only when the dialog opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial]);

  // What the client's packages still cover on that day (without this appointment)
  const client = data.clients[athleteId];
  const packages = useMemo(() => livePackages(client), [client]);
  const cov = useMemo(
    () => coverage(packages, appointments.filter(a => a.id !== initial?.id)),
    [packages, appointments, initial],
  );
  const leftFor = (id: string, name: string) => (date ? leftOn(packages, cov, { serviceId: id, serviceName: name }, date) : null);
  const inPackage = services.filter(s => leftFor(s.id, s.name) !== null);
  const others = services.filter(s => leftFor(s.id, s.name) === null);
  // A service no longer in the price list (kept as it was booked)
  const known = services.some(s => s.id === serviceId);
  const stale = initial && serviceName && !known ? `stale:${serviceName}` : null;

  const pickService = (value: string) => {
    if (value.startsWith('stale:')) return;
    const s = services.find(x => x.id === value);
    if (!s) return;
    setServiceId(s.id);
    setServiceName(s.name);
    if (!duration && s.durationMin) setDuration(String(s.durationMin));
  };

  const sessionNames = date && sessionNamesOn ? sessionNamesOn(date) : [];
  const sessionOptions = sessionName !== NONE && !sessionNames.includes(sessionName) ? [...sessionNames, sessionName] : sessionNames;

  const durationNum = duration.trim() ? Number(duration) : undefined;
  const durationOk = durationNum === undefined || (Number.isInteger(durationNum) && durationNum > 0 && durationNum <= 1440);
  const canSave = !!serviceName && !!date && durationOk && !saving;
  const lateHint = status === 'cancelled' && !!date && isLateCancellation({ date, startTime: startTime || undefined });

  /** The open package follows the calendar (only with every appointment of the client loaded) */
  const syncPackage = async (next: Appointment[]) => {
    if (!loaded) return;
    try {
      await syncFromCalendar(athleteId, next);
    } catch (err) {
      toast({
        title: 'Appointment saved — the package was not updated',
        description: err instanceof Error ? err.message : 'Open Services to add it.',
        variant: 'destructive',
      });
    }
  };

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const members = teamFromIds(team, coaches, initial?.team);
    const names = members.flatMap(m => (m.name ? [m.name] : []));
    const a: Appointment = {
      ...(initial ?? { bookedBy: 'coach' as const }),
      id: initial?.id ?? newAppointmentId(),
      athleteId,
      serviceId: serviceId || undefined,
      serviceName,
      date,
      startTime: startTime || undefined,
      durationMin: durationNum ?? (initial ? undefined : DEFAULT_APPOINTMENT_MINUTES),
      place: place.trim() || undefined,
      team: members,
      deliveredByName: names.length > 0 ? joinNames(names) : undefined,
      sessionName: sessionName !== NONE ? sessionName : undefined,
      status,
      note: note.trim() || undefined,
    };
    try {
      await saveAppointment(a);
      onOpenChange(false);
      void syncPackage([...appointments.filter(x => x.id !== a.id), a]);
    } catch (err) {
      toast({ title: 'Not saved', description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!initial) return;
    try {
      await deleteAppointment(initial.id);
      onOpenChange(false);
      void syncPackage(appointments.filter(x => x.id !== initial.id));
    } catch (err) {
      toast({ title: 'Not deleted', description: err instanceof Error ? err.message : undefined, variant: 'destructive' });
    }
  };

  const serviceLabel = (id: string, name: string) => {
    const left = leftFor(id, name);
    return left === null ? name : `${name} · ${left} left`;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{initial ? 'Appointment' : 'New appointment'}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>Service</Label>
            {services.length === 0 && !stale ? (
              <p className="text-sm text-muted-foreground">No appointment services yet — mark them in Billing → Price list.</p>
            ) : (
              <Select value={known ? serviceId : stale ?? ''} onValueChange={pickService}>
                <SelectTrigger><SelectValue placeholder="Choose a service" /></SelectTrigger>
                <SelectContent>
                  {inPackage.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>In the package</SelectLabel>
                      {inPackage.map(s => <SelectItem key={s.id} value={s.id}>{serviceLabel(s.id, s.name)}</SelectItem>)}
                    </SelectGroup>
                  )}
                  {inPackage.length > 0 && others.length > 0 && <SelectSeparator />}
                  {others.length > 0 && (
                    <SelectGroup>
                      {inPackage.length > 0 && <SelectLabel>Not in the package</SelectLabel>}
                      {others.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                    </SelectGroup>
                  )}
                  {stale && <SelectItem value={stale}>{serviceName}</SelectItem>}
                </SelectContent>
              </Select>
            )}
          </div>

          <div className="grid grid-cols-[1fr_110px_90px] gap-3">
            <div className="space-y-1.5">
              <Label>Date</Label>
              <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Time</Label>
              <Input type="time" value={startTime} onChange={e => setStartTime(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Minutes</Label>
              <Input
                inputMode="numeric" value={duration} placeholder={String(DEFAULT_APPOINTMENT_MINUTES)}
                onChange={e => setDuration(e.target.value)} aria-invalid={!durationOk}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Place</Label>
            <PlaceInput value={place} onChange={setPlace} appointments={allAppointments} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Delivered by</Label>
              <CoachPicker value={team} onChange={setTeam} known={initial?.team} />
            </div>
            <div className="space-y-1.5">
              <Label>Session</Label>
              <Select value={sessionName} onValueChange={setSessionName}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Not linked</SelectItem>
                  {sessionOptions.map(n => <SelectItem key={n} value={n}>{n}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Status</Label>
            <Select value={status} onValueChange={v => setStatus(v as AppointmentStatus)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {STATUSES.map(s => <SelectItem key={s} value={s}>{APPOINTMENT_STATUS_LABEL[s]}</SelectItem>)}
              </SelectContent>
            </Select>
            {lateHint && (
              <button type="button" className="text-xs text-amber-700 hover:underline" onClick={() => setStatus('cancelled_charged')}>
                Less than 24 h before — charge as cancelled late
              </button>
            )}
          </div>

          <div className="space-y-1.5">
            <Label>Note</Label>
            <Textarea value={note} onChange={e => setNote(e.target.value)} rows={2} placeholder="Optional" />
          </div>
        </div>

        <DialogFooter className="sm:justify-between gap-2">
          {initial ? (
            <Button variant="ghost" className="text-destructive" onClick={() => setConfirmDelete(true)}>Delete</Button>
          ) : <span />}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button onClick={save} disabled={!canSave}>{saving ? 'Saving…' : 'Save'}</Button>
          </div>
        </DialogFooter>
      </DialogContent>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this appointment?</AlertDialogTitle>
            <AlertDialogDescription>
              {initial ? `${initial.serviceName} on ${formatDate(initial.date)}${initial.startTime ? ` at ${initial.startTime}` : ''}` : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={() => void remove()}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
