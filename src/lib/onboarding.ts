/**
 * onboarding — what a coach has already done of "Getting started" (start page checklist) and which
 * wizard steps' guide they have seen. Shared by the coach's devices in coach_settings ('onboarding');
 * this browser keeps a copy per user (localStorage `onboarding:<user id>`) so the checklist shows
 * at once and works without the table.
 *
 * Marks only ever get added (a visit can't be undone); merging two copies keeps everything of both.
 * The two switches (checklist hidden, wizard guide opening by itself) take the coach's latest choice.
 */
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { readCoachSetting, updateCoachSetting } from '@/lib/coachSettings';
import { useAuth } from '@/hooks/useAuth';

/** Steps that are done by visiting / using something (the others are read from the coach's data) */
export type OnboardingMark = 'overview' | 'parameters' | 'toolbox' | 'exercises' | 'ai' | 'phone';

export interface OnboardingState {
  /** When each step was first done ('yyyy-MM-dd') */
  marks: Partial<Record<OnboardingMark, string>>;
  /** Wizard steps whose guide was shown ("macrocycle-1") */
  guideSeen: Record<string, true>;
  /** The start page checklist was hidden */
  dismissed?: boolean;
  /** Whether the wizard guide opens by itself on a step not seen yet — the coach's own choice;
   *  unset: while getting started (checklist not hidden). See guideOpensByItself. */
  guideAuto?: boolean;
}

const SETTING_KEY = 'onboarding';
const CHANGED_EVENT = 'onboarding-changed';
const EMPTY: OnboardingState = { marks: {}, guideSeen: {} };

const lsKey = (uid: string) => `onboarding:${uid}`;

/** Any stored value (older, partial, broken) as a complete state */
function normalize(value: unknown): OnboardingState {
  if (!value || typeof value !== 'object') return { ...EMPTY };
  const v = value as Partial<OnboardingState>;
  return {
    marks: v.marks && typeof v.marks === 'object' ? { ...v.marks } : {},
    guideSeen: v.guideSeen && typeof v.guideSeen === 'object' ? { ...v.guideSeen } : {},
    ...(v.dismissed === true ? { dismissed: true } : {}),
    ...(typeof v.guideAuto === 'boolean' ? { guideAuto: v.guideAuto } : {}),
  };
}

/** The wizard guide opens by itself on a step not seen yet */
export const guideOpensByItself = (s: OnboardingState): boolean =>
  s.guideAuto ?? !s.dismissed;

/** Everything of both copies; for the switches "hidden" / "don't open" win */
function merge(a: OnboardingState, b: OnboardingState): OnboardingState {
  const marks = { ...b.marks, ...a.marks };
  (Object.keys(b.marks) as OnboardingMark[]).forEach(k => {
    const x = a.marks[k]; const y = b.marks[k];
    if (x && y && y < x) marks[k] = y; // keep the earliest date
  });
  return {
    marks,
    guideSeen: { ...a.guideSeen, ...b.guideSeen },
    ...(a.dismissed || b.dismissed ? { dismissed: true } : {}),
    ...(a.guideAuto === false || b.guideAuto === false ? { guideAuto: false }
      : a.guideAuto === true || b.guideAuto === true ? { guideAuto: true } : {}),
  };
}

function readLocal(uid: string): OnboardingState {
  try { return normalize(JSON.parse(localStorage.getItem(lsKey(uid)) ?? 'null')); } catch { return { ...EMPTY }; }
}

function writeLocal(uid: string, state: OnboardingState) {
  try { localStorage.setItem(lsKey(uid), JSON.stringify(state)); } catch { /* storage full — the server copy still counts */ }
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT));
}

async function currentUid(): Promise<string | null> {
  try { return (await supabase.auth.getSession()).data.session?.user.id ?? null; } catch { return null; }
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Changes the coach's onboarding state: here at once, then on the server (merged with what is
 * there, so another device's marks stay). `switches`: the change sets a switch — that choice wins.
 */
async function update(change: (s: OnboardingState) => OnboardingState, switches = false): Promise<void> {
  const uid = await currentUid();
  if (!uid) return;
  const before = readLocal(uid);
  const next = change(before);
  if (JSON.stringify(next) === JSON.stringify(before)) return; // nothing new — no write
  writeLocal(uid, next);
  await updateCoachSetting<OnboardingState>(SETTING_KEY, current => {
    const merged = merge(normalize(current), next);
    if (!switches) return merged;
    const { dismissed: _d, guideAuto: _g, ...rest } = merged;
    return { ...rest, ...(next.dismissed ? { dismissed: true } : {}), ...(typeof next.guideAuto === 'boolean' ? { guideAuto: next.guideAuto } : {}) };
  });
}

/** A step done by visiting / using something (first time only) */
export function markOnboarding(mark: OnboardingMark): void {
  void update(s => (s.marks[mark] ? s : { ...s, marks: { ...s.marks, [mark]: today() } }));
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
  }, true);
}

/** Whether the wizard guide opens by itself on a step not seen yet */
export function setGuideAuto(auto: boolean): void {
  void update(s => {
    return { ...s, guideAuto: auto };
  }, true);
}

/** Marks a step done when the component mounts (e.g. a page was opened) */
export function useOnboardingMark(mark: OnboardingMark): void {
  useEffect(() => { markOnboarding(mark); }, [mark]);
}

/**
 * The signed-in coach's onboarding state. `loaded`: the server copy was read (or couldn't be) —
 * until then the state is this browser's copy only.
 */
export function useOnboarding(): { state: OnboardingState; loaded: boolean } {
  const { user } = useAuth();
  const uid = user?.id ?? null;
  const [state, setState] = useState<OnboardingState>(EMPTY);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    setState(readLocal(uid));
    const onChange = () => setState(readLocal(uid));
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

  return { state, loaded: !!uid && loadedFor === uid };
}
