/**
 * AthleteOverview — Performance → Overview: the coach puts together the values that matter for this
 * athlete as cards. Every athlete has their own; only coaches see it.
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GripVertical, Hash, LayoutGrid, LineChart, Loader2, Pencil, Plus, Printer, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { AthleteConnection } from '@/hooks/useAthleteConnections';
import { useDataScope } from '@/hooks/useDataScope';
import { useTileDrag } from '@/hooks/useTileDrag';
import { useOverviewCards, type CardOptionGroup } from '@/hooks/useOverviewCards';
import { cn } from '@/lib/utils';
import type { AthleteBiometric, AthletePerformanceParameter, BiometricDefinition, ParameterValue } from '@/types/athlete';
import type { ParameterV2 } from '@/types/parametersV2';
import type { CardSource, OverviewCard } from '@/utils/overviewCards';
import { OverviewCardView } from './OverviewCardView';

const PrintOverviewDialog = lazy(() => import('./PrintOverviewDialog'));

function AddCard({ options, loading, onAdd }: { options: CardOptionGroup[]; loading: boolean; onAdd: (source: CardSource) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="flex min-h-[120px] items-center justify-center gap-2 rounded-xl border-2 border-dashed text-sm text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground">
          <Plus className="h-4 w-4" /> Add card
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search tests, exercises, check-in…" />
          <CommandList>
            <CommandEmpty>{loading ? 'Loading…' : 'Nothing found.'}</CommandEmpty>
            {options.map(g => (
              <CommandGroup key={g.label} heading={g.label}>
                {g.options.map(o => (
                  <CommandItem key={o.key} value={`${o.label} ${o.key}`} onSelect={() => { onAdd(o.source); setOpen(false); }}>{o.label}</CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Saved when leaving the field, not with every key */
function GoalInput({ value, automatic, onChange }: { value: string; automatic?: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = () => { if (text.trim() !== value) onChange(text.trim()); };
  return (
    <Input value={text} onChange={e => setText(e.target.value)} onBlur={save} onKeyDown={e => { if (e.key === 'Enter') save(); }}
      aria-label="Goal" placeholder={automatic ? `Goal ${automatic}` : 'Goal'} title={automatic ? 'From the scheduled test — type your own to change it' : undefined}
      className="h-7 min-w-0 flex-1 text-xs" />
  );
}

export function AthleteOverview({ athleteId, athleteName, connection, parameters, tracked, biometrics, reported, cards, setCards, cardsLoading, onOpen }: {
  athleteId: string;
  athleteName: string;
  connection: AthleteConnection | undefined;
  parameters: ParameterV2[];
  tracked: AthletePerformanceParameter[];
  biometrics: { ab: AthleteBiometric; def: BiometricDefinition }[];
  reported: Map<string, ParameterValue[]>;
  cards: OverviewCard[];
  setCards: (update: (prev: OverviewCard[]) => OverviewCard[]) => void;
  cardsLoading: boolean;
  /** Opens the full history of a value */
  onOpen: (source: CardSource) => void;
}) {
  const { canEdit } = useDataScope('athletes');
  const [editing, setEditing] = useState(false);
  const [printing, setPrinting] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const { cardData, options, optionsLoading, metricOptions, metricOption, choiceOfOption } = useOverviewCards({
    athleteId, connection, parameters, tracked, biometrics, reported, cards, choosing: editing,
  });

  const change = (id: string, patch: Partial<OverviewCard>) => setCards(prev => prev.map(c => (c.id === id ? { ...c, ...patch } : c)));
  const move = (id: string, to: number) => setCards(prev => {
    const from = prev.findIndex(c => c.id === id);
    if (from < 0 || to < 0 || to >= prev.length || from === to) return prev;
    const next = [...prev];
    next.splice(to, 0, ...next.splice(from, 1));
    return next;
  });
  const { drag, ghostRef, onHandleDown } = useTileDrag({
    ids: cards.map(c => c.id),
    grid,
    scroller,
    // Cards another coach added in the meantime stay, at the end
    onDrop: order => setCards(prev => {
      const place = (c: OverviewCard) => { const i = order.indexOf(c.id); return i < 0 ? order.length : i; };
      return [...prev].sort((x, y) => place(x) - place(y));
    }),
  });
  const shown = drag ? drag.order.flatMap(id => cards.find(c => c.id === id) ?? []) : cards;
  const dragged = drag && cards.find(c => c.id === drag.id);
  const draggedData = dragged && cardData(dragged);
  const add = (source: CardSource) => setCards(prev => [...prev, { id: `card-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, source }]);

  if (cards.length === 0 && !editing) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-muted-foreground">
        {cardsLoading ? <Loader2 className="h-6 w-6 animate-spin" /> : (
          <>
            <LayoutGrid className="h-10 w-10 opacity-30" />
            <p className="text-sm font-medium">No overview yet</p>
            {canEdit && <Button size="sm" className="gap-1.5" onClick={() => setEditing(true)}><Plus className="h-4 w-4" /> Create overview</Button>}
          </>
        )}
      </div>
    );
  }

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto p-4">
      <div className="mb-3 flex justify-end gap-2">
        {!editing && (
          <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs" onClick={() => setPrinting(true)}><Printer className="h-3.5 w-3.5" /> Print</Button>
        )}
        {canEdit && (
          <Button variant={editing ? 'default' : 'outline'} size="sm" className="h-8 gap-1.5 text-xs" onClick={() => setEditing(e => !e)}>
            {editing ? 'Done' : <><Pencil className="h-3.5 w-3.5" /> Edit</>}
          </Button>
        )}
      </div>
      <div ref={grid} className={cn('relative grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-3', drag && '[&_svg]:pointer-events-none')}>
        {shown.map((card, index) => {
          const data = cardData(card);
          const s = card.source;
          const automatic = data && data !== 'loading' && !card.goal ? data.goals.map(g => g.text).join(' / ') : undefined;
          return (
            <div key={card.id} data-tile={card.id}
              className={cn('relative flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4', drag?.id === card.id && 'border-dashed border-primary/50 opacity-40')}>
              {canEdit && (
                <button type="button" aria-label={`Move card ${index + 1} (arrow keys)`} title="Drag to move" onPointerDown={e => onHandleDown(e, card.id)}
                  onKeyDown={e => {
                    const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0;
                    if (step) { e.preventDefault(); move(card.id, index + step); }
                  }}
                  className="absolute right-1.5 top-2.5 cursor-grab touch-none rounded-md p-1.5 text-muted-foreground/70 hover:bg-muted hover:text-foreground">
                  <GripVertical className="h-4 w-4" />
                </button>
              )}
              {data === 'loading' ? <Loader2 className="m-auto h-5 w-5 animate-spin text-muted-foreground" />
                : data === null ? <p className="pr-6 text-sm text-muted-foreground">This value is no longer tracked for {athleteName}.</p>
                : <OverviewCardView data={data} numberOnly={card.numberOnly} onOpen={!editing && s.type !== 'wellness' && s.type !== 'checkin' ? () => onOpen(s) : undefined} />}
              {editing && (
                <div className="mt-auto space-y-2 border-t pt-2">
                  {s.type === 'exercise' && metricOptions(s.name).length > 0 && (
                    <Select value={metricOption(s.metric, s.aggregation)} onValueChange={v => change(card.id, { source: { ...s, ...choiceOfOption(v) } })}>
                      <SelectTrigger className="h-7 text-xs" aria-label="Value"><SelectValue /></SelectTrigger>
                      <SelectContent>{metricOptions(s.name).map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
                    </Select>
                  )}
                  <div className="flex items-center gap-1">
                    <GoalInput value={card.goal ?? ''} automatic={automatic} onChange={goal => change(card.id, { goal: goal || undefined })} />
                    <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" title={card.numberOnly ? 'Show the chart' : 'Show only the number'}
                      onClick={() => change(card.id, { numberOnly: card.numberOnly ? undefined : true })}>
                      {card.numberOnly ? <LineChart className="h-3.5 w-3.5" /> : <Hash className="h-3.5 w-3.5" />}
                    </Button>
                    <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 hover:text-destructive" title="Remove card"
                      onClick={() => setCards(prev => prev.filter(c => c.id !== card.id))}>
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {editing && <AddCard options={options} loading={optionsLoading} onAdd={add} />}
      </div>
      {drag && dragged && draggedData && draggedData !== 'loading' && createPortal(
        <div ref={ghostRef} aria-hidden style={{ width: drag.width, minHeight: drag.height }}
          className="pointer-events-none fixed left-0 top-0 z-50 flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-xl ring-2 ring-primary/30">
          <GripVertical className="absolute right-3 top-4 h-4 w-4" />
          <OverviewCardView data={draggedData} numberOnly={dragged.numberOnly} />
        </div>, document.body,
      )}
      {printing && (
        <Suspense fallback={null}>
          <PrintOverviewDialog athleteName={athleteName} cards={cards} cardData={cardData} onClose={() => setPrinting(false)} />
        </Suspense>
      )}
    </div>
  );
}
