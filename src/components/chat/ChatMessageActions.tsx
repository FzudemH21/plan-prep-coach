/**
 * Reply to and edit chat messages (all three chats: athlete app, coach mobile, coach desktop).
 *
 * - ChatMessageMenu: wraps a message. Hold it (touch), right-click it, or use the small arrow that
 *   shows on hover → Reply · Copy · Edit (Edit only on your own messages).
 * - ChatReplyQuote: the message a reply answers, shown above it — tap to jump to it.
 * - ChatComposerContext: above the message field while replying or editing, with ✕ to cancel.
 * The state behind it: hooks/useChatReplyEdit.
 */
import { useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Copy, CornerUpLeft, Pencil, X } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import type { ChatReplyRef } from '@/hooks/useChat';
import { jumpToChatMessage } from '@/hooks/useChatReplyEdit';

const HOLD_MS = 450;

export function ChatMessageMenu({
  isOwn, canEdit, text, onReply, onEdit, disabled, children,
}: {
  isOwn: boolean;
  /** Own message with text, already saved */
  canEdit: boolean;
  text: string;
  onReply?: () => void;
  onEdit?: () => void;
  /** Optimistic copies (still being sent) have no menu */
  disabled?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const hold = useRef<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const cancelHold = () => {
    if (hold.current !== null) window.clearTimeout(hold.current);
    hold.current = null;
  };
  const hasActions = !disabled && (!!onReply || (canEdit && !!onEdit) || !!text);
  if (!hasActions) return <>{children}</>;

  return (
    <div
      className={cn(
        'group/msg relative flex max-w-[85%] items-center gap-1',
        isOwn ? 'flex-row-reverse self-end' : 'self-start',
        // A held message shouldn't start a text selection or the phone's own menu
        'select-none [-webkit-touch-callout:none] md:select-text',
      )}
      onContextMenu={(e) => { e.preventDefault(); setOpen(true); }}
      onTouchStart={(e) => {
        const t = e.touches[0];
        start.current = { x: t.clientX, y: t.clientY };
        cancelHold();
        hold.current = window.setTimeout(() => {
          hold.current = null;
          navigator.vibrate?.(10);
          setOpen(true);
        }, HOLD_MS);
      }}
      onTouchMove={(e) => {
        const t = e.touches[0];
        if (start.current && Math.hypot(t.clientX - start.current.x, t.clientY - start.current.y) > 8) cancelHold();
      }}
      onTouchEnd={cancelHold}
      onTouchCancel={cancelHold}
    >
      {children}
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Message options"
            className={cn(
              'shrink-0 rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground',
              // Shows on hover (mouse); on touch the message is held instead
              'opacity-0 focus-visible:opacity-100 md:group-hover/msg:opacity-100',
              open && 'opacity-100',
            )}
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={isOwn ? 'end' : 'start'} className="min-w-[150px]">
          {onReply && (
            <DropdownMenuItem onSelect={onReply} className="min-h-[40px] gap-2">
              <CornerUpLeft className="h-4 w-4" /> Reply
            </DropdownMenuItem>
          )}
          {text && (
            <DropdownMenuItem onSelect={() => { void navigator.clipboard?.writeText(text); }} className="min-h-[40px] gap-2">
              <Copy className="h-4 w-4" /> Copy
            </DropdownMenuItem>
          )}
          {canEdit && onEdit && (
            <DropdownMenuItem onSelect={onEdit} className="min-h-[40px] gap-2">
              <Pencil className="h-4 w-4" /> Edit
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function ChatReplyQuote({ reply, author, isOwn }: { reply: ChatReplyRef; author: string; isOwn: boolean }) {
  return (
    <button
      type="button"
      onClick={() => jumpToChatMessage(reply.id)}
      className={cn(
        'mb-0.5 max-w-[75%] rounded-md border-l-2 bg-muted/60 px-2 py-1 text-left text-xs hover:bg-muted active:bg-muted',
        isOwn ? 'self-end border-primary/60' : 'self-start border-muted-foreground/40',
      )}
    >
      <span className="block font-medium text-foreground/80">{author}</span>
      <span className="line-clamp-2 whitespace-pre-wrap break-words text-muted-foreground">{reply.text || '…'}</span>
    </button>
  );
}

export function ChatComposerContext({
  mode, author, text, onCancel,
}: {
  mode: 'reply' | 'edit';
  /** Reply: who wrote the message answered */
  author?: string;
  text: string;
  onCancel: () => void;
}) {
  return (
    <div className="mb-2 flex items-start gap-2 rounded-md border-l-2 border-primary bg-muted/60 py-1 pl-2 pr-1">
      {mode === 'reply'
        ? <CornerUpLeft className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
        : <Pencil className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />}
      <div className="min-w-0 flex-1 text-xs">
        <span className="block font-medium text-primary">{mode === 'reply' ? `Reply to ${author ?? ''}` : 'Edit message'}</span>
        <span className="block truncate text-muted-foreground">{text || '…'}</span>
      </div>
      <button
        type="button"
        onClick={onCancel}
        aria-label={mode === 'reply' ? 'Cancel reply' : 'Cancel editing'}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted active:bg-muted"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

/** "edited" next to the time of a changed message */
export function EditedMark({ reference }: { reference?: { editedAt?: string } }) {
  if (!reference?.editedAt) return null;
  return <span> · edited</span>;
}
