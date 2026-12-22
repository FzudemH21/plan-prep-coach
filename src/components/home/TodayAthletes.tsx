/**
 * The athletes in the start page's "Today": one line each, with today's sessions (✓ when done) and
 * today's check-in (wellness, illness, pain, the coach's own questions) next to each other — both
 * always show, one never replaces the other. Sessions open the day in the calendar, the check-in
 * opens Monitoring. Where the card is too narrow for columns, the two sit below each other.
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Dumbbell, Thermometer, Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AthleteSquadSummary } from "@/hooks/useSquadOverview";

export interface TodayAthlete {
  summary: AthleteSquadSummary;
  initials: string;
  /** Checked in today */
  checkedIn: boolean;
  /** The athlete gets the daily check-in */
  checkinEnabled: boolean;
  /** Today's answers to the coach's own check-in questions */
  answers: Array<{ key: string; text: string }>;
}

const CHIP_TONES = {
  muted: "bg-muted text-muted-foreground",
  green: "bg-green-100 text-green-800",
  amber: "bg-amber-100 text-amber-800",
  red: "bg-red-100 text-red-700",
  orange: "bg-orange-100 text-orange-800",
  purple: "bg-purple-100 text-purple-800",
} as const;

function Chip({ tone = "muted", icon, children }: { tone?: keyof typeof CHIP_TONES; icon?: ReactNode; children: ReactNode }) {
  return (
    <span className={cn("inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs [&>svg]:h-3 [&>svg]:w-3 [&>svg]:shrink-0", CHIP_TONES[tone])}>
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

const ROW = "flex items-start gap-1 px-2 min-[1120px]:grid min-[1120px]:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)_minmax(0,1.15fr)]";
const CELL = "min-w-0 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/60";

export function TodayAthletes({ athletes, onOpenAthlete, onOpenSessions, onOpenCheckin }: {
  athletes: TodayAthlete[];
  onOpenAthlete: (athleteLocalId: string) => void;
  onOpenSessions: (athleteLocalId: string) => void;
  onOpenCheckin: (athleteLocalId: string) => void;
}) {
  const { t } = useTranslation();
  if (athletes.length === 0) return null;
  return (
    <>
      <div className={cn(ROW, "hidden py-1.5 text-xs text-muted-foreground")}>
        <span className="px-2">{t("home.todaySection.athlete")}</span>
        <span className="px-2">{t("home.todaySection.sessions")}</span>
        <span className="px-2">{t("home.todaySection.checkin")}</span>
      </div>
      {athletes.map(({ summary: s, initials, checkedIn, checkinEnabled, answers }) => {
        const sessions = s.daySchedule?.sessions ?? [];
        return (
          <div key={s.connectionId} className={cn(ROW, "py-1.5")}>
            <button type="button" className={cn(CELL, "flex w-2/5 shrink-0 items-center gap-3 min-[1120px]:w-auto")} onClick={() => onOpenAthlete(s.athleteLocalId)}>
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium">{initials}</span>
              <span className="min-w-0 line-clamp-2 break-words text-sm font-medium" title={s.athleteName}>{s.athleteName}</span>
            </button>
            <div className="min-w-0 flex-1 min-[1120px]:contents">
              <button
                type="button"
                className={cn(CELL, "flex w-full min-[1120px]:min-h-11 flex-wrap content-center items-center gap-1")}
                onClick={() => onOpenSessions(s.athleteLocalId)}
                aria-label={`${s.athleteName}: ${t("home.todaySection.sessions")}`}
              >
                {sessions.length === 0
                  ? <span className="text-xs text-muted-foreground">{t("home.todaySection.noSession")}</span>
                  : sessions.map((session, n) => (
                    <Chip key={n} tone={session.done ? "green" : "muted"} icon={session.done ? <CheckCircle2 /> : <Dumbbell />}>{session.name}</Chip>
                  ))}
              </button>
              <button
                type="button"
                className={cn(CELL, "flex w-full min-[1120px]:min-h-11 flex-wrap content-center items-center gap-1")}
                onClick={() => onOpenCheckin(s.athleteLocalId)}
                aria-label={`${s.athleteName}: ${t("home.todaySection.checkin")}`}
              >
                {!checkedIn && (
                  <span className="text-xs text-muted-foreground">{checkinEnabled ? t("home.todaySection.noCheckinYet") : "–"}</span>
                )}
                {checkedIn && (
                  <>
                    {s.wellnessComposite !== null
                      ? <Chip tone={s.wellnessStatus === "good" ? "green" : s.wellnessStatus === "moderate" ? "amber" : "red"}>{t("home.todaySection.wellness", { value: s.wellnessComposite.toFixed(1) })}</Chip>
                      : <Chip icon={<CheckCircle2 />}>{t("home.todaySection.checkedIn")}</Chip>}
                    {s.hasIllnessFlag && (
                      <Chip tone="purple" icon={<Thermometer />}>{t("home.todaySection.ill")}{s.illnessNrs !== null ? ` ${s.illnessNrs}/10` : ""}</Chip>
                    )}
                    {s.hasPainFlag && s.painAreas.length === 0 && <Chip tone="orange" icon={<Zap />}>{t("home.todaySection.pain")}</Chip>}
                    {s.painAreas.slice(0, 3).map((area, n) => (
                      <Chip key={n} tone="orange" icon={<Zap />}>{area.label} {area.severity}/10</Chip>
                    ))}
                    {s.painAreas.length > 3 && <Chip tone="orange">+{s.painAreas.length - 3}</Chip>}
                    {answers.map(a => <Chip key={a.key}>{a.text}</Chip>)}
                  </>
                )}
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}
