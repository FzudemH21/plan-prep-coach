import { toast } from '@/hooks/use-toast';
import { isProgramWorkingKey } from '@/lib/wizardKeys';

/**
 * The wizard's working copy of the open program is not kept in browser storage at all
 * (lib/wizardKeys): its keys are read and written through localStorage as before, but this guard
 * keeps them in the page's memory — they never take up space and never fail to be written. Supabase
 * holds the program; after a reload the planner loads it from there (PlannerGate). Copies left in
 * localStorage from before move into memory when the app starts.
 *
 * Browser storage (localStorage) holds ~5 MB per site. It keeps the wizard's working data AND
 * offline copies of the Supabase data ("<key>_sb_cache" — saved programs, libraries, athletes …,
 * fetched again on every load). With a big plan the two together can run out of space; a failed
 * write then threw and crashed the page (e.g. the second microcycle copy in exercise distribution).
 *
 * The athletes' plans (athlete calendar, "athlete-assignment-<id>") are kept here too — one full
 * plan per assigned program, so with many athletes they fill most of the space. They are stored in
 * Supabase as well, so they can make room: such a copy moves into this page's memory (reads keep
 * working, see registerEvictable) and is fetched again on the next load.
 *
 * This guard makes every localStorage write safe, app-wide:
 * - data that doesn't fit makes room by dropping offline copies (largest first), then by moving
 *   registered copies (athletes' plans in step with Supabase) into memory, and retries
 * - an offline copy that doesn't fit is simply not kept (it never pushes plan data out)
 * - a registered copy that doesn't fit is kept in memory
 * - if it still doesn't fit, the coach gets a warning instead of a crash
 */

const CACHE_SUFFIX = '_sb_cache';

function isQuotaError(error: unknown): boolean {
  return error instanceof DOMException && (
    error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED' || error.code === 22
  );
}

/** Offline copies of Supabase data, largest first */
function cacheKeysBySize(storage: Storage, except: string): string[] {
  const keys: Array<[string, number]> = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && key.endsWith(CACHE_SUFFIX) && key !== except) keys.push([key, storage.getItem(key)?.length ?? 0]);
  }
  return keys.sort((a, b) => b[1] - a[1]).map(([key]) => key);
}

/**
 * Copies moved out of localStorage to make room: getItem still finds them while the page is open
 * (not listed by localStorage.key() — whoever lists keys also asks Supabase).
 */
const overflow = new Map<string, string>();

interface Evictable { prefix: string; canEvict: (key: string) => boolean }
const evictables: Evictable[] = [];

/**
 * Keys with this prefix may move into memory when storage is full — only those `canEvict` allows
 * (a copy that is also stored elsewhere and has no change waiting to be sent).
 */
export function registerEvictable(prefix: string, canEvict: (key: string) => boolean): void {
  evictables.push({ prefix, canEvict });
}

const evictableEntry = (key: string) => evictables.find(e => key.startsWith(e.prefix));

/** Registered copies that may make room, largest first */
function evictableKeysBySize(storage: Storage, except: string): string[] {
  const keys: Array<[string, number]> = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key || key === except) continue;
    const entry = evictableEntry(key);
    if (entry && entry.canEvict(key)) keys.push([key, storage.getItem(key)?.length ?? 0]);
  }
  return keys.sort((a, b) => b[1] - a[1]).map(([key]) => key);
}

/** The open program's working copy (lib/wizardKeys) — only here, never in localStorage */
const memoryOnly = new Map<string, string>();
let memoryKeyList: string[] | null = null;
const memoryKeys = () => (memoryKeyList ??= Array.from(memoryOnly.keys()));

/** Drops the open program's working copy (another tab opened a different program) */
export function clearProgramWorkingCopy(): void {
  memoryOnly.clear();
  memoryKeyList = null;
}

let warned = false;
function warnStorageFull() {
  if (warned) return;
  warned = true;
  toast({
    title: 'Browser storage is full',
    description: 'The latest change is too large for this browser and could not be kept. Reload the page to continue from the last saved state.',
    variant: 'destructive',
    duration: 10000,
  });
}

let installed = false;
export function installStorageGuard() {
  if (installed || typeof Storage === 'undefined') return;
  installed = true;
  const originalSetItem = Storage.prototype.setItem;
  const originalGetItem = Storage.prototype.getItem;
  const originalRemoveItem = Storage.prototype.removeItem;
  const originalClear = Storage.prototype.clear;
  const originalKey = Storage.prototype.key;
  const lengthDescriptor = Object.getOwnPropertyDescriptor(Storage.prototype, 'length');
  const originalLength = lengthDescriptor?.get;
  const isLocal = (storage: Storage) => { try { return storage === window.localStorage; } catch { return false; } };
  const memoryKey = (storage: Storage, key: string) => isLocal(storage) && isProgramWorkingKey(String(key));

  // A working copy left in localStorage by an earlier app version: out of localStorage. With a
  // program open it is dropped — it can be old or incomplete (written while the storage was full),
  // and taking it over would hide the program: the planner loads the open program from Supabase
  // only when this page has no copy of it (useWizardSessionRestore). Without an open program it
  // may be a plan never saved — then it is kept in memory.
  try {
    const local = window.localStorage;
    const programOpen = !!originalGetItem.call(local, 'activeProgramId');
    const found: string[] = [];
    for (let i = 0; i < local.length; i++) {
      const key = originalKey.call(local, i);
      if (key && isProgramWorkingKey(key)) found.push(key);
    }
    found.forEach(key => {
      const value = originalGetItem.call(local, key);
      if (value !== null && !programOpen) memoryOnly.set(key, value);
      originalRemoveItem.call(local, key);
    });
    if (found.length > 0 && programOpen) console.info(`[storage] old working copy dropped (${found.length} keys) — the open program loads from Supabase`);
  } catch { /* storage unavailable */ }

  Storage.prototype.getItem = function guardedGetItem(this: Storage, key: string) {
    if (memoryKey(this, key)) return memoryOnly.get(String(key)) ?? null;
    const value = originalGetItem.call(this, key);
    if (value !== null || overflow.size === 0 || !isLocal(this)) return value;
    return overflow.get(key) ?? null;
  };
  Storage.prototype.removeItem = function guardedRemoveItem(this: Storage, key: string) {
    if (memoryKey(this, key)) {
      if (memoryOnly.delete(String(key))) memoryKeyList = null;
      return;
    }
    if (isLocal(this)) overflow.delete(key);
    originalRemoveItem.call(this, key);
  };
  Storage.prototype.clear = function guardedClear(this: Storage) {
    if (isLocal(this)) { overflow.clear(); clearProgramWorkingCopy(); }
    originalClear.call(this);
  };
  // Listing keys (localStorage.length / key(i)) includes the working copy, after the stored keys
  if (originalLength) {
    Object.defineProperty(Storage.prototype, 'length', {
      configurable: true,
      enumerable: lengthDescriptor?.enumerable ?? true,
      get(this: Storage) {
        const stored = originalLength.call(this) as number;
        return isLocal(this) ? stored + memoryOnly.size : stored;
      },
    });
    Storage.prototype.key = function guardedKey(this: Storage, index: number) {
      if (!isLocal(this)) return originalKey.call(this, index);
      const stored = originalLength.call(this) as number;
      if (index < stored) return originalKey.call(this, index);
      return memoryKeys()[index - stored] ?? null;
    };
  }

  const tryWrite = (storage: Storage, key: string, value: string): boolean => {
    try {
      originalSetItem.call(storage, key, value);
      if (overflow.size > 0 && isLocal(storage)) overflow.delete(key);
      return true;
    } catch (error) {
      if (!isQuotaError(error)) throw error;
      return false;
    }
  };

  Storage.prototype.setItem = function guardedSetItem(this: Storage, key: string, value: string) {
    if (memoryKey(this, key)) {
      const k = String(key);
      if (!memoryOnly.has(k)) memoryKeyList = null;
      memoryOnly.set(k, String(value));
      return;
    }
    if (tryWrite(this, key, value)) return;

    // An offline copy that doesn't fit: don't keep it (it is fetched again on the next load)
    if (key.endsWith(CACHE_SUFFIX)) {
      this.removeItem(key);
      return;
    }

    // Make room by dropping offline copies, largest first
    for (const cacheKey of cacheKeysBySize(this, key)) {
      this.removeItem(cacheKey);
      if (tryWrite(this, key, value)) return;
    }

    if (isLocal(this)) {
      // … then by moving registered copies (stored in Supabase too) into memory, largest first
      for (const other of evictableKeysBySize(this, key)) {
        const moved = originalGetItem.call(this, other);
        if (moved !== null) overflow.set(other, moved);
        originalRemoveItem.call(this, other);
        if (tryWrite(this, key, value)) return;
      }
      // A registered copy that still doesn't fit: kept in memory (it is sent to Supabase from there)
      if (evictableEntry(key)) {
        originalRemoveItem.call(this, key);
        overflow.set(key, value);
        return;
      }
    }

    console.error(`Browser storage full — "${key}" could not be kept in this browser`);
    warnStorageFull();
  };
}
