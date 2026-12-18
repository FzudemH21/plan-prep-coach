import { useCallback, useEffect, useRef, useState } from 'react';
import { useTrainingPrograms } from './useTrainingPrograms';

export type AutoSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

const DEBOUNCE_MS = 3000;
/** While the saved programs are still loading, the save waits (it would otherwise be refused) */
const LOADING_RETRY_MS = 1000;
const SAVED_DISPLAY_MS = 3000;
const ERROR_DISPLAY_MS = 5000;

function hasSaveableContent(): boolean {
  try {
    const raw = localStorage.getItem('macrocycleData');
    if (!raw) return false;
    const data = JSON.parse(raw);
    return !!data?.planName;
  } catch {
    return false;
  }
}

export function useWizardAutoSave() {
  const { saveCurrentSession, isLoading } = useTrainingPrograms();
  const [status, setStatus] = useState<AutoSaveStatus>('idle');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Always the latest save (it closes over the current programs list)
  const saveRef = useRef(saveCurrentSession);
  saveRef.current = saveCurrentSession;
  const loadingRef = useRef(isLoading);
  loadingRef.current = isLoading;
  // Changes made (counted) and the last one stored in Supabase — what's in between exists only in
  // this page's memory (lib/wizardKeys)
  const changeRef = useRef(0);
  const storedRef = useRef(0);
  const save = useCallback(async () => {
    const upTo = changeRef.current;
    await saveRef.current();
    storedRef.current = Math.max(storedRef.current, upTo);
  }, []);

  const runSave = useCallback(async () => {
    // Programs not loaded yet: wait and try again (a save now would be refused)
    if (loadingRef.current) {
      timerRef.current = setTimeout(runSave, LOADING_RETRY_MS);
      return;
    }
    timerRef.current = null;
    setStatus('saving');
    try {
      await save();
      setStatus('saved');
      resetTimerRef.current = setTimeout(() => setStatus('idle'), SAVED_DISPLAY_MS);
    } catch {
      setStatus('error');
      resetTimerRef.current = setTimeout(() => setStatus('idle'), ERROR_DISPLAY_MS);
    }
  }, [save]);

  const markDirty = useCallback(() => {
    if (!hasSaveableContent()) return;
    changeRef.current += 1;

    if (timerRef.current) clearTimeout(timerRef.current);
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);

    timerRef.current = setTimeout(runSave, DEBOUNCE_MS);
  }, [runSave]);

  // Leaving the page (or the tab) with a save still waiting: save now. Otherwise a change made in
  // the last 3 s was lost when the plan was left and reopened quickly — reopening loads the saved
  // version, and the late save then stored that old version again.
  useEffect(() => {
    const flush = () => {
      if (!timerRef.current || loadingRef.current) return;
      clearTimeout(timerRef.current);
      timerRef.current = null;
      void save().catch(() => {});
    };
    // The working copy is only in this page's memory (lib/wizardKeys) — Supabase is the only copy
    // that survives a reload. A change not stored yet: save it now and let the browser ask before
    // leaving, so the reload doesn't come before the save.
    const beforeUnload = (e: BeforeUnloadEvent) => {
      flush();
      if (changeRef.current !== storedRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', beforeUnload);
      flush();
    };
  }, [save]);

  return { markDirty, status };
}
