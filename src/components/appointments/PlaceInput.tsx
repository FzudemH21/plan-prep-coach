/**
 * The place of an appointment — a dropdown of the places used before (most recent first). Typing
 * narrows the list; a place not in it is simply typed in. Arrow keys + Enter pick one.
 */
import { useMemo, useState } from 'react';
import { ChevronDown, MapPin } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { Appointment } from '@/utils/appointments';

export function PlaceInput({ value, onChange, appointments }: {
  value: string;
  onChange: (place: string) => void;
  /** Where the places come from (all the coach's appointments) */
  appointments: Appointment[];
}) {
  const [open, setOpen] = useState(false);
  /** The list narrows only once something is typed (a chosen place shows the whole list again) */
  const [filtering, setFiltering] = useState(false);
  const [active, setActive] = useState(-1);

  const places = useMemo(() => {
    const seen = new Set<string>();
    return appointments
      .filter(a => a.place?.trim())
      .sort((a, b) => b.date.localeCompare(a.date))
      .flatMap(a => {
        const place = a.place!.trim();
        const key = place.toLowerCase();
        if (seen.has(key)) return [];
        seen.add(key);
        return [place];
      });
  }, [appointments]);

  const typed = value.trim().toLowerCase();
  const list = filtering && typed ? places.filter(p => p.toLowerCase().includes(typed)) : places;
  const show = open && list.length > 0;

  const choose = (p: string) => { onChange(p); setOpen(false); setFiltering(false); setActive(-1); };

  return (
    <div className="relative">
      <Input
        value={value}
        onChange={e => { onChange(e.target.value); setFiltering(true); setOpen(true); setActive(-1); }}
        onFocus={() => { setOpen(true); setFiltering(false); }}
        onClick={() => setOpen(true)}
        onBlur={() => { setOpen(false); setActive(-1); }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive(i => Math.min(list.length - 1, i + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => Math.max(-1, i - 1)); }
          else if (e.key === 'Enter' && show && active >= 0) { e.preventDefault(); choose(list[active]); }
          else if (e.key === 'Escape' && show) { e.stopPropagation(); setOpen(false); }
        }}
        placeholder="e.g. Studio, Hall 2"
        autoComplete="off"
        className={places.length > 0 ? 'pr-9' : undefined}
      />
      {places.length > 0 && (
        <button
          type="button"
          tabIndex={-1}
          aria-label="Places used before"
          onMouseDown={e => { e.preventDefault(); setFiltering(false); setOpen(o => !o); }}
          className="absolute right-0 top-0 h-full px-2.5 text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className="h-4 w-4" />
        </button>
      )}
      {show && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-md border bg-popover p-1 shadow-md">
          {list.map((p, i) => (
            <button
              key={p}
              type="button"
              // Before the input loses focus
              onMouseDown={e => { e.preventDefault(); choose(p); }}
              onMouseEnter={() => setActive(i)}
              className={cn(
                'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm',
                i === active ? 'bg-muted' : 'hover:bg-muted',
                p === value.trim() && 'font-medium',
              )}
            >
              <MapPin className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{p}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
