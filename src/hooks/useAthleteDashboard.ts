/**
 * useAthleteDashboard — the cards of an athlete's overview (Performance → Overview), the same for every
 * coach of the athlete. One row per athlete (coach_records, store "athlete_dashboards", id "_a:<athlete>").
 * A store of its own, not a field in the pinned-charts row: an older open tab would drop the field.
 */
import { useCallback } from 'react';
import { createRecordStore, useRecordStore } from '@/lib/recordStore';
import { joinMap, splitMap } from '@/lib/recordSplit';
import { isOverviewCard, type OverviewCard } from '@/utils/overviewCards';

interface Dashboard { cards: OverviewCard[] }
type DashboardIndex = Record<string, Dashboard>;

const PREFIX = '_a:';
const NO_CARDS: OverviewCard[] = [];

function normalize(raw: unknown): DashboardIndex {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).flatMap(([athleteId, value]) => {
    const cards = (value as Partial<Dashboard> | null)?.cards;
    return Array.isArray(cards) ? [[athleteId, { ...(value as object), cards: cards.filter(isOverviewCard) }]] : [];
  }));
}

const dashboardStore = createRecordStore<DashboardIndex>({
  table: 'coach_records',
  store: 'athlete_dashboards',
  label: 'athlete overviews',
  area: 'athletes',
  sharedMayBeEmpty: true,
  defaultValue: () => ({}),
  migrate: normalize,
  split: data => splitMap(data, PREFIX),
  join: records => normalize(joinMap(records, PREFIX)),
  // The app never removes an athlete's row (no cards = an empty list) — at most one per save, just in case
  guardedPrefix: id => id.startsWith(PREFIX),
  maxRemovalsPerSave: 1,
  cacheKey: 'coach_records_athlete_dashboards_sb_cache',
});

export function useAthleteDashboard(athleteId: string) {
  const [index, , isLoading] = useRecordStore(dashboardStore);
  const cards = index[athleteId]?.cards ?? NO_CARDS;

  /** Builds on the newest cards; recordStore tells the coach when something wasn't saved */
  const setCards = useCallback((update: (prev: OverviewCard[]) => OverviewCard[]) => {
    const state = dashboardStore.getState();
    if (state.status !== 'loaded') return; // not loaded: nothing may be saved
    const row = state.data[athleteId];
    void dashboardStore.save({ ...state.data, [athleteId]: { ...row, cards: update(row?.cards ?? NO_CARDS) } })
      .catch(err => console.error('[overview] cards not saved', err));
  }, [athleteId]);

  return { cards, setCards, isLoading };
}
