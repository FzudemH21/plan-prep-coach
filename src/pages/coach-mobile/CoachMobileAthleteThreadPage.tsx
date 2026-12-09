import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { format, parseISO, isToday, isYesterday } from 'date-fns';
import {
  Send, MessageCircle, Loader2, ChevronLeft,
  Paperclip, X, FileText, ImageIcon, Film, AlertTriangle, Check,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import { useAthleteConnections } from '@/hooks/useAthleteConnections';
import { useChat } from '@/hooks/useChat';
import type { ChatAttachment } from '@/hooks/useChat';
import { useAuth } from '@/hooks/useAuth';
import { uploadChatFile } from '@/lib/storage';
import { ChatAttachmentDisplay } from '@/components/chat/ChatAttachmentDisplay';
import { useTranslation } from 'react-i18next';
import { ChatQuote } from '@/components/chat/ChatQuote';
import { ChatAssignedOnlyNote, ChatSenderName, chatSenderLabels, joinNames } from '@/components/chat/ChatSenderName';
import { useMyAthletes } from '@/hooks/useMyAthletes';
import { ChatComposerContext, ChatMessageMenu, ChatReplyQuote, EditedMark } from '@/components/chat/ChatMessageActions';
import { replyAuthorLabel, useChatReplyEdit } from '@/hooks/useChatReplyEdit';

function formatMessageDate(iso: string): string {
  const d = parseISO(iso);
  if (isToday(d)) return format(d, 'HH:mm');
  if (isYesterday(d)) return `Yesterday ${format(d, 'HH:mm')}`;
  return format(d, 'dd MMM, HH:mm');
}

function dayLabel(iso: string): string {
  const d = parseISO(iso);
  if (isToday(d)) return 'Today';
  if (isYesterday(d)) return 'Yesterday';
  return format(d, 'EEEE, d MMMM');
}

function fileIcon(file: File) {
  if (file.type.startsWith('image/')) return <ImageIcon className="h-3 w-3" />;
  if (file.type.startsWith('video/')) return <Film className="h-3 w-3" />;
  return <FileText className="h-3 w-3" />;
}

export default function CoachMobileAthleteThreadPage() {
  const { t } = useTranslation();
  const { athleteId } = useParams<{ athleteId: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { connections, loading: connLoading } = useAthleteConnections();

  const conn = connections.find((c) => c.athleteLocalId === athleteId);
  const connectionId = conn?.id ?? null;
  const athleteName = conn?.athleteName ?? 'Athlete';
  const chatEnabled = conn?.chatEnabled ?? true;

  const { messages, loading, sendMessage, editMessage, markRead } = useChat({
    connectionId,
    callerRole: 'coach',
  });
  // Several coaches in this chat: who wrote which message
  const senderNames = useMemo(
    () => chatSenderLabels(messages, { viewer: 'coach', myId: user?.id, you: t('coachMobile.messages.you'), fallback: t('coachMobile.messages.coach') }),
    [messages, user?.id, t],
  );

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const focusField = useCallback(() => textareaRef.current?.focus(), []);
  // Hold a message: reply to it, or edit your own
  const replyEdit = useChatReplyEdit({ setDraft, sendMessage, editMessage, focus: focusField });
  const authorOf = (reply: Parameters<typeof replyAuthorLabel>[0]) =>
    replyAuthorLabel(reply, { myId: user?.id, you: t('coachMobile.messages.you'), athleteName, coachFallback: t('coachMobile.messages.coach') });

  // Scroll to bottom when a new message arrives (not when one is edited or marked as read)
  const lastMessageId = messages[messages.length - 1]?.id;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [lastMessageId]);

  // Several coaches: only the athlete's assigned coaches write and mark as read (hooks/useMyAthletes)
  const { canWrite: canWriteTo, coachesOf } = useMyAthletes();
  const canWrite = canWriteTo(athleteId);
  const coachNames = coachesOf(athleteId).map(c => c.label);
  useEffect(() => {
    if (!loading && connectionId && canWrite) markRead();
  }, [loading, connectionId, markRead, canWrite]);

  const handleSend = async () => {
    const hasText = draft.trim().length > 0;
    const hasFiles = pendingFiles.length > 0 && !replyEdit.editing;
    if ((!hasText && !hasFiles) || sending || !connectionId) return;
    setSending(true);
    try {
      let attachments: ChatAttachment[] | undefined;
      if (hasFiles) {
        const results = await Promise.all(pendingFiles.map((f) => uploadChatFile(connectionId, f)));
        attachments = results as ChatAttachment[];
      }
      await replyEdit.send(draft, attachments);
      setDraft('');
      setPendingFiles([]);
      textareaRef.current?.focus();
    } catch {
      // silent
    } finally {
      setSending(false);
    }
  };

  // Enter adds a new line (phone keyboard) — messages are only sent with the Send button.
  // The field grows with its text up to its max height, then scrolls.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    setPendingFiles((prev) => [...prev, ...files]);
    e.target.value = '';
  };

  // Group messages by day for date separators
  const grouped: { day: string; msgs: typeof messages }[] = [];
  for (const msg of messages) {
    const day = msg.createdAt.slice(0, 10);
    const last = grouped[grouped.length - 1];
    if (last && last.day === day) last.msgs.push(msg);
    else grouped.push({ day, msgs: [msg] });
  }

  if (connLoading) {
    return (
      <div className="flex items-center justify-center h-full py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!conn || !conn.athleteAuthUserId) {
    return (
      <div className="flex flex-col h-full">
        <div className="flex items-center gap-2 px-4 py-3 border-b shrink-0">
          <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => navigate(-1)}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <p className="text-sm font-semibold">{athleteName}</p>
        </div>
        <div className="flex flex-col items-center justify-center flex-1 py-20 px-4 text-center">
          <div className="w-14 h-14 rounded-2xl bg-primary/10 flex items-center justify-center mb-4">
            <MessageCircle className="h-7 w-7 text-primary" />
          </div>
          <h2 className="text-base font-semibold mb-1">{t('coachMobile.messages.notConnected')}</h2>
          <p className="text-sm text-muted-foreground">
            {t('coachMobile.messages.notConnectedDesc')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-2 px-4 py-3 border-b shrink-0">
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => navigate(-1)}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div>
          <p className="text-sm font-semibold leading-tight">{athleteName}</p>
          <p className="text-xs text-muted-foreground">{t('coachMobile.messages.athleteLabel')}</p>
        </div>
      </div>

      {/* Message list */}
      <ScrollArea className="flex-1 px-3 py-2">
        {loading && (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        )}
        {!loading && messages.length === 0 && (
          <div className="flex flex-col items-center justify-center py-16 text-center px-4">
            <MessageCircle className="h-8 w-8 text-muted-foreground mb-2" />
            <p className="text-sm text-muted-foreground">{t('coachMobile.messages.noMessages')}</p>
          </div>
        )}
        {grouped.map(({ day, msgs }) => (
          <div key={day}>
            <div className="flex items-center gap-2 my-3">
              <div className="flex-1 h-px bg-border" />
              <span className="text-xs text-muted-foreground shrink-0">{dayLabel(day + 'T12:00:00')}</span>
              <div className="flex-1 h-px bg-border" />
            </div>
            <div className="space-y-1">
              {msgs.map((msg) => {
                const isOwn = msg.senderRole === 'coach';
                return (
                  <div key={msg.id} data-chat-msg={msg.id} className={cn('flex flex-col', isOwn ? 'items-end' : 'items-start')}>
                    <ChatSenderName name={senderNames.get(msg.id)} isOwn={isOwn} />
                    {(msg.messageType === 'exercise_comment' || msg.messageType === 'session_note') && msg.reference && (
                      <span
                        className={cn(
                          'text-xs px-2 py-0.5 rounded-full mb-0.5 max-w-[80%] text-left',
                          msg.messageType === 'session_note'
                            ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300 self-start'
                            : (isOwn
                              ? 'bg-primary/10 text-primary self-end'
                              : 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300 self-start')
                        )}
                      >
                        {msg.messageType === 'session_note' ? '📝' : '📎'}{' '}
                        {[
                          msg.reference.exerciseName,
                          msg.reference.sectionName,
                          msg.reference.sessionName,
                          msg.reference.date
                            ? format(parseISO(msg.reference.date + 'T12:00:00'), 'd MMM yyyy')
                            : undefined,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    )}
                    {msg.reference?.quote && <ChatQuote quote={msg.reference.quote} isOwn={isOwn} />}
                    {msg.reference?.replyTo && (
                      <ChatReplyQuote reply={msg.reference.replyTo} author={authorOf(msg.reference.replyTo)} isOwn={isOwn} />
                    )}
                    <ChatMessageMenu
                      isOwn={isOwn}
                      canEdit={canWrite && msg.senderAuthUserId === user?.id && !!msg.content}
                      text={msg.content}
                      onReply={canWrite && chatEnabled ? () => replyEdit.startReply(msg) : undefined}
                      onEdit={() => replyEdit.startEdit(msg)}
                      disabled={msg.id.startsWith('optimistic-')}
                    >
                      <div className={cn('flex min-w-0 flex-col', isOwn ? 'items-end' : 'items-start')}>
                        {msg.content && (
                          <div
                            className={cn(
                              'max-w-full px-3 py-2 rounded-2xl text-sm break-words whitespace-pre-wrap',
                              isOwn
                                ? 'bg-primary text-primary-foreground rounded-br-sm'
                                : 'bg-muted text-foreground rounded-bl-sm'
                            )}
                          >
                            {msg.content}
                          </div>
                        )}
                        {msg.attachments?.map((att, i) => (
                          <ChatAttachmentDisplay key={i} attachment={att} isOwn={isOwn} />
                        ))}
                      </div>
                    </ChatMessageMenu>
                    <span className="text-[10px] text-muted-foreground mt-0.5 px-1">
                      {formatMessageDate(msg.createdAt)}<EditedMark reference={msg.reference} />
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </ScrollArea>

      {/* Input bar or disabled notice */}
      {!canWrite ? (
        <ChatAssignedOnlyNote text={coachNames.length === 0
          ? t('coachMobile.messages.noCoachAssigned', { name: athleteName })
          : t('coachMobile.messages.assignedOnly', { coaches: joinNames(coachNames, t('coachMobile.messages.and')), name: athleteName })} />
      ) : chatEnabled ? (
        <div className="shrink-0 border-t px-3 py-2 bg-background">
          {replyEdit.editing ? (
            <ChatComposerContext mode="edit" text={replyEdit.editing.content} onCancel={replyEdit.cancel} />
          ) : replyEdit.replyTo && (
            <ChatComposerContext mode="reply" author={authorOf(replyEdit.replyTo)} text={replyEdit.replyTo.text} onCancel={replyEdit.cancel} />
          )}
          {pendingFiles.length > 0 && !replyEdit.editing && (
            <div className="flex flex-wrap gap-1 mb-2">
              {pendingFiles.map((file, i) => (
                <div
                  key={i}
                  className="flex items-center gap-1 bg-muted rounded-full px-2 py-0.5 text-xs text-foreground"
                >
                  {fileIcon(file)}
                  <span className="max-w-[80px] truncate">{file.name}</span>
                  <button
                    type="button"
                    onClick={() => setPendingFiles((prev) => prev.filter((_, j) => j !== i))}
                    className="ml-0.5 hover:text-destructive"
                  >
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
              onClick={() => fileInputRef.current?.click()}
              disabled={sending || !!replyEdit.editing}
              aria-label="Attach file"
            >
              <Paperclip className="h-4 w-4" />
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              multiple
              accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt"
              onChange={handleFileChange}
            />
            <Textarea
              ref={textareaRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={t('coachMobile.messages.messagePlaceholder', { name: athleteName })}
              rows={1}
              enterKeyHint="enter"
              // 16px text: iOS Safari zooms into inputs with smaller text when they're focused
              className="flex-1 resize-none min-h-[40px] max-h-[120px] text-base py-2"
            />
            <Button
              size="icon"
              onClick={handleSend}
              disabled={(!draft.trim() && (pendingFiles.length === 0 || !!replyEdit.editing)) || sending}
              className="h-10 w-10 shrink-0"
              aria-label={replyEdit.editing ? 'Save' : 'Send'}
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : replyEdit.editing ? <Check className="h-4 w-4" /> : <Send className="h-4 w-4" />}
            </Button>
          </div>
        </div>
      ) : (
        <div className="shrink-0 border-t px-4 py-4 bg-amber-50 dark:bg-amber-950/30">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                {t('coachMobile.messages.messagingDisabled', { name: athleteName })}
              </p>
              <p className="text-xs text-amber-600 dark:text-amber-400 mt-0.5">
                {t('coachMobile.messages.messagingDisabledDesc')}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
