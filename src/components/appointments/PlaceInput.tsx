/**
 * The place of an appointment — free text, with the places used before as suggestions (most recent
 * first, filtered by what is typed).
 */
import { useMemo, useState } from 'react';
import { MapPin } from 'lucide-react';
import { Input } from '@/components/ui/input';
import type { Appointment } from '@/utils/appointments';

const MAX_SUGGESTIONS = 6;

export function PlaceInput({ value, onChange, appointments }: {
  value: string;
  onChange: (place: string) => void;
  /** Where the places come from (all the coach's appointments) */
  appointments: Appointment[];
}) {
  const [open, setOpen] = useState(false);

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
  const suggestions = places
    .filter(p => p.toLowerCase() !== typed && (!typed || p.toLowerCase().includes(typed)))
    .slice(0, MAX_SUGGESTIONS);

  return (
    <div className="relative">
      <Input
        value={value}
        onChange={e => { onChange(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={e => { if (e.key === 'Escape' && open && suggestions.length > 0) { e.stopPropagation(); setOpen(false); } }}
        placeholder="e.g. Studio, Hall 2"
        autoComplete="off"
      />
      {open && suggestions.length > 0 && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 rounded-md border bg-popover p-1 shadow-md">
          {suggestions.map(p => (
            <button
              key={p}
              type="button"
              // Before the input loses focus
              onMouseDown={e => { e.preventDefault(); onChange(p); setOpen(false); }}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-muted"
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
