import { migrateLegacyIntensity } from '@/utils/intensityScale';

/**
 * Day intensity after sessions were moved between days (athlete app, coach mobile):
 * no session left → "0" (rest); otherwise the hardest session's intensity (highest Borg value) —
 * the day's load and recovery need follow its hardest session. A session without its own intensity
 * counts with the intensity of the day it was on (dayFallback). Nothing known → `keep`.
 * The day a session is moved TO also keeps its previous day intensity if that is higher (callers
 * add it as one more entry) — adding a session never makes a day easier.
 */
/**
 * The intensity the athlete app gets on a plan sync, for a day or a session. `marker` is what the
 * plan gave at the last sync (stored with the app copy): a value changed on the desktop since then
 * wins; otherwise the app's value stays (changed in a phone app, or unchanged). Without a marker
 * (copies from before 2026-12-02, or the column not added yet) the app's value stays, as before.
 * Before, the app's value always won — intensities changed on the desktop never reached the athlete.
 */
export function mergedIntensity(
  planValue: string | null | undefined,
  appValue: string | null | undefined,
  marker: string | null | undefined,
): string | null | undefined {
  if (!appValue) return planValue;
  if (marker === undefined) return appValue;
  if ((planValue ?? null) !== marker) return planValue;
  return appValue;
}

export function dayIntensityFromSessions(
  sessions: Array<{ intensity?: string | null; dayFallback?: string | null }>,
  keep: string | null,
): string | null {
  if (sessions.length === 0) return '0';
  const values = sessions
    .map(s => s.intensity ?? s.dayFallback)
    .filter((v): v is string => !!v)
    .map(v => Number(migrateLegacyIntensity(v)));
  return values.length > 0 ? String(Math.max(...values)) : keep;
}
