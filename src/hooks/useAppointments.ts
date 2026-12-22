/**
 * useAppointments — the appointments of the athletes this coach reaches (table `appointments`,
 * supabase/migrations/20261204_appointments.sql; the table's rules decide which rows come back).
 *
 * One shared list per login: the calendar, the Services tab and the Billing page all show the same
 * data, and a change made in one shows in the others at once. Before the SQL has run the table is
 * missing: the list is empty and `available` is false (the app works as before).
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { supabase } from '@/lib/supabase';
import { useDataScope } from '@/hooks/useDataScope';
import { useOnLiveRefresh } from '@/hooks/useLiveRefresh';
import { appointmentToRow, rowToAppointment, type Appointment } from '@/utils/appointments';

interface State {
  ownerId: string | null;
  list: Appointment[];
  loaded: boolean;
  available: boolean;
}

let state: State = { ownerId: null, list: [], loaded: false, available: true };
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;
/** Which account's list is being loaded */
let loadingOwner: string | null = null;
/** Changes made here: how many were started or finished, and how many are being saved right now */
let changes = 0;
let writing = 0;
/** A reload was dropped because of a change being saved — done again once it is saved */
let reloadAfterWrite = false;

function set(next: Partial<State>) {
  state = { ...state, ...next };
  listeners.forEach(l => l());
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => state;

const missingTable = (err: { code?: string; message?: string }) =>
  err.code === '42P01' || err.code === 'PGRST205' || (/appointments/.test(err.message ?? '') && /exist|find/.test(err.message ?? ''));

async function load(ownerId: string): Promise<void> {
  const startedAt = changes;
  const { data, error } = await supabase
    .from('appointments')
    .select('*')
    .eq('coach_user_id', ownerId)
    .is('deleted_at', null)
    .order('date', { ascending: true });
  if (state.ownerId !== ownerId) return; // logged out / switched meanwhile
  // Changed here while this was loading: the answer may be from before the change — a deleted
  // appointment would come back, a new one disappear. Loaded again instead.
  if (writing > 0) { reloadAfterWrite = true; return; }
  if (changes !== startedAt) return load(ownerId);
  if (error) {
    if (missingTable(error)) set({ list: [], loaded: true, available: false });
    else { console.error('[useAppointments] load error', error); set({ loaded: true }); }
    return;
  }
  const list = (data ?? []).map(r => rowToAppointment(r as Record<string, unknown>));
  if (JSON.stringify(list) !== JSON.stringify(state.list) || !state.loaded) set({ list, loaded: true, available: true });
}

function ensure(ownerId: string, force = false) {
  if (state.ownerId !== ownerId) { set({ ownerId, list: [], loaded: false, available: true }); force = true; }
  if (!force && state.loaded) return;
  if (loading && loadingOwner === ownerId) return; // already on its way
  loadingOwner = ownerId;
  const run = load(ownerId).finally(() => { if (loading === run) loading = null; });
  loading = run;
}

/** Runs a change's save; reloads that overlap with it are not taken over (see load) */
async function tracked<T>(save: () => Promise<T>): Promise<T> {
  changes += 1; writing += 1;
  try {
    return await save();
  } finally {
    changes += 1; writing -= 1;
    if (writing === 0 && reloadAfterWrite) {
      reloadAfterWrite = false;
      const owner = state.ownerId;
      // After the running load has ended (it was the one dropped)
      if (owner) void Promise.resolve(loading).then(() => { if (state.ownerId === owner) ensure(owner, true); });
    }
  }
}

/** Replaces one appointment in the list (or adds it) */
function put(a: Appointment) {
  const exists = state.list.some(x => x.id === a.id);
  set({ list: exists ? state.list.map(x => (x.id === a.id ? a : x)) : [...state.list, a] });
}

export function useAppointments(athleteId?: string) {
  const { dataId: ownerId } = useDataScope('athletes');
  const s = useSyncExternalStore(subscribe, snapshot);

  useEffect(() => { if (ownerId) ensure(ownerId); }, [ownerId]);
  useOnLiveRefresh(() => { if (ownerId && state.available) ensure(ownerId, true); });

  const current = s.ownerId === ownerId ? s : { list: [] as Appointment[], loaded: false, available: true };
  const appointments = athleteId ? current.list.filter(a => a.athleteId === athleteId) : current.list;

  /** Adds or changes an appointment (shown at once; put back when saving fails) */
  const saveAppointment = useCallback((a: Appointment): Promise<void> => tracked(async () => {
    if (!ownerId) throw new Error('Not signed in');
    const before = state.list.find(x => x.id === a.id);
    put(a);
    const row: Record<string, unknown> = { ...appointmentToRow(a), coach_user_id: ownerId, updated_at: new Date().toISOString() };
    const write = (r: Record<string, unknown>) => (before
      ? supabase.from('appointments').update(r).eq('id', a.id)
      : supabase.from('appointments').insert(r));
    let { error } = await write(row);
    // Before the SQL 20261204_appointment_team: without the team (the first coach and all names stay)
    if (error && /delivered_by_team/.test(error.message ?? '')) {
      delete row.delivered_by_team;
      ({ error } = await write(row));
    }
    // Before the SQL 20261218_appointment_discount: without the column — unless a discount is set
    let needsDiscountSql = false;
    if (error && /discount/.test(error.message ?? '')) {
      if (a.discount) needsDiscountSql = true;
      else {
        delete row.discount;
        ({ error } = await write(row));
      }
    }
    if (error) {
      if (before) put(before); else set({ list: state.list.filter(x => x.id !== a.id) });
      throw new Error(needsDiscountSql
        ? 'Discounts on appointments need the SQL 20261218_appointment_discount.sql'
        : missingTable(error) ? 'Appointments are not set up yet (SQL)' : error.message);
    }
  }), [ownerId]);

  /** Several at once (moving a session's appointments along) */
  const saveAppointments = useCallback(async (list: Appointment[]): Promise<void> => {
    for (const a of list) await saveAppointment(a);
  }, [saveAppointment]);

  /** Marked as deleted (kept in the table) */
  const deleteAppointment = useCallback((id: string): Promise<void> => tracked(async () => {
    const before = state.list.find(x => x.id === id);
    if (!before) return;
    set({ list: state.list.filter(x => x.id !== id) });
    const { error } = await supabase.from('appointments')
      .update({ deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', id);
    if (error) { put(before); throw new Error(error.message); }
  }), []);

  return {
    appointments,
    loaded: current.loaded,
    available: current.available,
    saveAppointment,
    saveAppointments,
    deleteAppointment,
  };
}

/** A new appointment id (the table's id is a uuid) */
export const newAppointmentId = () => crypto.randomUUID();
