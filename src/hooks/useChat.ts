/**
 * useChat
 *
 * Real-time 1:1 chat between coach and athlete, keyed by athlete_connections.id.
 * Works for both sides — role is determined by callerRole prop.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/useAuth';

export type SenderRole = 'coach' | 'athlete';
export type MessageType = 'text' | 'exercise_comment' | 'session_note';

export interface MessageReference {
  exerciseName?: string;
  sectionName?: string;
  sessionName?: string;
  date?: string; // yyyy-MM-dd
  /** The athlete's comment a coach reply answers — shown quoted above the reply */
  quote?: string;
  /** The chat message this one answers (reply) */
  replyTo?: ChatReplyRef;
  /** When the writer last changed the text */
  editedAt?: string;
}

/** The message a reply answers — who wrote it and an excerpt (shown above the reply, tap to jump to it) */
export interface ChatReplyRef {
  id: string;
  senderRole: SenderRole;
  senderAuthUserId: string;
  senderName?: string;
  text: string;
}

export interface ChatAttachment {
  name: string;
  type: 'image' | 'video' | 'document';
  mimeType: string;
  path: string; // storage path relative to documents bucket
  size: number; // bytes
}

export interface ChatMessage {
  id: string;
  connectionId: string;
  senderRole: SenderRole;
  senderAuthUserId: string;
  /** The coach's name, filled by the database (organizations: several coaches in one chat) */
  senderName?: string | null;
  content: string;
  messageType: MessageType;
  reference?: MessageReference;
  attachments?: ChatAttachment[];
  readByCoachAt: string | null;
  readByAthleteAt: string | null;
  createdAt: string;
}

function rowToMessage(row: Record<string, unknown>): ChatMessage {
  return {
    id: row.id as string,
    connectionId: row.connection_id as string,
    senderRole: row.sender_role as SenderRole,
    senderAuthUserId: row.sender_auth_user_id as string,
    senderName: (row.sender_name as string | null | undefined) ?? null,
    content: row.content as string,
    messageType: (row.message_type as MessageType) ?? 'text',
    reference: row.reference as MessageReference | undefined,
    attachments: (row.attachments as ChatAttachment[] | null) ?? undefined,
    readByCoachAt: row.read_by_coach_at as string | null,
    readByAthleteAt: row.read_by_athlete_at as string | null,
    createdAt: row.created_at as string,
  };
}

interface UseChatOptions {
  connectionId: string | null;
  callerRole: SenderRole;
}

export function useChat({ connectionId, callerRole }: UseChatOptions) {
  const { user } = useAuth();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // Loading until the first fetch is done (when there is something to fetch) — lists show a spinner, not "nothing here"
  const [loading, setLoading] = useState(!!connectionId);
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = messages;

  // ── Load history ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!connectionId) { setLoading(false); return; }
    if (!user) return;

    let cancelled = false;
    setLoading(true);

    supabase
      .from('chat_messages')
      .select('*')
      .eq('connection_id', connectionId)
      .order('created_at', { ascending: true })
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) { console.error('[useChat] load error', error); }
        setMessages((data ?? []).map(rowToMessage));
        setLoading(false);
      });

    return () => { cancelled = true; };
  }, [connectionId, user]);

  // ── Realtime subscription ───────────────────────────────────────────────────
  useEffect(() => {
    if (!connectionId || !user) return;

    const channel = supabase
      .channel(`chat:${connectionId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'chat_messages',
          filter: `connection_id=eq.${connectionId}`,
        },
        (payload) => {
          const newMsg = rowToMessage(payload.new as Record<string, unknown>);
          setMessages((prev) => {
            // deduplicate by id
            if (prev.some((m) => m.id === newMsg.id)) return prev;
            return [...prev, newMsg];
          });
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'chat_messages',
          filter: `connection_id=eq.${connectionId}`,
        },
        (payload) => {
          // An edited message (or one marked as read) — the new version in place of the old
          const changed = rowToMessage(payload.new as Record<string, unknown>);
          setMessages((prev) => (prev.some((m) => m.id === changed.id)
            ? prev.map((m) => (m.id === changed.id ? changed : m))
            : prev));
        }
      )
      .subscribe();

    channelRef.current = channel;

    return () => {
      supabase.removeChannel(channel);
      channelRef.current = null;
    };
  }, [connectionId, user]);

  // ── Safety net next to realtime ─────────────────────────────────────────────
  // Every 5 s while the chat is visible (and at once when the app comes back to the front): the
  // messages newer than the newest one shown — so a live conversation never waits for a reload,
  // even when the realtime connection dropped.
  useEffect(() => {
    if (!connectionId || !user || loading) return;
    let cancelled = false;
    let busy = false;
    const poll = async () => {
      if (busy || document.visibilityState !== 'visible') return;
      busy = true;
      try {
        const shown = messagesRef.current.filter(m => !m.id.startsWith('optimistic-'));
        const newest = shown.reduce((a, m) => (m.createdAt > a ? m.createdAt : a), '');
        let query = supabase.from('chat_messages').select('*').eq('connection_id', connectionId).order('created_at', { ascending: true });
        if (newest) query = query.gt('created_at', newest);
        const { data, error } = await query;
        if (cancelled || error || !data || data.length === 0) return;
        const fresh = (data as Record<string, unknown>[]).map(rowToMessage);
        setMessages(prev => {
          const ids = new Set(prev.map(m => m.id));
          // A message of mine still being sent shows as its optimistic copy — not twice
          const sending = prev.some(m => m.id.startsWith('optimistic-'));
          const add = fresh.filter(m => !ids.has(m.id) && !(sending && m.senderAuthUserId === user.id));
          return add.length === 0 ? prev : [...prev, ...add].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        });
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => { void poll(); }, 5000);
    const onFront = () => { if (document.visibilityState === 'visible') void poll(); };
    document.addEventListener('visibilitychange', onFront);
    window.addEventListener('focus', onFront);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onFront);
      window.removeEventListener('focus', onFront);
    };
  }, [connectionId, user, loading]);

  // ── Mark messages as read ───────────────────────────────────────────────────
  const markRead = useCallback(async () => {
    if (!connectionId || !user) return;
    const col = callerRole === 'coach' ? 'read_by_coach_at' : 'read_by_athlete_at';
    const now = new Date().toISOString();
    await supabase
      .from('chat_messages')
      .update({ [col]: now })
      .eq('connection_id', connectionId)
      .is(col, null)
      .neq('sender_auth_user_id', user.id); // only mark the OTHER person's messages
    setMessages((prev) =>
      prev.map((m) =>
        m.senderAuthUserId !== user.id && !m[callerRole === 'coach' ? 'readByCoachAt' : 'readByAthleteAt']
          ? { ...m, [callerRole === 'coach' ? 'readByCoachAt' : 'readByAthleteAt']: now }
          : m
      )
    );
  }, [connectionId, user, callerRole]);

  // ── Send a message ──────────────────────────────────────────────────────────
  const sendMessage = useCallback(
    async (
      content: string,
      opts?: { messageType?: MessageType; reference?: MessageReference; attachments?: ChatAttachment[] }
    ) => {
      const hasText = content.trim().length > 0;
      const hasAttachments = (opts?.attachments?.length ?? 0) > 0;
      if (!connectionId || !user || (!hasText && !hasAttachments)) return;

      // Optimistic update — show message immediately while DB write is in flight
      const optimisticId = `optimistic-${Date.now()}`;
      const optimisticMsg: ChatMessage = {
        id: optimisticId,
        connectionId,
        senderRole: callerRole,
        senderAuthUserId: user.id,
        content: content.trim(),
        messageType: opts?.messageType ?? 'text',
        reference: opts?.reference,
        attachments: opts?.attachments,
        readByCoachAt: null,
        readByAthleteAt: null,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimisticMsg]);

      const row = {
        connection_id: connectionId,
        sender_role: callerRole,
        sender_auth_user_id: user.id,
        content: content.trim(),
        message_type: opts?.messageType ?? 'text',
        reference: opts?.reference ?? null,
        attachments: opts?.attachments ?? null,
      };

      const { data, error } = await supabase
        .from('chat_messages')
        .insert(row)
        .select()
        .single();

      if (error) {
        console.error('[useChat] send error', error);
        // Remove optimistic message on failure
        setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
        throw error;
      }

      // Replace optimistic message with the real one from DB
      if (data) {
        const realMsg = rowToMessage(data as Record<string, unknown>);
        setMessages((prev) =>
          prev.map((m) => (m.id === optimisticId ? realMsg : m))
        );
      }
    },
    [connectionId, user, callerRole]
  );

  // ── Edit one of my messages ─────────────────────────────────────────────────
  // The text changes in place; reference.editedAt marks it "edited". Only the writer can (the
  // database keeps everyone else's changes out — migrations/20261209_chat_edit.sql).
  const editMessage = useCallback(
    async (id: string, content: string) => {
      const text = content.trim();
      const before = messagesRef.current.find((m) => m.id === id);
      if (!user || !before || before.senderAuthUserId !== user.id || id.startsWith('optimistic-')) return;
      if (!text && !(before.attachments?.length)) return;
      if (text === before.content) return;
      const reference: MessageReference = { ...(before.reference ?? {}), editedAt: new Date().toISOString() };
      setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, content: text, reference } : m)));
      const { data, error } = await supabase
        .from('chat_messages')
        .update({ content: text, reference })
        .eq('id', id)
        .eq('sender_auth_user_id', user.id)
        .select()
        .single();
      if (error || !data) {
        console.error('[useChat] edit error', error);
        setMessages((prev) => prev.map((m) => (m.id === id ? before : m)));
        throw error ?? new Error('Message not changed');
      }
      const saved = rowToMessage(data as Record<string, unknown>);
      setMessages((prev) => prev.map((m) => (m.id === id ? saved : m)));
    },
    [user]
  );

  // ── Unread count (messages FROM the other side that haven't been read) ──────
  const unreadCount = messages.filter((m) => {
    if (m.senderRole === callerRole) return false; // own messages
    const readAt = callerRole === 'coach' ? m.readByCoachAt : m.readByAthleteAt;
    return !readAt;
  }).length;

  return { messages, loading, sendMessage, editMessage, markRead, unreadCount };
}

// ── useUnreadCounts ─────────────────────────────────────────────────────────
// Lightweight hook that returns unread counts across ALL connections for the
// coach, without subscribing to full message history.

export interface ConnectionUnread {
  connectionId: string;
  count: number;
}

export function useUnreadCounts(
  connectionIds: string[],
  callerRole: SenderRole
) {
  const { user } = useAuth();
  const [counts, setCounts] = useState<Map<string, number>>(new Map());

  const load = useCallback(async () => {
    if (!user || connectionIds.length === 0) return;
    const col = callerRole === 'coach' ? 'read_by_coach_at' : 'read_by_athlete_at';
    const { data, error } = await supabase
      .from('chat_messages')
      .select('connection_id')
      .in('connection_id', connectionIds)
      .is(col, null)
      .neq('sender_role', callerRole);

    if (error) return;
    const map = new Map<string, number>();
    for (const row of data ?? []) {
      const cid = row.connection_id as string;
      map.set(cid, (map.get(cid) ?? 0) + 1);
    }
    setCounts(map);
  }, [user, connectionIds, callerRole]);

  useEffect(() => {
    load();
    // Re-poll every 5 s while visible (and at once when the app comes back to the front) —
    // lightweight, avoids subscribing N channels
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 5_000);
    const onFront = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onFront);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onFront);
    };
  }, [load]);

  const totalUnread = Array.from(counts.values()).reduce((a, b) => a + b, 0);

  return { counts, totalUnread, reload: load };
}
