/**
 * SideHistory — the history of a parameter recorded left / right: one row per testing occasion with both
 * sides, edited and deleted together. Results the athlete entered in the app can be corrected, not deleted.
 */
import { useState } from 'react';
import { format } from 'date-fns';
import { Check, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import type { ParameterValue } from '@/types/athlete';
import { limbSymmetryIndex } from '@/utils/parameterMeasures';
import { entryNote, sideEntries, type SideEntry, type SideEntryEdit } from '@/utils/sideEntries';
import { ValueAttachments } from './ValueAttachments';

const SIDES = [['L', 'Left'], ['R', 'Right']] as const;

export function SideHistory({ values, unit, showLsi, colors, onSave, onDelete }: {
  values: ParameterValue[];
  unit?: string | null;
  showLsi: boolean;
  colors: Record<'L' | 'R', string>;
  /** false: not saved, the entry stays open */
  onSave: (entry: SideEntry, edit: SideEntryEdit) => Promise<boolean>;
  onDelete: (entry: SideEntry) => void;
}) {
  const [editing, setEditing] = useState<{ key: string; edit: SideEntryEdit } | null>(null);
  const [saving, setSaving] = useState(false);
  const entries = sideEntries(values);
  const u = unit ? ` ${unit}` : '';

  const editRow = (e: SideEntry, edit: SideEntryEdit) => {
    const change = (patch: Partial<SideEntryEdit>) => setEditing({ key: e.key, edit: { ...edit, ...patch } });
    const valid = !!(edit.L.trim() || edit.R.trim());
    const save = async () => {
      if (!valid || saving) return;
      setSaving(true);
      const saved = await onSave(e, edit);
      setSaving(false);
      if (saved) setEditing(null);
    };
    const onKeyDown = (ev: React.KeyboardEvent) => {
      if (ev.key === 'Enter') void save();
      if (ev.key === 'Escape') setEditing(null);
    };
    return (
      <div key={e.key} className="px-4 py-3 text-sm space-y-2 bg-muted/30">
        <div className="flex flex-wrap gap-2 items-end">
          <div className="space-y-1">
            <Label className="text-xs">Date</Label>
            <Input type="date" value={edit.day} onChange={ev => change({ day: ev.target.value })} className="h-8 text-sm w-36" />
          </div>
          {SIDES.map(([side, label]) => (
            <div key={side} className="space-y-1 flex-1 min-w-[6rem]">
              <Label className="text-xs" style={{ color: colors[side] }}>{label}{unit ? ` (${unit})` : ''}</Label>
              <Input autoFocus={side === 'L'} aria-label={`Edit ${label.toLowerCase()}`} value={edit[side]}
                onChange={ev => change({ [side]: ev.target.value })} onKeyDown={onKeyDown} className="h-8 text-sm" />
            </div>
          ))}
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Note <span className="font-normal">(optional)</span></Label>
          <Input value={edit.note} onChange={ev => change({ note: ev.target.value })} onKeyDown={onKeyDown}
            placeholder="Testing conditions, remarks…" className="h-8 text-sm" />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setEditing(null)}>Cancel</Button>
          <Button size="sm" className="h-7 text-xs gap-1" onClick={() => void save()} disabled={!valid || saving}>
            <Check className="h-3 w-3" /> Save
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className="border rounded-lg divide-y">
      {entries.map(e => {
        if (editing?.key === e.key) return editRow(e, editing.edit);
        const lsi = showLsi ? limbSymmetryIndex(e.L?.value, e.R?.value) : null;
        const note = entryNote(e);
        const attachments = [...(e.L?.attachments ?? []), ...(e.R?.attachments ?? [])];
        return (
          <div key={e.key} className={cn('px-4 py-2.5 text-sm group', e.selfReported && 'bg-amber-50/40')}>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground text-xs w-28 shrink-0">{format(new Date(`${e.day}T12:00:00`), 'MMM d, yyyy')}</span>
              <div className="flex flex-1 flex-wrap items-baseline gap-x-6 gap-y-0.5">
                {SIDES.map(([side, label]) => (
                  <span key={side} className="font-medium min-w-[7rem]">
                    <span className="text-xs font-medium mr-2" style={{ color: colors[side] }}>{label}</span>
                    {e[side] ? `${e[side]!.value}${u}` : '–'}
                  </span>
                ))}
                {lsi !== null && <span className="text-xs text-muted-foreground">LSI {lsi} %</span>}
              </div>
              {e.selfReported && (
                <span className="text-[10px] font-medium text-amber-700 bg-amber-100 border border-amber-200 rounded-full px-2 py-0.5 shrink-0 mr-1">
                  Self-reported
                </span>
              )}
              <div className="flex gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 shrink-0">
                <Button variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground hover:text-foreground" title="Edit measurement"
                  onClick={() => setEditing({ key: e.key, edit: { day: e.day, L: e.L?.value ?? '', R: e.R?.value ?? '', note } })}>
                  <Pencil className="h-3 w-3" />
                </Button>
                {!e.selfReported && (
                  <Button variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground hover:text-destructive"
                    title={e.L && e.R ? 'Delete measurement (left and right)' : 'Delete measurement'} onClick={() => onDelete(e)}>
                    <Trash2 className="h-3 w-3" />
                  </Button>
                )}
              </div>
            </div>
            {note && <p className="text-xs text-muted-foreground mt-1 ml-28 italic">"{note}"</p>}
            <ValueAttachments paths={attachments} />
          </div>
        );
      })}
    </div>
  );
}
