/**
 * PrintOverviewDialog — the overview as a PDF: choose and order the cards, add text blocks, preview,
 * download. Only for this print; the overview itself stays as it is.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { DragDropContext, Draggable, Droppable } from '@hello-pangea/dnd';
import { pdf } from '@react-pdf/renderer';
import { format } from 'date-fns';
import { createPortal } from 'react-dom';
import { Download, GripVertical, Loader2, Plus, X } from 'lucide-react';
import { OverviewPDF, type OverviewPdfItem } from '@/components/pdf/OverviewPDF';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useCoachProfile } from '@/hooks/useCoachProfile';
import { useOrgBranding } from '@/hooks/useOrgBranding';
import type { CardData, Lang, OverviewCard } from '@/utils/overviewCards';

type Item = { id: string; on: boolean; card: OverviewCard } | { id: string; text: string };

export default function PrintOverviewDialog({ athleteName, cards, cardData, onClose }: {
  athleteName: string;
  cards: OverviewCard[];
  cardData: (card: OverviewCard, lang?: Lang) => CardData | null | 'loading';
  onClose: () => void;
}) {
  const { branding, businessName } = useOrgBranding();
  const { profile } = useCoachProfile();
  const [lang, setLang] = useState<Lang>('en');
  const [items, setItems] = useState<Item[]>(() => cards.map(card => ({ id: card.id, on: true, card })));
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [working, setWorking] = useState(true);

  const pdfItems = items.flatMap((item): OverviewPdfItem[] => {
    if ('text' in item) return item.text.trim() ? [{ kind: 'text', text: item.text.trim() }] : [];
    const data = item.on ? cardData(item.card, lang) : null;
    return data && data !== 'loading' ? [{ kind: 'card', data, numberOnly: item.card.numberOnly }] : [];
  });
  // Only a real change makes a new PDF — compared by content: the data is worked out anew with every render
  const content = JSON.stringify([lang, athleteName, pdfItems, businessName, branding, profile?.name]);
  const doc = useMemo(() => (
    <OverviewPDF lang={lang} athleteName={athleteName} coachName={profile?.name} branding={{ ...branding, businessName }} items={pdfItems} />
  ), [content]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let cancelled = false;
    setWorking(true);
    const timer = setTimeout(() => {
      pdf(doc).toBlob().then(blob => {
        if (cancelled) return;
        setUrl(URL.createObjectURL(blob));
        setFailed(false);
      }).catch(err => {
        console.error('[overview] PDF error', err);
        if (!cancelled) setFailed(true);
      }).finally(() => { if (!cancelled) setWorking(false); });
    }, 700);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [doc]);
  // The preview before stays visible until the next one is drawn, then it is released
  const [shownUrl, setShownUrl] = useState<string | null>(null);
  const urls = useRef(new Set<string>());
  const drawn = (next: string) => setTimeout(() => setShownUrl(next), 400); // the PDF viewer needs a moment after loading
  useEffect(() => {
    if (url) urls.current.add(url);
    for (const old of urls.current) if (old !== url && old !== shownUrl) { URL.revokeObjectURL(old); urls.current.delete(old); }
  }, [url, shownUrl]);
  useEffect(() => { const all = urls.current; return () => all.forEach(u => URL.revokeObjectURL(u)); }, []);

  const newText = useRef<string | null>(null);
  const addText = () => {
    const id = `text-${Date.now()}`;
    newText.current = id;
    setItems(prev => [...prev, { id, text: '' }]);
  };
  const cardItems = items.filter((i): i is Extract<Item, { card: OverviewCard }> => 'card' in i);
  const allOn = cardItems.every(i => i.on);

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="flex h-[90vh] max-w-6xl flex-col gap-3">
        <DialogHeader>
          <DialogTitle>Print overview</DialogTitle>
          <DialogDescription className="sr-only">Choose the cards of the PDF. The overview itself stays as it is.</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 gap-4">
          <div className="flex w-72 shrink-0 flex-col gap-2">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 pl-7 text-xs text-muted-foreground">
                <Checkbox checked={allOn} onCheckedChange={() => setItems(prev => prev.map(i => ('card' in i ? { ...i, on: !allOn } : i)))} /> All
              </label>
              <div className="flex rounded-md border p-0.5" role="group" aria-label="Language of the PDF">
                {(['en', 'de'] as const).map(l => (
                  <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)}
                    className={`rounded px-2 py-0.5 text-xs font-medium ${lang === l ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                    {l.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
            <DragDropContext onDragEnd={({ source, destination }) => {
              if (!destination) return;
              setItems(prev => { const next = [...prev]; next.splice(destination.index, 0, ...next.splice(source.index, 1)); return next; });
            }}>
              <Droppable droppableId="print-items">
                {drop => (
                  <div ref={drop.innerRef} {...drop.droppableProps} className="min-h-0 flex-1 overflow-y-auto">
                    {items.map((item, index) => {
                      const data = 'card' in item ? cardData(item.card, lang) : null;
                      return (
                        <Draggable key={item.id} draggableId={item.id} index={index}>
                          {(drag, state) => {
                            const row = (
                              <div ref={drag.innerRef} {...drag.draggableProps} className="mb-1.5 flex items-start gap-2 rounded-lg border bg-card p-2">
                                <span {...drag.dragHandleProps} aria-label="Move" className="mt-0.5 cursor-grab text-muted-foreground"><GripVertical className="h-4 w-4" /></span>
                                {'card' in item ? (
                                  <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
                                    <Checkbox className="mt-0.5" checked={item.on} onCheckedChange={on => setItems(prev => prev.map(i => (i.id === item.id ? { ...i, on: on === true } as Item : i)))} />
                                    <span className="min-w-0 text-sm leading-snug">
                                      {data && data !== 'loading' ? data.title : 'No longer tracked'}
                                      {data && data !== 'loading' && data.detail && <span className="block text-xs text-muted-foreground">{data.detail}</span>}
                                    </span>
                                  </label>
                                ) : (
                                  <>
                                    <Textarea value={item.text} rows={3} placeholder="Text" aria-label="Text block" className="min-h-0 text-sm" autoFocus={newText.current === item.id}
                                      onChange={e => setItems(prev => prev.map(i => (i.id === item.id ? { id: i.id, text: e.target.value } : i)))} />
                                    <button type="button" aria-label="Remove text" className="mt-0.5 text-muted-foreground hover:text-destructive"
                                      onClick={() => setItems(prev => prev.filter(i => i.id !== item.id))}><X className="h-4 w-4" /></button>
                                  </>
                                )}
                              </div>
                            );
                            // Inside the (moved) dialog a dragged row would sit next to the pointer
                            return state.isDragging ? createPortal(row, document.body) : row;
                          }}
                        </Draggable>
                      );
                    })}
                    {drop.placeholder}
                    <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-xs" onClick={addText}><Plus className="h-3.5 w-3.5" /> Add text</Button>
                  </div>
                )}
              </Droppable>
            </DragDropContext>
            <Button asChild={!!url && !working && !failed} disabled={!url || working || failed} className="gap-1.5">
              {url && !working && !failed
                ? <a href={url} download={`${lang === 'de' ? 'Leistungsuebersicht' : 'Performance_overview'}_${athleteName.replace(/[^\p{L}\p{N}]+/gu, '_')}_${format(new Date(), 'yyyy-MM-dd')}.pdf`}><Download className="h-4 w-4" /> Download PDF</a>
                : <span className="flex items-center gap-1.5">{failed ? <Download className="h-4 w-4" /> : <Loader2 className="h-4 w-4 animate-spin" />} Download PDF</span>}
            </Button>
          </div>
          <div className="relative min-w-0 flex-1 overflow-hidden rounded-lg border bg-muted">
            {[...new Set([shownUrl, url])].map(u => u && (
              <iframe key={u} src={`${u}#toolbar=0&navpanes=0&view=FitH`} title="Preview" onLoad={() => { if (u !== shownUrl) drawn(u); }}
                aria-hidden={u !== shownUrl && !!shownUrl} className={`absolute inset-0 h-full w-full ${u === shownUrl ? 'z-10' : 'z-0'}`} />
            ))}
            {failed && <p className="absolute inset-x-0 top-1/2 z-20 mx-auto w-fit rounded-md bg-background px-3 py-2 text-center text-sm text-destructive">The PDF couldn't be created. Reload the page and try again.</p>}
            {!url && !failed && <Loader2 className="absolute left-1/2 top-1/2 h-6 w-6 animate-spin text-muted-foreground" />}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
