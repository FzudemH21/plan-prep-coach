/**
 * onboarding — what a coach has already done of "Getting started" (start page checklist, guided
 * tours) and which wizard steps' guide they have seen. Shared by the coach's devices in
 * coach_settings ('onboarding'); this browser keeps a copy per user (localStorage
 * `onboarding:<user id>`) so the checklist shows at once and works without the table.
 *
 * Marks only ever get added; merging two copies keeps everything of both. "Restart" starts a new
 * round (epoch + 1): the newer round replaces the older one on every device. Whether the onboarding
 * mode is on (the bar that leads from step to step) is kept per device only.
 */
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { readCoachSetting, updateCoachSetting } from '@/lib/coachSettings';
import { useAuth } from '@/hooks/useAuth';

/** Steps that are done by a tour / the overview / using something (the others come from the coach's data) */
export type OnboardingMark = 'overview' | 'start' | 'parameters' | 'toolbox' | 'exercises' | 'wizard' | 'ai' | 'phone';

export interface OnboardingState {
  /** When each step was first done ('yyyy-MM-dd') */
  marks: Partial<Record<OnboardingMark, string>>;
  /** Wizard steps whose guide was shown ("macrocycle-1") */
  guideSeen: Record<string, true>;
  /** The start page checklist was hidden */
  dismissed?: boolean;
  /** Round of the onboarding — "Restart" counts up and replaces the older round everywhere */
  epoch?: number;
}

const SETTING_KEY = 'onboarding';
const CHANGED_EVENT = 'onboarding-changed';
const EMPTY: OnboardingState = { marks: {}, guideSeen: {} };

const lsKey = (uid: string) => `onboarding:${uid}`;
const activeKey = (uid: string) => `onboarding-active:${uid}`;

/** Any stored value (older, partial, broken) as a complete state */
function normalize(value: unknown): OnboardingState {
  if (!value || typeof value !== 'object') return { ...EMPTY };
  const v = value as Partial<OnboardingState>;
  return {
    marks: v.marks && typeof v.marks === 'object' ? { ...v.marks } : {},
    guideSeen: v.guideSeen && typeof v.guideSeen === 'object' ? { ...v.guideSeen } : {},
    ...(v.dismissed === true ? { dismissed: true } : {}),
    ...(typeof v.epoch === 'number' && v.epoch > 0 ? { epoch: v.epoch } : {}),
  };
}

/** A newer round replaces an older one; in the same round everything of both (hidden wins) */
function merge(a: OnboardingState, b: OnboardingState): OnboardingState {
  const ea = a.epoch ?? 0; const eb = b.epoch ?? 0;
  if (ea !== eb) return ea > eb ? a : b;
  const marks = { ...b.marks, ...a.marks };
  (Object.keys(b.marks) as OnboardingMark[]).forEach(k => {
    const x = a.marks[k]; const y = b.marks[k];
    if (x && y && y < x) marks[k] = y; // keep the earliest date
  });
  return {
    marks,
    guideSeen: { ...a.guideSeen, ...b.guideSeen },
    ...(a.dismissed || b.dismissed ? { dismissed: true } : {}),
    ...(ea > 0 ? { epoch: ea } : {}),
  };
}

function readLocal(uid: string): OnboardingState {
  try { return normalize(JSON.parse(localStorage.getItem(lsKey(uid)) ?? 'null')); } catch { return { ...EMPTY }; }
}

function writeLocal(uid: string, state: OnboardingState) {
  try { localStorage.setItem(lsKey(uid), JSON.stringify(state)); } catch { /* storage full — the server copy still counts */ }
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT));
}

/** The signed-in coach, once known (useOnboarding) — changes then apply at once, not a moment later */
let knownUid: string | null = null;

async function currentUid(): Promise<string | null> {
  if (knownUid) return knownUid;
  try { return (await supabase.auth.getSession()).data.session?.user.id ?? null; } catch { return null; }
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

type Mode = 'merge' | 'switch' | 'replace';

/**
 * Changes the coach's onboarding state: here at once, then on the server. 'merge': added to what
 * is there (another device's marks stay); 'switch': the "hidden" choice wins; 'replace': a restart.
 */
async function update(change: (s: OnboardingState) => OnboardingState, mode: Mode = 'merge'): Promise<void> {
  // Known coach: applied here in the same moment (a tour that just ended must not start again)
  const uid = knownUid ?? await currentUid();
  if (!uid) return;
  const before = readLocal(uid);
  const next = change(before);
  if (JSON.stringify(next) === JSON.stringify(before)) return; // nothing new — no write
  writeLocal(uid, next);
  await updateCoachSetting<OnboardingState>(SETTING_KEY, current => {
    if (mode === 'replace') return next;
    const merged = merge(normalize(current), next);
    if (mode === 'merge') return merged;
    const { dismissed: _d, ...rest } = merged;
    return next.dismissed ? { ...rest, dismissed: true } : rest;
  });
}

/** A step done (first time only) */
export function markOnboarding(mark: OnboardingMark): void {
  void update(s => (s.marks[mark] ? s : { ...s, marks: { ...s.marks, [mark]: today() } }));
}

/** Marks a step done when the component mounts (e.g. the phone app was opened) */
export function useOnboardingMark(mark: OnboardingMark): void {
  useEffect(() => { markOnboarding(mark); }, [mark]);
}

/** The guide of a wizard step was shown */
export function markGuideSeen(stepId: string): void {
  void update(s => (s.guideSeen[stepId] ? s : { ...s, guideSeen: { ...s.guideSeen, [stepId]: true } }));
}

/** Hides (or shows again) the start page checklist */
export function setOnboardingDismissed(dismissed: boolean): void {
  void update(s => {
    const { dismissed: _old, ...rest } = s;
    return dismissed ? { ...rest, dismissed: true } : rest;
  }, 'switch');
}

/** Starts the onboarding over: no step and no wizard guide seen (data steps like "first athlete" stay done) */
export function restartOnboarding(): void {
  void update(s => ({ marks: {}, guideSeen: {}, epoch: (s.epoch ?? 0) + 1 }), 'replace');
}

/** The onboarding mode (bar that leads from step to step) on this device */
export async function setOnboardingActive(active: boolean): Promise<void> {
  const uid = knownUid ?? await currentUid();
  if (!uid) return;
  try {
    if (active) localStorage.setItem(activeKey(uid), '1');
    else localStorage.removeItem(activeKey(uid));
  } catch { /* not remembered */ }
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT));
}

/**
 * The signed-in coach's onboarding state. `loaded`: the server copy was read (or couldn't be) —
 * until then the state is this browser's copy only. `active`: onboarding mode on this device.
 */
export function useOnboarding(): { state: OnboardingState; loaded: boolean; active: boolean } {
  const { user } = useAuth();
  const uid = user?.id ?? null;
  const [state, setState] = useState<OnboardingState>(EMPTY);
  const [active, setActive] = useState(false);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  useEffect(() => {
    if (!uid) return;
    knownUid = uid;
    let cancelled = false;
    const readActive = () => { try { return localStorage.getItem(activeKey(uid)) === '1'; } catch { return false; } };
    setState(readLocal(uid));
    setActive(readActive());
    const onChange = () => { setState(readLocal(uid)); setActive(readActive()); };
    window.addEventListener(CHANGED_EVENT, onChange);
    readCoachSetting<OnboardingState>(SETTING_KEY).then(server => {
      if (cancelled) return;
      const merged = merge(readLocal(uid), normalize(server));
      if (JSON.stringify(merged) !== JSON.stringify(readLocal(uid))) writeLocal(uid, merged);
      else setState(merged);
      setLoadedFor(uid);
    }).catch(() => { if (!cancelled) setLoadedFor(uid); });
    return () => { cancelled = true; window.removeEventListener(CHANGED_EVENT, onChange); };
  }, [uid]);

  return { state, loaded: !!uid && loadedFor === uid, active };
}
