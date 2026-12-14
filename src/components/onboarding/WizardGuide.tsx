/**
 * The wizard's step-by-step guide: a "Guide" button in the wizard header opens a side panel with
 * what the current step is for, what you do there, what it builds on and feeds into, and an example
 * question for the AI — plus "How it fits together" (PlanningOverview).
 *
 * While the coach is getting started (start page checklist not hidden) the panel opens by itself
 * the first time each step is reached; a switch in the panel turns that off (or on for good).
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownRight, ArrowUpRight, BookOpen, CheckCircle2, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { guideOpensByItself, markGuideSeen, markOnboarding, setGuideAuto, useOnboarding } from "@/lib/onboarding";
import { PlanningOverview } from "./PlanningOverview";

export type WizardGuidePage = "macrocycle" | "mesocycle" | "microcycle";

interface StepGuide { title: string; intro: string; do: string[]; from: string; to: string; ai: string }

export function WizardGuideButton({ page, step }: { page: WizardGuidePage; step: number }) {
  const { t, i18n } = useTranslation();
  const stepId = `${page}-${step}`;
  const key = `onboarding.guide.steps.${stepId}`;
  const hasGuide = i18n.exists(key);
  const { state, loaded } = useOnboarding();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"step" | "overview">("step");

  // First visit of a step while getting started: open by itself (once per step, any device)
  const autoOpen = loaded && hasGuide && guideOpensByItself(state) && !state.guideSeen[stepId];
  useEffect(() => {
    if (!autoOpen) return;
    setTab("step");
    setOpen(true);
    markGuideSeen(stepId);
  }, [autoOpen, stepId]);

  if (!hasGuide) return null;
  const guide = t(key, { returnObjects: true }) as StepGuide;

  const openGuide = () => {
    setTab("step");
    setOpen(true);
    markGuideSeen(stepId);
  };

  return (
    <>
      <Button variant="outline" size="sm" onClick={openGuide} data-open>
        <BookOpen className="h-4 w-4 mr-2" />
        {t("onboarding.guide.button")}
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full sm:max-w-lg overflow-y-auto" data-app-chrome>
          <SheetHeader>
            <SheetTitle className="flex items-center gap-2">
              <BookOpen className="h-5 w-5 text-primary" />
              {t("onboarding.guide.button")}
            </SheetTitle>
            <SheetDescription className="sr-only">{guide.title}</SheetDescription>
          </SheetHeader>

          <Tabs
            value={tab}
            onValueChange={v => {
              setTab(v as "step" | "overview");
              if (v === "overview") markOnboarding("overview");
            }}
            className="mt-4"
          >
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="step">{t("onboarding.guide.thisStep")}</TabsTrigger>
              <TabsTrigger value="overview">{t("onboarding.guide.bigPicture")}</TabsTrigger>
            </TabsList>

            <TabsContent value="step" className="space-y-5 text-sm mt-4">
              <div>
                <h3 className="text-base font-semibold">{guide.title}</h3>
                <p className="mt-1 text-muted-foreground">{guide.intro}</p>
              </div>

              <section>
                <h4 className="font-medium mb-2">{t("onboarding.guide.doHere")}</h4>
                <ul className="space-y-2">
                  {guide.do.map(line => (
                    <li key={line} className="flex gap-2">
                      <CheckCircle2 className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </section>

              <section className="grid gap-2">
                <div className="flex gap-2 rounded-lg border bg-muted/30 p-3">
                  <ArrowDownRight className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-medium text-muted-foreground">{t("onboarding.guide.from")}</div>
                    <p className="mt-0.5">{guide.from}</p>
                  </div>
                </div>
                <div className="flex gap-2 rounded-lg border bg-muted/30 p-3">
                  <ArrowUpRight className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-medium text-muted-foreground">{t("onboarding.guide.to")}</div>
                    <p className="mt-0.5">{guide.to}</p>
                  </div>
                </div>
              </section>

              <section className="flex gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
                <MessageSquare className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-medium text-muted-foreground">{t("onboarding.guide.ai")}</div>
                  <p className="mt-0.5 italic">{i18n.language?.startsWith("de") ? `„${guide.ai}“` : `“${guide.ai}”`}</p>
                </div>
              </section>
            </TabsContent>

            <TabsContent value="overview" className="mt-4">
              <PlanningOverview />
            </TabsContent>
          </Tabs>

          <label className="mt-6 pt-4 border-t flex items-center justify-between gap-3 text-sm text-muted-foreground cursor-pointer">
            {t("onboarding.guide.auto")}
            <Switch checked={guideOpensByItself(state)} onCheckedChange={setGuideAuto} />
          </label>
        </SheetContent>
      </Sheet>
    </>
  );
}
