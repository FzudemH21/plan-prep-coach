/**
 * sideEntries — left and right values of one testing occasion as ONE entry: they are added together, so
 * the history shows, edits and deletes them together. Stored are still two values (one per side).
 */
import { format } from 'date-fns';
import type { ParameterValue } from '@/types/athlete';

export interface SideEntry {
  key: string;
  /** yyyy-MM-dd (local) */
  day: string;
  selfReported: boolean;
  L?: ParameterValue;
  R?: ParameterValue;
}

export const localDay = (recordedAt: string): string => format(new Date(recordedAt), 'yyyy-MM-dd');

/**
 * Newest first. Left and right of the same day belong together; tested several times that day, the first
 * left goes with the first right and so on. Values from the athlete app stay apart from the coach's.
 */
export function sideEntries(values: ParameterValue[]): SideEntry[] {
  const byDay = new Map<string, { day: string; selfReported: boolean; L: ParameterValue[]; R: ParameterValue[] }>();
  for (const v of values) {
    if (v.side !== 'L' && v.side !== 'R') continue;
    const day = localDay(v.recordedAt);
    const key = `${day}|${v.selfReported ? 'athlete' : 'coach'}`;
    const group = byDay.get(key) ?? { day, selfReported: !!v.selfReported, L: [], R: [] };
    group[v.side].push(v);
    byDay.set(key, group);
  }
  return [...byDay.values()]
    .sort((a, b) => b.day.localeCompare(a.day))
    .flatMap((g) => {
      // Same time first, else in the order they were recorded
      const byTime = (a: ParameterValue, b: ParameterValue) => a.recordedAt.localeCompare(b.recordedAt);
      const L = g.L.sort(byTime);
      const R = g.R.sort(byTime);
      return Array.from({ length: Math.max(L.length, R.length) }, (_, i): SideEntry => ({
        key: L[i]?.id ?? R[i]?.id ?? `${g.day}-${i}`, day: g.day, selfReported: g.selfReported, L: L[i], R: R[i],
      })).reverse();
    });
}

/** The note of an entry: the one both sides share, or both notes */
export function entryNote(e: SideEntry): string {
  return [...new Set([e.L?.note?.trim(), e.R?.note?.trim()].filter((n): n is string => !!n))].join(' · ');
}

export interface SideEntryEdit { day: string; L: string; R: string; note: string }
export type SideValueChange =
  | { type: 'update'; id: string; patch: { value: string; recordedAt: string; note?: string } }
  | { type: 'add'; side: 'L' | 'R'; value: string; recordedAt: string; note?: string }
  | { type: 'delete'; id: string };

/**
 * What an edited entry changes in the stored values: only what is different. An emptied side is removed,
 * a side that was missing is added; with both sides empty nothing is changed.
 */
export function sideEntryChanges(e: SideEntry, edit: SideEntryEdit): SideValueChange[] {
  if (!edit.L.trim() && !edit.R.trim()) return [];
  const sameDay = !edit.day || edit.day === e.day;
  const noteChanged = edit.note.trim() !== entryNote(e);
  const newNote = edit.note.trim() || undefined;
  return (['L', 'R'] as const).flatMap((side): SideValueChange[] => {
    const stored = e[side];
    const value = edit[side].trim();
    if (!stored) {
      if (!value) return [];
      const other = e[side === 'L' ? 'R' : 'L'];
      return [{
        type: 'add', side, value, note: newNote,
        recordedAt: sameDay && other ? other.recordedAt : new Date(`${edit.day || e.day}T12:00:00`).toISOString(),
      }];
    }
    if (!value) return [{ type: 'delete', id: stored.id }];
    if (value === stored.value && sameDay && !noteChanged) return [];
    return [{
      type: 'update', id: stored.id,
      patch: {
        value,
        // The original time stays while the date is the same
        recordedAt: sameDay ? stored.recordedAt : new Date(`${edit.day}T12:00:00`).toISOString(),
        // Two different notes stay with their sides unless the text was changed
        note: noteChanged ? newNote : stored.note,
      },
    }];
  });
}
