/**
 * A store kept as one Supabase row per record (e.g. one per athlete) instead of one row holding
 * everything. Pages keep working on the whole data (`T`) as before; `split` cuts it into records and
 * `join` puts them back together. A save compares every record with what is stored and writes only
 * the records that changed — so a save can't touch, let alone overwrite, any other record.
 *
 * - Nothing is saved before the data has really been loaded (a failed load blocks saving).
 * - Removing records is limited per save (`maxRemovalsPerSave` / `refuseEmptying` of the
 *   `guardedPrefix` records), so a save built on missing data can't empty the store; removed records
 *   keep their row, marked deleted.
 * - A record whose write failed stays "changed" and is written with the next save.
 * - Writes of one record run one after another, the newest last. Many records at once (the first
 *   copy, an import) are written in batches.
 * - A stored record that `join` can't place (e.g. an exercise whose library row is missing) is left
 *   alone: never removed or overwritten by a save.
 * - The old one-row table stays as a frozen backup: copied over on the first load; afterwards only
 *   records that exist there but not here (e.g. added by a tab still running the old code) are taken.
 * - Without the new table (SQL not run yet) everything works on the old row as before.
 * - Several stores can share one table (`store`: the value of its `store` column).
 * - A copy in the browser (`cacheKey`) is shown right away while loading, as pages expect the data
 *   at once (e.g. an athlete's page opened directly). Only for showing: nothing is saved before the
 *   real data has loaded, and the loaded data replaces it.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { supabase } from '@/lib/supabase';
import { toast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { canEditIn, dataIdFor, isSharedIn, resolveDataScope, type DataArea, type DataScope } from '@/lib/dataScope';

export interface RecordStoreConfig<T> {
  /** One row per record: (coach_user_id, [store,] id, data, deleted_at, updated_at) */
  table: string;
  /** The table holds several stores: this store's value of the `store` column */
  store?: string;
  /** The old one-row-per-coach table: (user_id, data, updated_at); none for stores that never had one */
  legacyTable?: string;
  /** Shown in messages, e.g. "athlete data" */
  label: string;
  /** The data when nothing has been stored yet */
  defaultValue: () => T;
  /** Brings old stored formats up to date (the old row and the browser copy) */
  migrate: (raw: unknown) => T;
  split: (data: T) => Record<string, unknown>;
  join: (records: Record<string, unknown>) => T;
  /** The records whose removal is limited (e.g. athletes, exercise libraries) */
  guardedPrefix?: (id: string) => boolean;
  /** At most this many guarded records removed by one save */
  maxRemovalsPerSave?: number;
  /** Refuse a save that removes more than one guarded record and leaves none (built on empty data) */
  refuseEmptying?: boolean;
  /** Browser copy shown while loading (ends in "_sb_cache": dropped first when storage is full) */
  cacheKey?: string;
  /** Older browser copies to remove */
  oldCacheKeys?: string[];
  /** The area whose rights apply; areas shared with the organization load the organization's data */
  area?: DataArea;
  /** The organization's data may legitimately be empty (e.g. no saved sessions yet) — otherwise an
   *  empty result from the organization's account counts as a failed load */
  sharedMayBeEmpty?: boolean;
}

/** How a store is loaded: in someone else's (the organization's) account, and whether saving is allowed */
export interface LoadOptions {
  shared?: boolean;
  canEdit?: boolean;
}

type Status = 'idle' | 'loading' | 'loaded' | 'failed';

interface StoreState<T> {
  userId: string | null;
  status: Status;
  mode: 'rows' | 'legacy';
  data: T;
}

export class RecordStoreNotLoadedError extends Error {
  constructor(label: string) {
    super(`Your ${label} has not been loaded yet — nothing was saved`);
    this.name = 'RecordStoreNotLoadedError';
  }
}

const LOAD_ATTEMPTS = 3;
/** Rows per request when loading (Supabase returns at most 1000) */
const PAGE = 1000;
/** From this many records written at once: in batches instead of one request each */
const BATCH_FROM = 8;
const BATCH_SIZE = 200;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function isMissingTable(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === '42P01' || error.code === 'PGRST205' || /not find the table|does not exist/i.test(error.message ?? '');
}

async function withRetries<R>(what: string, run: () => PromiseLike<{ data: R; error: { code?: string; message?: string } | null }>): Promise<R> {
  for (let attempt = 1; ; attempt++) {
    const { data, error } = await run();
    if (!error) return data;
    if (isMissingTable(error)) throw error;
    console.error(`[recordStore] ${what} failed (attempt ${attempt}):`, error);
    if (attempt >= LOAD_ATTEMPTS) throw error;
    await sleep(1000 * attempt);
  }
}

export interface RecordStore<T> {
  label: string;
  area?: DataArea;
  getState: () => StoreState<T>;
  subscribe: (fn: () => void) => () => void;
  ensureLoaded: (userId: string, options?: LoadOptions) => Promise<void>;
  reset: () => void;
  save: (next: T) => Promise<void>;
  /** Records confirmed as stored in Supabase (ids) */
  savedIds: () => Set<string>;
  /**
   * Takes over what others changed meanwhile (another coach, another device): asks for the change
   * times only, then loads just the changed records. Never while a save is running, never over a
   * local change that isn't stored yet. True when something changed.
   */
  refresh: () => Promise<boolean>;
}

/** Every store, for refreshing them together (see refreshAllRecordStores) */
const allStores = new Set<RecordStore<unknown>>();

/** Takes over others' changes in every loaded store (see RecordStore.refresh) */
export async function refreshAllRecordStores(): Promise<void> {
  await Promise.all([...allStores].map(s => s.refresh().catch(err => { console.warn(`[recordStore] ${s.label}: refresh failed`, err); return false; })));
}

/** JSON with sorted keys: the database returns keys in its own order, which is no change — else the
 *  first save after loading would write every record, over newer versions of other people */
const jsonOf = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : v));

const timeOf = (s: string | null | undefined): number => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

export function createRecordStore<T>(config: RecordStoreConfig<T>): RecordStore<T> {
  const name = config.store ? `${config.table}/${config.store}` : config.table;

  // ─── Browser copy (only for showing while loading) ──────────────────────────
  const readCache = (): { userId: string; data: T } | null => {
    if (!config.cacheKey) return null;
    try {
      const raw = localStorage.getItem(config.cacheKey);
      const parsed = raw ? JSON.parse(raw) as { userId?: string; data?: unknown } : null;
      return parsed?.userId && parsed.data ? { userId: parsed.userId, data: config.migrate(parsed.data) } : null;
    } catch { return null; }
  };
  const writeCache = (userId: string, data: T) => {
    if (!config.cacheKey) return;
    try { localStorage.setItem(config.cacheKey, JSON.stringify({ userId, data })); } catch { /* only a convenience */ }
  };
  const clearCache = () => {
    try { if (config.cacheKey) localStorage.removeItem(config.cacheKey); } catch { /* ignore */ }
  };
  try { config.oldCacheKeys?.forEach(key => localStorage.removeItem(key)); } catch { /* ignore */ }
  let cached = readCache();

  const fresh = (userId: string | null): StoreState<T> => ({
    userId,
    status: 'idle',
    mode: 'rows',
    // Before the login is known: the copy of whoever used this browser last (replaced right after)
    data: cached && (userId === null || cached.userId === userId) ? cached.data : config.defaultValue(),
  });
  let state: StoreState<T> = fresh(null);
  const listeners = new Set<() => void>();
  let loadPromise: Promise<void> | null = null;
  /** Record id → JSON of the version stored in Supabase (what a save compares against) */
  let stored = new Map<string, string>();
  /** Record id → when it was last stored (updated_at, ms) — what a refresh compares against */
  let versions = new Map<string, number>();
  /** Records a save wrote (or tried to) that aren't stored yet — the only local changes a refresh keeps */
  let unstored = new Set<string>();
  /** Counts saves: a refresh that overlapped a save is dropped */
  let saveSeq = 0;
  /** Loaded from the organization's account (no old-storage copy, never default data) */
  let sharedMode = false;
  let editable = true;
  const seenKey = (userId: string) => (config.store
    ? `${config.table}_${config.store}_LegacySeen_${userId}`
    : `${config.table}LegacySeen_${userId}`);

  const setState = (next: Partial<StoreState<T>>) => {
    state = { ...state, ...next };
    listeners.forEach(fn => fn());
  };

  let warnedLoad = false;
  const warnLoadFailed = () => {
    if (warnedLoad) return;
    warnedLoad = true;
    toast({
      title: `Your ${config.label} could not be loaded`,
      description: 'Changes cannot be saved right now, so nothing gets overwritten. Check the connection and reload the page.',
      variant: 'destructive',
      duration: 15000,
    });
  };
  let warnedSaveAt = 0;
  const warnSaveFailed = () => {
    if (Date.now() - warnedSaveAt < 10000) return;
    warnedSaveAt = Date.now();
    toast({
      title: 'Not saved yet',
      description: `A change to your ${config.label} could not be stored. It is kept and stored with your next change — or reload the page to see what is saved.`,
      variant: 'destructive',
      duration: 10000,
    });
  };

  // ─── Writing ────────────────────────────────────────────────────────────────

  const rowOf = (userId: string, id: string, data: unknown, deleted: boolean, now: string) => ({
    coach_user_id: userId,
    ...(config.store ? { store: config.store } : {}),
    id,
    data,
    deleted_at: deleted ? now : null,
    updated_at: now,
  });
  const onConflict = config.store ? 'coach_user_id,store,id' : 'coach_user_id,id';
  const writeRows = async (rows: ReturnType<typeof rowOf>[]) => {
    const { error } = await supabase.from(config.table).upsert(rows, { onConflict });
    if (error) throw error;
  };

  interface Pending { id: string; data: unknown; json: string; deleted: boolean }
  const markStored = (userId: string, entry: Pending, at: string) => {
    if (state.userId !== userId) return;
    if (entry.deleted) stored.delete(entry.id); else stored.set(entry.id, entry.json);
    versions.set(entry.id, timeOf(at));
    if (!queued.has(entry.id)) unstored.delete(entry.id);
  };

  // Per record: the version waiting to be written (only the newest is written, one at a time)
  const queued = new Map<string, Pending>();
  // A record's running write; it also writes what is queued meanwhile, so callers wait for it
  const running = new Map<string, Promise<boolean>>();
  const drain = async (userId: string, id: string): Promise<boolean> => {
    let ok = true;
    try {
      for (let entry = queued.get(id); entry; entry = queued.get(id)) {
        queued.delete(id);
        const row = rowOf(userId, id, entry.data, entry.deleted, new Date().toISOString());
        try {
          try {
            await writeRows([row]);
          } catch {
            await sleep(1500);
            await writeRows([row]);
          }
          markStored(userId, entry, row.updated_at);
        } catch (err) {
          // Not marked as stored: the next save sees it as changed and writes it again
          console.error(`[recordStore] ${name}/${id} not saved:`, err);
          ok = false;
        }
      }
    } finally {
      running.delete(id);
    }
    return ok;
  };
  const queueWrite = (userId: string, entry: Pending): Promise<boolean> => {
    queued.set(entry.id, entry);
    const current = running.get(entry.id);
    if (current) return current;
    const loop = drain(userId, entry.id);
    running.set(entry.id, loop);
    return loop;
  };

  /** Write many records: in batches when they are many, one by one otherwise. Per record: true = stored */
  const writeAll = (userId: string, entries: Pending[]): Promise<boolean[]> => {
    entries.forEach(e => unstored.add(e.id));
    const busy = entries.filter(e => running.has(e.id) || queued.has(e.id));
    const free = entries.filter(e => !running.has(e.id) && !queued.has(e.id));
    if (free.length < BATCH_FROM) return Promise.all(entries.map(e => queueWrite(userId, e)));

    const batch = (async () => {
      const ok = new Set<string>();
      for (let i = 0; i < free.length; i += BATCH_SIZE) {
        const chunk = free.slice(i, i + BATCH_SIZE);
        const now = new Date().toISOString();
        const rows = chunk.map(e => rowOf(userId, e.id, e.data, e.deleted, now));
        try {
          try {
            await writeRows(rows);
          } catch {
            await sleep(1500);
            await writeRows(rows);
          }
          chunk.forEach(e => { ok.add(e.id); markStored(userId, e, now); });
        } catch (err) {
          console.error(`[recordStore] ${name}: ${chunk.length} records not saved:`, err);
        }
      }
      return ok;
    })();
    const freeResults = free.map(e => {
      const done = batch.then(async ok => {
        running.delete(e.id);
        // Changed again while the batch was running: the newer version follows
        if (queued.has(e.id)) {
          const loop = drain(userId, e.id);
          running.set(e.id, loop);
          return (await loop) && ok.has(e.id);
        }
        return ok.has(e.id);
      });
      running.set(e.id, done);
      return done;
    });
    return Promise.all([...busy.map(e => queueWrite(userId, e)), ...freeResults]);
  };

  let legacyChain: Promise<void> = Promise.resolve();
  const writeLegacy = (userId: string, data: T) => {
    const run = async () => {
      const { error } = await supabase.from(config.legacyTable as string)
        .upsert({ user_id: userId, data, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
      if (error) throw error;
    };
    const next = legacyChain.then(run, run);
    legacyChain = next.catch(() => {});
    return next;
  };

  // ─── Loading ────────────────────────────────────────────────────────────────

  const readLegacy = async (userId: string) => {
    const row = await withRetries(`loading the old ${config.label}`, () =>
      supabase.from(config.legacyTable as string).select('data, updated_at').eq('user_id', userId).maybeSingle());
    return row as { data: unknown; updated_at: string | null } | null;
  };

  type Row = { id: string; data: unknown; deleted_at: string | null; updated_at?: string | null };
  const fetchRows = async (userId: string): Promise<Row[]> => {
    const all: Row[] = [];
    for (let from = 0; ; from += PAGE) {
      const page = await withRetries(`loading the ${config.label}`, () => {
        let query = supabase.from(config.table).select('id, data, deleted_at, updated_at').eq('coach_user_id', userId);
        if (config.store) query = query.eq('store', config.store);
        return query.order('id').range(from, from + PAGE - 1);
      }) as Row[];
      all.push(...page);
      if (page.length < PAGE) return all;
    }
  };

  const loadRows = async (userId: string): Promise<boolean> => {
    let rows: Row[];
    try {
      rows = await fetchRows(userId);
    } catch (err) {
      if (isMissingTable(err as { code?: string; message?: string }) && !sharedMode) return false;
      throw err;
    }
    // The organization's data must be there — empty means not readable (yet), never "start fresh"
    if (sharedMode && rows.length === 0 && !config.sharedMayBeEmpty) throw new Error(`the organization's ${config.label} came back empty`);
    const records: Record<string, unknown> = {};
    const known = new Set<string>();
    stored = new Map();
    versions = new Map();
    unstored = new Set();
    rows.forEach(r => {
      known.add(r.id);
      versions.set(r.id, timeOf(r.updated_at));
      if (r.deleted_at) return;
      records[r.id] = r.data;
      stored.set(r.id, jsonOf(r.data));
    });

    // The old row: everything on the first load; later only records missing here (only the
    // account's own person copies it)
    const legacyMeta = sharedMode || !config.legacyTable ? null : await withRetries(`checking the old ${config.label}`, () =>
      supabase.from(config.legacyTable as string).select('updated_at').eq('user_id', userId).maybeSingle()) as { updated_at: string | null } | null;
    let seen = '';
    try { seen = localStorage.getItem(seenKey(userId)) ?? ''; } catch { /* no browser storage */ }
    const legacyChanged = !!legacyMeta && (rows.length === 0 || (legacyMeta.updated_at ?? '') !== seen);
    if (legacyChanged) {
      const legacy = await readLegacy(userId); // must succeed on the first copy (else: failed, not empty)
      if (legacy?.data) {
        const legacyRecords = config.split(config.migrate(legacy.data));
        const toCopy = Object.entries(legacyRecords).filter(([id]) => !known.has(id));
        // Copied rows aren't marked as stored until written: a failed copy is retried with the next save
        toCopy.forEach(([id, data]) => { records[id] = data; });
        const results = await writeAll(userId, toCopy.map(([id, data]) => ({ id, data, json: jsonOf(data), deleted: false })));
        if (toCopy.length > 0) console.info(`[recordStore] copied ${toCopy.length} record(s) of the ${config.label} from the old storage`);
        if (results.every(Boolean)) {
          try { localStorage.setItem(seenKey(userId), legacyMeta?.updated_at ?? ''); } catch { /* copied again next time — harmless */ }
        }
      }
    }
    // Nothing ever stored: the default data (e.g. the starter training methods)
    const data = rows.length === 0 && !legacyMeta && !sharedMode ? config.defaultValue() : config.join(records);

    // Records the data doesn't hold (join couldn't place them) are left alone: a save never
    // removes or overwrites them
    const placed = config.split(data);
    const unplaced = [...stored.keys()].filter(id => !(id in placed));
    if (unplaced.length > 0) {
      unplaced.forEach(id => stored.delete(id));
      console.warn(`[recordStore] ${name}: ${unplaced.length} stored record(s) could not be placed and are left as they are:`, unplaced.slice(0, 20));
    }

    setState({ mode: 'rows', status: 'loaded', data });
    writeCache(userId, data);
    return true;
  };

  const loadLegacy = async (userId: string) => {
    const legacy = await readLegacy(userId);
    const data = legacy?.data ? config.migrate(legacy.data) : config.defaultValue();
    setState({ mode: 'legacy', status: 'loaded', data });
    writeCache(userId, data);
  };

  const ensureLoaded = (userId: string, options?: LoadOptions): Promise<void> => {
    if (state.userId !== userId) {
      state = fresh(userId);
      stored = new Map();
      versions = new Map();
      unstored = new Set();
      loadPromise = null;
    }
    sharedMode = !!options?.shared;
    editable = options?.canEdit ?? true;
    if (state.status === 'loaded') return Promise.resolve();
    if (loadPromise) return loadPromise;
    setState({ status: 'loading' });
    const startedAt = performance.now();
    loadPromise = (async () => {
      try {
        if (!(await loadRows(userId))) {
          // No rows table and no old table to fall back to: failed (nothing is saved), never empty
          if (!config.legacyTable) throw new Error(`the ${config.label} table is missing`);
          await loadLegacy(userId);
        }
        const ms = Math.round(performance.now() - startedAt);
        if (ms > 3000) console.warn(`[recordStore] ${name} took ${ms} ms to load`);
      } catch (err) {
        console.error(`[recordStore] ${name} load failed:`, err);
        if (state.userId === userId) setState({ status: 'failed' });
        warnLoadFailed();
      } finally {
        loadPromise = null;
      }
    })();
    return loadPromise;
  };

  // ─── Saving ─────────────────────────────────────────────────────────────────

  const refuse = (count: number) => {
    console.error(`[recordStore] refused a save that would remove ${count} records of the ${config.label}`);
    toast({
      title: 'Not saved',
      description: `This change would have removed ${count} entries of your ${config.label} at once, so it was stopped. Reload the page.`,
      variant: 'destructive',
      duration: 15000,
    });
    throw new Error('Refused: too many removals in one save');
  };

  const save = async (next: T): Promise<void> => {
    saveSeq++;
    const userId = state.userId;
    if (!userId || state.status !== 'loaded') {
      toast({ title: `Still loading your ${config.label}`, description: 'This change was not saved — please try again in a moment.', variant: 'destructive' });
      throw new RecordStoreNotLoadedError(config.label);
    }
    if (!editable) {
      toast({ title: 'Not saved', description: `You can view the ${config.label}, but not change them.`, variant: 'destructive' });
      throw new Error(`No right to change the ${config.label}`);
    }
    if (state.mode === 'legacy') {
      setState({ data: next });
      writeCache(userId, next);
      await writeLegacy(userId, next).catch(err => { console.error('[recordStore] legacy save failed:', err); warnSaveFailed(); });
      return;
    }

    const parts = config.split(next);
    const changed: Pending[] = [];
    Object.entries(parts).forEach(([id, data]) => {
      const json = jsonOf(data);
      if (stored.get(id) !== json) changed.push({ id, data, json, deleted: false });
    });
    const removed = [...stored.keys()].filter(id => !(id in parts));
    const isGuarded = (id: string) => config.guardedPrefix?.(id) ?? false;
    const guardedRemovals = removed.filter(isGuarded);
    if (guardedRemovals.length > (config.maxRemovalsPerSave ?? Infinity)) refuse(guardedRemovals.length);
    if (config.refuseEmptying && guardedRemovals.length > 1 && !Object.keys(parts).some(isGuarded)) refuse(guardedRemovals.length);

    setState({ data: next });
    writeCache(userId, next);
    const results = await writeAll(userId, [
      ...changed,
      // A removed record keeps its last stored version, marked deleted
      ...removed.map(id => {
        const last = stored.get(id);
        return { id, data: last ? JSON.parse(last) as unknown : {}, json: '', deleted: true };
      }),
    ]);
    if (!results.every(Boolean)) warnSaveFailed();
  };

  // ─── Refreshing ─────────────────────────────────────────────────────────────

  const refresh = async (): Promise<boolean> => {
    const userId = state.userId;
    if (!userId || state.status !== 'loaded' || state.mode !== 'rows' || loadPromise) return false;
    if (running.size > 0 || queued.size > 0) return false;
    const seq = saveSeq;
    const busy = () => state.userId !== userId || state.status !== 'loaded' || saveSeq !== seq || running.size > 0 || queued.size > 0;

    // 1. The change times only (a few bytes per record)
    type Meta = { id: string; updated_at: string | null; deleted_at: string | null };
    const metas: Meta[] = [];
    for (let from = 0; ; from += PAGE) {
      let query = supabase.from(config.table).select('id, updated_at, deleted_at').eq('coach_user_id', userId);
      if (config.store) query = query.eq('store', config.store);
      const { data, error } = await query.order('id').range(from, from + PAGE - 1);
      if (error) return false;
      metas.push(...((data ?? []) as Meta[]));
      if ((data ?? []).length < PAGE) break;
    }
    if (busy()) return false;
    // An empty answer where there were records means "not readable right now" (rows are never
    // physically removed, deleting marks them) — keep what is shown
    if (metas.length === 0 && (versions.size > 0 || (sharedMode && !config.sharedMayBeEmpty))) return false;
    const seen = new Set(metas.map(m => m.id));
    const changedIds = metas.filter(m => versions.get(m.id) !== timeOf(m.updated_at)).map(m => m.id);
    // Gone = no longer reachable (e.g. an athlete now looked after by someone else). Bookkeeping rows
    // (groups, list order …) are never gone: without them the next save would store them empty
    const goneIds = [...versions.keys()].filter(id => !seen.has(id) && (config.guardedPrefix?.(id) ?? true));
    if (changedIds.length === 0 && goneIds.length === 0) return false;

    // 2. Only the changed records
    const fetched: Row[] = [];
    for (let i = 0; i < changedIds.length; i += 100) {
      let query = supabase.from(config.table).select('id, data, deleted_at, updated_at')
        .eq('coach_user_id', userId).in('id', changedIds.slice(i, i + 100));
      if (config.store) query = query.eq('store', config.store);
      const { data, error } = await query;
      if (error) return false;
      fetched.push(...((data ?? []) as Row[]));
    }
    if (busy()) return false;

    // 3. Take them over — except records with a local change that isn't stored yet. A record this
    // copy never had (e.g. created on another device after loading) is not a local change: the
    // stored version wins, so the next save can't overwrite it with an empty default.
    const current = config.split(state.data);
    const unsaved = (id: string) => unstored.has(id);
    const records: Record<string, unknown> = { ...current };
    let touched = false;
    fetched.forEach(r => {
      if (unsaved(r.id)) return;
      versions.set(r.id, timeOf(r.updated_at));
      if (r.deleted_at) {
        if (r.id in records) { delete records[r.id]; touched = true; }
        stored.delete(r.id);
        return;
      }
      const json = jsonOf(r.data);
      if (stored.get(r.id) !== json || !(r.id in records)) { records[r.id] = r.data; touched = true; }
      stored.set(r.id, json);
    });
    goneIds.forEach(id => {
      if (unsaved(id)) return;
      versions.delete(id);
      if (id in records) { delete records[id]; touched = true; }
      stored.delete(id);
    });
    if (!touched) return false;
    const data = config.join(records);
    setState({ data });
    writeCache(userId, data);
    return true;
  };

  const store: RecordStore<T> = {
    refresh,
    label: config.label,
    area: config.area,
    getState: () => state,
    subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    ensureLoaded,
    // Logged out: forget the data, also the browser copy
    reset: () => { clearCache(); cached = null; state = fresh(null); stored = new Map(); versions = new Map(); unstored = new Set(); loadPromise = null; listeners.forEach(fn => fn()); },
    save,
    savedIds: () => new Set(stored.keys()),
  };
  allStores.add(store as unknown as RecordStore<unknown>);
  return store;
}

/** The store's data for components, loading it once the login is known: [data, save, isLoading] */
const loadOptions = (scope: DataScope, area: DataArea | undefined): LoadOptions =>
  ({ shared: isSharedIn(scope, area), canEdit: canEditIn(scope, area) });

export function useRecordStore<T>(store: RecordStore<T>): [T, (next: T) => Promise<void>, boolean] {
  const { user, loading: authLoading } = useAuth();
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const [scope, setScope] = useState<DataScope | null>(null);
  useEffect(() => {
    if (!user) { setScope(null); return; }
    let cancelled = false;
    void resolveDataScope(user.id).then((s) => { if (!cancelled) setScope(s); });
    return () => { cancelled = true; };
  }, [user]);
  const dataId = user && scope?.userId === user.id ? dataIdFor(scope, store.area) : null;
  useEffect(() => {
    if (user && scope && dataId) void store.ensureLoaded(dataId, loadOptions(scope, store.area));
    else if (!user && !authLoading) store.reset();
  }, [store, user, authLoading, scope, dataId]);
  const own = !!dataId && state.userId === dataId;
  const isLoading = user ? !own || state.status === 'idle' || state.status === 'loading' : authLoading;
  return [state.data, store.save, isLoading];
}

/**
 * Loads a store for the logged-in person from outside a component — in the organization's account
 * when the store's area is shared (lib/dataScope). Returns the account used.
 */
export async function ensureLoadedForUser<T>(store: RecordStore<T>, ownUserId: string): Promise<string> {
  const scope = await resolveDataScope(ownUserId);
  const dataId = dataIdFor(scope, store.area);
  await store.ensureLoaded(dataId, loadOptions(scope, store.area));
  return dataId;
}

/**
 * Change a store from outside a component (e.g. an exercise rename carried into every template).
 * Loads the store first if needed; `update` returns the same object when nothing changed.
 */
export async function updateRecordStore<T>(store: RecordStore<T>, update: (current: T) => T): Promise<void> {
  const { data: authData } = await supabase.auth.getUser();
  const ownId = authData.user?.id;
  if (!ownId) return;
  const scope = await resolveDataScope(ownId);
  const userId = dataIdFor(scope, store.area);
  await store.ensureLoaded(userId, loadOptions(scope, store.area));
  const state = store.getState();
  if (state.userId !== userId || state.status !== 'loaded') throw new RecordStoreNotLoadedError(store.label);
  const next = update(state.data);
  if (next !== state.data) await store.save(next);
}
