/**
 * The desktop start page — "Today": what needs the coach (unread messages, athlete comments and
 * flagged check-ins, invoices to send / overdue, packages ending without a following one), today's
 * appointments and sessions logged today, and the programs worked on last. Sections only show when
 * they have something in them; the menu itself stays in the sidebar (no copy of it here).
 */
import { useMemo, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { format, formatDistanceToNow, parseISO } from "date-fns";
import { de as deLocale } from "date-fns/locale";
import {
  AlertTriangle, CalendarClock, CheckCircle2, ChevronRight, ClipboardList, FileText, Loader2,
  MessageCircle, MessageSquare, Plus, Receipt, TimerOff,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useTrainingPrograms } from "@/hooks/useTrainingPrograms";
import { useAthletes } from "@/hooks/useAthletes";
import { useAthleteConnections } from "@/hooks/useAthleteConnections";
import { useMyAthletes } from "@/hooks/useMyAthletes";
import { useUnreadCounts } from "@/hooks/useChat";
import { feedItemNavState, useCoachActivityFeed, type FeedItem } from "@/hooks/useCoachActivityFeed";
import { useBilling } from "@/hooks/useBilling";
import { useAppointments } from "@/hooks/useAppointments";
import { getAthleteDisplayName } from "@/types/athlete";
import { endsWithoutFollowing, formatDate, formatMoney, invoiceStatus, livePackages, todayStr } from "@/utils/billing";
import { useWizardData } from "@/contexts/WizardDataContext";
import { useAIChatContext } from "@/contexts/AIChatContext";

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

  const { getRecentPrograms, loadProgramIntoSession, clearSession } = useTrainingPrograms();
  const { athletes } = useAthletes();
  const { loadWizardSession, resetWizardSession } = useWizardData();
  const aiChat = useAIChatContext();
  const { connections } = useAthleteConnections();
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
  const checkinsToday = feed.filter(item => item.type === "checkin" && isToday(item.timestamp)).length;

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

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Today */}
        <Section title={t("home.todaySection.title")}>
          {appointmentsToday.length === 0 && loggedToday.length === 0 && checkinsToday === 0 && (
            <p className="px-4 py-3 text-sm text-muted-foreground">{t("home.todaySection.empty")}</p>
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
          {loggedToday.map(item => (
            <Row
              key={item.id}
              icon={<CheckCircle2 />}
              tone="green"
              title={<><span className="font-medium">{item.athleteName}</span> {item.description.charAt(0).toLowerCase() + item.description.slice(1)}</>}
              meta={format(parseISO(item.timestamp), "HH:mm")}
              onClick={() => openFeedItem(item)}
            />
          ))}
          {checkinsToday > 0 && (
            <Row icon={<ClipboardList />} title={t("home.todaySection.checkins", { count: checkinsToday })} />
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
    </div>
  );
}
