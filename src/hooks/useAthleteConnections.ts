/**
 * useAthleteConnections
 *
 * Coach-side hook for managing athlete_connections rows.
 * Loads all connections for the current coach from Supabase.
 */
import { useState, useEffect, useCallback, type Dispatch, type SetStateAction } from 'react';
import { supabase } from '@/lib/supabase';
import { patchConnectionProfileData } from '@/utils/athleteProfileSync';
import { useAuth } from '@/hooks/useAuth';
import { useDataScope } from '@/hooks/useDataScope';
import type { MonitoringConfig } from '@/types/athlete';
import { useOnLiveRefresh, sameOrNew } from '@/hooks/useLiveRefresh';

// ── Metrics snapshot (written by coach app, read by athlete app) ──────────────

export interface MetricsSnapshotItem {
  /** Performance parameter id (ParameterV2) — lets the athlete app match tests to values */
  parameterId?: string;
  name: string;
  unit: string | null;
  category?: string;
  /** Chronological value history (the main series: main measure, no side) */
  values: Array<{ value: string; recordedAt: string }>;
  /** Recorded per side (left / right) — the list shows "left / right" */
  perSide?: boolean;
  /** Set when there is more than the main series: every series (main, Left, Right, other measures),
   *  labelled on the coach side — the athlete app has no parameter database. Unset = just `values` */
  series?: Array<{ label: string; unit: string; measureId?: string; side?: 'L' | 'R'; values: Array<{ value: string; recordedAt: string }> }>;
}

export interface MetricsSnapshot {
  bodyMetrics: MetricsSnapshotItem[];
  performanceParams: MetricsSnapshotItem[];
  updatedAt: string;
}

// ── Profile data ──────────────────────────────────────────────────────────────

export interface AthleteProfileData {
  firstName?: string;
  middleName?: string | null;
  lastName?: string;
  birthday?: string | null;      // yyyy-MM-dd
  sex?: string | null;
  sports?: string[];
  team?: string | null;
  occupation?: string | null;
  dailyActivityLevel?: string | null;
  /** Monitoring check-in config — stored here to keep athlete app access without extra columns */
  monitoringConfig?: MonitoringConfig | null;
  /** Whether the Messages tab is visible in the athlete app (default true) */
  chatEnabled?: boolean;
  /** Body metrics + performance params snapshot — synced by coach, read by athlete app */
  metricsSnapshot?: MetricsSnapshot | null;
  /** Coach branding synced at save time — read by athlete app splash screen and top bar */
  coachBranding?: { logoBase64?: string; welcomeMessage?: string; businessName?: string };
}

export interface AthleteConnection {
  id: string;
  coachUserId: string;
  athleteLocalId: string;
  athleteName: string;
  athleteEmail: string | null;
  athleteAuthUserId: string | null;
  inviteCode: string;
  connectedAt: string | null;
  createdAt: string;
  weeksAhead: number;
  monitoringEnabled: boolean;
  monitoringConfig: MonitoringConfig | null;
  allowRearrangeWorkouts: boolean;
  chatEnabled: boolean;
  profileData: AthleteProfileData;
}

function rowToConnection(row: Record<string, unknown>): AthleteConnection {
  const profileData = (row.profile_data as AthleteProfileData) ?? {};
  return {
    id: row.id as string,
    coachUserId: row.coach_user_id as string,
    athleteLocalId: row.athlete_local_id as string,
    athleteName: row.athlete_name as string,
    athleteEmail: (row.athlete_email as string) ?? null,
    athleteAuthUserId: (row.athlete_auth_user_id as string) ?? null,
    inviteCode: row.invite_code as string,
    connectedAt: (row.connected_at as string) ?? null,
    createdAt: row.created_at as string,
    weeksAhead: (row.weeks_ahead as number) ?? 4,
    monitoringEnabled: (row.monitoring_enabled as boolean) ?? true,
    monitoringConfig: profileData.monitoringConfig ?? null,
    allowRearrangeWorkouts: (row.allow_rearrange_workouts as boolean) ?? false,
    chatEnabled: profileData.chatEnabled ?? true,
    profileData,
  };
}

// Every mounted copy of this hook (a page and the tabs or cards inside it each have one) — a change
// saved in one shows in all of them at once. Before, only the copy that saved it changed: e.g. the
// mobile settings toggles read the profile page's copy and only moved after leaving and reopening.
const instances = new Set<Dispatch<SetStateAction<AthleteConnection[]>>>();
function updateEverywhere(fn: (prev: AthleteConnection[]) => AthleteConnection[]): void {
  instances.forEach(set => set(fn));
}

export function useAthleteConnections() {
  const { user } = useAuth();
  // The account holding the athletes (the organization's for members, lib/dataScope)
  const { dataId: athletesId } = useDataScope('athletes');
  const [connections, setConnections] = useState<AthleteConnection[]>([]);
  const [loading, setLoading] = useState(true);

  // `silent`: refresh without the loading state (the page stays as it is meanwhile)
  const load = useCallback(async (silent = false) => {
    if (!user || !athletesId) return;
    if (!silent) setLoading(true);
    const { data, error } = await supabase
      .from('athlete_connections')
      .select('*')
      .eq('coach_user_id', athletesId)
      .order('created_at', { ascending: false });
    if (!error && data) {
      const next = data.map(rowToConnection);
      setConnections(prev => sameOrNew(prev, next));
    }
    setLoading(false);
  }, [user, athletesId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    instances.add(setConnections);
    return () => { instances.delete(setConnections); };
  }, []);
  const refresh = useCallback(() => load(true), [load]);
  // What other coaches (or the athlete) changed meanwhile — quietly, unchanged data stays as it is
  useOnLiveRefresh(() => { void load(true); });

  /** Create a connection for an athlete and return the new row (with invite code). */
  const createConnection = useCallback(async (
    athleteLocalId: string,
    athleteName: string,
    athleteEmail?: string,
    initialProfileData?: AthleteProfileData,
  ): Promise<AthleteConnection> => {
    if (!user || !athletesId) throw new Error('Not authenticated');
    const { data, error } = await supabase
      .from('athlete_connections')
      .insert({
        coach_user_id: athletesId,
        athlete_local_id: athleteLocalId,
        athlete_name: athleteName,
        athlete_email: athleteEmail ?? null,
        profile_data: initialProfileData ?? {},
      })
      .select()
      .single();
    if (error) throw error;
    const conn = rowToConnection(data as Record<string, unknown>);
    updateEverywhere(prev => prev.some(c => c.id === conn.id) ? prev : [conn, ...prev]);
    return conn;
  }, [user, athletesId]);

  /** Sync coach-edited fields into the shared profile_data column: `patch` is merged onto the
   *  current server copy (see patchConnectionProfileData), never a whole copy from this page. */
  const syncProfileToConnection = useCallback(async (
    connectionId: string,
    patch: Partial<AthleteProfileData>,
  ) => {
    const profileData = await patchConnectionProfileData(connectionId, patch);
    updateEverywhere(prev =>
      prev.map(c => c.id === connectionId ? { ...c, profileData } : c)
    );
  }, []);

  /** Update how many weeks ahead the athlete can see in the app. */
  const updateWeeksAhead = useCallback(async (connectionId: string, weeks: number) => {
    const { error } = await supabase
      .from('athlete_connections')
      .update({ weeks_ahead: weeks })
      .eq('id', connectionId);
    if (error) throw error;
    updateEverywhere(prev =>
      prev.map(c => c.id === connectionId ? { ...c, weeksAhead: weeks } : c)
    );
  }, []);

  /** Enable or disable daily monitoring (check-in) for an athlete. */
  const updateMonitoringEnabled = useCallback(async (connectionId: string, enabled: boolean) => {
    const { error } = await supabase
      .from('athlete_connections')
      .update({ monitoring_enabled: enabled })
      .eq('id', connectionId);
    if (error) throw error;
    updateEverywhere(prev =>
      prev.map(c => c.id === connectionId ? { ...c, monitoringEnabled: enabled } : c)
    );
  }, []);

  /** Save the monitoring check-in configuration for an athlete.
   *  Stored inside profile_data to avoid requiring a schema migration. */
  const updateMonitoringConfig = useCallback(async (connectionId: string, config: MonitoringConfig | null) => {
    const newProfileData = await patchConnectionProfileData(connectionId, { monitoringConfig: config });
    updateEverywhere(prev =>
      prev.map(c => c.id === connectionId
        ? { ...c, monitoringConfig: config, profileData: newProfileData }
        : c)
    );
  }, []);

  /** Enable or disable the Messages tab for an athlete. Stored in profile_data. */
  const updateChatEnabled = useCallback(async (connectionId: string, enabled: boolean) => {
    const newProfileData = await patchConnectionProfileData(connectionId, { chatEnabled: enabled });
    updateEverywhere(prev =>
      prev.map(c => c.id === connectionId
        ? { ...c, chatEnabled: enabled, profileData: newProfileData }
        : c)
    );
  }, []);

  /** Enable or disable session rearranging for an athlete. */
  const updateAllowRearrangeWorkouts = useCallback(async (connectionId: string, enabled: boolean) => {
    const { error } = await supabase
      .from('athlete_connections')
      .update({ allow_rearrange_workouts: enabled })
      .eq('id', connectionId);
    if (error) throw error;
    updateEverywhere(prev =>
      prev.map(c => c.id === connectionId ? { ...c, allowRearrangeWorkouts: enabled } : c)
    );
  }, []);

  /**
   * Replace the invite code of a connection that hasn't been claimed yet — the old link stops
   * working, the new one can be sent. Returns the new code.
   */
  const regenerateInviteCode = useCallback(async (connectionId: string): Promise<string> => {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    const code = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    const { data, error } = await supabase
      .from('athlete_connections')
      .update({ invite_code: code })
      .eq('id', connectionId)
      .is('athlete_auth_user_id', null)
      .select('id');
    if (error) throw error;
    if (!data || data.length === 0) throw new Error('This athlete has already connected their app account.');
    updateEverywhere(prev => prev.map(c => c.id === connectionId ? { ...c, inviteCode: code } : c));
    return code;
  }, []);

  /**
   * Revoke athlete app access: the athlete's login is unlinked and the invite link replaced, so they
   * are out of the app at once. Everything they logged (sessions, check-ins, tests, chat, files)
   * stays with the athlete — deleting the connection used to take all of it with it (database
   * cascade). A new invite link brings them back to the same history. Removing the data is
   * "Delete athlete".
   */
  const revokeConnection = useCallback(async (connectionId: string) => {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    const code = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    const { data, error } = await supabase
      .from('athlete_connections')
      .update({ athlete_auth_user_id: null, connected_at: null, invite_code: code })
      .eq('id', connectionId)
      .select('id');
    if (error) throw error;
    if (!data || data.length === 0) throw new Error('App access could not be revoked. Please reload and try again.');
    updateEverywhere(prev => prev.map(c => c.id === connectionId
      ? { ...c, athleteAuthUserId: null, connectedAt: null, inviteCode: code }
      : c));
  }, []);

  /** Push a metrics snapshot (body metrics + performance params) into profile_data.
   *  Called by AthletePerformanceTab whenever the coach adds/removes a measurement. */
  const updateMetricsSnapshot = useCallback(async (
    connectionId: string,
    snapshot: MetricsSnapshot,
  ) => {
    const newProfileData = await patchConnectionProfileData(connectionId, { metricsSnapshot: snapshot });
    updateEverywhere(prev =>
      prev.map(c => c.id === connectionId ? { ...c, profileData: newProfileData } : c)
    );
  }, []);

  /** Get the connection for a specific athlete (by their local id in the coach's blob). */
  const getConnectionForAthlete = useCallback(
    (athleteLocalId: string): AthleteConnection | undefined =>
      connections.find(c => c.athleteLocalId === athleteLocalId),
    [connections],
  );

  return {
    connections,
    loading,
    createConnection,
    syncProfileToConnection,
    revokeConnection,
    regenerateInviteCode,
    updateWeeksAhead,
    updateMonitoringEnabled,
    updateMonitoringConfig,
    updateChatEnabled,
    updateAllowRearrangeWorkouts,
    updateMetricsSnapshot,
    getConnectionForAthlete,
    reload: load,
    refresh,
  };
}
