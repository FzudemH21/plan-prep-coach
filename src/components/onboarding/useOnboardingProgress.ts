/**
 * Which onboarding steps are done — from the coach's data (athletes, app accounts, programs,
 * assignments, documents) or from lib/onboarding marks (tours finished, AI asked, phone app opened).
 */
import { useMemo } from 'react';
import { useAthletes } from '@/hooks/useAthletes';
import { useTrainingPrograms } from '@/hooks/useTrainingPrograms';
import { useAthleteConnections } from '@/hooks/useAthleteConnections';
import { useCoachDocuments } from '@/hooks/useCoachDocuments';
import { useMyAthletes } from '@/hooks/useMyAthletes';
import { useOnboarding } from '@/lib/onboarding';
import { ITEMS, type ItemId } from './onboardingItems';

export function useOnboardingProgress() {
  const { state, loaded, active } = useOnboarding();
  const { athletes, calendarAssignments, isLoading: athletesLoading } = useAthletes();
  const { programs, isLoading: programsLoading } = useTrainingPrograms();
  const { connections, loading: connectionsLoading } = useAthleteConnections();
  const { documents } = useCoachDocuments();
  const { isMine } = useMyAthletes();

  const done = useMemo<Record<ItemId, boolean>>(() => {
    const m = state.marks;
    return {
      overview: !!m.overview,
      start: !!m.start,
      parameters: !!m.parameters,
      toolbox: !!m.toolbox,
      exercises: !!m.exercises,
      athlete: athletes.some(a => !a.isArchived),
      invite: connections.length > 0,
      program: programs.length > 0,
      assign: calendarAssignments.length > 0,
      ai: !!m.ai,
      document: documents.some(d => d.storagePath),
      phone: !!m.phone,
    };
  }, [state.marks, athletes, connections, programs, calendarAssignments, documents]);

  const firstAthleteId = useMemo(
    () => athletes.find(a => !a.isArchived && isMine(a.id))?.id ?? athletes.find(a => !a.isArchived)?.id ?? null,
    [athletes, isMine],
  );

  const doneCount = ITEMS.filter(i => done[i.id]).length;

  return {
    state,
    active,
    /** Server copy and the coach's data loaded — before that steps would show as open for a moment */
    ready: loaded && !athletesLoading && !programsLoading && !connectionsLoading,
    done,
    doneCount,
    total: ITEMS.length,
    firstAthleteId,
  };
}
