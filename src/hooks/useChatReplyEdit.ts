/**
 * Reply / edit state of a chat's message field (components/chat/ChatMessageActions shows it).
 */
import { useCallback, useState } from 'react';
import type { ChatAttachment, ChatMessage, ChatReplyRef, MessageReference } from '@/hooks/useChat';

/**
 * Reply / edit state of a chat's message field. `send` sends the draft as a reply (when one is
 * chosen) or saves the edit; the page keeps its own draft and attachments.
 */
export function useChatReplyEdit({ setDraft, sendMessage, editMessage, focus }: {
  setDraft: (text: string) => void;
  sendMessage: (content: string, opts?: { reference?: MessageReference; attachments?: ChatAttachment[] }) => Promise<void>;
  editMessage: (id: string, content: string) => Promise<void>;
  focus?: () => void;
}) {
  const [replyTo, setReplyTo] = useState<ChatReplyRef | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const startReply = useCallback((msg: ChatMessage) => {
    if (editing) setDraft('');
    setEditing(null);
    setReplyTo(replyRefOf(msg));
    focus?.();
  }, [editing, setDraft, focus]);
  const startEdit = useCallback((msg: ChatMessage) => {
    setReplyTo(null);
    setEditing(msg);
    setDraft(msg.content);
    focus?.();
  }, [setDraft, focus]);
  const cancel = useCallback(() => {
    if (editing) setDraft('');
    setReplyTo(null);
    setEditing(null);
  }, [editing, setDraft]);
  /** Sends (or saves the edit); throws when it fails — the draft then stays */
  const send = useCallback(async (draft: string, attachments?: ChatAttachment[]) => {
    if (editing) {
      await editMessage(editing.id, draft);
      setEditing(null);
      return;
    }
    await sendMessage(draft, { attachments, ...(replyTo ? { reference: { replyTo } } : {}) });
    setReplyTo(null);
  }, [editing, replyTo, sendMessage, editMessage]);
  return { replyTo, editing, startReply, startEdit, cancel, send };
}

/** What a reply keeps of the message it answers (a short excerpt — the original stays where it is) */
export function replyRefOf(msg: ChatMessage): ChatReplyRef {
  const text = msg.content.trim() || (msg.attachments?.length ? `📎 ${msg.attachments[0].name}` : '');
  return {
    id: msg.id,
    senderRole: msg.senderRole,
    senderAuthUserId: msg.senderAuthUserId,
    ...(msg.senderName ? { senderName: msg.senderName } : {}),
    text: text.length > 200 ? `${text.slice(0, 199)}…` : text,
  };
}

/** Who wrote the message a reply answers, as the viewer calls them */
export function replyAuthorLabel(
  reply: ChatReplyRef,
  opts: { myId: string | null | undefined; you: string; athleteName: string; coachFallback: string },
): string {
  if (reply.senderAuthUserId === opts.myId) return opts.you;
  if (reply.senderRole === 'athlete') return opts.athleteName;
  return reply.senderName?.trim() || opts.coachFallback;
}

/** Scrolls to a message and lights it up briefly */
export function jumpToChatMessage(id: string) {
  const el = document.querySelector<HTMLElement>(`[data-chat-msg="${CSS.escape(id)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('chat-msg-flash');
  window.setTimeout(() => el.classList.remove('chat-msg-flash'), 1200);
}
