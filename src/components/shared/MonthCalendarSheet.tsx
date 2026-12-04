/**
 * Month view for the phone apps (athlete app Plan, coach app): opens from the week header, months
 * one under the other to scroll through, a tap on a day jumps to its week. Each day shows small
 * marks — training (green when done), test, event, appointment.
 */
import { useEffect, useMemo, useRef } from 'react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';

export interface MonthDayMarks {
  session?: boolean;
  /** Every session of the day done */
  done?: boolean;
  test?: boolean;
  event?: boolean;
  appointment?: boolean;
}

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const at = (s: string) => new Date(`${s}T12:00:00`);

/** The months from `from` to `to`, each as weeks (Monday first) of day strings — null outside the month */
function monthsBetween(from: string, to: string): { key: string; label: string; weeks: (string | null)[][] }[] {
  const out: { key: string; label: string; weeks: (string | null)[][] }[] = [];
  const cur = at(from); cur.setDate(1);
  const end = at(to);
  while (cur <= end) {
    const year = cur.getFullYear(), month = cur.getMonth();
    const days = new Date(year, month + 1, 0).getDate();
    const lead = (new Date(year, month, 1).getDay() + 6) % 7;
    const cells: (string | null)[] = Array.from({ length: lead }, () => null);
    for (let d = 1; d <= days; d++) cells.push(ymd(new Date(year, month, d, 12)));
    while (cells.length % 7) cells.push(null);
    const weeks: (string | null)[][] = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
    out.push({
      key: `${year}-${month}`,
      label: cur.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
      weeks,
    });
    cur.setMonth(month + 1);
  }
  return out;
}

export function MonthCalendarSheet({ open, onOpenChange, from, to, today, selectedWeek, marksFor, onPick }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** First and last day that can be opened (yyyy-MM-dd) */
  from: string;
  to: string;
  today: string;
  /** Monday of the week shown now — highlighted */
  selectedWeek: string;
  marksFor: (date: string) => MonthDayMarks;
  onPick: (date: string) => void;
}) {
  const months = useMemo(() => monthsBetween(from, to), [from, to]);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Opens with the week shown in the middle
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      const rows = scrollRef.current?.querySelectorAll<HTMLElement>('[data-selected-week]');
      rows?.[rows.length - 1]?.scrollIntoView({ block: 'center' });
    }, 30);
    return () => window.clearTimeout(t);
  }, [open, selectedWeek]);

  const weekEnd = (() => { const d = at(selectedWeek); d.setDate(d.getDate() + 6); return ymd(d); })();

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        onOpenAutoFocus={e => e.preventDefault()}
        className="rounded-t-2xl h-[80dvh] p-0 flex flex-col sm:w-[480px] sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:rounded-2xl"
      >
        <SheetHeader className="px-4 pt-4 pb-2 shrink-0">
          <SheetTitle className="text-base">Calendar</SheetTitle>
        </SheetHeader>
        <div className="grid grid-cols-7 px-3 pb-1 text-center text-xs text-muted-foreground shrink-0 border-b">
          {WEEKDAYS.map(d => <span key={d}>{d}</span>)}
        </div>

        <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 pb-6">
          {months.map(m => (
            <section key={m.key} className="pt-4">
              <h3 className="text-sm font-semibold px-1 mb-1">{m.label}</h3>
              {m.weeks.map((week, wi) => {
                const inSelected = week.some(d => d && d >= selectedWeek && d <= weekEnd);
                return (
                  <div key={wi} data-selected-week={inSelected || undefined} className={cn('grid grid-cols-7 rounded-lg', inSelected && 'bg-primary/5')}>
                    {week.map((d, di) => {
                      if (!d) return <span key={di} />;
                      const enabled = d >= from && d <= to;
                      const marks = enabled ? marksFor(d) : {};
                      const isToday = d === today;
                      return (
                        <button
                          key={d}
                          type="button"
                          disabled={!enabled}
                          onClick={() => onPick(d)}
                          className={cn(
                            'h-12 flex flex-col items-center justify-center gap-1 rounded-lg transition-colors',
                            enabled ? 'hover:bg-muted active:bg-muted/80' : 'opacity-30',
                          )}
                        >
                          <span className={cn(
                            'text-sm tabular-nums w-7 h-7 flex items-center justify-center rounded-full',
                            isToday && 'bg-primary text-primary-foreground font-semibold',
                            !isToday && d < today && 'text-muted-foreground',
                          )}>
                            {Number(d.slice(8))}
                          </span>
                          <span className="flex gap-0.5 h-1.5">
                            {marks.session && <span className={cn('w-1.5 h-1.5 rounded-full', marks.done ? 'bg-green-500' : 'bg-primary')} />}
                            {marks.test && <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />}
                            {marks.event && <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />}
                            {marks.appointment && <span className="w-1.5 h-1.5 rounded-full bg-violet-500" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </section>
          ))}
        </div>

        <div className="shrink-0 border-t px-4 py-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-primary" />Training</span>
          <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-green-500" />Done</span>
          <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-amber-500" />Test</span>
          <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-blue-500" />Event</span>
          <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-violet-500" />Appointment</span>
        </div>
      </SheetContent>
    </Sheet>
  );
}
