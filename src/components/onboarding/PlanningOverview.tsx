/**
 * "How planning works" — how the Parameter Database, the Training Toolbox, the exercise libraries
 * and the wizard connect, from the goals down to the athlete's sessions. Shown from the start page
 * checklist and in the wizard guide ("How it fits together").
 */
import { useTranslation } from "react-i18next";
import { ArrowDown, BarChart3, Dumbbell, Smartphone, Wrench } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

interface Item { title: string; text: string }
interface Phase { title: string; steps: Item[] }

const LIBRARY_ICONS = [BarChart3, Wrench, Dumbbell];

export function PlanningOverview() {
  const { t } = useTranslation();
  const libraries = t("onboarding.overview.libraries", { returnObjects: true }) as Item[];
  const phases = t("onboarding.overview.phases", { returnObjects: true }) as Phase[];
  let stepNo = 0;

  return (
    <div className="space-y-5 text-sm">
      <p className="text-muted-foreground">{t("onboarding.overview.intro")}</p>

      <section className="space-y-2">
        <h3 className="font-semibold">{t("onboarding.overview.librariesTitle")}</h3>
        <p className="text-xs text-muted-foreground">{t("onboarding.overview.librariesText")}</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {libraries.map((lib, i) => {
            const Icon = LIBRARY_ICONS[i] ?? BarChart3;
            return (
              <div key={lib.title} className="rounded-lg border bg-muted/30 p-3">
                <div className="flex items-center gap-2 font-medium">
                  <Icon className="h-4 w-4 text-primary shrink-0" />
                  {lib.title}
                </div>
                <p className="mt-1 text-xs text-muted-foreground leading-relaxed">{lib.text}</p>
              </div>
            );
          })}
        </div>
      </section>

      <div className="flex justify-center text-muted-foreground"><ArrowDown className="h-4 w-4" /></div>

      <section className="space-y-3">
        <h3 className="font-semibold">{t("onboarding.overview.wizardTitle")}</h3>
        {phases.map(phase => (
          <div key={phase.title} className="rounded-lg border p-3">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground mb-2">{phase.title}</div>
            <ol className="space-y-1.5">
              {phase.steps.map(step => {
                stepNo += 1;
                return (
                  <li key={step.title} className="flex gap-2">
                    <span className="w-5 h-5 rounded-full bg-primary/10 text-primary text-xs font-medium flex items-center justify-center shrink-0">{stepNo}</span>
                    <span><span className="font-medium">{step.title}</span> <span className="text-muted-foreground">— {step.text}</span></span>
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
      </section>

      <div className="flex justify-center text-muted-foreground"><ArrowDown className="h-4 w-4" /></div>

      <div className="flex gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
        <Smartphone className="h-4 w-4 text-primary shrink-0 mt-0.5" />
        <p>{t("onboarding.overview.result")}</p>
      </div>

      <p className="text-muted-foreground">{t("onboarding.overview.outro")}</p>
    </div>
  );
}

export function PlanningOverviewDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("onboarding.overview.title")}</DialogTitle>
          <DialogDescription className="sr-only">{t("onboarding.overview.intro")}</DialogDescription>
        </DialogHeader>
        <PlanningOverview />
      </DialogContent>
    </Dialog>
  );
}
