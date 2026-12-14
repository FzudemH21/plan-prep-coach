import { useState, useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAthletes } from '@/hooks/useAthletes';
import { useCalendarEvents } from '@/hooks/useCalendarEvents';
import { useAthleteConnections } from '@/hooks/useAthleteConnections';
import { profileDataPatch } from '@/utils/athleteProfileSync';
import { AthleteGroupSidebar } from '@/components/athletes/AthleteGroupSidebar';
import { AthleteProfileView } from '@/components/athletes/AthleteProfileView';
import { AddAthleteDialog, type NewAthleteData } from '@/components/athletes/AddAthleteDialog';
import { DeleteAthleteDialog } from '@/components/athletes/DeleteAthleteDialog';
import { Button } from '@/components/ui/button';
import { Plus } from 'lucide-react';
import { type Athlete, getAthleteDisplayName } from '@/types/athlete';
import { useToast } from '@/hooks/use-toast';
import { SquadDashboard } from '@/components/athletes/SquadDashboard';
import { useOrgCoaches, useCoachFilter, isAssignedTo, toggledCoachIds } from '@/hooks/useOrgCoaches';

interface NavState {
  openAthleteId?: string;
  defaultTab?: string;
  defaultCalendarDate?: string;
  defaultCalendarSessionName?: string;
}

export default function AthleteDatabase() {
  const location = useLocation();
  const navigate = useNavigate();
  const navState = (location.state as NavState) ?? {};

  // Clear one-time session-reference state so revisiting /athletes doesn't
  // re-trigger the auto-open on every subsequent mount.
  useEffect(() => {
    if (navState.defaultCalendarDate || navState.defaultCalendarSessionName || navState.defaultTab) {
      navigate('.', {
        replace: true,
        state: {
          ...navState,
          defaultCalendarDate: undefined,
          defaultCalendarSessionName: undefined,
          defaultTab: undefined,
        },
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  const athleteData = useAthletes();
  const { deleteEventsForAthlete } = useCalendarEvents();
  const { toast } = useToast();
  const { connections, loading: connectionsLoading, getConnectionForAthlete, syncProfileToConnection } = useAthleteConnections();

  // Organization with several coaches: "My athletes / All" (assignment is only a label, see useOrgCoaches)
  const { coaches, myId, enabled: coachesEnabled, isOwner } = useOrgCoaches();
  const [coachFilter, setCoachFilter] = useCoachFilter();
  // Coaches only reach their assigned athletes anyway — the filter is for owners
  const showCoachFilter = coachesEnabled && isOwner;
  /** Which group's athletes are shown (sidebar pills, group overview). null = My athletes / All. */
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  // A group shows all its athletes — "My athletes" only applies when no group is selected
  const onlyMine = showCoachFilter && coachFilter === 'mine' && !selectedGroupId;
  const shown = useCallback(
    (list: Athlete[]) => (onlyMine ? list.filter(a => isAssignedTo(a, myId)) : list),
    [onlyMine, myId],
  );
  const handleToggleCoach = useCallback((athleteId: string, coachId: string) => {
    const athlete = athleteData.getAthlete(athleteId);
    if (athlete) athleteData.updateAthlete(athleteId, { coachIds: toggledCoachIds(athlete, coachId) });
  }, [athleteData]);

  // ── Load-time sync: pull athlete-edited profile_data back into the coach blob ──
  // Runs once per session after both data sources are ready.
  // This ensures athlete changes (sport, team, etc.) are visible in the coach app
  // and prevents stale coach-blob values from being saved back to profile_data.
  const syncedConnIds = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (athleteData.isLoading || connectionsLoading) return;
    for (const conn of connections) {
      if (syncedConnIds.current.has(conn.id)) continue;
      syncedConnIds.current.add(conn.id);

      const pd = conn.profileData;
      if (!pd || Object.keys(pd).length === 0) continue;

      const athlete = athleteData.getAthlete(conn.athleteLocalId);
      if (!athlete) continue;

      // Build a patch of only the fields that differ — avoids unnecessary writes
      const patch: Partial<Omit<Athlete, 'id' | 'createdAt'>> = {};
      if (pd.firstName !== undefined && pd.firstName !== athlete.firstName)
        patch.firstName = pd.firstName;
      if (pd.lastName !== undefined && pd.lastName !== athlete.lastName)
        patch.lastName = pd.lastName;
      if (pd.birthday !== undefined && pd.birthday !== athlete.birthday)
        patch.birthday = pd.birthday ?? null;
      if (pd.sex !== undefined && pd.sex !== athlete.sex)
        patch.sex = (pd.sex ?? null) as Athlete['sex'];
      const pdSport = pd.sports?.[0] ?? null;
      if (pdSport !== athlete.sport) patch.sport = pdSport;
      if (pd.team !== undefined && pd.team !== athlete.team)
        patch.team = pd.team ?? null;
      if (pd.occupation !== undefined && pd.occupation !== athlete.occupation)
        patch.occupation = pd.occupation ?? null;
      if (pd.dailyActivityLevel !== undefined && pd.dailyActivityLevel !== athlete.dailyActivityLevel)
        patch.dailyActivityLevel = (pd.dailyActivityLevel ?? null) as Athlete['dailyActivityLevel'];

      if (Object.keys(patch).length > 0) {
        // Call updateAthlete directly — bypass handleUpdateAthlete to avoid
        // re-syncing the freshly-read profile_data back to Supabase.
        athleteData.updateAthlete(athlete.id, patch);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [athleteData.isLoading, connectionsLoading, connections]);

  const handleUpdateAthlete = useCallback(async (
    athlete: Athlete,
    updates: Partial<Omit<Athlete, 'id' | 'createdAt'>>,
  ) => {
    await athleteData.updateAthlete(athlete.id, updates);
    // Profile fields also go into the athlete-app copy — the load-time sync above would otherwise
    // put the old values back on the next load. Only the changed fields, on top of the current copy.
    const connection = getConnectionForAthlete(athlete.id);
    if (connection) {
      const patch = profileDataPatch(athlete, updates);
      if (Object.keys(patch).length > 0) syncProfileToConnection(connection.id, patch).catch(console.error);
    }
  }, [athleteData, getConnectionForAthlete, syncProfileToConnection]);
  const [selectedAthleteId, setSelectedAthleteId] = useState<string | null>(navState.openAthleteId ?? null);
  // A request to open a tab / a session in the calendar - one per navigation (location.key), also
  // when this page is already shown (e.g. a notification clicked here). Kept until the profile of
  // that athlete has applied it (the router state itself is cleared right away, see above).
  const [navRequest, setNavRequest] = useState<{ key: string; athleteId?: string; tab?: string; date?: string; sessionName?: string } | undefined>(undefined);
  useEffect(() => {
    if (navState.defaultTab || navState.defaultCalendarDate) {
      setNavRequest({
        key: location.key,
        athleteId: navState.openAthleteId,
        tab: navState.defaultTab,
        date: navState.defaultCalendarDate,
        sessionName: navState.defaultCalendarSessionName,
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  // Opened again from elsewhere (e.g. a notification) while already on this page
  useEffect(() => {
    if (navState.openAthleteId) setSelectedAthleteId(navState.openAthleteId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [groupForNewAthlete, setGroupForNewAthlete] = useState<string | null>(null);
  /** Set right after "Continue with anamnesis" — the profile jumps to the Anamnesis tab and opens a new record. */
  const [pendingAnamnesisAthleteId, setPendingAnamnesisAthleteId] = useState<string | null>(null);
  const [squadViewMode, setSquadViewMode] = useState<'list' | 'card'>('card');

  const selectedAthlete = selectedAthleteId
    ? athleteData.getAthlete(selectedAthleteId)
    : null;

  const handleCreateAthlete = (groupId?: string) => {
    setGroupForNewAthlete(groupId ?? null);
    setAddDialogOpen(true);
  };

  const handleSubmitNewAthlete = async (data: NewAthleteData, continueWithAnamnesis: boolean) => {
    const athlete = await athleteData.createAthlete(data);
    setAddDialogOpen(false);
    setGroupForNewAthlete(null);
    setSelectedAthleteId(athlete.id);
    setPendingAnamnesisAthleteId(continueWithAnamnesis ? athlete.id : null);
  };

  const handleSelectAthlete = (athleteId: string) => {
    setSelectedAthleteId(athleteId);
    setPendingAnamnesisAthleteId(null);
  };

  const handleAddAthleteToGroup = (groupId: string) => {
    handleCreateAthlete(groupId);
  };

  // Every delete path (sidebar menu, archive list, profile tab) goes through this
  // confirmation — deleting an athlete can't be undone.
  const [athleteIdPendingDelete, setAthleteIdPendingDelete] = useState<string | null>(null);
  const athletePendingDelete = athleteIdPendingDelete ? athleteData.getAthlete(athleteIdPendingDelete) ?? null : null;

  const confirmDeleteAthlete = (athleteId: string) => {
    const name = athletePendingDelete ? getAthleteDisplayName(athletePendingDelete) : 'Athlete';
    deleteEventsForAthlete(athleteId);
    if (selectedAthleteId === athleteId) setSelectedAthleteId(null);
    setAthleteIdPendingDelete(null);
    athleteData.deleteAthlete(athleteId)
      .then(({ filesFailed, errors }) => {
        if (filesFailed === 0 && errors.length === 0) {
          toast({ title: `${name} deleted`, description: 'All their data and files were removed.' });
        } else {
          toast({
            title: `${name} deleted — some data could not be removed`,
            description: [
              filesFailed > 0 ? `${filesFailed} file${filesFailed === 1 ? '' : 's'} left in storage (the latest Supabase migration may not have been run yet; remove them in the Supabase dashboard).` : '',
              ...errors,
            ].filter(Boolean).join(' '),
            variant: 'destructive',
          });
        }
      })
      .catch(err => toast({ title: 'Deleting failed', description: err instanceof Error ? err.message : String(err), variant: 'destructive' }));
  };

  const handleArchiveAthlete = (athleteId: string) => {
    athleteData.archiveAthlete(athleteId);
    if (selectedAthleteId === athleteId) setSelectedAthleteId(null);
  };

  const handleToggleAthleteGroup = (athleteId: string, groupId: string) => {
    const athlete = athleteData.getAthlete(athleteId);
    if (!athlete) return;
    const groupIds = athlete.groupIds.includes(groupId)
      ? athlete.groupIds.filter(id => id !== groupId)
      : [...athlete.groupIds, groupId];
    athleteData.updateAthlete(athleteId, { groupIds });
  };

  return (
    <div className="h-full flex gap-6">
      {/* Sidebar */}
      <div className="w-80 shrink-0" data-tour="athlete-list">
        <AthleteGroupSidebar
          loading={athleteData.isLoading}
          groups={athleteData.groups}
          athletes={shown(athleteData.athletes)}
          archivedAthletes={shown(athleteData.getArchivedAthletes())}
          selectedAthleteId={selectedAthleteId}
          onSelectAthlete={handleSelectAthlete}
          onCreateGroup={athleteData.createGroup}
          onUpdateGroup={athleteData.updateGroup}
          onDeleteGroup={(groupId) => {
            athleteData.deleteGroup(groupId);
            if (selectedGroupId === groupId) setSelectedGroupId(null);
          }}
          onAddAthleteToGroup={handleAddAthleteToGroup}
          onToggleAthleteGroup={handleToggleAthleteGroup}
          getAthletesByGroup={(groupId) => athleteData.getAthletesByGroup(groupId)}
          coachAssignment={coachesEnabled ? {
            coaches,
            filter: coachFilter,
            showFilter: showCoachFilter,
            onFilterChange: setCoachFilter,
            onToggleCoach: handleToggleCoach,
          } : undefined}
          onCreateAthlete={() => handleCreateAthlete(selectedGroupId ?? undefined)}
          onDeleteAthlete={setAthleteIdPendingDelete}
          onArchiveAthlete={handleArchiveAthlete}
          onUnarchiveAthlete={(athleteId) => {
            athleteData.unarchiveAthlete(athleteId);
          }}
          onShowOverview={() => setSelectedAthleteId(null)}
          selectedGroupId={selectedGroupId}
          onSelectGroup={setSelectedGroupId}
        />
      </div>

      {/* Main Content */}
      <div className="flex-1 min-w-0 h-full overflow-hidden">
        {selectedAthlete ? (
          <AthleteProfileView
            athlete={selectedAthlete}
            onUpdateAthlete={(updates) => handleUpdateAthlete(selectedAthlete, updates)}
            onDeleteAthlete={() => setAthleteIdPendingDelete(selectedAthlete.id)}
            groups={athleteData.groups}
            coaches={coachesEnabled ? coaches : undefined}
            athleteData={athleteData}
            openNewAnamnesis={pendingAnamnesisAthleteId === selectedAthlete.id}
            onNewAnamnesisOpened={() => setPendingAnamnesisAthleteId(null)}
            defaultTab={navState.defaultTab}
            defaultCalendarDate={navState.defaultCalendarDate}
            defaultCalendarSessionName={navState.defaultCalendarSessionName}
            navRequest={navRequest && (!navRequest.athleteId || navRequest.athleteId === selectedAthlete.id) ? navRequest : undefined}
            onNavRequestHandled={() => setNavRequest(undefined)}
          />
        ) : (
          <SquadDashboard
            athletes={shown(athleteData.athletes.filter(a => !a.isArchived))}
            groups={athleteData.groups}
            connections={connections}
            viewMode={squadViewMode}
            onViewModeChange={setSquadViewMode}
            onSelectAthlete={handleSelectAthlete}
            selectedGroupId={selectedGroupId}
            onGroupChange={setSelectedGroupId}
            onlyMine={onlyMine}
          />
        )}
      </div>

      <AddAthleteDialog
        open={addDialogOpen}
        onOpenChange={(open) => {
          setAddDialogOpen(open);
          if (!open) setGroupForNewAthlete(null);
        }}
        groupId={groupForNewAthlete}
        onSubmit={handleSubmitNewAthlete}
      />

      <DeleteAthleteDialog
        athlete={athletePendingDelete}
        onCancel={() => setAthleteIdPendingDelete(null)}
        onConfirm={confirmDeleteAthlete}
        onArchive={(athleteId) => {
          handleArchiveAthlete(athleteId);
          setAthleteIdPendingDelete(null);
        }}
      />
    </div>
  );
}