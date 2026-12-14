/**
 * The desktop start page — "Today": what needs the coach (unread messages, athlete comments and
 * flagged check-ins, invoices to send / overdue, packages ending without a following one), today's
 * appointments and per athlete today's check-in (wellness, pain, illness, the coach's own check-in
 * questions — only what is enabled for them) and sessions (✓ when done), the programs worked on last
 * and the athletes (search, opens the profile). The menu itself stays in the sidebar.
 */
import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { format, formatDistanceToNow, parseISO } from "date-fns";
import { de as deLocale } from "date-fns/locale";
import {
  AlertTriangle, CalendarClock, CheckCircle2, ChevronRight, ClipboardList, Dumbbell, FileText, Loader2,
  MessageCircle, MessageSquare, Plus, Receipt, Search, Thermometer, TimerOff, Zap,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTrainingPrograms } from "@/hooks/useTrainingPrograms";
import { useAthletes } from "@/hooks/useAthletes";
import { useAthleteConnections } from "@/hooks/useAthleteConnections";
import { useMyAthletes } from "@/hooks/useMyAthletes";
import { isAssignedTo, useCoachFilter, useOrgCoaches } from "@/hooks/useOrgCoaches";
import { useUnreadCounts } from "@/hooks/useChat";
import { feedItemNavState, useCoachActivityFeed, type FeedItem } from "@/hooks/useCoachActivityFeed";
import { useBilling } from "@/hooks/useBilling";
import { useAppointments } from "@/hooks/useAppointments";
import { useSquadOverview, type AthleteSquadSummary } from "@/hooks/useSquadOverview";
import { metricRefOf } from "@/utils/parameterMeasures";
import { DEFAULT_MONITORING_CONFIG, type MonitoringConfig } from "@/types/athlete";
import { getAthleteDisplayName } from "@/types/athlete";
import { endsWithoutFollowing, formatDate, formatMoney, invoiceStatus, livePackages, todayStr } from "@/utils/billing";
import { useWizardData } from "@/contexts/WizardDataContext";
import { useAIChatContext } from "@/contexts/AIChatContext";
import { GettingStartedCard } from "@/components/onboarding/GettingStartedCard";

/** Athlete notifications shown here before "… more in the notifications" */
const MAX_NOTIFICATIONS = 6;

function Row({ icon, tone = "muted", title, meta, onClick }: {
  icon: ReactNode;
  tone?: "muted" | "blue" | "violet" | "amber" | "green" | "red";
  title: ReactNode;
  meta?: ReactNode;
  onClick?: () => void;
}) {
  const tones: Record<string, string> = {
    muted: "bg-muted text-muted-foreground",
    blue: "bg-blue-100 text-blue-600",
    violet: "bg-violet-100 text-violet-600",
    amber: "bg-amber-100 text-amber-600",
    green: "bg-green-100 text-green-600",
    red: "bg-red-100 text-red-600",
  };
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-accent/60 disabled:hover:bg-transparent transition-colors"
    >
      <span className={cn("w-8 h-8 rounded-full flex items-center justify-center shrink-0 [&>svg]:h-4 [&>svg]:w-4", tones[tone])}>{icon}</span>
      <span className="flex-1 min-w-0">
        <span className="block text-sm truncate">{title}</span>
        {meta && <span className="block text-xs text-muted-foreground mt-0.5 truncate">{meta}</span>}
      </span>
      {onClick && <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />}
    </button>
  );
}

const CHIP_TONES = {
  muted: "bg-muted text-muted-foreground",
  green: "bg-green-100 text-green-800",
  amber: "bg-amber-100 text-amber-800",
  red: "bg-red-100 text-red-700",
  orange: "bg-orange-100 text-orange-800",
  purple: "bg-purple-100 text-purple-800",
} as const;

function Chip({ tone = "muted", children }: { tone?: keyof typeof CHIP_TONES; children: ReactNode }) {
  return <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs whitespace-nowrap [&>svg]:h-3 [&>svg]:w-3", CHIP_TONES[tone])}>{children}</span>;
}

/** Initials for the athlete avatar */
const initialsOf = (name: string) => {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
};

/** Order of the athlete lines in "Today": ill, pain, poor / moderate wellness first */
function urgency(s: AthleteSquadSummary): number {
  if (s.hasIllnessFlag) return 0;
  if (s.hasPainFlag) return 1;
  if (s.wellnessStatus === "poor") return 2;
  if (s.wellnessStatus === "moderate") return 3;
  return 4;
}

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        {action}
      </CardHeader>
      <CardContent className="p-0 pb-2 divide-y">{children}</CardContent>
    </Card>
  );
}

export default function HomePage() {
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const dateLocale = i18n.language?.startsWith("de") ? deLocale : undefined;
  const today = todayStr();

  const { programs, isLoading: programsLoading, getRecentPrograms, loadProgramIntoSession, clearSession } = useTrainingPrograms();
  const { athletes, calendarAssignments, isLoading: athletesLoading } = useAthletes();
  const { loadWizardSession, resetWizardSession } = useWizardData();
  const aiChat = useAIChatContext();
  const { connections, loading: connectionsLoading } = useAthleteConnections();
  // Several coaches: only this coach's athletes (as the bell and the chat badges)
  const { isMine } = useMyAthletes();

  const nameOf = (athleteId: string) => {
    const a = athletes.find(x => x.id === athleteId);
    return a ? getAthleteDisplayName(a) : t("home.unknownAthlete");
  };

  // ── Messages ───────────────────────────────────────────────────────────────
  const chatConnections = useMemo(
    () => connections.filter(c => c.athleteAuthUserId && isMine(c.athleteLocalId)),
    [connections, isMine],
  );
  const chatIds = useMemo(() => chatConnections.map(c => c.id), [chatConnections]);
  const { counts: unreadByConnection } = useUnreadCounts(chatIds, "coach");
  const unreadChats = chatConnections
    .map(c => ({ connection: c, count: unreadByConnection.get(c.id) ?? 0 }))
    .filter(x => x.count > 0);

  // ── Athlete notifications (the bell's feed) ───────────────────────────────
  const { items: feed, loading: feedLoading, readIds, markItemRead } = useCoachActivityFeed(connections, isMine);
  const needsReply = (item: FeedItem) =>
    item.type === "session_feedback" || item.type === "exercise_comment" || item.type === "anamnesis_submitted" || !!item.flag;
  const notifications = feed.filter(item => needsReply(item) && !readIds.has(item.id));
  const isToday = (iso: string) => format(parseISO(iso), "yyyy-MM-dd") === today;
  const loggedToday = feed.filter(item => item.type === "session_complete" && isToday(item.timestamp));

  const openFeedItem = (item: FeedItem) => {
    markItemRead(item.id);
    navigate("/athletes", { state: feedItemNavState(item) });
  };

  // ── Billing ───────────────────────────────────────────────────────────────
  const { data: billing, ready: billingReady } = useBilling();
  const billingAttention = useMemo(() => {
    let toSend = 0; let toSendSum = 0; let overdue = 0; let overdueSum = 0;
    const ending: Array<{ athleteId: string; until: string }> = [];
    Object.entries(billing.clients).forEach(([athleteId, client]) => {
      if (!athletes.some(a => a.id === athleteId) || !isMine(athleteId)) return;
      livePackages(client).forEach(pkg => pkg.invoices.forEach(inv => {
        const status = invoiceStatus(inv, today);
        if (status === "to-invoice") { toSend += 1; toSendSum += inv.amount; }
        if (status === "overdue") { overdue += 1; overdueSum += inv.amount; }
      }));
      const end = endsWithoutFollowing(client, today);
      if (end) ending.push({ athleteId, until: end.until });
    });
    ending.sort((a, b) => a.until.localeCompare(b.until));
    return { toSend, toSendSum, overdue, overdueSum, ending };
  }, [billing, athletes, isMine, today]);

  // ── Appointments today ────────────────────────────────────────────────────
  const { appointments } = useAppointments();
  const appointmentsToday = appointments
    .filter(a => a.date === today && isMine(a.athleteId) && a.status !== "cancelled")
    .sort((a, b) => (a.startTime ?? "99:99").localeCompare(b.startTime ?? "99:99"));

  // ── Check-ins and sessions today, per athlete (the Group overview's data) ─
  const squadInput = useMemo(
    () => chatConnections.map(c => ({ id: c.id, athleteLocalId: c.athleteLocalId, athleteName: c.athleteName, monitoringConfig: c.monitoringConfig })),
    [chatConnections],
  );
  const { summaries, loading: squadLoading } = useSquadOverview(squadInput);
  const configOf = (connectionId: string): MonitoringConfig =>
    chatConnections.find(c => c.id === connectionId)?.monitoringConfig ?? DEFAULT_MONITORING_CONFIG;
  /** The athlete gets the daily check-in — as the athlete app decides: Monitoring switched on for them
   *  (athlete profile → Monitoring) and at least one part of the check-in enabled */
  const checkinEnabled = (connectionId: string) =>
    chatConnections.find(c => c.id === connectionId)?.monitoringEnabled === true
    && configOf(connectionId).blocks.some(b => b.enabled);
  /** The coach's own check-in questions answered today ("Sleep 7 h") */
  const ownAnswersToday = (s: AthleteSquadSummary) => configOf(s.connectionId).blocks
    .filter(b => b.type === "custom_metric" && b.enabled && b.config)
    .flatMap(b => {
      const answer = s.customMetricValues[metricRefOf(b.config!)];
      return answer && answer.date === today
        ? [{ key: b.id, text: `${b.config!.parameterName} ${answer.value}${b.config!.parameterUnit ? ` ${b.config!.parameterUnit}` : ""}` }]
        : [];
    });
  const athletesToday = summaries
    .filter(s => s.wellnessDate === today || (s.daySchedule?.sessions.length ?? 0) > 0)
    .sort((a, b) => urgency(a) - urgency(b) || a.athleteName.localeCompare(b.athleteName));
  const notCheckedIn = summaries
    .filter(s => s.wellnessDate !== today && checkinEnabled(s.connectionId))
    .map(s => s.athleteName)
    .sort((a, b) => a.localeCompare(b));
  // Sessions logged today for another day (catching up) — today's own sessions show with the athlete
  const loggedOtherDay = loggedToday.filter(item => item.date !== today);

  // ── Athletes ──────────────────────────────────────────────────────────────
  const [athleteSearch, setAthleteSearch] = useState("");
  // Several coaches: owners choose "My athletes" (assigned to them — first, remembered) or "All", as in
  // the athlete database; coaches only reach their own athletes anyway
  const { myId, enabled: coachesEnabled, isOwner } = useOrgCoaches();
  const showCoachFilter = coachesEnabled && isOwner;
  const [coachFilter, setCoachFilter] = useCoachFilter("home", "mine");
  const onlyMine = showCoachFilter && coachFilter === "mine";
  const myAthletes = useMemo(() => {
    const q = athleteSearch.trim().toLowerCase();
    return athletes
      .filter(a => !a.isArchived && (onlyMine ? isAssignedTo(a, myId) : showCoachFilter || isMine(a.id)))
      .map(a => ({ athlete: a, name: getAthleteDisplayName(a) }))
      .filter(x => !q || x.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [athletes, isMine, athleteSearch, onlyMine, showCoachFilter, myId]);

  // ── Programs ──────────────────────────────────────────────────────────────
  const recentPrograms = getRecentPrograms(3);
  const openProgram = (programId: string) => {
    loadProgramIntoSession(programId);
    loadWizardSession();
    aiChat?.initChatsFromLocalStorage();
    navigate("/macrocycle");
  };
  const newProgram = () => {
    // As "Create New Program" on the programs page: nothing of the program open before stays
    clearSession();
    resetWizardSession();
    aiChat?.resetChats();
    navigate("/macrocycle");
  };

  const attentionCount = unreadChats.length + notifications.length + billingAttention.ending.length
    + (billingAttention.toSend > 0 ? 1 : 0) + (billingAttention.overdue > 0 ? 1 : 0);
  const attentionLoading = feedLoading || !billingReady;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t("home.today")}</h1>
        <p className="text-sm text-muted-foreground">{format(new Date(), "EEEE, d MMMM yyyy", { locale: dateLocale })}</p>
      </div>

      <GettingStartedCard
        ready={!programsLoading && !athletesLoading && !connectionsLoading}
        firstAthleteId={athletes.find(a => !a.isArchived && isMine(a.id))?.id ?? null}
        hasAthlete={athletes.some(a => !a.isArchived)}
        hasAppAccount={connections.length > 0}
        hasProgram={programs.length > 0}
        hasAssignment={calendarAssignments.length > 0}
        onNewProgram={newProgram}
      />

      {/* Needs your attention */}
      {attentionCount > 0 ? (
        <Section title={t("home.attention.title")}>
          {unreadChats.map(({ connection, count }) => (
            <Row
              key={connection.id}
              icon={<MessageCircle />}
              tone="blue"
              title={<><span className="font-medium">{connection.athleteName}</span> · {t("home.attention.unreadMessages", { count })}</>}
              onClick={() => navigate("/messages", { state: { openConnectionId: connection.id } })}
            />
          ))}
          {notifications.slice(0, MAX_NOTIFICATIONS).map(item => (
            <Row
              key={item.id}
              icon={item.flag ? <AlertTriangle /> : item.type === "anamnesis_submitted" ? <ClipboardList /> : <MessageSquare />}
              tone={item.flag ? "amber" : item.type === "anamnesis_submitted" ? "blue" : "violet"}
              title={<><span className="font-medium">{item.athleteName}</span> {item.description.charAt(0).toLowerCase() + item.description.slice(1)}</>}
              meta={formatDistanceToNow(parseISO(item.timestamp), { addSuffix: true, locale: dateLocale })}
              onClick={() => openFeedItem(item)}
            />
          ))}
          {notifications.length > MAX_NOTIFICATIONS && (
            <p className="px-4 py-2 text-xs text-muted-foreground">
              {t("home.attention.moreNotifications", { count: notifications.length - MAX_NOTIFICATIONS })}
            </p>
          )}
          {billingAttention.overdue > 0 && (
            <Row
              icon={<Receipt />}
              tone="red"
              title={t("home.attention.overdue", { count: billingAttention.overdue })}
              meta={formatMoney(billingAttention.overdueSum)}
              onClick={() => navigate("/billing")}
            />
          )}
          {billingAttention.toSend > 0 && (
            <Row
              icon={<Receipt />}
              tone="amber"
              title={t("home.attention.toSend", { count: billingAttention.toSend })}
              meta={formatMoney(billingAttention.toSendSum)}
              onClick={() => navigate("/billing")}
            />
          )}
          {billingAttention.ending.map(({ athleteId, until }) => (
            <Row
              key={athleteId}
              icon={<TimerOff />}
              tone="amber"
              title={<><span className="font-medium">{nameOf(athleteId)}</span> · {t("home.attention.noFollowing")}</>}
              meta={t("home.attention.accessUntil", { date: formatDate(until) })}
              onClick={() => navigate("/athletes", { state: { openAthleteId: athleteId, defaultTab: "services" } })}
            />
          ))}
        </Section>
      ) : (
        <Card>
          <CardContent className="flex items-center gap-3 py-4 text-sm text-muted-foreground">
            {attentionLoading
              ? <><Loader2 className="h-4 w-4 animate-spin" />{t("common.loading")}</>
              : <><CheckCircle2 className="h-4 w-4 text-green-600" />{t("home.attention.allDone")}</>}
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-6 items-start">
        <div className="space-y-6 min-w-0">
        {/* Today */}
        <Section title={t("home.todaySection.title")}>
          {appointmentsToday.length === 0 && athletesToday.length === 0 && loggedOtherDay.length === 0 && (
            <p className="px-4 py-3 text-sm text-muted-foreground">
              {squadLoading ? t("common.loading") : t("home.todaySection.empty")}
            </p>
          )}
          {appointmentsToday.map(a => (
            <Row
              key={a.id}
              icon={<CalendarClock />}
              tone={a.status === "done" ? "green" : "blue"}
              title={<>{a.startTime && <span className="tabular-nums">{a.startTime} · </span>}<span className="font-medium">{nameOf(a.athleteId)}</span> · {a.serviceName}</>}
              meta={[a.place, a.deliveredByName].filter(Boolean).join(" · ") || undefined}
              onClick={() => navigate("/athletes", { state: { openAthleteId: a.athleteId, defaultTab: "calendar", defaultCalendarDate: a.date } })}
            />
          ))}
          {athletesToday.map(s => {
            const checkedIn = s.wellnessDate === today;
            const answers = checkedIn ? ownAnswersToday(s) : [];
            return (
              <button
                key={s.connectionId}
                type="button"
                onClick={() => navigate("/athletes", { state: { openAthleteId: s.athleteLocalId, defaultTab: checkedIn ? "monitoring" : "calendar", ...(checkedIn ? {} : { defaultCalendarDate: today }) } })}
                className="w-full flex items-start gap-3 px-4 py-3 text-left hover:bg-accent/60 transition-colors"
              >
                <span className="w-8 h-8 rounded-full bg-muted flex items-center justify-center shrink-0 text-xs font-medium">{initialsOf(s.athleteName)}</span>
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium truncate">{s.athleteName}</span>
                  <span className="mt-1 flex flex-wrap gap-1">
                    {checkedIn && (s.wellnessComposite !== null
                      ? <Chip tone={s.wellnessStatus === "good" ? "green" : s.wellnessStatus === "moderate" ? "amber" : "red"}>{t("home.todaySection.wellness", { value: s.wellnessComposite.toFixed(1) })}</Chip>
                      : <Chip><CheckCircle2 />{t("home.todaySection.checkedIn")}</Chip>)}
                    {checkedIn && s.hasIllnessFlag && (
                      <Chip tone="purple"><Thermometer />{t("home.todaySection.ill")}{s.illnessNrs !== null ? ` ${s.illnessNrs}/10` : ""}</Chip>
                    )}
                    {checkedIn && s.hasPainFlag && s.painAreas.length === 0 && <Chip tone="orange"><Zap />{t("home.todaySection.pain")}</Chip>}
                    {checkedIn && s.painAreas.slice(0, 3).map((area, n) => (
                      <Chip key={n} tone="orange"><Zap />{area.label} {area.severity}/10</Chip>
                    ))}
                    {checkedIn && s.painAreas.length > 3 && <Chip tone="orange">+{s.painAreas.length - 3}</Chip>}
                    {answers.map(a => <Chip key={a.key}>{a.text}</Chip>)}
                    {(s.daySchedule?.sessions ?? []).map((session, n) => (
                      <Chip key={`s${n}`} tone={session.done ? "green" : "muted"}>
                        {session.done ? <CheckCircle2 /> : <Dumbbell />}{session.name}
                      </Chip>
                    ))}
                  </span>
                </span>
                <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0 mt-2" />
              </button>
            );
          })}
          {loggedOtherDay.map(item => (
            <Row
              key={item.id}
              icon={<CheckCircle2 />}
              tone="green"
              title={<><span className="font-medium">{item.athleteName}</span> {item.description.charAt(0).toLowerCase() + item.description.slice(1)}</>}
              meta={item.date ? t("home.todaySection.forDay", { date: formatDate(item.date) }) : undefined}
              onClick={() => openFeedItem(item)}
            />
          ))}
          {notCheckedIn.length > 0 && (
            <p className="px-4 py-2.5 text-xs text-muted-foreground">
              {t("home.todaySection.notCheckedIn", { names: notCheckedIn.join(", ") })}
            </p>
          )}
        </Section>

        {/* Continue working */}
        <Section
          title={t("home.continue.title")}
          action={
            <Button size="sm" className="h-8 gap-1.5" onClick={newProgram}>
              <Plus className="h-3.5 w-3.5" />{t("home.continue.newProgram")}
            </Button>
          }
        >
          {recentPrograms.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">{t("home.continue.empty")}</p>
          ) : recentPrograms.map(program => (
            <Row
              key={program.id}
              icon={<FileText />}
              title={<span className="font-medium">{program.name}</span>}
              meta={[
                program.athleteId ? nameOf(program.athleteId) : t("home.continue.unassigned"),
                t("home.continue.edited", { when: formatDistanceToNow(new Date(program.lastModifiedAt), { addSuffix: true, locale: dateLocale }) }),
              ].join(" · ")}
              onClick={() => openProgram(program.id)}
            />
          ))}
          <div className="px-4 pt-2">
            <Button variant="link" size="sm" className="h-auto px-0 text-xs" onClick={() => navigate("/templates/programs")}>
              {t("home.continue.allPrograms")}
            </Button>
          </div>
        </Section>
        </div>

        {/* Athletes */}
        <Section
          title={t("home.athletes.title")}
          action={
            <Button variant="link" size="sm" className="h-auto px-0 text-xs" onClick={() => navigate("/athletes")}>
              {t("home.athletes.all")}
            </Button>
          }
        >
          <div className="px-4 pb-2 space-y-2">
            {showCoachFilter && (
              <div className="flex gap-1">
                {(["mine", "all"] as const).map(f => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setCoachFilter(f)}
                    className={cn(
                      "rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
                      coachFilter === f ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/80",
                    )}
                  >
                    {f === "mine" ? t("home.athletes.mine") : t("home.athletes.allFilter")}
                  </button>
                ))}
              </div>
            )}
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
              <Input value={athleteSearch} onChange={e => setAthleteSearch(e.target.value)} placeholder={t("home.athletes.search")} className="h-8 pl-8 text-sm" />
            </div>
          </div>
          <div className="max-h-[560px] overflow-y-auto divide-y">
            {myAthletes.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">{athleteSearch ? t("home.athletes.noMatch") : t("home.athletes.empty")}</p>
            ) : myAthletes.map(({ athlete, name }) => (
              <button
                key={athlete.id}
                type="button"
                onClick={() => navigate("/athletes", { state: { openAthleteId: athlete.id } })}
                className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-accent/60 transition-colors"
              >
                <span className="w-8 h-8 rounded-full bg-muted flex items-center justify-center shrink-0 text-xs font-medium">{initialsOf(name)}</span>
                <span className="flex-1 min-w-0 text-sm truncate">{name}</span>
              </button>
            ))}
          </div>
        </Section>
      </div>
    </div>
  );
}
