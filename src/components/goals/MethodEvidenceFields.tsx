/** Why a method improves a parameter: rationale, evidence and how strong that evidence is.
 *  Shared by the Add and Edit Parameter dialogs. */
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { EVIDENCE_QUALITY_OPTIONS } from '@/components/macrocycle/AddAdditionalMethodDialog';
import type { ParameterMethodV2 } from '@/types/parametersV2';
import { cn } from '@/lib/utils';

const NONE = '__none__';

export type MethodEvidence = Pick<ParameterMethodV2, 'rationale' | 'evidence' | 'evidenceQuality'>;

interface NoteFieldProps {
  value?: string;
  addLabel: string;
  placeholder: string;
  className?: string;
  onChange: (value: string) => void;
}

function NoteField({ value, addLabel, placeholder, className, onChange }: NoteFieldProps) {
  const [text, setText] = useState<string | null>(null);
  const before = useRef('');
  const open = () => { before.current = value ?? ''; setText(value ?? ''); };
  // Also kept when leaving the field, so closing the dialog without "Save" doesn't lose the text
  const keep = () => { if (text !== null && text !== (value ?? '')) onChange(text); };

  if (text === null) {
    return (
      <button type="button" onClick={open}
        className={cn('mt-1 block text-left text-xs text-muted-foreground hover:text-foreground', value && className)}>
        {value || addLabel}
      </button>
    );
  }
  return (
    <div className="mt-2 space-y-2">
      <Textarea autoFocus value={text} placeholder={placeholder} aria-label={placeholder} className="text-sm min-h-[60px]"
        onChange={(e) => setText(e.target.value)} onBlur={keep} />
      <div className="flex gap-2">
        <Button type="button" size="sm" onClick={() => { keep(); setText(null); }}>Save</Button>
        <Button type="button" size="sm" variant="ghost"
          onClick={() => { if ((value ?? '') !== before.current) onChange(before.current); setText(null); }}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

interface MethodEvidenceFieldsProps {
  value: MethodEvidence;
  onChange: (updates: MethodEvidence) => void;
}

export function MethodEvidenceFields({ value, onChange }: MethodEvidenceFieldsProps) {
  return (
    <>
      <NoteField value={value.rationale} addLabel="+ Add rationale" placeholder="Why does this method improve this parameter?"
        onChange={(rationale) => onChange({ rationale })} />
      <NoteField value={value.evidence} addLabel="+ Add evidence" placeholder="Research citations or supporting evidence..."
        className="text-blue-600 dark:text-blue-400" onChange={(evidence) => onChange({ evidence })} />
      <div className="mt-1">
        <Select value={value.evidenceQuality || NONE}
          onValueChange={(v) => onChange({ evidenceQuality: v === NONE ? undefined : v })}>
          <SelectTrigger className="h-7 text-xs w-full" aria-label="Evidence quality">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="z-[400]">
            <SelectItem value={NONE}>+ Set evidence quality</SelectItem>
            {EVIDENCE_QUALITY_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                <span className="font-medium">{opt.label}</span>
                <span className="text-muted-foreground ml-1 text-xs">— {opt.description}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </>
  );
}
