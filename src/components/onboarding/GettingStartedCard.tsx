/**
 * "Getting started" on the start page: the onboarding's steps in three groups (get to know the
 * app, your first plan, extras), each ticked off when done. "Start / Continue onboarding" turns on
 * the onboarding mode, which leads through the steps one by one (OnboardingProvider); a click on a
 * step shows just that step. "Hide" hides the card for good, "Start over" begins again. Gone by
 * itself once everything is done. Folded to one slim line by default, so the day comes first — a
 * click opens the steps.
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  BarChart3, BookOpen, CheckCircle2, ChevronDown, ChevronRight, Circle, Dumbbell, FileUp, GraduationCap, Home, MessageSquare,
  MoreHorizontal, Rocket, RotateCcw, Smartphone, UserPlus, Users, Wrench, X,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { restartOnboarding, setOnboardingActive, setOnboardingDismissed } from "@/lib/onboarding";
import { ITEMS, type ItemDef, type ItemId } from "./onboardingItems";
import { useOnboardingProgress } from "./useOnboardingProgress";
import { useOnboardingMode } from "./onboardingContext";

const ICONS: Record<ItemId, ReactNode> = {
  overview: <BookOpen />, start: <Home />, parameters: <BarChart3 />, toolbox: <Wrench />, exercises: <Dumbbell />,
  athlete: <UserPlus />, invite: <Users />, program: <Rocket />, assign: <CheckCircle2 />,
  ai: <MessageSquare />, document: <FileUp />, phone: <Smartphone />,
};

export function GettingStartedCard() {
  const { t } = useTranslation();
  const mode = useOnboardingMode();
  const { ready, state, done, doneCount, total, active } = useOnboardingProgress();
  const [showList, setShowList] = useState(false);

  if (!mode || !ready || state.dismissed || doneCount === total) return null;

  const renderItem = (item: ItemDef) => {
    const isDone = done[item.id];
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => mode.startItem(item.id)}
        className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-accent/60 transition-colors"
      >
        {isDone
          ? <CheckCircle2 className="h-5 w-5 text-green-600 shrink-0" />
          : <Circle className="h-5 w-5 text-muted-foreground/50 shrink-0" />}
        <span className={cn("w-7 h-7 rounded-full flex items-center justify-center shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5", isDone ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary")}>
          {ICONS[item.id]}
        </span>
        <span className="flex-1 min-w-0">
          <span className={cn("block text-sm truncate", isDone && "text-muted-foreground line-through")}>{t(`onboarding.items.${item.id}.title`)}</span>
          {!isDone && <span className="block text-xs text-muted-foreground truncate">{t(`onboarding.items.${item.id}.meta`)}</span>}
        </span>
        <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
      </button>
    );
  };

  const group = (g: ItemDef["group"]) => ITEMS.filter(i => i.group === g);
  const groupLabel = (label: string) => (
    <div className="px-4 pt-3 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
  );

  return (
    <Card>
      <CardHeader className={cn("space-y-3", showList ? "pb-2" : "px-4 py-1.5")}>
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setShowList(!showList)}
            aria-expanded={showList}
            className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left"
          >
            <GraduationCap className={cn("shrink-0", showList ? "h-5 w-5 text-primary" : "h-4 w-4 text-muted-foreground")} />
            <CardTitle className={showList ? "text-base" : "text-sm font-medium"}>{t("onboarding.card.title")}</CardTitle>
            <span className="text-xs text-muted-foreground">{t("onboarding.card.progress", { done: doneCount, total })}</span>
          </button>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={() => setShowList(!showList)}
              aria-label={showList ? t("onboarding.card.hideSteps") : t("onboarding.card.showSteps")}
              title={showList ? t("onboarding.card.hideSteps") : t("onboarding.card.showSteps")}
            >
              <ChevronDown className={cn("h-4 w-4 transition-transform", showList && "rotate-180")} />
            </Button>
            {showList && (active ? (
              <Button variant="outline" size="sm" onClick={mode.leave}>
                <X className="h-3.5 w-3.5 mr-1.5" />
                {t("onboarding.mode.leave")}
              </Button>
            ) : (
              <Button size="sm" onClick={mode.enter}>
                <GraduationCap className="h-3.5 w-3.5 mr-1.5" />
                {doneCount > 0 ? t("onboarding.card.continue") : t("onboarding.card.start")}
              </Button>
            ))}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("onboarding.card.title")}>
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => { restartOnboarding(); void setOnboardingActive(true); mode.startItem("overview"); }}>
                  <RotateCcw className="h-4 w-4 mr-2" />
                  {t("onboarding.card.restart")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => { mode.leave(); setOnboardingDismissed(true); }}>
                  <X className="h-4 w-4 mr-2" />
                  {t("onboarding.card.hide")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {showList && <Progress value={(doneCount / total) * 100} className="h-1.5" />}
      </CardHeader>
      {showList && (
      <CardContent className="p-0 pb-2">
        <div className="grid lg:grid-cols-2 lg:divide-x">
          <div>
            {groupLabel(t("onboarding.card.learn"))}
            <div className="divide-y">{group("learn").map(renderItem)}</div>
          </div>
          <div className="border-t lg:border-t-0">
            {groupLabel(t("onboarding.card.do"))}
            <div className="divide-y">{group("do").map(renderItem)}</div>
          </div>
        </div>
        <div className="border-t mt-1">
          {groupLabel(t("onboarding.card.extras"))}
          <div className="grid lg:grid-cols-3">{group("extra").map(renderItem)}</div>
        </div>
      </CardContent>
      )}
    </Card>
  );
}
