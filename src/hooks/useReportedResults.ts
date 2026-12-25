/**
 * useReportedResults — the results an athlete entered in the athlete app (athlete_test_results), by the
 * reference they are stored under (utils/parameterMeasures measureRef), and changing them: the coach can
 * correct a wrong entry. A change is only shown once the database has confirmed it.
 */
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import type { ParameterValue } from '@/types/athlete';
import type { SideValueChange } from '@/utils/sideEntries';

interface Row { id: string; parameter_id: string; value: string; recorded_at: string; note: string | null; attachments?: string[] | null }
/** Rows per request (Supabase returns at most 1000; daily check-in answers are in here too) */
const PAGE = 1000;

async function loadRows(connectionId: string): Promise<Row[] | null> {
  // With attachments (photos / videos); falls back to the columns that exist before the attachments
  // migration has been run
  for (const columns of ['id, parameter_id, value, recorded_at, note, attachments', 'id, parameter_id, value, recorded_at, note']) {
    const rows: Row[] = [];
    let failed = false;
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase.from('athlete_test_results').select(columns)
        .eq('athlete_connection_id', connectionId).order('id').range(from, from + PAGE - 1);
      if (error) { failed = true; break; }
      rows.push(...((data ?? []) as unknown as Row[]));
      if (!data || data.length < PAGE) break;
    }
    if (!failed) return rows;
  }
  return null;
}

const toValue = (row: Row): ParameterValue => ({
  id: row.id,
  value: row.value,
  recordedAt: row.recorded_at,
  selfReported: true,
  note: row.note ?? undefined,
  attachments: Array.isArray(row.attachments) && row.attachments.length > 0 ? row.attachments : undefined,
});

export function useReportedResults(connection: { id: string } | undefined) {
  const [reported, setReported] = useState<Map<string, ParameterValue[]>>(new Map());

  useEffect(() => {
    if (!connection) { setReported(new Map()); return; }
    let cancelled = false;
    void loadRows(connection.id).then(rows => {
      if (cancelled || !rows) return;
      const map = new Map<string, ParameterValue[]>();
      for (const row of rows) map.set(row.parameter_id, [...(map.get(row.parameter_id) ?? []), toValue(row)]);
      setReported(map);
    });
    return () => { cancelled = true; };
  }, [connection]);

  /** `refOf`: where a side's values are stored. Throws when the database didn't take a change. */
  const changeReported = useCallback(async (changes: SideValueChange[], refOf: (side: 'L' | 'R') => string) => {
    if (!connection) throw new Error('No athlete app account');
    const table = () => supabase.from('athlete_test_results');
    const confirmed = ({ data, error }: { data: unknown[] | null; error: { message: string } | null }) => {
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error('You are not allowed to change this result');
    };
    /** Takes a value out of the map and puts the new version (null: none) under `ref` or where it was */
    const show = (id: string | null, next: (old: ParameterValue | undefined) => ParameterValue | null, ref?: string) => setReported(prev => {
      const map = new Map(prev);
      let old: ParameterValue | undefined;
      let oldRef: string | undefined;
      if (id) for (const [key, list] of map) {
        const found = list.find(v => v.id === id);
        if (found) { old = found; oldRef = key; map.set(key, list.filter(v => v.id !== id)); break; }
      }
      const value = next(old);
      const target = ref ?? oldRef;
      if (value && target) map.set(target, [...(map.get(target) ?? []), value]);
      return map;
    });

    // Entered on the wrong side (one side emptied, the other filled in): the result moves to the other
    // side and keeps its photos / videos
    const add = changes.find(c => c.type === 'add');
    const remove = changes.find(c => c.type === 'delete');
    if (add?.type === 'add' && remove?.type === 'delete' && changes.length === 2) {
      const ref = refOf(add.side);
      confirmed(await table().update({ parameter_id: ref, value: add.value, recorded_at: add.recordedAt, note: add.note ?? null }).eq('id', remove.id).select('id'));
      show(remove.id, old => ({ ...old!, value: add.value, recordedAt: add.recordedAt, note: add.note }), ref);
      return;
    }
    for (const c of changes) {
      if (c.type === 'update') {
        confirmed(await table().update({ value: c.patch.value, recorded_at: c.patch.recordedAt, note: c.patch.note ?? null }).eq('id', c.id).select('id'));
        show(c.id, old => (old ? { ...old, ...c.patch } : null));
      } else if (c.type === 'delete') {
        confirmed(await table().delete().eq('id', c.id).select('id'));
        show(c.id, () => null);
      } else {
        const ref = refOf(c.side);
        const res = await table().insert({ athlete_connection_id: connection.id, parameter_id: ref, value: c.value, recorded_at: c.recordedAt, note: c.note ?? null }).select('id');
        confirmed(res);
        show(null, () => ({ id: (res.data as { id: string }[])[0].id, value: c.value, recordedAt: c.recordedAt, note: c.note, selfReported: true }), ref);
      }
    }
  }, [connection]);

  return { reported, changeReported };
}
