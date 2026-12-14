/**
 * "How planning works" — a short walk-through, one page at a time (Back / Next): the idea, the
 * three libraries, how they connect, the wizard's three pages, the athlete — and at the end the
 * whole process on one page (PlanningOverview).
 */
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowRight, BarChart3, CalendarRange, CheckCircle2, Dumbbell, Layers, Link2, Smartphone, Sparkles, Target, Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { PlanningOverview } from "./PlanningOverview";

interface Item { title: string; text: string }
interface Phase { title: string; steps: Item[] }
interface TextPage { title: string; text: string; points: string[] }
interface Link { from: string; to: string; text: string }

interface Page { key: string; icon: ReactNode; tone: string; title: string; text?: string; body: ReactNode }

function Points({ points }: { points: string[] }) {
  return (
    <ul className="space-y-2.5">
      {points.map(p => (
        <li key={p} className="flex gap-2.5 text-sm">
          <CheckCircle2 className="h-4 w-4 text-primary shrink-0 mt-0.5" />
          <span>{p}</span>
        </li>
      ))}
    </ul>
  );
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Label of the button on the last page */
  finishLabel: string;
  onFinish: () => void;
}

export function OverviewPager({ open, onOpenChange, finishLabel, onFinish }: Props) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  useEffect(() => { if (open) setIndex(0); }, [open]);

  const p = (key: string) => t(`onboarding.overview.pages.${key}`, { returnObjects: true }) as TextPage;
  const phases = t("onboarding.overview.phases", { returnObjects: true }) as Phase[];
  const phaseTexts = t("onboarding.overview.pages.phaseTexts", { returnObjects: true }) as string[];
  const connect = t("onboarding.overview.pages.connect", { returnObjects: true }) as { title: string; text: string; links: Link[] };
  const phaseIcons = [Target, Layers, CalendarRange];

  let stepNo = 0;
  const textPage = (key: string, icon: ReactNode, tone: string): Page => {
    const page = p(key);
    return { key, icon, tone, title: page.title, text: page.text, body: <Points points={page.points} /> };
  };

  const pages: Page[] = [
    textPage("intro", <Sparkles />, "bg-primary/10 text-primary"),
    textPage("parameters", <BarChart3 />, "bg-blue-100 text-blue-600"),
    textPage("toolbox", <Wrench />, "bg-amber-100 text-amber-600"),
    textPage("exercises", <Dumbbell />, "bg-green-100 text-green-600"),
    {
      key: "connect", icon: <Link2 />, tone: "bg-violet-100 text-violet-600", title: connect.title, text: connect.text,
      body: (
        <div className="space-y-3">
          {connect.links.map(link => (
            <div key={link.from} className="rounded-lg border p-3">
              <div className="flex items-center gap-2 text-sm font-medium">
                <span className="rounded-md bg-muted px-2 py-0.5">{link.from}</span>
                <ArrowRight className="h-4 w-4 text-muted-foreground" />
                <span className="rounded-md bg-muted px-2 py-0.5">{link.to}</span>
              </div>
              <p className="mt-2 text-sm text-muted-foreground">{link.text}</p>
            </div>
          ))}
        </div>
      ),
    },
    ...phases.map((phase, i): Page => {
      const Icon = phaseIcons[i] ?? Target;
      return {
        key: `phase-${i}`, icon: <Icon />, tone: "bg-primary/10 text-primary",
        title: `${t("onboarding.overview.pages.wizard")}: ${phase.title}`, text: phaseTexts[i],
        body: (
          <ol className="space-y-2.5">
            {phase.steps.map(step => {
              stepNo += 1;
              return (
                <li key={step.title} className="flex gap-2.5 text-sm">
                  <span className="w-6 h-6 rounded-full bg-primary text-primary-foreground text-xs font-medium flex items-center justify-center shrink-0">{stepNo}</span>
                  <span className="pt-0.5"><span className="font-medium">{step.title}</span> <span className="text-muted-foreground">— {step.text}</span></span>
                </li>
              );
            })}
          </ol>
        ),
      };
    }),
    textPage("athlete", <Smartphone />, "bg-teal-100 text-teal-600"),
    { key: "whole", icon: <Layers />, tone: "bg-primary/10 text-primary", title: t("onboarding.overview.pages.whole.title"), body: <PlanningOverview /> },
  ];

  const page = pages[Math.min(index, pages.length - 1)];
  const isLast = index === pages.length - 1;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Same height on every page, so Back / Next stay in place while paging */}
      <DialogContent className={cn("flex flex-col gap-0 p-0", isLast ? "max-w-2xl h-[min(760px,88vh)]" : "max-w-lg h-[min(600px,88vh)]")}>
        <div className="flex-1 min-h-0 overflow-y-auto p-6">
          <span className={cn("w-11 h-11 rounded-full flex items-center justify-center [&>svg]:h-5 [&>svg]:w-5", page.tone)}>{page.icon}</span>
          <DialogTitle className="mt-4 text-xl">{page.title}</DialogTitle>
          <DialogDescription className={cn("mt-1.5 text-sm", !page.text && "sr-only")}>{page.text ?? page.title}</DialogDescription>
          <div className="mt-5">{page.body}</div>
        </div>
        <div className="shrink-0 border-t px-6 py-4 flex items-center justify-between gap-3">
          <div className="flex gap-1.5" aria-hidden>
            {pages.map((pg, i) => (
              <button
                key={pg.key}
                type="button"
                tabIndex={-1}
                onClick={() => setIndex(i)}
                className={cn("h-1.5 rounded-full transition-all", i === index ? "w-5 bg-primary" : "w-1.5 bg-muted-foreground/30 hover:bg-muted-foreground/50")}
              />
            ))}
          </div>
          <div className="flex gap-2">
            {index > 0 && <Button variant="outline" size="sm" onClick={() => setIndex(index - 1)}>{t("onboarding.mode.back")}</Button>}
            <Button size="sm" onClick={() => (isLast ? onFinish() : setIndex(index + 1))}>
              {isLast ? finishLabel : t("onboarding.mode.next")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
