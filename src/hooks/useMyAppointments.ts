/**
 * Athlete app: the athlete's own appointments (time, place, service) — read only. The table's rule
 * "athlete_reads_own_appointments" returns only theirs. Before the SQL has run: none.
 */
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import type { AthleteConnection } from '@/hooks/useAthleteApp';
import { rowToAppointment, type Appointment } from '@/utils/appointments';

const PAST_DAYS = 60;

const localDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function useMyAppointments(connection: AthleteConnection | null) {
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const coachId = connection?.coachUserId;
  const athleteId = connection?.athleteLocalId;
  const paused = connection?.appAccess.state === 'paused';

  const load = useCallback(async () => {
    if (!coachId || !athleteId) { setAppointments([]); return; }
    const from = new Date(); from.setDate(from.getDate() - PAST_DAYS);
    const { data, error } = await supabase
      .from('appointments')
      .select('id, athlete_id, service_id, service_name, date, start_time, duration_min, place, delivered_by_name, session_name, status, booked_by')
      .eq('coach_user_id', coachId)
      .eq('athlete_id', athleteId)
      .gte('date', localDate(from))
      .order('date', { ascending: true });
    if (error) { setAppointments([]); return; }
    const today = localDate(new Date());
    const list = (data ?? []).map(r => rowToAppointment(r as Record<string, unknown>));
    // Access paused: like the plan, only what is past
    setAppointments(paused ? list.filter(a => a.date < today) : list);
  }, [coachId, athleteId, paused]);

  useEffect(() => {
    void load();
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);

  const on = useCallback((date: string) => appointments
    .filter(a => a.date === date)
    .sort((a, b) => (a.startTime ?? '').localeCompare(b.startTime ?? '')), [appointments]);

  return { appointments, on };
}
