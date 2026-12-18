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

/**
 * The wizard's working copy lives in the page's memory only (lib/wizardKeys), so after a reload the
 * open program is loaded again — from Supabase, the one real copy. The planner waits for it (false
 * until then), so its pages start from the complete program, never from an empty or partial one.
 */
export function useWizardSessionRestore(): boolean {
  const { isLoading, loadProgramIntoSession } = useTrainingPrograms();
  const { loadWizardSession } = useWizardData();
  const aiChat = useAIChatContext();
  const [ready, setReady] = useState(() => !needsRestore());

  useEffect(() => {
    if (ready || isLoading) return;
    const id = localStorage.getItem('activeProgramId');
    const program = id ? getProgramStoreState().programs.find(p => p.id === id) : undefined;
    if (program) {
      loadProgramIntoSession(program.id, program);
      loadWizardSession();
      aiChat?.initChatsFromLocalStorage();
    }
    setReady(true);
  }, [ready, isLoading, loadProgramIntoSession, loadWizardSession, aiChat]);

  return ready;
}
