/**
 * On a phone, the coach app opens in its mobile version (/coach-mobile) instead of the desktop
 * version squeezed to phone size. Checked once per page load when the desktop shell opens. The
 * coach's own choice wins and is remembered per device: "Switch to desktop version" (mobile profile)
 * keeps the desktop version on this phone, "Mobile view" (desktop sidebar) brings the automatic
 * switch back.
 */
import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

const PREF_KEY = 'ppc-coach-view-on-phone';

/** A phone: touch screen whose shorter side is phone-sized (tablets and desktops keep the desktop version) */
export function isPhone(): boolean {
  try {
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const shortSide = Math.min(window.screen.width, window.screen.height);
    return coarse && shortSide < 600;
  } catch {
    return false;
  }
}

/** The coach chose a version on this device */
export function rememberCoachView(view: 'desktop' | 'mobile'): void {
  try { localStorage.setItem(PREF_KEY, view); } catch { /* not remembered */ }
}

let checked = false; // once per page load — never while the coach moves around the app

export function useCoachPhoneView(): void {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    if (checked) return;
    checked = true;
    if (pathname.startsWith('/onboarding')) return;
    let pref: string | null = null;
    try { pref = localStorage.getItem(PREF_KEY); } catch { /* unavailable */ }
    if (pref === 'desktop' || !isPhone()) return;
    navigate('/coach-mobile/athletes', { replace: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
