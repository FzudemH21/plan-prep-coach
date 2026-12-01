/**
 * ExerciseMenu — the "⋯" button on an exercise while logging (athlete app + coach-mobile logging).
 * The rarely used actions sit here instead of as separate buttons on every exercise card. Each
 * caller decides which: the athlete app keeps comment and − / + Set visible and only puts history
 * and adjust in here; coach-mobile logging puts all of them in here.
 */
import { MoreHorizontal, History, MessageSquare, ArrowUpDown, Plus, Minus } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

interface ExerciseMenuLabels {
  history: string;
  comment: string;
  adjust: string;
  addSet: string;
  removeSet: string;
}

const DEFAULT_LABELS: ExerciseMenuLabels = {
  history: 'Exercise history',
  comment: 'Comment',
  adjust: 'Adjust exercise',
  addSet: 'Add set',
  removeSet: 'Remove set',
};

export function ExerciseMenu({
  onHistory,
  onComment,
  onAdjust,
  onAddSet,
  onRemoveSet,
  canRemoveSet = true,
  labels,
}: {
  onHistory?: () => void;
  onComment?: () => void;
  onAdjust?: () => void;
  onAddSet?: () => void;
  onRemoveSet?: () => void;
  canRemoveSet?: boolean;
  labels?: Partial<ExerciseMenuLabels>;
}) {
  const l = { ...DEFAULT_LABELS, ...labels };
  const hasInfo = !!(onHistory || onComment || onAdjust);
  const hasSets = !!(onAddSet || onRemoveSet);
  if (!hasInfo && !hasSets) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="w-11 h-11 -my-2 -mr-2 shrink-0 rounded-full flex items-center justify-center text-muted-foreground hover:bg-muted active:bg-muted/80 transition-colors"
          aria-label="More"
        >
          <MoreHorizontal className="h-5 w-5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {onHistory && (
          <DropdownMenuItem className="min-h-[44px] text-sm" onSelect={onHistory}>
            <History className="h-4 w-4 mr-2" />{l.history}
          </DropdownMenuItem>
        )}
        {onComment && (
          <DropdownMenuItem className="min-h-[44px] text-sm" onSelect={onComment}>
            <MessageSquare className="h-4 w-4 mr-2" />{l.comment}
          </DropdownMenuItem>
        )}
        {onAdjust && (
          <DropdownMenuItem className="min-h-[44px] text-sm" onSelect={onAdjust}>
            <ArrowUpDown className="h-4 w-4 mr-2" />{l.adjust}
          </DropdownMenuItem>
        )}
        {hasInfo && hasSets && <DropdownMenuSeparator />}
        {onAddSet && (
          <DropdownMenuItem className="min-h-[44px] text-sm" onSelect={onAddSet}>
            <Plus className="h-4 w-4 mr-2" />{l.addSet}
          </DropdownMenuItem>
        )}
        {onRemoveSet && (
          <DropdownMenuItem className="min-h-[44px] text-sm" disabled={!canRemoveSet} onSelect={onRemoveSet}>
            <Minus className="h-4 w-4 mr-2" />{l.removeSet}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Thin bar: share of the session's sets that are done (replaces the "12 / 30 sets done" line) */
export function SetsProgressBar({ done, total }: { done: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return (
    <div
      className="h-1.5 rounded-full bg-muted overflow-hidden"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      aria-label={`${done} of ${total} sets done`}
      title={`${done} / ${total} sets`}
    >
      <div className="h-full bg-primary rounded-full transition-all duration-300" style={{ width: `${pct}%` }} />
    </div>
  );
}
