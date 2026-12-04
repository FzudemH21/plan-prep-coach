/**
 * Athlete app: an appointment of the day — service, time and place (and who it is with).
 */
import { Clock, MapPin } from 'lucide-react';
import { cn } from '@/lib/utils';
import { timeRange, type Appointment } from '@/utils/appointments';

const CANCELLED = new Set<Appointment['status']>(['cancelled', 'cancelled_charged']);

export function AppointmentCard({ appointment: a, dimmed }: { appointment: Appointment; dimmed?: boolean }) {
  const cancelled = CANCELLED.has(a.status);
  return (
    <div className={cn(
      'rounded-lg border px-3 py-2.5 border-violet-200 bg-violet-50/70',
      (dimmed || cancelled) && 'opacity-60',
    )}>
      <div className="flex items-start gap-2.5">
        <Clock className="h-4 w-4 text-violet-600 shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-violet-900">
            <span className={cn(cancelled && 'line-through')}>{a.serviceName}</span>
            {cancelled && <span className="font-normal"> · Cancelled</span>}
          </p>
          <p className="text-xs text-violet-800 mt-0.5">
            {timeRange(a) || 'Time to be confirmed'}
            {a.deliveredByName && <span> · with {a.deliveredByName}</span>}
          </p>
          {a.place && (
            <p className="text-xs text-violet-800 mt-0.5 flex items-center gap-1">
              <MapPin className="h-3 w-3 shrink-0" />
              <span className="min-w-0 break-words">{a.place}</span>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
