/**
 * TestResultDialog — athlete app: enter a test result (value, note, photos / videos).
 * Used by the Plan and Today tabs.
 */
import { cn } from '@/lib/utils';
import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Paperclip, X } from 'lucide-react';
import type { AthleteCalendarEvent } from '@/hooks/useAthleteApp';
import { MAX_ATTACHMENT_BYTES, uploadTestAttachments } from '@/utils/athleteUploads';
import type { TestResultRow } from '@/hooks/useAthleteTestResults';
import type { GroupedTest } from '@/utils/sideTests';

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export interface TestResultTarget {
  /** A test done on both sides comes as one (ev.sides): one field per side */
  ev: GroupedTest<AthleteCalendarEvent>;
  /** yyyy-MM-dd the test is scheduled on */
  date: string;
}

export function TestResultDialog({
  target,
  existing,
  existingSides,
  connectionId,
  lastValueLabel,
  submitTestResult,
  updateTestResult,
  onSaved,
  onClose,
}: {
  target: TestResultTarget | null;
  /** The result already entered for this test — the dialog then edits it */
  existing: TestResultRow | null;
  /** A test on both sides: the results already entered per side */
  existingSides?: { L: TestResultRow | null; R: TestResultRow | null };
  connectionId: string | undefined;
  lastValueLabel: string | null;
  submitTestResult: (parameterId: string, value: string, recordedAt: string, note?: string, attachments?: string[], scheduledFor?: string) => Promise<{ id: string | null; attachmentsSaved: boolean }>;
  updateTestResult: (id: string, fields: { value: string; recordedAt: string; note?: string; attachments?: string[] }) => Promise<void>;
  onSaved: (row: TestResultRow) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState('');
  // A test on both sides: one value per side (value is not used then)
  const [valueL, setValueL] = useState('');
  const [valueR, setValueR] = useState('');
  const [note, setNote] = useState('');
  // Date the test was done — the scheduled day by default, changeable if entered late / done another day
  const [date, setDate] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  // Fresh form for every test opened (pre-filled when editing)
  useEffect(() => {
    const first = existing ?? existingSides?.L ?? existingSides?.R ?? null;
    setValue(existing?.value ?? '');
    setValueL(existingSides?.L?.value ?? '');
    setValueR(existingSides?.R?.value ?? '');
    setNote(first?.note ?? '');
    setDate(first ? first.recordedAt.slice(0, 10) : target?.date ?? '');
    setFiles([]);
    setFileError(null);
    setSaveError(null);
    setSaved(false);
  }, [target?.ev.id, target?.date, existing?.id, existingSides?.L?.id, existingSides?.R?.id]);

  const ev = target?.ev;
  const sides = ev?.sides;
  const hasValue = sides ? !!(valueL.trim() || valueR.trim()) : !!value.trim();
  const editing = sides ? !!(existingSides?.L || existingSides?.R) : !!existing;

  /** Saves one value: changes the result already entered, else adds one */
  const saveOne = async (
    parameterId: string, val: string, prior: TestResultRow | null, recordedAt: string, uploaded: string[],
  ): Promise<{ row: TestResultRow; attachmentsSaved: boolean }> => {
    const noteText = note.trim() || undefined;
    if (prior) {
      const attachments = uploaded.length > 0 ? [...prior.attachments, ...uploaded] : undefined;
      await updateTestResult(prior.id, { value: val, recordedAt, note: noteText, attachments });
      return { row: { ...prior, value: val, recordedAt, note: noteText ?? null, attachments: attachments ?? prior.attachments }, attachmentsSaved: true };
    }
    const { id, attachmentsSaved } = await submitTestResult(parameterId, val, recordedAt, noteText, uploaded, target!.date);
    return {
      row: { id: id ?? `local-${Date.now()}-${parameterId}`, parameterId, value: val, recordedAt, note: noteText ?? null,
        attachments: attachmentsSaved ? uploaded : [], scheduledFor: target!.date },
      attachmentsSaved,
    };
  };

  const handleSave = async () => {
    if (!target || !hasValue || !target.ev.parameterId) return;
    const parameterId = target.ev.parameterId;
    const resultDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : target.date;
    setSaving(true);
    setSaveError(null);
    try {
      const recordedAt = new Date(`${resultDate}T12:00:00`).toISOString();
      // Photos / videos first; a failed upload doesn't block saving the result itself
      let uploaded: string[] = [];
      let failed: string[] = [];
      if (files.length > 0 && connectionId) {
        ({ paths: uploaded, failed } = await uploadTestAttachments(connectionId, parameterId, files));
      }

      if (sides) {
        // Each side its own result (same date, note and attachments)
        let attachmentsLost = false;
        for (const [side, val] of [['L', valueL.trim()], ['R', valueR.trim()]] as const) {
          const sideEv = sides[side];
          if (!val || !sideEv.parameterId) continue;
          const { row, attachmentsSaved } = await saveOne(sideEv.parameterId, val, existingSides?.[side] ?? null, recordedAt, uploaded);
          if (uploaded.length > 0 && !attachmentsSaved) attachmentsLost = true;
          onSaved(row);
        }
        if (attachmentsLost) failed = files.map(f => f.name);
        setSaved(true);
        if (failed.length > 0) {
          setFileError(`Result saved, but ${failed.length === 1 ? 'this file' : 'these files'} couldn't be attached: ${failed.join(', ')}`);
        } else {
          setTimeout(onClose, 1200);
        }
        return;
      }

      let row: TestResultRow;
      if (existing) {
        const attachments = uploaded.length > 0 ? [...existing.attachments, ...uploaded] : undefined;
        await updateTestResult(existing.id, { value: value.trim(), recordedAt, note: note.trim() || undefined, attachments });
        row = { ...existing, value: value.trim(), recordedAt, note: note.trim() || null, attachments: attachments ?? existing.attachments };
      } else {
        const { id, attachmentsSaved } = await submitTestResult(
          parameterId, value.trim(), recordedAt, note.trim() || undefined, uploaded, target.date,
        );
        if (uploaded.length > 0 && !attachmentsSaved) failed = files.map(f => f.name);
        row = {
          id: id ?? `local-${Date.now()}`,
          parameterId,
          value: value.trim(),
          recordedAt,
          note: note.trim() || null,
          attachments: attachmentsSaved ? uploaded : [],
          scheduledFor: target.date,
        };
      }
      onSaved(row);
      setSaved(true);
      if (failed.length > 0) {
        setFileError(`Result saved, but ${failed.length === 1 ? 'this file' : 'these files'} couldn't be attached: ${failed.join(', ')}`);
      } else {
        setTimeout(onClose, 1200);
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save the result. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  /** The input matches the measure: a scale, own levels, pass / fail — or a number */
  const renderInput = (val: string, setVal: (v: string) => void, autoFocus: boolean) => (
    ev?.measure?.kind === 'scale' ? (
      <div className="space-y-1.5">
        <div className="grid grid-cols-6 gap-1.5">
          {Array.from({ length: (ev.measure.scaleMax ?? 10) - (ev.measure.scaleMin ?? 0) + 1 }, (_, i) => String((ev.measure?.scaleMin ?? 0) + i)).map(n => (
            <button key={n} type="button" onClick={() => setVal(n)}
              className={cn('h-11 rounded-lg border text-base font-medium tabular-nums active:scale-95',
                val === n ? 'bg-primary text-primary-foreground border-primary' : 'bg-background border-input')}>
              {n}
            </button>
          ))}
        </div>
        {(ev.measure.scaleMinLabel || ev.measure.scaleMaxLabel) && (
          <p className="text-xs text-muted-foreground">
            {ev.measure.scaleMin ?? 0} = {ev.measure.scaleMinLabel || '—'} · {ev.measure.scaleMax ?? 10} = {ev.measure.scaleMaxLabel || '—'}
          </p>
        )}
      </div>
    ) : ev?.measure?.kind === 'levels' || ev?.measure?.kind === 'passFail' ? (
      <div className="space-y-1.5">
        {(ev.measure.kind === 'levels' ? (ev.measure.levels ?? []) : ['Passed', 'Not passed']).map(level => (
          <button key={level} type="button" onClick={() => setVal(level)}
            className={cn('w-full min-h-[44px] rounded-lg border px-3 text-left text-sm font-medium active:scale-[0.98]',
              val === level ? 'bg-primary text-primary-foreground border-primary' : 'bg-background border-input')}>
            {level}
          </button>
        ))}
      </div>
    ) : (
      <Input
        type="number"
        inputMode="decimal"
        placeholder="Enter value…"
        value={val}
        onChange={e => setVal(e.target.value)}
        className="text-base h-11"
        autoFocus={autoFocus}
      />
    )
  );

  return (
    <Dialog open={!!target} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="w-[calc(100vw-32px)] max-w-[400px] rounded-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-base">{editing ? `Edit result · ${ev?.title ?? ''}` : ev?.title ?? 'Enter result'}</DialogTitle>
          {(ev?.targetValue || lastValueLabel) && (
            <DialogDescription className="space-y-0.5">
              {ev?.targetValue && (
                <span className="block">Goal: {ev.targetValue}{ev.unit ? ` ${ev.unit}` : ''}</span>
              )}
              {lastValueLabel && <span className="block">Last value: {lastValueLabel}</span>}
            </DialogDescription>
          )}
        </DialogHeader>

        <div className="space-y-4 mt-1">
          {sides ? (
            // One field per side
            <div className="space-y-3">
              {([['L', 'Left', valueL, setValueL], ['R', 'Right', valueR, setValueR]] as const).map(([side, label, val, setVal]) => (
                <div key={side}>
                  <label className="text-sm font-medium mb-1.5 block">
                    {label}{ev?.unit ? ` (${ev.unit})` : ''}
                  </label>
                  {renderInput(val, setVal, side === 'L')}
                </div>
              ))}
            </div>
          ) : (
            <div>
              <label className="text-sm font-medium mb-1.5 block">
                Result{ev?.measure?.side ? ` · ${ev.measure.side === 'L' ? 'left side' : 'right side'}` : ''}{ev?.unit ? ` (${ev.unit})` : ''}
              </label>
              {renderInput(value, setValue, true)}
            </div>
          )}

          <div>
            <label htmlFor="test-result-date" className="text-sm font-medium mb-1.5 block text-muted-foreground">
              Date of the test
            </label>
            <Input
              id="test-result-date"
              type="date"
              value={date}
              max={todayStr()}
              onChange={e => setDate(e.target.value)}
              className="text-base h-11"
            />
          </div>

          <div>
            <label className="text-sm font-medium mb-1.5 block text-muted-foreground">
              Note <span className="font-normal">(optional)</span>
            </label>
            <Textarea
              placeholder="Any context, conditions, remarks…"
              value={note}
              onChange={e => setNote(e.target.value)}
              rows={2}
              className="resize-none"
            />
          </div>

          {/* Photos / videos of the attempt */}
          <div>
            <label className="text-sm font-medium mb-1.5 block text-muted-foreground">
              Photos / videos <span className="font-normal">(optional, max 50 MB each)</span>
            </label>
            {files.length > 0 && (
              <ul className="space-y-1 mb-2">
                {files.map((f, i) => (
                  <li key={`${f.name}-${i}`} className="flex items-center gap-2 text-sm rounded-md border px-2 py-1.5">
                    <Paperclip className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="flex-1 min-w-0 truncate">{f.name}</span>
                    <button
                      type="button"
                      onClick={() => setFiles(prev => prev.filter((_, j) => j !== i))}
                      className="shrink-0 w-8 h-8 flex items-center justify-center rounded-full hover:bg-muted active:bg-muted/80"
                      aria-label={`Remove ${f.name}`}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <label className="min-h-[44px] flex items-center justify-center gap-2 rounded-md border border-dashed text-sm font-medium cursor-pointer hover:bg-muted active:bg-muted/80">
              <Paperclip className="h-4 w-4" />
              Add photo or video
              <input
                type="file"
                accept="image/*,video/*"
                multiple
                className="hidden"
                onChange={e => {
                  const picked = Array.from(e.target.files ?? []);
                  const tooBig = picked.filter(f => f.size > MAX_ATTACHMENT_BYTES);
                  setFileError(tooBig.length > 0 ? `Too large (max 50 MB): ${tooBig.map(f => f.name).join(', ')}` : null);
                  setFiles(prev => [...prev, ...picked.filter(f => f.size <= MAX_ATTACHMENT_BYTES)]);
                  e.target.value = '';
                }}
              />
            </label>
            {fileError && <p className="text-xs text-destructive mt-1.5">{fileError}</p>}
          </div>

          <Button
            className="w-full h-11"
            disabled={!hasValue || saving || saved}
            onClick={handleSave}
          >
            {saved ? '✓ Saved' : saving ? 'Saving…' : editing ? 'Save changes' : sides ? 'Save results' : 'Save result'}
          </Button>
          {saveError && <p className="text-xs text-destructive">{saveError}</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
