/**
 * Training programs: one Supabase row per program (table program_records, see
 * supabase/migrations/20261108_program_records.sql).
 *
 * Until 2026-11 all programs of a coach shared ONE row (training_programs.data = { programs: [...] }).
 * Every save rewrote all of them (~2 MB), loads started to time out, and one bad save could take
 * every program with it (2026-11-01). Now a save writes only the program that changed.
 *
 * The old shared row stays untouched as a frozen backup. It is still read when it changed since this
 * browser last looked (a tab running the old code may still write it): of every program in it, the
 * newer version wins and is copied into its own row. The first load copies everything over.
 *
 * Before the SQL has been run (table missing), everything works as before on the shared row
 * ("legacy" mode), so deploying this never depends on the migration having run.
 *
 * Safety rules (see feedback-data-safety):
 * - nothing is saved before the programs have really been loaded (a failed load blocks saving)
 * - a save writes one program; it can't drop any other program
 * - saves of the same program run one after another, the newest last (no older version can land
 *   after a newer one)
 * - deleting keeps the program's row with a deletion mark, so it can always be brought back
 * - organizations: every coach creates programs; a program can be changed by its author, by coaches
 *   with "edit all" (the Programs right) and by owners — others are refused here before anything
 *   is written (the database refuses them too, 20261116_own_programs.sql)
 */
import { supabase } from '@/lib/supabase';
import { toast } from '@/hooks/use-toast';
import type { TrainingProgram } from '@/hooks/useTrainingPrograms';
import { areaAccess } from '@/lib/dataScope';

const TABLE = 'program_records';
const LEGACY_TABLE = 'training_programs';
/** Loaded from the organization's account (members): no copy from the old table */
let sharedMode = false;
/** May change every program (own account, owners, "edit all"); otherwise only the own ones */
let editAll = true;
/** The logged-in person (the author of programs they create) */
let me: string | null = null;
/** Newest change of the old shared row this browser has already copied over (per coach) */
const legacySeenKey = (userId: string) => `programRecordsLegacySeen_${userId}`;
const LOAD_ATTEMPTS = 3;
/** Programs fetched at the same time while loading (each is one request) */
const PARALLEL_FETCHES = 12;

export type ProgramStoreStatus = 'idle' | 'loading' | 'loaded' | 'failed';

/** What the program library shows — available before the full programs have loaded */
export type ProgramSummary = Pick<TrainingProgram, 'id' | 'name' | 'athleteId' | 'primaryGoal' | 'duration' | 'lastModifiedAt'>;

export interface ProgramStoreState {
  userId: string | null;
  status: ProgramStoreStatus;
  /** 'rows': one row per program. 'legacy': the old shared row (SQL not run yet) */
  mode: 'rows' | 'legacy';
  programs: TrainingProgram[];
  /** Programs deleted on purpose: id → when */
  deleted: Record<string, string>;
  /** While loading: the list to show meanwhile (see loadSummaries). Never used for saving. */
  summaries: ProgramSummary[];
  /** Program id → who created it (program_records.created_by; absent before the SQL / for new ones) */
  authors: Record<string, string>;
}

/** Thrown by a save before the programs were loaded — nothing was saved */
export class ProgramsNotLoadedError extends Error {
  constructor() {
    super('Your programs have not been loaded yet — nothing was saved');
    this.name = 'ProgramsNotLoadedError';
  }
}

interface LegacyData {
  version?: number;
  programs?: TrainingProgram[];
  deletedProgramIds?: string[];
}

const EMPTY: Omit<ProgramStoreState, 'userId'> = { status: 'idle', mode: 'rows', programs: [], deleted: {}, summaries: [], authors: {} };

/** Thrown when a coach tries to change another coach's program — nothing was saved */
export class ProgramNotEditableError extends Error {
  constructor() {
    super('This program belongs to another coach — nothing was saved');
    this.name = 'ProgramNotEditableError';
  }
}

/** Who created the program (null: unknown — before the SQL, or a program not saved yet) */
export function programAuthorId(id: string): string | null {
  return state.authors[id] ?? null;
}

/** Whether the logged-in person may change this program by their rights (new programs: always) */
export function mayChangeProgram(id: string | null | undefined): boolean {
  if (editAll || !id) return true;
  const author = state.authors[id];
  return !author || author === me;
}

/** Programs another coach is editing right now (edit lock, see lib/programLock) */
const lockedOut = new Set<string>();

export function setProgramLockedOut(id: string, out: boolean) {
  if (lockedOut.has(id) === out) return;
  if (out) lockedOut.add(id); else lockedOut.delete(id);
  setState({}); // a new snapshot, so components re-render
}

/** Whether the logged-in person may change this program now: by their rights, and nobody else
 *  is editing it (new programs: always) */
export function canEditProgram(id: string | null | undefined): boolean {
  return mayChangeProgram(id) && !(id && lockedOut.has(id));
}

/** Who is logged in and whether they may change every program */
export function programAccess(): { me: string | null; editAll: boolean } {
  return { me, editAll };
}
let state: ProgramStoreState = { userId: null, ...EMPTY };
const listeners = new Set<() => void>();
let loadPromise: Promise<void> | null = null;

function setState(next: Partial<ProgramStoreState>) {
  state = { ...state, ...next };
  listeners.forEach(fn => fn());
}

export function getProgramStoreState(): ProgramStoreState {
  return state;
}

export function subscribeProgramStore(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

// As times, not text: the database returns "…+00:00" (and may drop trailing zeros), the app "…Z"
const time = (s: string | null | undefined) => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? 0 : t;
};
const newer = (a: string | null | undefined, b: string | null | undefined) => time(a) > time(b);

function isMissingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === '42P01' || error.code === 'PGRST205' || /program_records/.test(error.message ?? '') && /not find|does not exist/i.test(error.message ?? '');
}

async function withRetries<T>(what: string, run: () => Promise<{ data: T; error: { code?: string; message?: string } | null }>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const { data, error } = await run();
    if (!error) return data;
    if (isMissingTable(error)) throw error; // SQL not run yet — expected, handled by the caller
    console.error(`[programStore] ${what} failed (attempt ${attempt}):`, error);
    if (attempt >= LOAD_ATTEMPTS) throw error;
    await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
  }
}

async function inBatches<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    results.push(...await Promise.all(items.slice(i, i + size).map(run)));
  }
  return results;
}

let loadFailedWarned = false;
function warnLoadFailed() {
  if (loadFailedWarned) return;
  loadFailedWarned = true;
  toast({
    title: 'Your programs could not be loaded',
    description: 'Changes to programs cannot be saved right now, so nothing gets overwritten. Check the connection and reload the page.',
    variant: 'destructive',
    duration: 15000,
  });
}

let notLoadedWarnedAt = 0;
function warnNotLoaded() {
  if (Date.now() - notLoadedWarnedAt < 5000) return;
  notLoadedWarnedAt = Date.now();
  toast({ title: 'Still loading your programs', description: 'This change was not saved — please try again in a moment.', variant: 'destructive' });
}

// ─── Writing rows ─────────────────────────────────────────────────────────────

function rowFor(userId: string, program: TrainingProgram, deletedAt: string | null = null) {
  return {
    coach_user_id: userId,
    id: program.id,
    data: program,
    last_modified_at: program.lastModifiedAt || null,
    deleted_at: deletedAt,
    updated_at: new Date().toISOString(),
  };
}

async function writeRow(userId: string, program: TrainingProgram, deletedAt: string | null): Promise<void> {
  const { error } = await supabase.from(TABLE).upsert(rowFor(userId, program, deletedAt), { onConflict: 'coach_user_id,id' });
  if (error) throw error;
}

// Per program: the version waiting to be written. A program's writes run one after another and
// only its newest version is written — an older one can never land after a newer one.
const queued = new Map<string, { program: TrainingProgram; deletedAt: string | null; waiters: Array<{ resolve: () => void; reject: (e: unknown) => void }> }>();
const writing = new Set<string>();
/** Programs whose last write failed: this tab's version is newer than the stored one */
const unsavedPrograms = new Set<string>();
/** Counts writes: a refresh that overlapped a write is dropped */
let writeSeq = 0;

function queueWrite(userId: string, program: TrainingProgram, deletedAt: string | null): Promise<void> {
  writeSeq++;
  return new Promise((resolve, reject) => {
    const entry = queued.get(program.id);
    if (entry) {
      entry.program = program;
      entry.deletedAt = deletedAt;
      entry.waiters.push({ resolve, reject });
    } else {
      queued.set(program.id, { program, deletedAt, waiters: [{ resolve, reject }] });
    }
    void drain(userId, program.id);
  });
}

async function drain(userId: string, id: string) {
  if (writing.has(id)) return;
  writing.add(id);
  try {
    for (let entry = queued.get(id); entry; entry = queued.get(id)) {
      queued.delete(id);
      try {
        try {
          await writeRow(userId, entry.program, entry.deletedAt);
        } catch {
          await new Promise(resolve => setTimeout(resolve, 1500));
          await writeRow(userId, entry.program, entry.deletedAt); // one retry (e.g. a network hiccup)
        }
        unsavedPrograms.delete(id);
        entry.waiters.forEach(w => w.resolve());
      } catch (err) {
        unsavedPrograms.add(id);
        console.error('[programStore] save failed:', err);
        // Refused by the database guard (20261218_program_records_guard.sql): part of the program
        // is missing in this tab — the stored program is kept as it was
        if (/program_guard/.test((err as { message?: string })?.message ?? '')) {
          toast({
            title: 'Not saved — part of the program is missing here',
            description: `"${entry.program.name}" would have lost sections its exercises use, so the stored program was kept as it was. Reload the page to open it again.`,
            variant: 'destructive',
            duration: 15000,
          });
        }
        entry.waiters.forEach(w => w.reject(err));
      }
    }
  } finally {
    writing.delete(id);
  }
}

// Legacy mode: the whole list in the old shared row, written one save at a time
let legacyChain: Promise<void> = Promise.resolve();
function writeLegacy(userId: string): Promise<void> {
  const run = async () => {
    const data: LegacyData = { version: 1, programs: state.programs, deletedProgramIds: Object.keys(state.deleted) };
    const { error } = await supabase.from(LEGACY_TABLE)
      .upsert({ user_id: userId, data, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
    if (error) throw error;
  };
  const next = legacyChain.then(run, run);
  legacyChain = next.catch(() => {});
  return next;
}

// ─── Loading ──────────────────────────────────────────────────────────────────

async function readLegacy(userId: string): Promise<LegacyData | null> {
  const row = await withRetries('loading the old program list', async () =>
    await supabase.from(LEGACY_TABLE).select('data').eq('user_id', userId).maybeSingle());
  return (row?.data as LegacyData | undefined) ?? null;
}

async function loadLegacyMode(userId: string) {
  const legacy = await readLegacy(userId);
  const deletedIds = legacy?.deletedProgramIds ?? [];
  setState({
    mode: 'legacy',
    status: 'loaded',
    programs: (legacy?.programs ?? []).filter(p => p?.id && !deletedIds.includes(p.id)),
    deleted: Object.fromEntries(deletedIds.map(id => [id, ''])),
  });
}

/**
 * The library's columns of every program (a few bytes each, picked out by the server), so the list
 * shows at once while the full programs load. Only for showing: never saved, and ignored when it
 * fails or arrives after the full load.
 */
async function loadSummaries(userId: string) {
  type Row = Omit<ProgramSummary, 'duration'> & { duration: ProgramSummary['duration'] | null; deleted_at: string | null };
  const { data, error } = await supabase.from(TABLE)
    .select('id, deleted_at, name:data->>name, athleteId:data->>athleteId, primaryGoal:data->>primaryGoal, duration:data->duration, lastModifiedAt:data->>lastModifiedAt')
    .eq('coach_user_id', userId);
  if (error) console.warn('[programStore] summaries not loaded (the list shows once the programs are loaded):', error);
  if (error || !Array.isArray(data) || state.userId !== userId || state.status !== 'loading') return;
  const summaries = (data as unknown as Row[]).filter(r => r.id && !r.deleted_at).map(r => ({
    id: r.id,
    name: r.name ?? 'Untitled Program',
    athleteId: r.athleteId ?? null,
    primaryGoal: r.primaryGoal ?? '',
    duration: r.duration ?? { startDate: '', endDate: '', weeks: 0 },
    lastModifiedAt: r.lastModifiedAt ?? '',
  }));
  setState({ summaries });
}

async function loadRowsMode(userId: string): Promise<boolean> {
  type Meta = { id: string; last_modified_at: string | null; deleted_at: string | null; created_by?: string | null };
  let metas: Meta[];
  try {
    metas = await withRetries('loading the program list', async () => {
      const withAuthor = await supabase.from(TABLE).select('id, last_modified_at, deleted_at, created_by').eq('coach_user_id', userId);
      // Before the own-programs SQL there is no author column
      if (withAuthor.error && /created_by/.test(withAuthor.error.message ?? '')) {
        return await supabase.from(TABLE).select('id, last_modified_at, deleted_at').eq('coach_user_id', userId);
      }
      return withAuthor;
    }) as Meta[];
  } catch (err) {
    if (isMissingTable(err as { code?: string; message?: string }) && !sharedMode) return false; // SQL not run yet
    throw err;
  }

  const live = metas.filter(m => !m.deleted_at);
  const loaded = await inBatches(live, PARALLEL_FETCHES, async meta => {
    const row = await withRetries(`loading program ${meta.id}`, async () =>
      await supabase.from(TABLE).select('data').eq('coach_user_id', userId).eq('id', meta.id).single());
    return (row as { data: TrainingProgram }).data;
  });
  const byId = new Map<string, TrainingProgram>(loaded.filter(p => p?.id).map(p => [p.id, p]));
  const deleted: Record<string, string> = Object.fromEntries(metas.filter(m => m.deleted_at).map(m => [m.id, m.deleted_at as string]));
  const metaById = new Map(metas.map(m => [m.id, m]));

  // The old shared row: copy over what is newer there (all of it on the first load)
  // (only the account's own person — a member never reads or copies the owner's old row)
  const legacyMeta = sharedMode ? null : await withRetries('checking the old program list', async () =>
    await supabase.from(LEGACY_TABLE).select('updated_at').eq('user_id', userId).maybeSingle()) as { updated_at: string | null } | null;
  const legacyChangedAt = legacyMeta?.updated_at ?? '';
  let seen = '';
  try { seen = localStorage.getItem(legacySeenKey(userId)) ?? ''; } catch { /* no browser storage */ }

  if (legacyMeta && (metas.length === 0 || newer(legacyChangedAt, seen))) {
    // Must succeed on the first copy: without it the list would be empty (saving stays blocked)
    const legacy = await readLegacy(userId);
    const legacyDeleted = new Set(legacy?.deletedProgramIds ?? []);
    const toCopy: TrainingProgram[] = [];
    (legacy?.programs ?? []).forEach(p => {
      if (!p?.id) return;
      const meta = metaById.get(p.id);
      if (!meta && legacyDeleted.has(p.id)) return;
      if (meta?.deleted_at && !newer(p.lastModifiedAt, meta.deleted_at)) return; // deleted since
      if (meta && !meta.deleted_at && !newer(p.lastModifiedAt, meta.last_modified_at)) return; // row is as new
      toCopy.push(p);
    });
    const results = await inBatches(toCopy, PARALLEL_FETCHES, async p => {
      try { await writeRow(userId, p, null); return true; } catch (err) { console.error('[programStore] copy failed:', p.id, err); return false; }
    });
    toCopy.forEach(p => { byId.set(p.id, p); delete deleted[p.id]; });
    if (toCopy.length > 0) console.info(`[programStore] copied ${toCopy.length} program(s) from the old program list`);
    // Only remembered when everything got copied — otherwise the next load tries again
    if (results.every(Boolean)) {
      try { localStorage.setItem(legacySeenKey(userId), legacyChangedAt); } catch { /* fine, copied again next time */ }
    }
  }

  // The old browser copy of the whole list doesn't fit any more and isn't used
  try { localStorage.removeItem('trainingPrograms_sb_cache'); } catch { /* ignore */ }
  const authors: Record<string, string> = {};
  metas.forEach(m => { if (m.created_by) authors[m.id] = m.created_by; });
  setState({ mode: 'rows', status: 'loaded', programs: [...byId.values()], deleted, summaries: [], authors });
  return true;
}

/**
 * Loads the coach's programs once per tab (again after a failed load). userId: the account whose
 * programs to load — for a member of an organization the organization's (see lib/dataScope).
 */
export function ensureProgramsLoaded(userId: string, options?: { shared?: boolean; canEdit?: boolean; me?: string }): Promise<void> {
  if (state.userId !== userId) {
    state = { userId, ...EMPTY };
    loadPromise = null;
  }
  sharedMode = !!options?.shared;
  // canEdit: the Programs right — "edit all"; without it a coach changes only their own programs
  editAll = !sharedMode || (options?.canEdit ?? true);
  me = options?.me ?? userId;
  if (state.status === 'loaded') return Promise.resolve();
  if (loadPromise) return loadPromise;
  setState({ status: 'loading' });
  void loadSummaries(userId).catch(() => { /* only for showing */ });
  loadPromise = (async () => {
    try {
      const rows = await loadRowsMode(userId);
      if (!rows) await loadLegacyMode(userId);
    } catch (err) {
      console.error('[programStore] load failed:', err);
      if (state.userId === userId) setState({ status: 'failed' });
      warnLoadFailed();
    } finally {
      loadPromise = null;
    }
  })();
  return loadPromise;
}

/**
 * Takes over what other coaches (or this coach on another device) changed meanwhile: compares the
 * programs' change times, then loads just the changed ones. Never while a program is being written,
 * never over a program whose last save failed here. True when something changed.
 */
export async function refreshPrograms(): Promise<string[]> {
  const userId = state.userId;
  if (!userId || state.status !== 'loaded' || state.mode !== 'rows' || loadPromise) return [];
  if (queued.size > 0 || writing.size > 0) return [];
  const seq = writeSeq;
  const busy = () => state.userId !== userId || state.status !== 'loaded' || writeSeq !== seq || queued.size > 0 || writing.size > 0;

  type Meta = { id: string; last_modified_at: string | null; deleted_at: string | null; created_by?: string | null };
  let res = await supabase.from(TABLE).select('id, last_modified_at, deleted_at, created_by').eq('coach_user_id', userId);
  if (res.error && /created_by/.test(res.error.message ?? '')) {
    res = await supabase.from(TABLE).select('id, last_modified_at, deleted_at').eq('coach_user_id', userId) as typeof res;
  }
  if (res.error || busy()) return [];
  const metas = (res.data ?? []) as Meta[];
  // Nothing at all where there were programs: not readable right now (deleting only marks a row)
  if (metas.length === 0 && state.programs.length > 0) return [];
  const local = new Map(state.programs.map(p => [p.id, p]));
  // Only newer versions are taken over (this tab may be ahead when its last save failed)
  const changed = metas.filter(m => !m.deleted_at && !unsavedPrograms.has(m.id)
    && (!local.has(m.id) ? !(m.id in state.deleted) || newer(m.last_modified_at, state.deleted[m.id]) : newer(m.last_modified_at, local.get(m.id)?.lastModifiedAt)));
  const live = new Set(metas.filter(m => !m.deleted_at).map(m => m.id));
  const removed = state.programs.filter(p => !live.has(p.id) && !unsavedPrograms.has(p.id)).map(p => p.id);
  const authors: Record<string, string> = { ...state.authors };
  let authorsChanged = false;
  metas.forEach(m => { if (m.created_by && authors[m.id] !== m.created_by) { authors[m.id] = m.created_by; authorsChanged = true; } });
  if (changed.length === 0 && removed.length === 0 && !authorsChanged) return [];

  const fetched = await inBatches(changed, PARALLEL_FETCHES, async m => {
    const { data, error } = await supabase.from(TABLE).select('data').eq('coach_user_id', userId).eq('id', m.id).single();
    return error ? null : (data as { data: TrainingProgram }).data;
  });
  if (busy()) return [];
  const byId = new Map(state.programs.filter(p => !removed.includes(p.id)).map(p => [p.id, p]));
  fetched.forEach(p => { if (p?.id) byId.set(p.id, p); });
  const deleted = { ...state.deleted };
  metas.forEach(m => { if (m.deleted_at) deleted[m.id] = m.deleted_at; else delete deleted[m.id]; });
  setState({ programs: [...byId.values()], deleted, authors });
  return fetched.filter((p): p is TrainingProgram => !!p?.id).map(p => p.id);
}

/** Logged out: forget the programs */
export function resetProgramStore() {
  state = { userId: null, ...EMPTY };
  loadPromise = null;
  listeners.forEach(fn => fn());
}

// ─── Changing programs ────────────────────────────────────────────────────────

function requireLoaded(): string {
  if (!state.userId || state.status !== 'loaded') {
    warnNotLoaded();
    throw new ProgramsNotLoadedError();
  }
  return state.userId;
}

/** Refuses (before anything is written) when one of the programs is another coach's */
function requireEditable(ids: string[]) {
  if (ids.every(id => canEditProgram(id))) return;
  toast({ title: 'Not saved', description: "This is another coach's program — duplicate it to make your own copy.", variant: 'destructive' });
  throw new ProgramNotEditableError();
}

/** New programs (not stored yet) are the logged-in person's */
function noteAuthors(programs: TrainingProgram[]) {
  if (!me) return;
  const fresh = programs.filter(p => !state.authors[p.id] && !state.programs.some(q => q.id === p.id) && !(p.id in state.deleted));
  if (fresh.length > 0) setState({ authors: { ...state.authors, ...Object.fromEntries(fresh.map(p => [p.id, me as string])) } });
}

/** Saves (adds or replaces) programs. The list in this tab updates at once; resolves when stored. */
export async function putPrograms(programs: TrainingProgram[]): Promise<void> {
  if (programs.length === 0) return;
  const userId = requireLoaded();
  requireEditable(programs.map(p => p.id));
  if (sharedMode) noteAuthors(programs);
  const ids = new Set(programs.map(p => p.id));
  const deleted = { ...state.deleted };
  programs.forEach(p => { delete deleted[p.id]; });
  setState({ programs: [...state.programs.filter(p => !ids.has(p.id)), ...programs], deleted });
  if (state.mode === 'legacy') return writeLegacy(userId);
  await Promise.all(programs.map(p => queueWrite(userId, p, null)));
}

/** Deletes a program on purpose — its row stays, marked as deleted, so it can be brought back */
export async function markProgramDeleted(id: string): Promise<void> {
  const userId = requireLoaded();
  requireEditable([id]);
  const program = state.programs.find(p => p.id === id);
  if (!program) return;
  const deletedAt = new Date().toISOString();
  setState({ programs: state.programs.filter(p => p.id !== id), deleted: { ...state.deleted, [id]: deletedAt } });
  if (state.mode === 'legacy') return writeLegacy(userId);
  await queueWrite(userId, program, deletedAt);
}

/** Changes every program the updater changes (returns the same object when nothing changed) */
export async function updateAllPrograms(updater: (program: TrainingProgram) => TrainingProgram): Promise<number> {
  if (!state.userId || state.status !== 'loaded') {
    const { data } = await supabase.auth.getUser();
    if (!data.user) return 0;
    const access = await areaAccess(data.user.id, 'programs');
    await ensureProgramsLoaded(access.dataId, { ...access, me: data.user.id });
  }
  if (state.status !== 'loaded') throw new ProgramsNotLoadedError();
  // Only the programs this person may change (an exercise renamed by a coach: their programs)
  const changed = state.programs.map(updater).filter((next, i) => next !== state.programs[i] && canEditProgram(next.id));
  await putPrograms(changed);
  return changed.length;
}
