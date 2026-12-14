/**
 * "Getting started" — the start page checklist for a new coach: how planning works, the libraries,
 * the first athlete and app invite, the first program and its assignment, plus a few extras.
 * Steps tick themselves off: from the coach's data (athletes, app accounts, programs, assignments,
 * documents) or when the page / feature was used (lib/onboarding). Hidden for good with "Hide", and
 * gone by itself once everything is done.
 */
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  BarChart3, BookOpen, Check, CheckCircle2, ChevronRight, Circle, Copy, Dumbbell, FileUp, MessageSquare,
  Rocket, Smartphone, UserPlus, Users, Wrench, X,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useCoachDocuments } from "@/hooks/useCoachDocuments";
import { markOnboarding, setOnboardingDismissed, useOnboarding } from "@/lib/onboarding";
import { PlanningOverviewDialog } from "./PlanningOverview";

interface Props {
  /** The coach's data is loaded (otherwise steps would show as open for a moment) */
  ready: boolean;
  /** An athlete to open for the invite / assign steps (none: the athlete list) */
  firstAthleteId: string | null;
  hasAthlete: boolean;
  hasAppAccount: boolean;
  hasProgram: boolean;
  hasAssignment: boolean;
  onNewProgram: () => void;
}

type ItemId = "overview" | "parameters" | "toolbox" | "exercises" | "athlete" | "invite" | "program" | "assign" | "ai" | "document" | "phone";

interface Item { id: ItemId; icon: ReactNode; done: boolean; extra?: boolean; onClick: () => void }

export function GettingStartedCard({ ready, firstAthleteId, hasAthlete, hasAppAccount, hasProgram, hasAssignment, onNewProgram }: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { state, loaded } = useOnboarding();
  const { documents } = useCoachDocuments();
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const marked = (id: keyof typeof state.marks) => !!state.marks[id];
  const openAthlete = (tab: string) => navigate("/athletes", firstAthleteId ? { state: { openAthleteId: firstAthleteId, defaultTab: tab } } : undefined);

  const items: Item[] = [
    { id: "overview", icon: <BookOpen />, done: marked("overview"), onClick: () => { setOverviewOpen(true); markOnboarding("overview"); } },
    { id: "parameters", icon: <BarChart3 />, done: marked("parameters"), onClick: () => navigate("/templates/athleticism") },
    { id: "toolbox", icon: <Wrench />, done: marked("toolbox"), onClick: () => navigate("/templates/toolbox") },
    { id: "exercises", icon: <Dumbbell />, done: marked("exercises"), onClick: () => navigate("/templates/exercise-libraries") },
    { id: "athlete", icon: <UserPlus />, done: hasAthlete, onClick: () => navigate("/athletes") },
    { id: "invite", icon: <Users />, done: hasAppAccount, onClick: () => openAthlete("settings") },
    { id: "program", icon: <Rocket />, done: hasProgram, onClick: onNewProgram },
    { id: "assign", icon: <CheckCircle2 />, done: hasAssignment, onClick: () => openAthlete("calendar") },
    { id: "ai", icon: <MessageSquare />, done: marked("ai"), extra: true, onClick: () => navigate("/templates/toolbox") },
    { id: "document", icon: <FileUp />, done: documents.some(d => d.storagePath), extra: true, onClick: () => navigate("/coach-profile", { state: { tab: "documents" } }) },
    { id: "phone", icon: <Smartphone />, done: marked("phone"), extra: true, onClick: () => setPhoneOpen(true) },
  ];

  const doneCount = items.filter(i => i.done).length;
  if (!ready || !loaded || state.dismissed || doneCount === items.length) return null;

  const phoneUrl = `${window.location.origin}/coach-mobile`;
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(phoneUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* the link is shown to copy by hand */ }
  };

  const renderItem = (item: Item) => (
    <button
      key={item.id}
      type="button"
      onClick={item.onClick}
      className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-accent/60 transition-colors"
    >
      {item.done
        ? <CheckCircle2 className="h-5 w-5 text-green-600 shrink-0" />
        : <Circle className="h-5 w-5 text-muted-foreground/50 shrink-0" />}
      <span className={cn("w-7 h-7 rounded-full flex items-center justify-center shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5", item.done ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary")}>
        {item.icon}
      </span>
      <span className="flex-1 min-w-0">
        <span className={cn("block text-sm truncate", item.done && "text-muted-foreground line-through")}>{t(`onboarding.items.${item.id}.title`)}</span>
        {!item.done && <span className="block text-xs text-muted-foreground truncate">{t(`onboarding.items.${item.id}.meta`)}</span>}
      </span>
      <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
    </button>
  );

  return (
    <>
      <Card>
        <CardHeader className="space-y-2 pb-2">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base">{t("onboarding.card.title")}</CardTitle>
            <div className="flex items-center gap-3">
              <span className="text-xs text-muted-foreground">{t("onboarding.card.progress", { done: doneCount, total: items.length })}</span>
              <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setOnboardingDismissed(true)}>
                <X className="h-3.5 w-3.5 mr-1" />
                {t("onboarding.card.hide")}
              </Button>
            </div>
          </div>
          <Progress value={(doneCount / items.length) * 100} className="h-1.5" />
        </CardHeader>
        <CardContent className="p-0 pb-2">
          <div className="grid lg:grid-cols-2 lg:divide-x">
            <div className="divide-y">{items.filter(i => !i.extra).slice(0, 4).map(renderItem)}</div>
            <div className="divide-y border-t lg:border-t-0">{items.filter(i => !i.extra).slice(4).map(renderItem)}</div>
          </div>
          <div className="px-4 pt-3 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground border-t">{t("onboarding.card.extras")}</div>
          <div className="grid lg:grid-cols-3">{items.filter(i => i.extra).map(renderItem)}</div>
        </CardContent>
      </Card>

      <PlanningOverviewDialog open={overviewOpen} onOpenChange={setOverviewOpen} />

      <Dialog open={phoneOpen} onOpenChange={setPhoneOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("onboarding.phone.title")}</DialogTitle>
            <DialogDescription>{t("onboarding.phone.text")}</DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
            <span className="flex-1 min-w-0 truncate font-mono text-sm">{phoneUrl}</span>
            <Button variant="outline" size="sm" onClick={copyLink}>
              {copied ? <Check className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
              {copied ? t("onboarding.phone.copied") : t("onboarding.phone.copy")}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t("onboarding.phone.tip")}</p>
        </DialogContent>
      </Dialog>
    </>
  );
}
