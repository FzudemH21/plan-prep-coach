import { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { useDataScope } from '@/hooks/useDataScope';
import { notifyAnamnesisChanged } from '@/hooks/useAnamnesisCalendarSync';
import { removeAnamnesisFormFiles } from '@/utils/athleteDataDeletion';
import type {
  AthleteAnamnesis, AnamnesisField, AnamnesisTemplateSnapshot, AnamnesisAttachment, AnamnesisConsent, AnamnesisProfileAnswers,
  AnamnesisNote,
} from '@/types/anamnesis';
import { useOnLiveRefresh, sameOrNew } from '@/hooks/useLiveRefresh';

/** Days an anamnesis form link stays open */
export const FORM_LINK_DAYS = 14;

/** Unguessable link key (256 bits, URL-safe) */
function newFormToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The public form address for a token */
export function anamnesisFormUrl(token: string): string {
  return `${window.location.origin}/anamnesis/${token}`;
}

function linkExpiry(): string {
  return new Date(Date.now() + FORM_LINK_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

// ── DB row → TS type ──────────────────────────────────────────────────────────

interface DbAnamnesis {
  id: string;
  coach_user_id: string;
  athlete_local_id: string;
  template_id: string | null;
  template_snapshot: AnamnesisTemplateSnapshot;
  conducted_at: string;
  custom_questions: AnamnesisField[];
  field_values: Record<string, string>;
  custom_field_values: Record<string, string>;
  notes: string;
  // Notes list (migration 20261010) — absent before it is run
  note_entries?: AnamnesisNote[] | null;
  ai_summary: string | null;
  // The coach's answers to the AI's questions (migration 20261121) — absent before it is run
  ai_clarifications?: Array<{ question: string; answer: string }> | null;
  attachments: AnamnesisAttachment[];
  // Form link columns (migration 20261002) — absent before it is run
  form_token?: string | null;
  form_status?: 'sent' | 'submitted' | null;
  form_expires_at?: string | null;
  form_submitted_at?: string | null;
  form_language?: string | null;
  consent?: AnamnesisConsent | null;
  athlete_profile_answers?: AnamnesisProfileAnswers | null;
  profile_applied_at?: string | null;
  created_at: string;
  updated_at: string;
}

function fromDb(row: DbAnamnesis): AthleteAnamnesis {
  return {
    id: row.id,
    coachUserId: row.coach_user_id,
    athleteLocalId: row.athlete_local_id,
    templateId: row.template_id,
    templateSnapshot: row.template_snapshot ?? { name: '', sections: [] },
    conductedAt: row.conducted_at,
    customQuestions: row.custom_questions ?? [],
    fieldValues: row.field_values ?? {},
    customFieldValues: row.custom_field_values ?? {},
    notes: row.notes ?? '',
    noteEntries: row.note_entries ?? [],
    aiSummary: row.ai_summary ?? null,
    aiClarifications: Array.isArray(row.ai_clarifications) ? row.ai_clarifications : [],
    attachments: row.attachments ?? [],
    formToken: row.form_token ?? null,
    formStatus: row.form_status ?? null,
    formExpiresAt: row.form_expires_at ?? null,
    formSubmittedAt: row.form_submitted_at ?? null,
    formLanguage: row.form_language ?? null,
    consent: row.consent ?? null,
    athleteProfileAnswers: row.athlete_profile_answers ?? null,
    profileAppliedAt: row.profile_applied_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Columns added by later migrations — a save without them still works before they are run */
const OPTIONAL_COLUMNS = ['note_entries', 'ai_clarifications'] as const;

// ── Hook ─────────────────────────────────────────────────────────────────────

export function useAthleteAnamneses(athleteLocalId: string) {
  const { user } = useAuth();
  // The account holding the athletes (the organization's for members, lib/dataScope)
  const { dataId: athletesId } = useDataScope('athletes');
  const [anamneses, setAnamneses] = useState<AthleteAnamnesis[]>([]);
  // Loading until the first fetch is done (when there is something to fetch) — lists show a spinner, not "nothing here"
  const [loading, setLoading] = useState(!!athleteLocalId);

  // `silent`: the live refresh — no loading state, unchanged data stays as it is
  const load = useCallback(async (silent = false): Promise<AthleteAnamnesis[] | null> => {
    if (!athleteLocalId) { setLoading(false); return null; }
    if (!user || !athletesId) return null;
    if (!silent) setLoading(true);
    try {
      const { data, error } = await supabase
        .from('athlete_anamneses')
        .select('*')
        .eq('coach_user_id', athletesId)
        .eq('athlete_local_id', athleteLocalId)
        .order('conducted_at', { ascending: false });

      if (error) throw error;
      const list = (data as DbAnamnesis[]).map(fromDb);
      setAnamneses(prev => sameOrNew(prev, list));
      return list;
    } catch (err) {
      console.error('[useAthleteAnamneses] fetch error', err);
      return null;
    } finally {
      if (!silent) setLoading(false);
    }
  }, [user, athletesId, athleteLocalId]);
  const fetchAnamneses = useCallback(() => load(false), [load]);
  // Anamneses other coaches saved (or the athlete filled in) meanwhile
  useOnLiveRefresh(() => { void load(true); });

  useEffect(() => {
    fetchAnamneses();
  }, [fetchAnamneses]);

  // Periods from the anamnesis calendar questions go into the athlete's calendar (useAnamnesisCalendarSync)
  useEffect(() => {
    if (athleteLocalId && !loading) notifyAnamnesisChanged(athleteLocalId);
  }, [anamneses, athleteLocalId, loading]);

  const createAnamnesis = useCallback(
    async (payload: Omit<AthleteAnamnesis, 'id' | 'coachUserId' | 'createdAt' | 'updatedAt'>): Promise<AthleteAnamnesis | null> => {
      if (!user || !athletesId) return null;
      try {
        const values: Record<string, unknown> = {
          coach_user_id: athletesId,
          athlete_local_id: payload.athleteLocalId,
          template_id: payload.templateId,
          template_snapshot: payload.templateSnapshot,
          conducted_at: payload.conductedAt,
          custom_questions: payload.customQuestions,
          field_values: payload.fieldValues,
          custom_field_values: payload.customFieldValues,
          notes: payload.notes,
          ai_summary: payload.aiSummary,
          attachments: payload.attachments ?? [],
        };
        if (payload.noteEntries?.length) values.note_entries = payload.noteEntries;
        if (payload.aiClarifications?.length) values.ai_clarifications = payload.aiClarifications;
        const run = (v: Record<string, unknown>) => supabase.from('athlete_anamneses').insert(v).select().single();
        let { data, error } = await run(values);
        // Columns of later migrations that may not exist yet (20261010 notes list — the notes are in
        // `notes` too; 20261121 AI answers): saved without them
        for (const col of OPTIONAL_COLUMNS) {
          if (error && col in values && new RegExp(col).test(error.message ?? '')) {
            delete values[col];
            ({ data, error } = await run(values));
          }
        }

        if (error) throw error;
        const created = fromDb(data as DbAnamnesis);
        setAnamneses((prev) => [created, ...prev]);
        return created;
      } catch (err) {
        console.error('[useAthleteAnamneses] create error', err);
        return null;
      }
    },
    // athletesId is only known a moment after the page opens — without it here, saving a new
    // anamnesis kept seeing "not known yet" and failed ("Could not create record")
    [user, athletesId],
  );

  /** Saves changes; resolves with the stored record (null = not saved) */
  const updateAnamnesisRecord = useCallback(
    async (id: string, updates: Partial<Omit<AthleteAnamnesis, 'id' | 'coachUserId' | 'athleteLocalId' | 'createdAt'>>): Promise<AthleteAnamnesis | null> => {
      try {
        const dbUpdates: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (updates.templateId !== undefined) dbUpdates.template_id = updates.templateId;
        if (updates.templateSnapshot !== undefined) dbUpdates.template_snapshot = updates.templateSnapshot;
        if (updates.conductedAt !== undefined) dbUpdates.conducted_at = updates.conductedAt;
        if (updates.customQuestions !== undefined) dbUpdates.custom_questions = updates.customQuestions;
        if (updates.fieldValues !== undefined) dbUpdates.field_values = updates.fieldValues;
        if (updates.customFieldValues !== undefined) dbUpdates.custom_field_values = updates.customFieldValues;
        if (updates.notes !== undefined) dbUpdates.notes = updates.notes;
        if (updates.noteEntries !== undefined) dbUpdates.note_entries = updates.noteEntries;
        if (updates.aiSummary !== undefined) dbUpdates.ai_summary = updates.aiSummary;
        if (updates.aiClarifications !== undefined) dbUpdates.ai_clarifications = updates.aiClarifications;
        if (updates.attachments !== undefined) dbUpdates.attachments = updates.attachments;

        const run = (values: Record<string, unknown>) => supabase
          .from('athlete_anamneses')
          .update(values)
          .eq('id', id)
          .select()
          .single();
        let { data, error } = await run(dbUpdates);
        // Columns of later migrations that may not exist yet: save the rest (the notes still go into
        // the plain `notes` text)
        for (const col of OPTIONAL_COLUMNS) {
          if (error && col in dbUpdates && new RegExp(col).test(error.message ?? '')) {
            delete dbUpdates[col];
            ({ data, error } = await run(dbUpdates));
          }
        }

        if (error) throw error;
        const updated = fromDb(data as DbAnamnesis);
        setAnamneses((prev) => prev.map((a) => (a.id === id ? updated : a)));
        return updated;
      } catch (err) {
        console.error('[useAthleteAnamneses] update error', err);
        return null;
      }
    },
    [],
  );

  const updateAnamnesis = useCallback(
    async (id: string, updates: Partial<Omit<AthleteAnamnesis, 'id' | 'coachUserId' | 'athleteLocalId' | 'createdAt'>>): Promise<boolean> =>
      (await updateAnamnesisRecord(id, updates)) !== null,
    [updateAnamnesisRecord],
  );

  /** When a record was last stored (a few bytes — to see whether someone else saved it); null = unknown */
  const fetchUpdatedAt = useCallback(async (id: string): Promise<string | null> => {
    const { data, error } = await supabase.from('athlete_anamneses').select('updated_at').eq('id', id).maybeSingle();
    if (error || !data) return null;
    return (data as { updated_at: string }).updated_at;
  }, []);

  /** One record, freshly loaded (also put into the list); null = not loaded */
  const fetchOne = useCallback(async (id: string): Promise<AthleteAnamnesis | null> => {
    const { data, error } = await supabase.from('athlete_anamneses').select('*').eq('id', id).maybeSingle();
    if (error || !data) return null;
    const fresh = fromDb(data as DbAnamnesis);
    setAnamneses((prev) => prev.map((a) => (a.id === id ? fresh : a)));
    return fresh;
  }, []);

  /** New record waiting for the athlete: the template's athlete sections are filled in online */
  const sendFormLink = useCallback(
    async (templateId: string | null, templateSnapshot: AnamnesisTemplateSnapshot): Promise<AthleteAnamnesis> => {
      if (!user) throw new Error('Not signed in');
      if (!athletesId) throw new Error('Still loading — please try again in a moment.');
      const today = new Date();
      const conductedAt = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      const { data, error } = await supabase
        .from('athlete_anamneses')
        .insert({
          coach_user_id: athletesId,
          athlete_local_id: athleteLocalId,
          template_id: templateId,
          template_snapshot: templateSnapshot,
          conducted_at: conductedAt,
          form_token: newFormToken(),
          form_status: 'sent',
          form_expires_at: linkExpiry(),
        })
        .select()
        .single();
      if (error) {
        throw new Error(/form_token|form_status|column/i.test(error.message)
          ? 'The form link needs the latest Supabase migration (20261002_anamnesis_form_link.sql).'
          : error.message);
      }
      const created = fromDb(data as DbAnamnesis);
      setAnamneses((prev) => [created, ...prev]);
      return created;
    },
    [user, athletesId, athleteLocalId],
  );

  /** Form link changes: renew (new key, 14 more days) or withdraw (the link stops working) */
  const updateFormLink = useCallback(async (id: string, action: 'renew' | 'withdraw'): Promise<boolean> => {
    const patch = action === 'renew'
      ? { form_token: newFormToken(), form_status: 'sent', form_expires_at: linkExpiry() }
      : { form_token: null, form_status: null, form_expires_at: null };
    const { data, error } = await supabase
      .from('athlete_anamneses')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single();
    if (error) { console.error('[useAthleteAnamneses] form link error', error); return false; }
    const updated = fromDb(data as DbAnamnesis);
    setAnamneses((prev) => prev.map((a) => (a.id === id ? updated : a)));
    return true;
  }, []);

  /** The athlete's "About you" answers were taken over into the profile */
  const markProfileApplied = useCallback(async (id: string): Promise<void> => {
    const now = new Date().toISOString();
    const { error } = await supabase.from('athlete_anamneses').update({ profile_applied_at: now }).eq('id', id);
    if (!error) setAnamneses((prev) => prev.map((a) => (a.id === id ? { ...a, profileAppliedAt: now } : a)));
  }, []);

  const deleteAnamnesis = useCallback(async (id: string): Promise<boolean> => {
    try {
      // Files uploaded in its form first — the delete policy checks the anamnesis row
      await removeAnamnesisFormFiles(id).catch(() => 0);
      const { error } = await supabase.from('athlete_anamneses').delete().eq('id', id);
      if (error) throw error;
      setAnamneses((prev) => prev.filter((a) => a.id !== id));
      return true;
    } catch (err) {
      console.error('[useAthleteAnamneses] delete error', err);
      return false;
    }
  }, []);

  return {
    anamneses, loading, refetch: fetchAnamneses, createAnamnesis, updateAnamnesis, updateAnamnesisRecord,
    fetchUpdatedAt, fetchOne, deleteAnamnesis,
    sendFormLink, updateFormLink, markProfileApplied,
  };
}
