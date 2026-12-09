// Left / Right (and further measures) of a parameter in the Progress detail — coach mobile + athlete app
import { cn } from '@/lib/utils';

export function SeriesChips({
  series, value, onChange,
}: {
  series: Array<{ key: string; label: string }>;
  value: string | undefined;
  onChange: (key: string) => void;
}) {
  if (series.length < 2) return null;
  return (
    <div className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {series.map(s => (
        <button
          key={s.key}
          type="button"
          onClick={() => onChange(s.key)}
          className={cn(
            'h-11 min-w-[72px] flex-1 shrink-0 rounded-md px-3 text-sm font-medium transition-colors',
            value === s.key
              ? 'bg-primary text-primary-foreground'
              : 'bg-muted text-muted-foreground hover:bg-muted/80 active:bg-muted/60',
          )}
        >
          {s.label || '—'}
        </button>
      ))}
    </div>
  );
}
