/**
 * An appointment in the coach's calendar day: time and service, its status as a colour.
 */
import { Clock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { APPOINTMENT_STATUS_LABEL, timeRange, type Appointment } from '@/utils/appointments';

const STATUS_CLASS: Record<Appointment['status'], string> = {
  planned: 'bg-violet-500/10 border-violet-500/30 text-violet-700 dark:text-violet-300',
  done: 'bg-green-500/10 border-green-500/30 text-green-700 dark:text-green-400',
  cancelled: 'bg-muted border-border text-muted-foreground line-through',
  cancelled_charged: 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-400 line-through',
  no_show: 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-400 line-through',
};

export function AppointmentChip({ appointment: a, onClick, compact }: {
  appointment: Appointment;
  onClick?: () => void;
  /** Inside a session card: one thin line */
  compact?: boolean;
}) {
  const title = [
    a.serviceName,
    timeRange(a),
    a.place,
    a.deliveredByName,
    APPOINTMENT_STATUS_LABEL[a.status],
  ].filter(Boolean).join(' · ');
  return (
    <button
      type="button"
      title={title}
      onClick={e => { e.stopPropagation(); onClick?.(); }}
      className={cn(
        'w-full flex items-center gap-1 rounded border text-left min-w-0 hover:brightness-95 transition',
        compact ? 'px-1 py-0.5 mt-1' : 'px-1.5 py-1',
        STATUS_CLASS[a.status],
      )}
    >
      <Clock className="h-3 w-3 shrink-0" />
      {a.startTime && <span className="text-[10px] tabular-nums shrink-0">{a.startTime}</span>}
      <span className="text-[10px] font-medium truncate min-w-0">{a.serviceName}</span>
    </button>
  );
}
