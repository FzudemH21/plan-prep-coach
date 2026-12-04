/**
 * Pick one or more of the organization's coaches (who delivers an appointment or a package's
 * service). The order ticked is kept — the first one leads. Coaches who left stay listed by the name
 * stored with the entry.
 */
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { useOrgCoaches } from '@/hooks/useOrgCoaches';
import type { TeamMember } from '@/utils/billing';

export function CoachPicker({ value, onChange, known = [], className }: {
  /** Coach ids, the first one leads */
  value: string[];
  onChange: (ids: string[]) => void;
  /** The team stored before (names of coaches no longer in the organization) */
  known?: TeamMember[];
  className?: string;
}) {
  const { user } = useAuth();
  const { coaches } = useOrgCoaches();
  const formerName = (id: string) => known.find(m => m.id === id)?.name ?? 'Former coach';
  const options = [
    ...(coaches.length > 0 ? coaches : user ? [{ userId: user.id, label: 'Me' }] : []).map(c => ({ id: c.userId, label: c.label })),
    ...value.filter(id => !coaches.some(c => c.userId === id) && id !== user?.id).map(id => ({ id, label: formerName(id) })),
  ];
  const label = value.map(id => options.find(o => o.id === id)?.label ?? formerName(id)).join(', ');
  const toggle = (id: string, on: boolean) => onChange(on ? [...value.filter(x => x !== id), id] : value.filter(x => x !== id));

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className={cn('w-full justify-between px-3 font-normal', className)}>
          <span className={cn('truncate', !value.length && 'text-muted-foreground')}>{label || 'Not set'}</span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-1">
        {options.map(o => (
          <label key={o.id} className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm cursor-pointer hover:bg-muted">
            <Checkbox checked={value.includes(o.id)} onCheckedChange={c => toggle(o.id, c === true)} />
            <span className="truncate">{o.label}</span>
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}
