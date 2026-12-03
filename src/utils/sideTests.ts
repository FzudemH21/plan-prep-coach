/**
 * Tests done on both sides (e.g. Knee-to-Wall · Left and · Right) are scheduled as one test entry per
 * side. The athlete app shows such a pair as ONE test with a Left and a Right value — before, each
 * side was its own test ("4 tests today" for two tests done on both sides).
 */
import { parseMeasureRef } from '@/utils/parameterMeasures';

type TestLike = { id: string; title: string; parameterId?: string; targetValue?: string; unit?: string; measure?: { side?: 'L' | 'R' } };

/** A test of the day — a pair of side tests shown as one */
export type GroupedTest<E extends TestLike> = E & { sides?: { L: E; R: E } };

const SIDE_SUFFIX = / · (Left|Right)$/;

/** The day's tests with the two sides of a test merged into one (at the place of the first) */
export function groupSideTests<E extends TestLike>(tests: E[]): GroupedTest<E>[] {
  const bySide = new Map<string, { L: E[]; R: E[] }>();
  for (const t of tests) {
    if (!t.parameterId) continue;
    const ref = parseMeasureRef(t.parameterId);
    if (!ref.side) continue;
    const key = `${ref.parameterId}|${ref.measureId ?? ''}`;
    const g = bySide.get(key) ?? { L: [], R: [] };
    g[ref.side].push(t);
    bySide.set(key, g);
  }
  const pairOf = new Map<string, { L: E; R: E }>();
  bySide.forEach(g => {
    if (g.L.length !== 1 || g.R.length !== 1) return; // only a clean pair is merged
    const pair = { L: g.L[0], R: g.R[0] };
    pairOf.set(pair.L.id, pair);
    pairOf.set(pair.R.id, pair);
  });
  const out: GroupedTest<E>[] = [];
  const done = new Set<string>();
  for (const t of tests) {
    const pair = pairOf.get(t.id);
    if (!pair) { out.push(t); continue; }
    if (done.has(pair.L.id)) continue;
    done.add(pair.L.id);
    const { L, R } = pair;
    out.push({
      ...L,
      id: `${L.id}+${R.id}`,
      title: L.title.replace(SIDE_SUFFIX, ''),
      targetValue: L.targetValue && R.targetValue && L.targetValue !== R.targetValue
        ? `Left ${L.targetValue} · Right ${R.targetValue}`
        : (L.targetValue ?? R.targetValue),
      measure: L.measure ? { ...L.measure, side: undefined } : L.measure,
      sides: pair,
    });
  }
  return out;
}

type ResultFor = (parameterId: string | undefined, date: string) => { value: string } | null;
type LastFor = (parameterId: string | undefined, unit?: string) => string | null;

const withUnit = (v: string, unit?: string) => `${v}${unit ? ` ${unit}` : ''}`;

/** "5 cm", or "Left 5 cm · Right –" for a pair; null when nothing is entered yet */
export function testResultText<E extends TestLike>(ev: GroupedTest<E>, resultFor: ResultFor, date: string): string | null {
  if (!ev.sides) {
    const r = resultFor(ev.parameterId, date);
    return r ? withUnit(r.value, ev.unit) : null;
  }
  const l = resultFor(ev.sides.L.parameterId, date);
  const r = resultFor(ev.sides.R.parameterId, date);
  if (!l && !r) return null;
  return `Left ${l ? withUnit(l.value, ev.unit) : '–'} · Right ${r ? withUnit(r.value, ev.unit) : '–'}`;
}

/** Done: the result entered (both sides for a pair) */
export function isTestDone<E extends TestLike>(ev: GroupedTest<E>, resultFor: ResultFor, date: string): boolean {
  if (!ev.sides) return resultFor(ev.parameterId, date) !== null;
  return resultFor(ev.sides.L.parameterId, date) !== null && resultFor(ev.sides.R.parameterId, date) !== null;
}

/** The last values — per side for a pair ("Left 8 cm · 12 Nov · Right 9 cm · 12 Nov") */
export function testLastText<E extends TestLike>(ev: GroupedTest<E>, lastFor: LastFor): string | null {
  if (!ev.sides) return lastFor(ev.parameterId, ev.unit);
  const l = lastFor(ev.sides.L.parameterId, ev.unit);
  const r = lastFor(ev.sides.R.parameterId, ev.unit);
  if (!l && !r) return null;
  return `Left ${l ?? '–'} · Right ${r ?? '–'}`;
}
