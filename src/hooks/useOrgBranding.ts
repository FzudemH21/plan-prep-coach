/**
 * useOrgBranding — the branding every coach of an organization works under: the business name,
 * logo, colours etc. the owner sets in Coach Profile → Organization.
 *
 * The owner's branding lives in the owner's coach profile, which other coaches can't read; the
 * database function get_org_branding (SQL 20261201_org_branding.sql) hands it to every member.
 * - No organization: the coach's own branding.
 * - The organization's data owner: their own profile (always the freshest copy).
 * - Other members: the owner's branding; the name falls back to the organization's name.
 * - Before the SQL has run: own branding, name falls back to the organization's name.
 *
 * Read-only — nothing is ever written from here.
 */
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';
import { useCoachProfile, type CoachBranding } from '@/hooks/useCoachProfile';
import { useAthleteConnections } from '@/hooks/useAthleteConnections';

interface OrgBrandingData {
  orgName: string;
  ownerId: string | null;
  branding: CoachBranding;
}

const CACHE_KEY = 'orgBranding_cache';
/** Fired after the owner renames the organization or saves the branding */
export const ORG_BRANDING_CHANGED_EVENT = 'orgBrandingChanged';

export function notifyOrgBrandingChanged() {
  window.dispatchEvent(new CustomEvent(ORG_BRANDING_CHANGED_EVENT));
}

function readCache(userId: string | undefined): OrgBrandingData | null | undefined {
  if (!userId) return undefined;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { userId?: string; data?: OrgBrandingData | null };
    return parsed.userId === userId ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function writeCache(userId: string, data: OrgBrandingData | null) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ userId, data })); } catch { /* full / blocked */ }
}

/** One request for all hook instances at a time */
let inflight: { userId: string; promise: Promise<OrgBrandingData | null> } | null = null;

async function fetchOrgBranding(): Promise<OrgBrandingData | null> {
  const { data, error } = await supabase.rpc('get_org_branding');
  if (!error) {
    const d = data as { orgName?: string; ownerId?: string; branding?: CoachBranding } | null;
    if (!d) return null; // no organization
    return { orgName: d.orgName ?? '', ownerId: d.ownerId ?? null, branding: d.branding ?? {} };
  }
  // SQL not run yet: at least the organization's name (members can read their organization)
  const { data: org, error: orgErr } = await supabase.from('organizations').select('name').maybeSingle();
  if (orgErr) throw orgErr;
  if (!org) return null;
  return { orgName: (org as { name?: string }).name ?? '', ownerId: null, branding: {} };
}

function load(userId: string): Promise<OrgBrandingData | null> {
  if (inflight && inflight.userId === userId) return inflight.promise;
  const promise = fetchOrgBranding().finally(() => { inflight = null; });
  inflight = { userId, promise };
  return promise;
}

export function useOrgBranding(): { branding: CoachBranding; businessName: string; loaded: boolean } {
  const { user } = useAuth();
  const { profile } = useCoachProfile();
  const [org, setOrg] = useState<OrgBrandingData | null | undefined>(() => readCache(user?.id));

  useEffect(() => {
    const userId = user?.id;
    if (!userId) return;
    setOrg(readCache(userId));
    let cancelled = false;
    const refresh = () => {
      load(userId)
        .then((d) => { if (!cancelled) { setOrg(d); writeCache(userId, d); } })
        // A failed request keeps what we had (cache) — never blanks the branding
        .catch((e) => console.warn('[useOrgBranding]', e));
    };
    refresh();
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener(ORG_BRANDING_CHANGED_EVENT, refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener(ORG_BRANDING_CHANGED_EVENT, refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [user?.id]);

  // The same object until something changes: PDFs and effects depend on it
  const ownBranding = profile?.branding;
  const userId = user?.id;
  const branding = useMemo((): CoachBranding => {
    const own = ownBranding ?? {};
    if (!org) return own; // no organization (or not loaded yet)
    // The owner — or the SQL hasn't run: own branding, the organization's name when none is set
    if (!org.ownerId || org.ownerId === userId) return { ...own, businessName: own.businessName?.trim() || org.orgName };
    return { ...org.branding, businessName: org.branding.businessName?.trim() || org.orgName };
  }, [ownBranding, org, userId]);
  return { branding, businessName: branding.businessName?.trim() ?? '', loaded: org !== undefined };
}

/**
 * Athlete app accounts without the organization's branding (created before it was set, or by a
 * coach who didn't have it) get it filled in — the athlete app showed "Plan Prep Coach" for them.
 * Only empty fields are filled (name, logo, welcome); a branding already on an account is kept.
 * Once per account and session; accounts this coach can't change are skipped by the database.
 */
const healedConnections = new Set<string>();

export function useConnectionBrandingHeal() {
  const { branding, loaded } = useOrgBranding();
  const { connections, loading, syncProfileToConnection } = useAthleteConnections();
  useEffect(() => {
    if (!loaded || loading) return;
    const name = branding.businessName?.trim();
    if (!name && !branding.logoBase64 && !branding.welcomeMessage) return; // nothing to fill in
    for (const conn of connections) {
      if (healedConnections.has(conn.id)) continue;
      const cb = conn.profileData?.coachBranding ?? {};
      const fill = {
        businessName: cb.businessName?.trim() ? cb.businessName : name || undefined,
        logoBase64: cb.logoBase64 || branding.logoBase64 || undefined,
        welcomeMessage: cb.welcomeMessage?.trim() ? cb.welcomeMessage : branding.welcomeMessage || undefined,
      };
      healedConnections.add(conn.id);
      const changed = fill.businessName !== cb.businessName || fill.logoBase64 !== cb.logoBase64 || fill.welcomeMessage !== cb.welcomeMessage;
      if (!changed) continue;
      syncProfileToConnection(conn.id, { coachBranding: { ...cb, ...fill } })
        .catch((e) => console.warn('[useConnectionBrandingHeal]', conn.id, e));
    }
  }, [loaded, loading, connections, branding.businessName, branding.logoBase64, branding.welcomeMessage, syncProfileToConnection]);
}
