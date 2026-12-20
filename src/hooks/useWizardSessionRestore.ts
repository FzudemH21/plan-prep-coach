import { useEffect, useState } from 'react';
import { useTrainingPrograms } from '@/hooks/useTrainingPrograms';
import { useWizardData } from '@/contexts/WizardDataContext';
import { useAIChatContext } from '@/contexts/AIChatContext';
import { getProgramStoreState } from '@/lib/programStore';

/** A program is open (activeProgramId) but its working copy isn't in this page (a reload) */
const needsRestore = (): boolean => {
  try {
    return !!localStorage.getItem('activeProgramId') && localStorage.getItem('macrocycleData') === null;
  } catch {
    return false;
  }
};

export type WizardRestoreState = 'loading' | 'ready' | 'failed';

/**
 * The wizard's working copy lives in the page's memory only (lib/wizardKeys), so after a reload the
 * open program is loaded again — from Supabase, the one real copy. The planner waits for it
 * ('loading' until then), so its pages start from the complete program, never from an empty or
 * partial one. 'failed': the program list couldn't be loaded, or the open program isn't in it —
 * the planner then shows that instead of an empty plan (an empty planner page once saved into the
 * real program when the list loaded later; saving from it is refused as well).
 */
export function useWizardSessionRestore(): WizardRestoreState {
  const { isLoading, loadProgramIntoSession } = useTrainingPrograms();
  const { loadWizardSession } = useWizardData();
  const aiChat = useAIChatContext();
  const [state, setState] = useState<WizardRestoreState>(() => (needsRestore() ? 'loading' : 'ready'));

  useEffect(() => {
    if (state === 'ready' || isLoading) return;
    const id = localStorage.getItem('activeProgramId');
    const store = getProgramStoreState();
    const program = id ? store.programs.find(p => p.id === id) : undefined;
    if (program) {
      loadProgramIntoSession(program.id, program);
      loadWizardSession();
      aiChat?.initChatsFromLocalStorage();
      setState('ready');
    } else {
      setState('failed');
    }
  }, [state, isLoading, loadProgramIntoSession, loadWizardSession, aiChat]);

  return state;
}
