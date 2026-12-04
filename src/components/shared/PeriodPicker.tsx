/**
 * Pick a period: a preset (this month, last 30 days, …) or any range on the calendar.
 * Dates are yyyy-MM-dd, both ends included.
 */
import { useState } from 'react';
import { CalendarDays, ChevronDown } from 'lucide-react';
import type { DateRange } from 'react-day-picker';
import {
  endOfMonth, endOfYear, format, isSameYear, parseISO, startOfMonth, startOfYear, subDays, subMonths, subYears,
} from 'date-fns';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export interface Period { from: string; to: string }

const ymd = (d: Date) => format(d, 'yyyy-MM-dd');
const at = (s: string) => parseISO(`${s}T12:00:00`);

const PERIOD_PRESETS: { key: string; label: string; range: (today: Date) => Period }[] = [
  { key: 'this-month', label: 'This month', range: t => ({ from: ymd(startOfMonth(t)), to: ymd(endOfMonth(t)) }) },
  { key: 'last-month', label: 'Last month', range: t => ({ from: ymd(startOfMonth(subMonths(t, 1))), to: ymd(endOfMonth(subMonths(t, 1))) }) },
  { key: 'last-30', label: 'Last 30 days', range: t => ({ from: ymd(subDays(t, 29)), to: ymd(t) }) },
  { key: 'last-3m', label: 'Last 3 months', range: t => ({ from: ymd(subDays(subMonths(t, 3), -1)), to: ymd(t) }) },
  { key: 'last-6m', label: 'Last 6 months', range: t => ({ from: ymd(subDays(subMonths(t, 6), -1)), to: ymd(t) }) },
  { key: 'this-year', label: 'This year', range: t => ({ from: ymd(startOfYear(t)), to: ymd(endOfYear(t)) }) },
  { key: 'last-year', label: 'Last year', range: t => ({ from: ymd(startOfYear(subYears(t, 1))), to: ymd(endOfYear(subYears(t, 1))) }) },
];

/** "1 – 31 Dec 2026" / "5 Sep – 4 Dec 2026" / "1 Dec 2026 – 31 Jan 2027" */
function periodLabel({ from, to }: Period): string {
  const a = at(from), b = at(to);
  if (from === to) return format(a, 'd MMM yyyy');
  if (!isSameYear(a, b)) return `${format(a, 'd MMM yyyy')} – ${format(b, 'd MMM yyyy')}`;
  if (a.getMonth() === b.getMonth()) return `${format(a, 'd')} – ${format(b, 'd MMM yyyy')}`;
  return `${format(a, 'd MMM')} – ${format(b, 'd MMM yyyy')}`;
}

export function PeriodPicker({ value, onChange, className }: {
  value: Period;
  onChange: (p: Period) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  /** The range being picked on the calendar (first click: start, second: end) */
  const [draft, setDraft] = useState<DateRange | undefined>();
  const today = new Date();
  const preset = PERIOD_PRESETS.find(p => {
    const r = p.range(today);
    return r.from === value.from && r.to === value.to;
  });

  const pick = (p: Period) => { onChange(p); setOpen(false); };

  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); setDraft(undefined); }}>
      <PopoverTrigger asChild>
        <Button variant="outline" className={cn('justify-between gap-2 font-normal', className)}>
          <CalendarDays className="h-4 w-4 shrink-0 opacity-60" />
          <span className="truncate">
            {preset && <span className="font-medium">{preset.label} · </span>}
            {periodLabel(value)}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-0 flex">
        <div className="flex flex-col gap-0.5 border-r p-2 min-w-[140px]">
          {PERIOD_PRESETS.map(p => (
            <button
              key={p.key}
              type="button"
              onClick={() => pick(p.range(today))}
              className={cn(
                'rounded-sm px-2 py-1.5 text-left text-sm hover:bg-muted',
                preset?.key === p.key && 'bg-muted font-medium',
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
        <Calendar
          mode="range"
          numberOfMonths={2}
          showOutsideDays={false}
          defaultMonth={subMonths(at(value.to), 1)}
          selected={draft ?? { from: at(value.from), to: at(value.to) }}
          onSelect={(_range, day) => {
            // A new pick starts at the clicked day; the second click ends it
            if (!draft?.from || draft.to) { setDraft({ from: day, to: undefined }); return; }
            const [a, b] = day < draft.from ? [day, draft.from] : [draft.from, day];
            setDraft(undefined);
            pick({ from: ymd(a), to: ymd(b) });
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
