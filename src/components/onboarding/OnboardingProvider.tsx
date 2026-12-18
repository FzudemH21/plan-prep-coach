/**
 * The onboarding mode: runs the guided tours and "How planning works", and — while the mode is on —
 * a small bar at the bottom left that leads from step to step (Show me / Skip / Leave). Steps of
 * "Get to know the app" lead straight on to the next step; for the steps where the coach does
 * something (first athlete, program …) the tour ends and the bar waits until it's done or skipped.
 * In the wizard the bar stays out of the way; each wizard step gets its own tour the first time it is
 * reached (what the step does to the plan — the first one also shows the wizard's controls). Out of
 * onboarding mode the wizard guide opens instead. Mounted once in the desktop layout.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Check, Copy, GraduationCap, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { markGuideSeen, markOnboarding, setOnboardingActive } from "@/lib/onboarding";
import { ITEMS, TOURS, WIZARD_INTRO, isWizardStepId, type ItemId, type TourId, type TourStep, type WizardStepId } from "./onboardingItems";
import { useOnboardingProgress } from "./useOnboardingProgress";
import { TourOverlay } from "./TourOverlay";
import { OverviewPager } from "./OverviewPager";
import { OnboardingContext, type OnboardingContextValue } from "./onboardingContext";

const PLANNER = /^\/(macrocycle|mesocycle|microcycle)(\/|$)/;

interface RunningTour {
  id: TourId;
  step: number;
  item: ItemId | null;
  steps: TourStep[];
  /** A wizard step tour that starts with the wizard's controls */
  withIntro?: boolean;
}

interface Props {
  children: ReactNode;
  /** Opens / closes the app menu (a tour step shows it open) */
  onNavOpenChange?: (open: boolean) => void;
}

export function OnboardingProvider({ children, onNavOpenChange }: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const progress = useOnboardingProgress();
  const { active, done, state, firstAthleteId } = progress;

  const [tour, setTour] = useState<RunningTour | null>(null);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [skipped, setSkipped] = useState<Set<ItemId>>(() => new Set());
  // Tours closed with × in this session — not started again by themselves
  const [closedTours, setClosedTours] = useState<Set<TourId>>(() => new Set());

  /** The next step to do (not done, not skipped); `except` was just finished */
  const nextOpen = useCallback((except?: ItemId): ItemId | null =>
    ITEMS.find(i => i.id !== except && !done[i.id] && !skipped.has(i.id))?.id ?? null, [done, skipped]);

  const startTour = useCallback((id: TourId, item: ItemId | null) => {
    const def = TOURS[id];
    if (def.athleteTab) {
      navigate("/athletes", firstAthleteId ? { state: { openAthleteId: firstAthleteId, defaultTab: def.athleteTab } } : undefined);
    } else if (def.profileTab) {
      navigate(def.path, { state: { tab: def.profileTab } });
    } else if (pathname !== def.path) {
      navigate(def.path);
    }
    setTour({ id, step: 0, item, steps: def.steps });
  }, [navigate, pathname, firstAthleteId]);

  const startItem = useCallback((id: ItemId) => {
    const item = ITEMS.find(i => i.id === id);
    if (!item) return;
    if (item.action.kind === "overview") setOverviewOpen(true);
    else if (item.action.kind === "phone") setPhoneOpen(true);
    else startTour(item.action.tour, id);
  }, [startTour]);

  const enter = useCallback(() => {
    void setOnboardingActive(true);
    const next = nextOpen();
    if (next) startItem(next);
  }, [nextOpen, startItem]);

  /** A tour ends (finished, closed or left): not started again by itself in this session */
  const endTour = useCallback((finished: boolean) => {
    if (!tour) return;
    const { id, withIntro } = tour;
    setClosedTours(prev => new Set(prev).add(id));
    if (isWizardStepId(id)) {
      markGuideSeen(id); // the guide doesn't open on top of it afterwards
      if (withIntro) markOnboarding("wizard");
    } else if (finished && TOURS[id].mark) {
      markOnboarding(TOURS[id].mark!);
    }
    setTour(null);
  }, [tour]);

  const leave = useCallback(() => {
    endTour(false);
    void setOnboardingActive(false);
  }, [endTour]);

  const startStepTour = useCallback((id: WizardStepId) => {
    if (tour || overviewOpen || closedTours.has(id)) return;
    const withIntro = !state.marks.wizard;
    setTour({ id, step: 0, item: null, steps: withIntro ? [...WIZARD_INTRO, ...TOURS[id].steps] : TOURS[id].steps, withIntro });
  }, [tour, overviewOpen, closedTours, state.marks.wizard]);

  /** After a "get to know" step: what the finish button leads to */
  const followUp = (item: ItemId | null): ItemId | null => {
    if (!active || !item) return null;
    const def = ITEMS.find(i => i.id === item);
    if (def?.group !== "learn") return null;
    return nextOpen(item);
  };
  const finishLabel = (item: ItemId | null, fallback: string) => {
    const next = followUp(item);
    return next ? t("onboarding.mode.nextItem", { title: t(`onboarding.items.${next}.title`) }) : fallback;
  };

  const finishTour = () => {
    if (!tour) return;
    const next = followUp(tour.item);
    endTour(true);
    if (next) startItem(next);
  };

  // A step that shows the app menu open (start page tour): opened for it, closed after it
  const navStep = tour?.steps[tour.step]?.ui === "nav";
  const navOpenedRef = useRef(false);
  useEffect(() => {
    if (navStep) { navOpenedRef.current = true; onNavOpenChange?.(true); }
    else if (navOpenedRef.current) { navOpenedRef.current = false; onNavOpenChange?.(false); }
  }, [navStep, onNavOpenChange]);

  const finishOverview = () => {
    markOnboarding("overview");
    const next = followUp("overview");
    setOverviewOpen(false);
    if (next) startItem(next);
  };

  const value = useMemo<OnboardingContextValue>(() => ({
    active,
    holdGuide: !!tour,
    startStepTour,
    startItem,
    enter,
    leave,
  }), [active, tour, startStepTour, startItem, enter, leave]);

  // ── The bar ────────────────────────────────────────────────────────────────
  const current = nextOpen();
  const showBar = active && progress.ready && !tour && !overviewOpen && !phoneOpen && !PLANNER.test(pathname);
  const phoneUrl = `${window.location.origin}/coach-mobile`;

  return (
    <OnboardingContext.Provider value={value}>
      {children}

      {tour && (
        <TourOverlay
          tourId={tour.id}
          name={isWizardStepId(tour.id) ? t(`onboarding.guide.steps.${tour.id}.title`) : t(`onboarding.tours.${tour.id}.name`)}
          steps={tour.steps}
          step={tour.step}
          onBack={() => setTour(r => (r ? { ...r, step: Math.max(0, r.step - 1) } : r))}
          onNext={() => {
            if (tour.step >= tour.steps.length - 1) finishTour();
            else setTour(r => (r ? { ...r, step: r.step + 1 } : r));
          }}
          onClose={() => endTour(false)}
          finishLabel={finishLabel(tour.item, tour.item && ITEMS.find(i => i.id === tour.item)?.group === "do" ? t("onboarding.mode.gotIt") : t("onboarding.mode.done"))}
          onLeave={active ? leave : undefined}
        />
      )}

      <OverviewPager
        open={overviewOpen}
        onOpenChange={setOverviewOpen}
        finishLabel={finishLabel("overview", t("onboarding.mode.done"))}
        onFinish={finishOverview}
      />

      <Dialog open={phoneOpen} onOpenChange={setPhoneOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("onboarding.phone.title")}</DialogTitle>
            <DialogDescription>{t("onboarding.phone.text")}</DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
            <span className="flex-1 min-w-0 truncate font-mono text-sm">{phoneUrl}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(phoneUrl);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                } catch { /* shown to copy by hand */ }
              }}
            >
              {copied ? <Check className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
              {copied ? t("onboarding.phone.copied") : t("onboarding.phone.copy")}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t("onboarding.phone.tip")}</p>
        </DialogContent>
      </Dialog>

      {showBar && (
        <div className="fixed bottom-6 left-6 z-[150] w-[min(380px,calc(100vw-7rem))] rounded-xl border bg-popover text-popover-foreground shadow-xl p-3" data-app-chrome>
          <div className="flex items-start gap-3">
            <span className="w-8 h-8 rounded-full bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <GraduationCap className="h-4 w-4" />
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-xs text-muted-foreground">
                {t("onboarding.mode.label")}
                {current && <> · {t("onboarding.mode.stepOf", { n: ITEMS.findIndex(i => i.id === current) + 1, total: ITEMS.length })}</>}
              </div>
              {current ? (
                <>
                  <div className="text-sm font-medium truncate">{t(`onboarding.items.${current}.title`)}</div>
                  <div className="text-xs text-muted-foreground truncate">{t(`onboarding.items.${current}.meta`)}</div>
                </>
              ) : (
                <div className="text-sm font-medium">{t("onboarding.mode.allDone")}</div>
              )}
            </div>
            <button type="button" onClick={leave} className="rounded p-1 text-muted-foreground hover:bg-muted" title={t("onboarding.mode.leave")} aria-label={t("onboarding.mode.leave")}>
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-2.5 flex justify-end gap-2">
            {current ? (
              <>
                <Button variant="ghost" size="sm" onClick={() => setSkipped(prev => new Set(prev).add(current))}>{t("onboarding.mode.skip")}</Button>
                <Button size="sm" onClick={() => startItem(current)}>{t("onboarding.mode.showMe")}</Button>
              </>
            ) : (
              <Button size="sm" onClick={leave}>{t("onboarding.mode.finish")}</Button>
            )}
          </div>
        </div>
      )}
    </OnboardingContext.Provider>
  );
}
