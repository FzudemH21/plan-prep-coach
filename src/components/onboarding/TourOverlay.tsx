/**
 * A guided tour step: the page is dimmed except the highlighted element, and a card next to it
 * explains it (Back / Next). The element is found by its selector — pages load their data, so it
 * is looked for up to ~3 s; a step without an element (or one that isn't there) is shown in the
 * middle. The highlight follows the element while the page scrolls or resizes.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { TourId, TourStep } from "./onboardingItems";

interface Props {
  tourId: TourId;
  /** Shown in the card's header */
  name: string;
  steps: TourStep[];
  step: number;
  onBack: () => void;
  onNext: () => void;
  onClose: () => void;
  /** Label of the button on the last step */
  finishLabel: string;
  /** Onboarding mode: leaves it (link next to ×) */
  onLeave?: () => void;
}

const CARD_W = 340;
const GAP = 14;
const PAD = 6;
const MARGIN = 12;

interface Box { top: number; left: number; width: number; height: number }

function visibleElement(selector: string): HTMLElement | null {
  const all = Array.from(document.querySelectorAll<HTMLElement>(selector));
  return all.find(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }) ?? null;
}

/** The element's box, cut to the window (a long list only shows its visible part) */
function clipped(el: HTMLElement): Box {
  const r = el.getBoundingClientRect();
  const top = Math.max(r.top, 0); const left = Math.max(r.left, 0);
  const bottom = Math.min(r.bottom, window.innerHeight); const right = Math.min(r.right, window.innerWidth);
  return { top, left, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

const sameBox = (a: Box | null, b: Box | null) =>
  !!a && !!b && Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;

export function TourOverlay({ tourId, name, steps, step, onBack, onNext, onClose, finishLabel, onLeave }: Props) {
  const { t } = useTranslation();
  const current = steps[step];
  const isLast = step === steps.length - 1;
  const [box, setBox] = useState<Box | null>(null);
  const [searching, setSearching] = useState(!!current?.target);
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardH, setCardH] = useState(180);

  // Find the element and follow it
  useEffect(() => {
    setBox(null);
    if (!current?.target) { setSearching(false); return; }
    setSearching(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let raf = 0;
    let tries = 0;
    let cancelled = false;
    const follow = (el: HTMLElement) => {
      const loop = () => {
        if (cancelled) return;
        if (!el.isConnected) { setBox(null); return; }
        const next = clipped(el);
        setBox(prev => (sameBox(prev, next) ? prev : next));
        raf = requestAnimationFrame(loop);
      };
      loop();
    };
    const look = () => {
      if (cancelled) return;
      const el = visibleElement(current.target!);
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.top < 0 || r.bottom > window.innerHeight) el.scrollIntoView({ block: r.height > window.innerHeight * 0.6 ? "start" : "center" });
        setSearching(false);
        follow(el);
      } else if (tries++ < 30) {
        timer = setTimeout(look, 100);
      } else {
        setSearching(false); // not on the page — shown in the middle
      }
    };
    look();
    return () => { cancelled = true; if (timer) clearTimeout(timer); cancelAnimationFrame(raf); };
  }, [tourId, step, current?.target]);

  // The card's height, to place it above / below the element (measured once it shows)
  useLayoutEffect(() => {
    if (cardRef.current) setCardH(cardRef.current.offsetHeight);
  }, [tourId, step, searching, finishLabel]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") onNext();
      if (e.key === "ArrowLeft" && step > 0) onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onNext, onBack, step]);

  if (!current) return null;

  // Card position: below the element, else above, else beside it, else at the bottom
  const vw = window.innerWidth; const vh = window.innerHeight;
  const w = Math.min(CARD_W, vw - 2 * MARGIN);
  let pos: { top: number; left: number };
  if (box && box.width > 0 && box.height > 0) {
    const centerLeft = Math.min(Math.max(box.left + box.width / 2 - w / 2, MARGIN), vw - w - MARGIN);
    const below = box.top + box.height + PAD + GAP;
    const above = box.top - PAD - GAP - cardH;
    if (below + cardH <= vh - MARGIN) pos = { top: below, left: centerLeft };
    else if (above >= MARGIN) pos = { top: above, left: centerLeft };
    else if (box.left + box.width + PAD + GAP + w <= vw - MARGIN) pos = { top: Math.min(Math.max(box.top, MARGIN), vh - cardH - MARGIN), left: box.left + box.width + PAD + GAP };
    else if (box.left - PAD - GAP - w >= MARGIN) pos = { top: Math.min(Math.max(box.top, MARGIN), vh - cardH - MARGIN), left: box.left - PAD - GAP - w };
    else pos = { top: vh - cardH - MARGIN * 2, left: centerLeft };
  } else {
    pos = { top: Math.max(MARGIN, vh / 2 - cardH / 2), left: vw / 2 - w / 2 };
  }

  const base = current.text ?? `onboarding.tours.${tourId}`;
  const highlighted = !!box && box.width > 0 && box.height > 0;

  return createPortal(
    // pointer-events: an open menu (modal) turns them off for the rest of the page
    <div className="fixed inset-0 z-[1000]" style={{ pointerEvents: "auto" }} data-app-chrome data-tour-overlay role="dialog" aria-modal="true" aria-label={t(`${base}.${current.id}.title`)}>
      {/* Blocks the page while the tour runs */}
      <div className={highlighted ? "absolute inset-0" : "absolute inset-0 bg-black/50"} />
      {highlighted && (
        <div
          className="absolute rounded-lg ring-2 ring-primary pointer-events-none transition-all duration-200"
          style={{
            top: box!.top - PAD, left: box!.left - PAD, width: box!.width + 2 * PAD, height: box!.height + 2 * PAD,
            boxShadow: "0 0 0 9999px rgba(0, 0, 0, 0.5)",
          }}
        />
      )}
      {!searching && (
        <div
          ref={cardRef}
          className="absolute rounded-xl border bg-popover text-popover-foreground shadow-2xl p-4 transition-[top,left] duration-200"
          style={{ top: pos.top, left: pos.left, width: w }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="text-xs text-muted-foreground">
              {name} · {step + 1} / {steps.length}
            </div>
            <div className="flex items-center gap-1 -mt-1 -mr-1">
              {onLeave && (
                <button type="button" onClick={onLeave} className="rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
                  {t("onboarding.mode.leave")}
                </button>
              )}
              <button type="button" onClick={onClose} className="rounded p-1 text-muted-foreground hover:bg-muted" aria-label={t("onboarding.mode.close")}>
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          <h3 className="mt-1 text-base font-semibold">{t(`${base}.${current.id}.title`)}</h3>
          <p className="mt-1.5 text-sm text-muted-foreground leading-relaxed">{t(`${base}.${current.id}.body`)}</p>
          <div className="mt-4 flex justify-end gap-2">
            {step > 0 && <Button variant="outline" size="sm" onClick={onBack}>{t("onboarding.mode.back")}</Button>}
            <Button size="sm" onClick={onNext} className="min-w-0">
              <span className="truncate">{isLast ? finishLabel : t("onboarding.mode.next")}</span>
            </Button>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
