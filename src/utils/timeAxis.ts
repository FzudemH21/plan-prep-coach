/**
 * timeAxis — chart axis true to time: points are placed by their date (two values three months apart
 * are three times as far from each other as two values one month apart), with ticks on full months
 * (longer spans) or days.
 *
 * Use with recharts: <XAxis type="number" scale="time" dataKey="t" {...timeAxisProps(times)} />
 */
import { addDays, addMonths, differenceInCalendarDays, format, startOfDay, startOfMonth } from 'date-fns';

const DAY = 86_400_000;

/** Up to `maxTicks` ticks between two times, with the date format that fits the span */
export function timeTicks(min: number, max: number, maxTicks = 6): { ticks: number[]; pattern: string } {
  const days = differenceInCalendarDays(max, min);
  const sameYear = new Date(min).getFullYear() === new Date(max).getFullYear();
  if (days > 75) {
    for (const step of [1, 2, 3, 6, 12, 24, 60]) {
      const ticks: number[] = [];
      for (let d = startOfMonth(min); d.getTime() <= max; d = addMonths(d, 1)) {
        const monthIndex = d.getFullYear() * 12 + d.getMonth();
        if (d.getTime() >= min && monthIndex % step === 0) ticks.push(d.getTime());
      }
      if (ticks.length <= maxTicks) {
        // A long step can miss the span altogether (e.g. no January in it): then its first and last day
        if (ticks.length < 2) break;
        return { ticks, pattern: step >= 12 ? 'yyyy' : sameYear ? 'MMM' : "MMM ''yy" };
      }
    }
    return { ticks: [min, max], pattern: sameYear ? 'MMM d' : "MMM d ''yy" };
  }
  const pattern = sameYear ? 'MMM d' : "MMM d ''yy";
  if (days <= 0) return { ticks: [(min + max) / 2], pattern };
  const step = [1, 2, 3, 7, 14, 21].find((s) => Math.floor(days / s) + 1 <= maxTicks) ?? 28;
  const ticks: number[] = [];
  // Ticks at noon like the values of a day, the first one on the first value's day
  for (let d = startOfDay(min); d.getTime() <= max; d = addDays(d, step)) {
    ticks.push(Math.min(max, Math.max(min, d.getTime() + DAY / 2)));
  }
  return { ticks: [...new Set(ticks)], pattern };
}

/** Domain, ticks and tick text of a time axis for these times (ms) */
export function timeAxisProps(times: number[], maxTicks = 6) {
  const min = Math.min(...times);
  const max = Math.max(...times);
  const { ticks, pattern } = timeTicks(min, max, maxTicks);
  return {
    // All values on one day: some room around them, or they would have no place on the axis
    domain: (min === max ? [min - DAY, max + DAY] : [min, max]) as [number, number],
    ticks,
    tickFormatter: (t: number) => format(t, pattern),
  };
}

/** "Mar 4, 2026" — a time as shown in the tooltip */
export const timeLabel = (t: number | string): string => {
  const d = new Date(Number(t));
  return Number.isNaN(d.getTime()) ? '' : format(d, 'MMM d, yyyy');
};
