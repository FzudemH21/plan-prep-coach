import { useState, useEffect, useMemo, useCallback } from 'react';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { toggledCoachIds, type OrgCoach } from '@/hooks/useOrgCoaches';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Plus, Save, Trash2, X, Calendar, User, Mic, MicOff, Clock, Files, TrendingUp, Settings, BarChart2, Activity, MessageCircle, Send, Loader2, Paperclip, ImageIcon, Film, FileText, AlertTriangle, ClipboardList, Receipt, Check } from 'lucide-react';
import { useSpeechInput } from '@/hooks/useSpeechInput';
import {
  Athlete,
  AthleteGroup,
  AthleteNote,
  DailyActivityLevel,
  Sex,
  ACTIVITY_LEVEL_LABELS,
  SEX_LABELS,
  BillingAddress,
  EMPTY_BILLING_ADDRESS,
  formatBillingAddress,
  normalizeBillingAddress,
  getAthleteDisplayName,
} from '@/types/athlete';
import { AthleteCalendarView } from './AthleteCalendarView';
import { AthleteDocumentsTab } from './AthleteDocumentsTab';
import { AthleteServicesTab } from './AthleteServicesTab';
import { AthletePerformanceTab } from './AthletePerformanceTab';
import { AthleteSettingsTab } from './AthleteSettingsTab';
import { AthleteAnalysisTab } from './AthleteAnalysisTab';
import { AthleteMonitoringTab } from './AthleteMonitoringTab';
import { AthleteAnalysisAIDrawer } from './AthleteAnalysisAIDrawer';
import { AthleteAnamnesisTab } from '@/components/anamnesis/AthleteAnamnesisTab';
import { athleteStore, useAthletes } from '@/hooks/useAthletes';
import { useParametersDataV2 } from '@/hooks/useParametersDataV2';
import { useAthleteConnections } from '@/hooks/useAthleteConnections';
import { useChat } from '@/hooks/useChat';
import type { ChatAttachment } from '@/hooks/useChat';
import { useAuth } from '@/hooks/useAuth';
import { uploadChatFile } from '@/lib/storage';
import { ChatAttachmentDisplay } from '@/components/chat/ChatAttachmentDisplay';
import { parseISO, isToday, isYesterday } from 'date-fns';
import { useRef, useLayoutEffect } from 'react';
import { SportTagInput } from './SportTagInput';
import { ChatQuote } from '@/components/chat/ChatQuote';
import { ChatComposerContext, ChatMessageMenu, ChatReplyQuote, EditedMark } from '@/components/chat/ChatMessageActions';
import { replyAuthorLabel, useChatReplyEdit } from '@/hooks/useChatReplyEdit';
import { useAnamnesisCalendarSync } from '@/hooks/useAnamnesisCalendarSync';
import { ChatAssignedOnlyNote, ChatSenderName, chatSenderLabels, joinNames } from '@/components/chat/ChatSenderName';
import { useMyAthletes } from '@/hooks/useMyAthletes';
import { useAthleteEditSession, useAthleteLockHolders } from '@/lib/athleteLock';
import { EditingByChip, notifyEditTakenOver, useBeginAthleteEdit } from './AthleteEditGate';

// ─────────────────────────────────────────────────────────────────────────────

interface AthleteProfileViewProps {
  athlete: Athlete;
  onUpdateAthlete: (updates: Partial<Omit<Athlete, 'id' | 'createdAt'>>) => void | Promise<void>;
  /** Opens the shared delete confirmation (owned by the page) — never deletes directly. */
  onDeleteAthlete: () => void;
  groups: AthleteGroup[];
  /** The organization's coaches — only given when it has several (assigning coaches) */
  coaches?: OrgCoach[];
  athleteData: ReturnType<typeof useAthletes>;
  /** True right after "Continue with anamnesis" in the Add Athlete dialog. */
  openNewAnamnesis?: boolean;
  onNewAnamnesisOpened?: () => void;
  /** Open the profile on a specific tab immediately (e.g. 'calendar'). */
  defaultTab?: string;
  /** A request to open a tab / a session in the calendar (one per navigation) */
  navRequest?: { key: string; tab?: string; date?: string; sessionName?: string };
  onNavRequestHandled?: () => void;
  /** Jump the calendar to this date's week immediately (yyyy-MM-dd). */
  defaultCalendarDate?: string;
  /** Auto-open a specific session by name when navigating to the calendar tab. */
  defaultCalendarSessionName?: string;
}

export function AthleteProfileView({
  athlete,
  onUpdateAthlete,
  onDeleteAthlete,
  groups,
  coaches,
  athleteData,
  openNewAnamnesis = false,
  onNewAnamnesisOpened,
  defaultTab,
  navRequest,
  onNavRequestHandled,
  defaultCalendarDate,
  defaultCalendarSessionName,
}: AthleteProfileViewProps) {
  // Edit mode belongs to one athlete: this view stays mounted when another athlete is picked in the
  // sidebar — it must not carry the edit mode (and its lock, or the half-edited form) over to them
  const [editingId, setEditingId] = useState<string | null>(null);
  const isEditing = editingId === athlete.id;
  const setIsEditing = (on: boolean) => setEditingId(on ? athlete.id : null);
  const [editedAthlete, setEditedAthlete] = useState<Partial<Athlete>>({});
  useEffect(() => {
    setEditingId((id) => (id && id !== athlete.id ? null : id));
    setEditedAthlete({});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [athlete.id]);

  // Controlled tab state — Radix unmounts inactive panels so flex-1 layout is unaffected
  const [activeTab, setActiveTab] = useState(defaultTab ?? 'monitoring');
  // A tab requested later (e.g. opened from a notification while this profile is shown)
  useEffect(() => { if (defaultTab) setActiveTab(defaultTab); }, [defaultTab]);
  const settingsScrollRef = useRef<HTMLDivElement>(null);
  const prevActiveTabRef = useRef(activeTab);
  useLayoutEffect(() => {
    const entering = activeTab === 'settings' && prevActiveTabRef.current !== 'settings';
    prevActiveTabRef.current = activeTab;
    if (entering && settingsScrollRef.current) {
      settingsScrollRef.current.scrollTop = 0;
    }
  }, [activeTab]);
  // Calendar jump target — set when coach clicks a chat reference chip
  const [calendarJumpDate, setCalendarJumpDate] = useState<string | undefined>(defaultCalendarDate);
  // Auto-open session target — set when navigating from a reference chip
  const [calendarAutoOpenSession, setCalendarAutoOpenSession] = useState<{ date: string; sessionName?: string } | undefined>(
    defaultCalendarDate ? { date: defaultCalendarDate, sessionName: defaultCalendarSessionName } : undefined
  );

  // Requested while this profile is shown (e.g. a notification): tab, calendar date, session
  useEffect(() => {
    if (!navRequest) return;
    if (navRequest.tab) setActiveTab(navRequest.tab);
    if (navRequest.date) {
      setCalendarJumpDate(navRequest.date);
      setCalendarAutoOpenSession({ date: navRequest.date, sessionName: navRequest.sessionName });
    }
    onNavRequestHandled?.();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navRequest?.key]);

  // Chat
  const { connections, loading: connectionsLoading, refresh: refreshConnections } = useAthleteConnections();
  const { user: authUser } = useAuth();
  const athleteConnectionName = [athlete.firstName, athlete.lastName].filter(Boolean).join(' ');
  const athleteConnection = connections.find((c) => c.athleteLocalId === athlete.id)
    ?? (athleteConnectionName ? connections.find((c) => c.athleteName === athleteConnectionName) : undefined);
  // Periods from the anamnesis → calendar events (+ upcoming events into the athlete app once connected)
  useAnamnesisCalendarSync(athlete.id, athlete.sex, athleteConnection?.id ?? null);
  const { messages: chatMessages, loading: chatLoading, sendMessage: chatSend, editMessage: chatEdit, markRead: chatMarkRead, unreadCount: chatUnread } = useChat({
    connectionId: athleteConnection?.id ?? null,
    callerRole: 'coach',
  });
  // Several coaches: only the athlete's assigned coaches write, get the badge and mark as read
  // (hooks/useMyAthletes) — the others read along
  const { isMine: isMyAthlete, canWrite: canWriteTo, coachesOf } = useMyAthletes();
  const chatIsMine = isMyAthlete(athlete.id);
  const chatCanWrite = canWriteTo(athlete.id);
  const chatCoachNames = coachesOf(athlete.id).map(c => c.label);
  // Several coaches in this chat: who wrote which message
  const chatSenderNames = useMemo(
    () => chatSenderLabels(chatMessages, { viewer: 'coach', myId: authUser?.id, you: 'You', fallback: 'Coach' }),
    [chatMessages, authUser?.id],
  );
  const [chatDraft, setChatDraft] = useState('');
  const [chatSending, setChatSending] = useState(false);
  const [chatPendingFiles, setChatPendingFiles] = useState<File[]>([]);
  const chatBottomRef = useRef<HTMLDivElement>(null);
  const chatFileInputRef = useRef<HTMLInputElement>(null);
  const chatFieldRef = useRef<HTMLTextAreaElement>(null);
  const focusChatField = useCallback(() => chatFieldRef.current?.focus(), []);
  // Hover a message (or right-click it): reply to it, or edit your own
  const chatReplyEdit = useChatReplyEdit({ setDraft: setChatDraft, sendMessage: chatSend, editMessage: chatEdit, focus: focusChatField });
  const chatAuthorOf = (reply: Parameters<typeof replyAuthorLabel>[0]) =>
    replyAuthorLabel(reply, { myId: authUser?.id, you: 'You', athleteName: athlete.firstName || 'Athlete', coachFallback: 'Coach' });

  const handleChatSend = async () => {
    const hasText = chatDraft.trim().length > 0;
    const hasFiles = chatPendingFiles.length > 0 && !chatReplyEdit.editing;
    if ((!hasText && !hasFiles) || chatSending || !athleteConnection) return;
    setChatSending(true);
    try {
      let attachments: ChatAttachment[] | undefined;
      if (hasFiles) {
        const results = await Promise.all(
          chatPendingFiles.map((f) => uploadChatFile(athleteConnection.id, f))
        );
        attachments = results as ChatAttachment[];
      }
      await chatReplyEdit.send(chatDraft, attachments);
      setChatDraft('');
      setChatPendingFiles([]);
    } catch (e) {
      console.error('[chat] send error', e);
    } finally {
      setChatSending(false);
    }
  };

  // Notes state
  const [newNoteText, setNewNoteText] = useState('');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteText, setEditingNoteText] = useState('');

  // Voice input for notes
  const handleVoiceNoteResult = useCallback(
    (text: string) => setNewNoteText((prev) => (prev ? `${prev} ${text}` : text)),
    []
  );
  const { isListening: isListeningNote, isTranscribing: isTranscribingNote, toggle: toggleNoteMic, isSupported: noteMicSupported } =
    useSpeechInput(handleVoiceNoteResult);

  const { data: parametersData } = useParametersDataV2();

  // Derive all notes (newest-first), appending the legacy `notes` string as the
  // oldest entry until it's been migrated — keeps it visible even after newer
  // notesHistory entries exist, instead of only showing it while history is empty.
  const allNotes = useMemo<AthleteNote[]>(() => {
    const history = athlete.notesHistory ?? [];
    const alreadyMigrated = history.some(n => n.id === '__migrated__');
    if (!alreadyMigrated && athlete.notes) {
      return [...history, { id: '__migrated__', text: athlete.notes, timestamp: athlete.createdAt }];
    }
    return history;
  }, [athlete.notesHistory, athlete.notes, athlete.createdAt]);

  const handleAddNote = () => {
    const text = newNoteText.trim();
    if (!text) return;
    const newEntry: AthleteNote = {
      id: `note-${Date.now()}`,
      text,
      timestamp: new Date().toISOString(),
    };
    onUpdateAthlete({ notesHistory: [newEntry, ...(athlete.notesHistory ?? [])] });
    setNewNoteText('');
  };

  const handleUpdateNote = (id: string, text: string) => {
    const updated = (athlete.notesHistory ?? []).map((n) =>
      n.id === id ? { ...n, text } : n,
    );
    onUpdateAthlete({ notesHistory: updated });
    setEditingNoteId(null);
  };

  const handleDeleteNote = (id: string) => {
    const updated = (athlete.notesHistory ?? []).filter((n) => n.id !== id);
    onUpdateAthlete({
      notesHistory: updated,
      ...(id === '__migrated__' ? { notes: '' } : {}),
    });
  };

  // "Continue with anamnesis" from the Add Athlete dialog: jump to the Anamnesis tab,
  // where AthleteAnamnesisTab opens its "New Anamnesis" dialog on mount.
  useEffect(() => {
    if (openNewAnamnesis) {
      setIsEditing(false);
      setEditedAthlete({});
      setActiveTab('anamnesis');
    }
  }, [openNewAnamnesis, athlete.id]);

  // Editing locks the athlete for other coaches (lib/athleteLock): Edit takes the lock first
  const editGate = useBeginAthleteEdit(athlete.id);
  const lockHolders = useAthleteLockHolders(athlete.id, authUser?.id);
  const { lostTo: profileLostTo } = useAthleteEditSession(athlete.id, 'profile', isEditing);
  // The profile as it was when editing started: only fields changed since then are saved, so
  // nothing someone else changed meanwhile (coaches, groups, notes …) is overwritten
  const editStartRef = useRef<Athlete | null>(null);

  const startEditing = () => {
    // The newest version (another coach may have saved just before) — checked while the lock is taken
    const refreshed = athleteStore.refresh().catch(() => false);
    void editGate.begin('profile', `the profile of ${getAthleteDisplayName(athlete)}`, async () => {
      await refreshed;
      const fresh = athleteStore.getState().data.athletes.find((a) => a.id === athlete.id) ?? athlete;
      editStartRef.current = fresh;
      setEditedAthlete({ ...fresh });
      setIsEditing(true);
    });
  };

  const cancelEditing = () => {
    setEditedAthlete({});
    setIsEditing(false);
  };

  // An owner took over: leave edit mode (the changes can't be saved any more)
  useEffect(() => {
    if (!profileLostTo || !isEditing) return;
    notifyEditTakenOver(profileLostTo);
    setEditedAthlete({});
    setIsEditing(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileLostTo]);

  const saveChanges = () => {
    const updates: Partial<Athlete> = 'billingAddress' in editedAthlete
      ? { ...editedAthlete, billingAddress: normalizeBillingAddress(editedAthlete.billingAddress) }
      : editedAthlete;
    const start = (editStartRef.current ?? athlete) as unknown as Record<string, unknown>;
    const changed = Object.fromEntries(
      Object.entries(updates).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(start[key])),
    ) as Partial<Athlete>;
    if (Object.keys(changed).length > 0) onUpdateAthlete(changed);
    setIsEditing(false);
    setEditedAthlete({});
  };

  const editedBillingAddress: BillingAddress =
    (editedAthlete.billingAddress !== undefined ? editedAthlete.billingAddress : athlete.billingAddress)
    ?? EMPTY_BILLING_ADDRESS;

  const updateBillingAddress = (key: keyof BillingAddress, value: string) => {
    setEditedAthlete((prev) => ({
      ...prev,
      billingAddress: { ...editedBillingAddress, [key]: value },
    }));
  };

  const updateField = <K extends keyof Athlete>(field: K, value: Athlete[K]) => {
    setEditedAthlete((prev) => ({ ...prev, [field]: value }));
  };

  const addToGroup = (groupId: string) => {
    const currentGroups = athlete.groupIds;
    if (!currentGroups.includes(groupId)) {
      onUpdateAthlete({ groupIds: [...currentGroups, groupId] });
    }
  };

  const [newGroupName, setNewGroupName] = useState('');
  /** Creates a group with this athlete in it */
  const createGroupWithAthlete = async () => {
    const name = newGroupName.trim();
    if (!name) return;
    setNewGroupName('');
    try {
      const group = groups.find(g => g.name.trim().toLowerCase() === name.toLowerCase()) ?? await athleteData.createGroup(name);
      addToGroup(group.id);
    } catch (err) {
      console.error('[groups] not created', err); // the store tells the coach
    }
  };

  const removeFromGroup = (groupId: string) => {
    const currentGroups = athlete.groupIds;
    onUpdateAthlete({ groupIds: currentGroups.filter((id) => id !== groupId) });
  };

  const displayValue = <K extends keyof Athlete>(field: K): Athlete[K] =>
    isEditing ? ((editedAthlete[field] !== undefined ? editedAthlete[field] : athlete[field]) as Athlete[K]) : athlete[field];

  const assignedGroups = groups.filter(g => athlete.groupIds.includes(g.id));
  const assignedCoaches = (coaches ?? []).filter(c => athlete.coachIds?.includes(c.userId));
  const availableCoaches = (coaches ?? []).filter(c => !athlete.coachIds?.includes(c.userId));
  const availableGroups = groups.filter(g => !athlete.groupIds.includes(g.id));

  const athleteAge = athlete.birthday
    ? Math.floor(
        (new Date().getTime() - new Date(athlete.birthday).getTime()) /
          (365.25 * 24 * 60 * 60 * 1000)
      )
    : null;

  const displayName = getAthleteDisplayName(athlete);

  return (
    <div className="h-full flex flex-col">
      {editGate.dialog}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-1 min-h-0 flex flex-col">
        {/* Ten tabs: when they don't fit, the bar scrolls on its own — a wider bar made the panel overflow, and clicking a tab on the right then shifted the whole panel sideways */}
        <TabsList data-tour="athlete-tabs" className="mx-1 mt-1 w-fit max-w-[calc(100%-0.5rem)] shrink-0 justify-start overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <TabsTrigger value="profile" className="gap-1.5 px-2.5">
            <User className="h-4 w-4" />
            Profile
          </TabsTrigger>
          <TabsTrigger value="anamnesis" className="gap-1.5 px-2.5">
            <ClipboardList className="h-4 w-4" />
            Anamnesis
          </TabsTrigger>
          <TabsTrigger value="monitoring" className="gap-1.5 px-2.5">
            <Activity className="h-4 w-4" />
            Monitoring
          </TabsTrigger>
          <TabsTrigger value="calendar" className="gap-1.5 px-2.5">
            <Calendar className="h-4 w-4" />
            Calendar
          </TabsTrigger>
          <TabsTrigger value="performance" className="gap-1.5 px-2.5">
            <TrendingUp className="h-4 w-4" />
            Performance
          </TabsTrigger>
          <TabsTrigger value="analysis" className="gap-1.5 px-2.5">
            <BarChart2 className="h-4 w-4" />
            Analysis
          </TabsTrigger>
          <TabsTrigger value="chat" className="gap-1.5 px-2.5 relative">
            <MessageCircle className="h-4 w-4" />
            Chat
            {chatIsMine && chatUnread > 0 && (
              <span className="ml-1 flex h-4 w-4 items-center justify-center rounded-full bg-destructive text-[9px] text-white font-medium">
                {chatUnread}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="services" className="gap-1.5 px-2.5">
            <Receipt className="h-4 w-4" />
            Services
          </TabsTrigger>
          <TabsTrigger value="documents" className="gap-1.5 px-2.5">
            <Files className="h-4 w-4" />
            Documents
          </TabsTrigger>
          <TabsTrigger value="settings" className="gap-1.5 px-2.5">
            <Settings className="h-4 w-4" />
            Settings
          </TabsTrigger>
        </TabsList>
        
        <TabsContent value="profile" className="flex-1 mt-0 min-h-0 overflow-y-auto">
            <div className="space-y-6 p-1 pr-4">
        {/* Core Profile */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-lg">Profile Information</CardTitle>
            <div className="flex gap-2">
              {isEditing ? (
                <>
                  <Button variant="outline" size="sm" onClick={cancelEditing}>
                    <X className="h-4 w-4 mr-1" />
                    Cancel
                  </Button>
                  <Button size="sm" onClick={saveChanges}>
                    <Save className="h-4 w-4 mr-1" />
                    Save
                  </Button>
                </>
              ) : (
                <>
                  <EditingByChip name={lockHolders.get('profile') ?? null} />
                  <Button variant="outline" size="sm" onClick={startEditing} disabled={editGate.busy}>
                    {editGate.busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                    Edit
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={onDeleteAthlete}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Name Fields */}
            <div className="grid md:grid-cols-3 gap-4">
              <div className="space-y-2">
                <Label>First Name</Label>
                {isEditing ? (
                  <Input
                    placeholder="First Name"
                    value={displayValue('firstName')}
                    onChange={(e) => updateField('firstName', e.target.value)}
                  />
                ) : (
                  <p className="text-sm">
                    {athlete.firstName || <span className="text-muted-foreground">Not set</span>}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label>Middle Name</Label>
                {isEditing ? (
                  <Input
                    placeholder="Middle Name (optional)"
                    value={displayValue('middleName') || ''}
                    onChange={(e) => updateField('middleName', e.target.value || null)}
                  />
                ) : (
                  <p className="text-sm">
                    {athlete.middleName || <span className="text-muted-foreground">-</span>}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label>Last Name</Label>
                {isEditing ? (
                  <Input
                    placeholder="Last Name"
                    value={displayValue('lastName')}
                    onChange={(e) => updateField('lastName', e.target.value)}
                  />
                ) : (
                  <p className="text-sm">
                    {athlete.lastName || <span className="text-muted-foreground">Not set</span>}
                  </p>
                )}
              </div>
            </div>

            {/* Other Profile Fields */}
            <div className="grid md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Birthday</Label>
              {isEditing ? (
                <Input
                  type="date"
                  value={displayValue('birthday') || ''}
                  onChange={(e) => updateField('birthday', e.target.value || null)}
                />
              ) : (
                <p className="text-sm">
                  {athlete.birthday ? (
                    <>
                      {format(new Date(athlete.birthday), 'MMM d, yyyy')}
                      {athleteAge !== null && (
                        <span className="text-muted-foreground ml-2">
                          ({athleteAge} years old)
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="text-muted-foreground">Not set</span>
                  )}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Sex</Label>
              {isEditing ? (
                <Select
                  value={displayValue('sex') || ''}
                  onValueChange={(v) => updateField('sex', v as Sex)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select sex" />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(SEX_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <p className="text-sm">
                  {athlete.sex ? (
                    SEX_LABELS[athlete.sex]
                  ) : (
                    <span className="text-muted-foreground">Not set</span>
                  )}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Sport(s)</Label>
              {isEditing ? (
                <SportTagInput
                  value={
                    (editedAthlete.sports !== undefined
                      ? editedAthlete.sports
                      : athlete.sports) ??
                    (athlete.sport ? [athlete.sport] : [])
                  }
                  onChange={(sports) => {
                    updateField('sports', sports);
                    // keep legacy field in sync
                    updateField('sport', sports[0] ?? null);
                  }}
                />
              ) : (
                <p className="text-sm">
                  {(athlete.sports?.length
                    ? athlete.sports
                    : athlete.sport
                      ? [athlete.sport]
                      : []
                  ).join(', ') || (
                    <span className="text-muted-foreground">Not set</span>
                  )}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Team</Label>
              {isEditing ? (
                <Input
                  value={displayValue('team') || ''}
                  onChange={(e) => updateField('team', e.target.value || null)}
                  placeholder="e.g., National Junior Squad"
                />
              ) : (
                <p className="text-sm">
                  {athlete.team || (
                    <span className="text-muted-foreground">Not set</span>
                  )}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Occupation</Label>
              {isEditing ? (
                <Input
                  value={displayValue('occupation') || ''}
                  onChange={(e) => updateField('occupation', e.target.value || null)}
                  placeholder="e.g., Student, Professional"
                />
              ) : (
                <p className="text-sm">
                  {athlete.occupation || (
                    <span className="text-muted-foreground">Not set</span>
                  )}
                </p>
              )}
            </div>

            <div className="space-y-2 md:col-span-2">
              <Label>Daily Activity Level</Label>
              {isEditing ? (
                <Select
                  value={displayValue('dailyActivityLevel') || ''}
                  onValueChange={(v) =>
                    updateField('dailyActivityLevel', v as DailyActivityLevel)
                  }
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select activity level" />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(ACTIVITY_LEVEL_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <p className="text-sm">
                  {athlete.dailyActivityLevel ? (
                    ACTIVITY_LEVEL_LABELS[athlete.dailyActivityLevel]
                  ) : (
                    <span className="text-muted-foreground">Not set</span>
                  )}
                </p>
              )}
            </div>

            <div className="space-y-2 md:col-span-2">
              <Label>Billing Address</Label>
              {isEditing ? (
                <div className="space-y-2">
                  <Input
                    value={editedBillingAddress.street}
                    onChange={(e) => updateBillingAddress('street', e.target.value)}
                    placeholder="Street & Number"
                  />
                  <div className="grid grid-cols-[1fr_2fr_2fr] gap-2">
                    <Input
                      value={editedBillingAddress.postalCode}
                      onChange={(e) => updateBillingAddress('postalCode', e.target.value)}
                      placeholder="Postal Code"
                    />
                    <Input
                      value={editedBillingAddress.city}
                      onChange={(e) => updateBillingAddress('city', e.target.value)}
                      placeholder="City"
                    />
                    <Input
                      value={editedBillingAddress.country}
                      onChange={(e) => updateBillingAddress('country', e.target.value)}
                      placeholder="Country"
                    />
                  </div>
                </div>
              ) : (
                <p className="text-sm">
                  {formatBillingAddress(athlete.billingAddress) || (
                    <span className="text-muted-foreground">Not set</span>
                  )}
                </p>
              )}
            </div>
            </div>

            {/* Notes */}
            <div className="space-y-3 pt-4 border-t">
              <Label>Notes</Label>

              {/* Add new note — always visible */}
              <div className="space-y-2">
                <Textarea
                  value={newNoteText}
                  onChange={(e) => setNewNoteText(e.target.value)}
                  placeholder={isListeningNote ? 'Recording… click "Stop" when done' : isTranscribingNote ? 'Turning speech into text…' : 'Add a note…'}
                  className="min-h-[80px] resize-y"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); handleAddNote(); }
                  }}
                />
                <div className="flex items-center gap-2 justify-end">
                  {noteMicSupported && (
                    <Button
                      type="button"
                      size="sm"
                      variant={isListeningNote ? 'destructive' : 'outline'}
                      onClick={toggleNoteMic}
                      disabled={isTranscribingNote}
                      className={cn('h-8', isListeningNote && 'animate-pulse')}
                      title={isListeningNote ? 'Stop recording' : 'Voice input'}
                    >
                      {isTranscribingNote
                        ? <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Transcribing…</>
                        : isListeningNote
                          ? <><MicOff className="h-3.5 w-3.5 mr-1.5" />Stop</>
                          : <><Mic className="h-3.5 w-3.5 mr-1.5" />Voice</>
                      }
                    </Button>
                  )}
                  <Button
                    size="sm"
                    onClick={handleAddNote}
                    disabled={!newNoteText.trim()}
                    className="h-8"
                  >
                    <Plus className="h-3.5 w-3.5 mr-1.5" />
                    Save note
                  </Button>
                </div>
              </div>

              {/* Notes history */}
              {allNotes.length > 0 ? (
                <div className="space-y-2">
                  {allNotes.map((note) => (
                    <div key={note.id} className="rounded-lg border bg-muted/30 px-3 py-2.5 text-sm">
                      <div className="flex items-center justify-between mb-1">
                        <p className="flex items-center gap-1 text-xs text-muted-foreground">
                          <Clock className="h-3 w-3 flex-shrink-0" />
                          {format(new Date(note.timestamp), 'MMM d, yyyy · HH:mm')}
                          {note.id === '__migrated__' && (
                            <span className="ml-1 italic">(imported)</span>
                          )}
                        </p>
                        {editingNoteId !== note.id && (
                          <div className="flex gap-0.5">
                            <button
                              onClick={() => { setEditingNoteId(note.id); setEditingNoteText(note.text); }}
                              className="p-1 rounded hover:bg-muted-foreground/20 text-muted-foreground hover:text-foreground"
                            >
                              <Save className="h-3 w-3" style={{ display: 'none' }} />
                              <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
                            </button>
                            <button
                              onClick={() => handleDeleteNote(note.id)}
                              className="p-1 rounded hover:bg-muted-foreground/20 text-muted-foreground hover:text-destructive"
                            >
                              <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
                            </button>
                          </div>
                        )}
                      </div>
                      {editingNoteId === note.id ? (
                        <div className="space-y-1.5">
                          <Textarea
                            value={editingNoteText}
                            onChange={(e) => setEditingNoteText(e.target.value)}
                            className="min-h-[72px] resize-y text-sm"
                            autoFocus
                          />
                          <div className="flex gap-1.5 justify-end">
                            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setEditingNoteId(null)}>
                              Cancel
                            </Button>
                            <Button size="sm" className="h-7 text-xs" onClick={() => handleUpdateNote(note.id, editingNoteText)} disabled={!editingNoteText.trim()}>
                              Save
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <p className="whitespace-pre-wrap leading-snug">{note.text}</p>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No notes yet.</p>
              )}
            </div>

            {/* Groups - At Bottom */}
            <div className="space-y-2 pt-4 border-t">
              <Label>Groups</Label>
              <div className="flex flex-wrap gap-2 items-center">
                {assignedGroups.length > 0 ? (
                  assignedGroups.map((group) => (
                    <Badge key={group.id} variant="secondary" className="flex items-center gap-1">
                      {group.name}
                      <button
                        onClick={() => removeFromGroup(group.id)}
                        className="ml-1 hover:bg-muted-foreground/20 rounded-full p-0.5"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))
                ) : (
                  <span className="text-sm text-muted-foreground">No groups</span>
                )}
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="sm" className="h-6 w-6 p-0 rounded-full" aria-label="Add to group">
                      <Plus className="h-3 w-3" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-56 p-2" align="start">
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted-foreground mb-2">Add to group</p>
                      {availableGroups.map((group) => (
                        <Button
                          key={group.id}
                          variant="ghost"
                          size="sm"
                          className="w-full justify-start text-sm h-8"
                          onClick={() => addToGroup(group.id)}
                        >
                          {group.name}
                        </Button>
                      ))}
                      <form className="flex gap-1 pt-1" onSubmit={e => { e.preventDefault(); void createGroupWithAthlete(); }}>
                        <Input
                          value={newGroupName}
                          onChange={e => setNewGroupName(e.target.value)}
                          placeholder="New group"
                          aria-label="New group"
                          className="h-8 text-sm"
                        />
                        <Button type="submit" variant="outline" size="sm" className="h-8 px-2" disabled={!newGroupName.trim()}>Add</Button>
                      </form>
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
            </div>

            {/* Coaches who look after this athlete (organization with several coaches) */}
            {coaches && (
              <div className="space-y-2 pt-4 border-t">
                <Label>Coaches</Label>
                <div className="flex flex-wrap gap-2 items-center">
                  {assignedCoaches.length > 0 ? (
                    assignedCoaches.map((coach) => (
                      <Badge key={coach.userId} variant="secondary" className="flex items-center gap-1">
                        {coach.label}
                        <button
                          onClick={() => onUpdateAthlete({ coachIds: toggledCoachIds(athlete, coach.userId) })}
                          className="ml-1 hover:bg-muted-foreground/20 rounded-full p-0.5"
                          aria-label={`Remove ${coach.label}`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </Badge>
                    ))
                  ) : (
                    <span className="text-sm text-muted-foreground">No coach assigned</span>
                  )}
                  {availableCoaches.length > 0 && (
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="outline" size="sm" className="h-6 w-6 p-0 rounded-full" aria-label="Assign coach">
                          <Plus className="h-3 w-3" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-56 p-2" align="start">
                        <div className="space-y-1">
                          <p className="text-xs font-medium text-muted-foreground mb-2">Assign coach</p>
                          {availableCoaches.map((coach) => (
                            <Button
                              key={coach.userId}
                              variant="ghost"
                              size="sm"
                              className="w-full justify-start text-sm h-8"
                              onClick={() => onUpdateAthlete({ coachIds: toggledCoachIds(athlete, coach.userId) })}
                            >
                              <span className="truncate">{coach.label}</span>
                            </Button>
                          ))}
                        </div>
                      </PopoverContent>
                    </Popover>
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

            </div>
        </TabsContent>

        <TabsContent value="monitoring" forceMount className="flex-1 mt-0 min-h-0 data-[state=inactive]:hidden">
          <AthleteMonitoringTab athlete={athlete} connectionsLoading={connectionsLoading} connection={athleteConnection} onSetupChanged={refreshConnections} />
        </TabsContent>

        <TabsContent value="performance" forceMount className="flex-1 mt-0 min-h-0 flex flex-col data-[state=inactive]:hidden">
          <AthletePerformanceTab athlete={athlete} athleteData={athleteData} connectionsLoading={connectionsLoading} connection={athleteConnection} />
        </TabsContent>

        <TabsContent value="calendar" forceMount className="flex-1 mt-0 px-1 min-h-0 overflow-y-auto data-[state=inactive]:hidden">
          <AthleteCalendarView
            // A fresh calendar for every athlete: nothing of the previous one (plan, app days loading
            // in, sessions being saved) can show — or be saved — in this athlete's calendar
            key={athlete.id}
            athlete={athlete}
            initialDate={calendarJumpDate}
            autoOpenSession={calendarAutoOpenSession}
            onAutoOpenHandled={() => setCalendarAutoOpenSession(undefined)}
            isActive={activeTab === 'calendar'}
          />
        </TabsContent>

        <TabsContent value="documents" className="flex-1 mt-0 min-h-0 overflow-y-auto">
            <AthleteDocumentsTab athleteId={athlete.id} />
        </TabsContent>

        <TabsContent value="services" className="flex-1 mt-0 min-h-0 overflow-y-auto">
          <AthleteServicesTab athlete={athlete} />
        </TabsContent>

        <TabsContent value="anamnesis" className="flex-1 mt-0 min-h-0 flex flex-col p-1 pr-4">
          <AthleteAnamnesisTab
            athlete={athlete}
            autoOpenNew={openNewAnamnesis}
            onAutoOpenHandled={onNewAnamnesisOpened}
            // Through the page's update: it also writes the athlete-app copy of the profile, which
            // would otherwise put the old values back on the next load
            onUpdateAthlete={async (updates) => { await onUpdateAthlete(updates); }}
          />
        </TabsContent>

        <TabsContent value="analysis" forceMount className="flex-1 mt-0 min-h-0 data-[state=inactive]:hidden">
          <AthleteAnalysisTab
            athleteId={athlete.id}
            connectionId=""
            athleteName={[athlete.firstName, athlete.lastName].filter(Boolean).join(' ') || 'Athlete'}
            performanceParameters={athleteData.athletePerformanceParameters.filter(p => p.athleteId === athlete.id)}
            parametersV2={parametersData.parameters}
            connectionsLoading={connectionsLoading}
            connection={athleteConnection}
          />
        </TabsContent>

        <TabsContent value="chat" className="flex-1 mt-0 min-h-0 flex flex-col" onFocus={() => { if (chatCanWrite) void chatMarkRead(); }}>
          {!athleteConnection && connectionsLoading ? (
            // The connections are still loading — not "Not connected" yet
            <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : !athleteConnection ? (
            <div className="flex flex-col items-center justify-center h-full py-12 text-center px-4">
              <MessageCircle className="h-8 w-8 text-muted-foreground mb-3" />
              <p className="text-sm font-medium mb-1">Not connected</p>
              <p className="text-xs text-muted-foreground">This athlete hasn't connected to the app yet. Share their invite code so they can join.</p>
            </div>
          ) : (
            <div className="flex flex-col h-full min-h-0">
              <ScrollArea className="flex-1 px-4 py-2">
                {chatLoading && (
                  <div className="flex justify-center py-6">
                    <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                  </div>
                )}
                {!chatLoading && chatMessages.length === 0 && (
                  <div className="flex flex-col items-center justify-center py-12 text-center">
                    <MessageCircle className="h-7 w-7 text-muted-foreground mb-2" />
                    <p className="text-sm text-muted-foreground">No messages yet. Start the conversation!</p>
                  </div>
                )}
                <div className="space-y-1 py-2">
                  {chatMessages.map((msg) => {
                    const isOwn = msg.senderRole === 'coach';
                    return (
                      <div key={msg.id} data-chat-msg={msg.id} className={`flex flex-col ${isOwn ? 'items-end' : 'items-start'}`}>
                        <ChatSenderName name={chatSenderNames.get(msg.id)} isOwn={isOwn} />
                        {(msg.messageType === 'exercise_comment' || msg.messageType === 'session_note') && msg.reference && (
                          <button
                            onClick={() => {
                              if (msg.reference?.date) {
                                setCalendarJumpDate(msg.reference.date);
                                setCalendarAutoOpenSession({ date: msg.reference.date, sessionName: msg.reference.sessionName });
                              }
                              setActiveTab('calendar');
                            }}
                            className={`text-xs px-2 py-0.5 rounded-full mb-0.5 max-w-[80%] text-left hover:opacity-80 active:opacity-60 transition-opacity underline-offset-2 hover:underline ${msg.messageType === 'session_note' ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300' : (isOwn ? 'bg-primary/10 text-primary' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300')}`}
                          >
                            {msg.messageType === 'session_note' ? '📝' : '📎'}{' '}
                            {[msg.reference.exerciseName, msg.reference.sectionName, msg.reference.sessionName, msg.reference.date ? format(parseISO(msg.reference.date + 'T12:00:00'), 'd MMM yyyy') : undefined].filter(Boolean).join(' · ')}
                          </button>
                        )}
                        {msg.reference?.quote && <ChatQuote quote={msg.reference.quote} isOwn={isOwn} />}
                        {msg.reference?.replyTo && (
                          <ChatReplyQuote reply={msg.reference.replyTo} author={chatAuthorOf(msg.reference.replyTo)} isOwn={isOwn} />
                        )}
                        <ChatMessageMenu
                          isOwn={isOwn}
                          canEdit={chatCanWrite && msg.senderAuthUserId === authUser?.id && !!msg.content}
                          text={msg.content}
                          onReply={chatCanWrite && (athleteConnection?.chatEnabled ?? true) ? () => chatReplyEdit.startReply(msg) : undefined}
                          onEdit={() => chatReplyEdit.startEdit(msg)}
                          disabled={msg.id.startsWith('optimistic-')}
                        >
                          <div className={`flex min-w-0 flex-col ${isOwn ? 'items-end' : 'items-start'}`}>
                            {msg.content && (
                              <div className={`max-w-full px-3 py-2 rounded-2xl text-sm break-words whitespace-pre-wrap ${isOwn ? 'bg-primary text-primary-foreground rounded-br-sm' : 'bg-muted text-foreground rounded-bl-sm'}`}>
                                {msg.content}
                              </div>
                            )}
                            {msg.attachments?.map((att, i) => (
                              <ChatAttachmentDisplay key={i} attachment={att} isOwn={isOwn} />
                            ))}
                          </div>
                        </ChatMessageMenu>
                        <span className="text-[10px] text-muted-foreground mt-0.5 px-1">
                          {format(parseISO(msg.createdAt), isToday(parseISO(msg.createdAt)) ? 'HH:mm' : 'dd MMM, HH:mm')}<EditedMark reference={msg.reference} />
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div ref={chatBottomRef} />
              </ScrollArea>
              {!chatCanWrite ? (
                <ChatAssignedOnlyNote text={chatCoachNames.length === 0
                  ? `No coach is assigned to ${displayName} yet — assign one under Profile → Coaches to write here.`
                  : `Only ${joinNames(chatCoachNames, 'and')} write with ${displayName}.`} />
              ) : (athleteConnection?.chatEnabled ?? true) ? (
              // pr-20: the round AI Advisor button (bottom right) would cover Send
              <div className="shrink-0 border-t py-3 pl-4 pr-20">
                {chatReplyEdit.editing ? (
                  <ChatComposerContext mode="edit" text={chatReplyEdit.editing.content} onCancel={chatReplyEdit.cancel} />
                ) : chatReplyEdit.replyTo && (
                  <ChatComposerContext mode="reply" author={chatAuthorOf(chatReplyEdit.replyTo)} text={chatReplyEdit.replyTo.text} onCancel={chatReplyEdit.cancel} />
                )}
                {/* Pending file chips */}
                {chatPendingFiles.length > 0 && !chatReplyEdit.editing && (
                  <div className="flex flex-wrap gap-1 mb-2">
                    {chatPendingFiles.map((file, i) => (
                      <div key={i} className="flex items-center gap-1 bg-muted rounded-full px-2 py-0.5 text-xs text-foreground">
                        {file.type.startsWith('image/') ? <ImageIcon className="h-3 w-3" /> : file.type.startsWith('video/') ? <Film className="h-3 w-3" /> : <FileText className="h-3 w-3" />}
                        <span className="max-w-[100px] truncate">{file.name}</span>
                        <button type="button" onClick={() => setChatPendingFiles((prev) => prev.filter((_, j) => j !== i))} className="ml-0.5 hover:text-destructive">
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex items-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-10 w-10 shrink-0"
                    onClick={() => chatFileInputRef.current?.click()}
                    disabled={chatSending || !!chatReplyEdit.editing}
                    aria-label="Attach file"
                  >
                    <Paperclip className="h-4 w-4" />
                  </Button>
                  <input
                    ref={chatFileInputRef}
                    type="file"
                    className="hidden"
                    multiple
                    accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt"
                    onChange={(e) => {
                      setChatPendingFiles((prev) => [...prev, ...Array.from(e.target.files ?? [])]);
                      e.target.value = '';
                    }}
                  />
                  <Textarea
                    ref={chatFieldRef}
                    value={chatDraft}
                    onChange={(e) => setChatDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleChatSend();
                      } else if (e.key === 'Escape' && (chatReplyEdit.editing || chatReplyEdit.replyTo)) {
                        chatReplyEdit.cancel();
                      }
                    }}
                    placeholder={`Message ${athlete.firstName ?? athlete.id}…`}
                    rows={1}
                    className="flex-1 resize-none min-h-[40px] max-h-[120px] text-sm py-2"
                  />
                  <Button
                    size="icon"
                    onClick={handleChatSend}
                    disabled={(!chatDraft.trim() && (chatPendingFiles.length === 0 || !!chatReplyEdit.editing)) || chatSending}
                    className="h-10 w-10 shrink-0"
                    aria-label={chatReplyEdit.editing ? 'Save' : 'Send'}
                  >
                    {chatSending ? <Loader2 className="h-4 w-4 animate-spin" /> : chatReplyEdit.editing ? <Check className="h-4 w-4" /> : <Send className="h-4 w-4" />}
                  </Button>
                </div>
              </div>
              ) : (
              <div className="shrink-0 border-t px-4 py-4 bg-amber-50 dark:bg-amber-950/30">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                      Messaging is disabled for this athlete
                    </p>
                    <p className="text-xs text-amber-600 dark:text-amber-400 mt-0.5">
                      Enable it in the Settings tab so messages reach them.
                    </p>
                  </div>
                </div>
              </div>
              )}
            </div>
          )}
        </TabsContent>

        <TabsContent value="settings" tabIndex={-1} className="flex-1 mt-0 min-h-0 overflow-y-auto" ref={settingsScrollRef}>
            <AthleteSettingsTab athlete={athlete} onUpdateAthlete={onUpdateAthlete} />
        </TabsContent>
      </Tabs>

      {/* AI Analysis Assistant — lives outside tabs so state persists across tab switches */}
      <AthleteAnalysisAIDrawer
        athleteId={athlete.id}
        performanceParameters={athleteData.athletePerformanceParameters.filter(p => p.athleteId === athlete.id)}
        parametersV2={parametersData.parameters}
      />
    </div>
  );
}