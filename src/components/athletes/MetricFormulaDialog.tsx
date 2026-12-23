import { useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { SETS_NAME, formulaText, paramsOf, parseFormula, type MetricFormula } from '@/utils/metricFormula';

interface Props {
  /** The formula being changed — null: a new one */
  formula: MetricFormula | null;
  /** Logged values of this exercise */
  paramNames: string[];
  /** What the formula gives for the latest session (null: nothing) */
  previewOf: (formula: Pick<MetricFormula, 'tokens'>) => string | null;
  onSave: (formula: MetricFormula) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
  onClose: () => void;
}

/** Build a chart value from logged values: click or type them, + − × ÷ and brackets */
export function MetricFormulaDialog({ formula, paramNames, previewOf, onSave, onDelete, onClose }: Props) {
  const [name, setName] = useState(formula?.name ?? '');
  const [text, setText] = useState(formula ? formulaText(formula.tokens) : '');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // A changed formula may use values this athlete hasn't logged
  const names = useMemo(
    () => Array.from(new Set([...paramNames, ...(formula ? paramsOf(formula) : [])])), [paramNames, formula]);
  const parsed = useMemo(() => parseFormula(text, names), [text, names]);
  const tokens = 'tokens' in parsed ? parsed.tokens : null;
  const error = 'error' in parsed ? parsed.error : '';
  const preview = tokens ? previewOf({ tokens }) : null;

  /** Puts a value or sign where the cursor is */
  const insert = (part: string) => {
    const input = inputRef.current;
    const from = input?.selectionStart ?? text.length;
    const to = input?.selectionEnd ?? from;
    const before = text.slice(0, from).trimEnd();
    const after = text.slice(to).trimStart();
    const start = before && !before.endsWith('(') && part !== ')' ? `${before} ${part}` : before + part;
    const next = after && !after.startsWith(')') && part !== '(' ? `${start} ${after}` : start + after;
    setText(next);
    requestAnimationFrame(() => { input?.focus(); input?.setSelectionRange(start.length, start.length); });
  };

  const save = async () => {
    if (!tokens || !name.trim() || saving) return;
    setSaving(true);
    const ok = await onSave({ id: formula?.id ?? crypto.randomUUID(), name: name.trim(), tokens });
    setSaving(false);
    if (ok) onClose();
  };

  return (
    <>
      <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{formula ? 'Edit formula' : 'New formula'}</DialogTitle>
            <DialogDescription>Available for every exercise and athlete with these values.</DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-1">
            <div className="space-y-1.5">
              <Label htmlFor="metric-formula-name">Name</Label>
              <Input id="metric-formula-name" value={name} maxLength={60} placeholder="e.g. Volume load (kg)"
                onChange={e => setName(e.target.value)} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="metric-formula-text">Formula</Label>
              <Input id="metric-formula-text" ref={inputRef} value={text} autoComplete="off" spellCheck={false}
                placeholder="e.g. Sets × Reps" onChange={e => setText(e.target.value)} />
              <div className="flex flex-wrap gap-1.5">
                {[SETS_NAME, ...names].map(n => (
                  <Button key={n} type="button" variant="secondary" size="sm" className="h-7 px-2.5 text-xs" onClick={() => insert(n)}>
                    {n}
                  </Button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {['+', '−', '×', '÷', '(', ')'].map(op => (
                  <Button key={op} type="button" variant="outline" size="sm" className="h-7 w-9 p-0 text-sm" onClick={() => insert(op)}>
                    {op}
                  </Button>
                ))}
              </div>
              <p className={`min-h-5 text-sm ${error ? 'text-muted-foreground' : ''}`} aria-live="polite">
                {error || (tokens && (preview !== null
                  ? <>Latest session: <strong className="tabular-nums">{preview}</strong></>
                  : 'No result for the latest session'))}
              </p>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            {formula && (
              <Button variant="ghost" size="sm" className="mr-auto text-destructive hover:text-destructive" onClick={() => setConfirmDelete(true)}>
                Delete
              </Button>
            )}
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button disabled={!tokens || !name.trim() || saving} onClick={() => void save()}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{formula?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              It disappears for every athlete and coach. Logged sessions stay as they are.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { if (formula) void onDelete(formula.id).then(ok => { if (ok) onClose(); }); }}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
