import React, { useState, useMemo, useRef, useEffect } from 'react';
import { format, parseISO } from 'date-fns';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {
  Plus, Trash2, Loader2, ClipboardList, Sparkles, ChevronRight, X,
  ChevronUp, ChevronDown, Pencil, Paperclip, FileText, FileImage, ExternalLink, Send, ShieldCheck, Printer, Film,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useCoachProfile } from '@/hooks/useCoachProfile';
import { useOrgBranding } from '@/hooks/useOrgBranding';
import type { AnamnesisPdfLang } from '@/components/pdf/AnamnesisPDF';
import { AnamnesisNotesPanel, type NotesChange } from '@/components/anamnesis/AnamnesisNotesPanel';
import { AnamnesisChangeHistory } from '@/components/anamnesis/AnamnesisChangeHistory';
import { AnamnesisReportDialog, type BriefClarification } from '@/components/anamnesis/AnamnesisReportDialog';
import { diffAnamnesis, logAnamnesisChange, type AnamnesisAnswersSnapshot } from '@/utils/anamnesisChangeLog';
import { useAthleteAnamneses } from '@/hooks/useAthleteAnamneses';
import { useAnamnesisTemplates } from '@/hooks/useAnamnesisTemplates';
import { AnamnesisQuestionEditor, TemplateEditorDialog } from '@/components/anamnesis/AnamnesisTemplateEditor';
import { FormLinkBox, PrivacyNoticeDialog, ProfileAnswersBanner, SendFormLinkDialog } from '@/components/anamnesis/AnamnesisFormLink';
import { useCoachPrivacyNotice, isPrivacyNoticeComplete } from '@/hooks/useCoachPrivacyNotice';
import { Checkbox } from '@/components/ui/checkbox';
import { sendMessage, AI_MODEL } from '@/utils/anthropicApi';
import { uploadAnamnesisFile, deleteFile, getSignedUrl } from '@/lib/storage';
import { useAuth } from '@/hooks/useAuth';
import { SEX_LABELS, type Athlete } from '@/types/athlete';
import {
  isAthleteSection,
  type AthleteAnamnesis, type AnamnesisField, type AnamnesisSection, type AnamnesisAttachment,
  type AnamnesisTemplateDraft, type AnamnesisConsent, type AnamnesisNote,
  noteEntriesOf, notesAsText, snapshotOf, type AnamnesisLang,
} from '@/types/anamnesis';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { answerFileCount, contextFor, fieldState, filesKey, formatAnswer } from '@/utils/anamnesisAnswers';
import { localizeField, localizeSection } from '@/utils/anamnesisI18n';
import { AnamnesisFieldInput } from '@/components/anamnesis/AnamnesisInputs';
import { AnswerFiles } from '@/components/anamnesis/AnamnesisFiles';
import { useDataScope, useHealthReadOnly } from '@/hooks/useDataScope';
import { HEALTH_VIEW_ONLY_TITLE, ViewOnlyBadge } from '@/components/shared/ViewOnlyBadge';
import { useAthleteEditSession, useAthleteLockHolders } from '@/lib/athleteLock';
import { EditingByChip, notifyEditTakenOver, useBeginAthleteEdit } from '@/components/athletes/AthleteEditGate';

// ── Helpers ───────────────────────────────────────────────────────────────────

function uid() { return Math.random().toString(36).slice(2, 10); }

function renderMarkdown(text: string): React.ReactNode {
  const lines = text.split('\n');
  return lines.map((line, idx) => {
    const trail = idx < lines.length - 1 ? '\n' : '';
    if (/^#{1,2} /.test(line)) {
      const content = line.replace(/^#{1,2} /, '');
      return <React.Fragment key={idx}><strong>{content}</strong>{trail}</React.Fragment>;
    }
    const parts = line.split(/(\*\*[^*]+\*\*)/g);
    const inline = parts.map((p, i) =>
      p.startsWith('**') && p.endsWith('**')
        ? <strong key={i}>{p.slice(2, -2)}</strong>
        : p
    );
    return <React.Fragment key={idx}>{inline}{trail}</React.Fragment>;
  });
}

function stripMarkdown(text: string): string {
  return text.replace(/^#{1,6} /gm, '').replace(/\*\*([^*]+)\*\*/g, '$1');
}

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function blankCustomField(): AnamnesisField {
  return { id: uid(), label: '', fieldType: 'text' };
}

// ── AI summary builder ────────────────────────────────────────────────────────

function buildSummaryPrompt(
  record: Omit<AthleteAnamnesis, 'id' | 'coachUserId' | 'createdAt' | 'updatedAt'>,
  athleteName: string,
  sex?: string | null,
): string {
  const sections = record.templateSnapshot.sections;
  const parts: string[] = [`Athlete: ${athleteName}`, `Date: ${record.conductedAt}`, ''];
  const ctx = contextFor(sections, record.fieldValues, sex);

  for (const section of sections) {
    const rows: string[] = [];
    for (const field of section.fields) {
      // Answers of questions hidden by their condition (e.g. the earlier answer was changed) don't count
      if (fieldState(section, field, ctx) === 'notMet') continue;
      // Uploaded files: only how many — never their content or names (with a body map: all its spots)
      const fileCount = answerFileCount(field, record.fieldValues);
      const filesNote = fileCount > 0 ? `(${fileCount} file${fileCount === 1 ? '' : 's'} uploaded — not readable here)` : '';
      const answer = formatAnswer(field, record.fieldValues[field.id]);
      const val = [answer, filesNote].filter(Boolean).join(' ');
      if (val) rows.push(val.includes('\n') ? `  ${field.label}:\n${val.split('\n').map((l) => `    ${l}`).join('\n')}` : `  ${field.label}: ${val}`);
    }
    if (rows.length > 0) {
      parts.push(`${section.title}:`);
      parts.push(...rows);
      parts.push('');
    }
  }

  if (record.customQuestions.length > 0) {
    const rows: string[] = [];
    for (const field of record.customQuestions) {
      const val = formatAnswer(field, record.customFieldValues[field.id]);
      if (val) rows.push(`  ${field.label}: ${val}`);
    }
    if (rows.length > 0) {
      parts.push('Additional Questions:');
      parts.push(...rows);
      parts.push('');
    }
  }

  const notes = noteEntriesOf(record);
  if (notes.length > 0) {
    parts.push('Notes from the appointment (dictated notes are speech-to-text and may contain recognition errors):');
    for (const n of notes) {
      parts.push(`- [${n.createdAt.slice(0, 16).replace('T', ' ')}${n.source === 'dictated' ? ', dictated' : ''}] ${n.text}`);
    }
  }

  return parts.join('\n');
}

// ── Record form (create / edit) ───────────────────────────────────────────────

interface RecordFormProps {
  initial: Omit<AthleteAnamnesis, 'id' | 'coachUserId' | 'createdAt' | 'updatedAt'> | null;
  athleteLocalId: string;
  athleteName: string;
  /** For the printed PDF: the athlete's details, and consent / language of a form-link record */
  athlete?: Athlete;
  consent?: AnamnesisConsent | null;
  formLanguage?: string | null;
  coachUserId: string;
  /** Saves the record; resolves with its id (null = not saved) */
  onSave: (data: Omit<AthleteAnamnesis, 'id' | 'coachUserId' | 'createdAt' | 'updatedAt'>) => Promise<string | null>;
  /** A new record's first note: stores the record right away, the form stays open (null = not saved) */
  onCreateEarly?: (data: Omit<AthleteAnamnesis, 'id' | 'coachUserId' | 'createdAt' | 'updatedAt'>) => Promise<string | null>;
  /** Id of a saved record — notes and the AI summary are saved right away, changes are logged */
  recordId?: string;
  onPatch?: (updates: Partial<Omit<AthleteAnamnesis, 'id' | 'coachUserId' | 'athleteLocalId' | 'createdAt'>>) => Promise<boolean>;
  /** Unsaved changes in edit mode (the dialog asks before closing) */
  onDirtyChange?: (dirty: boolean) => void;
  onDelete?: () => Promise<void>;
  isSaving: boolean;
  isDeleting: boolean;
  /** Health data may only be viewed (Health unticked in the rights grid) */
  locked?: boolean;
  /** Before edit mode: takes the athlete's edit lock, then calls go (lib/athleteLock) */
  onBeginEdit?: (go: () => void) => void;
  /** Open in edit mode (editing was started on a newer version of the record) */
  startInEdit?: boolean;
  /** An owner took over editing of a new, unsaved record: the dialog closes */
  onEditLost?: () => void;
  /** Someone else is editing this athlete right now (their name) */
  lockHolder?: string | null;
  /** Edit was clicked and the lock is being checked */
  editBusy?: boolean;
}

function RecordForm({
  initial,
  athleteLocalId,
  athleteName,
  athlete,
  consent,
  formLanguage,
  coachUserId,
  onSave,
  onCreateEarly,
  recordId,
  onPatch,
  onDirtyChange,
  onDelete,
  isSaving,
  isDeleting,
  locked = false,
  onBeginEdit,
  startInEdit = false,
  onEditLost,
  lockHolder = null,
  editBusy = false,
}: RecordFormProps) {
  const { templates, createTemplate, updateTemplate, deleteTemplate } = useAnamnesisTemplates();
  const { profile: coachProfile } = useCoachProfile();
  const { branding: orgBranding } = useOrgBranding();
  const { user } = useAuth();
  const changedByName = coachProfile?.name || user?.email || '';
  const [printing, setPrinting] = useState(false);
  // Saved records open read-only; "Edit" switches to the form (no accidental changes)
  const [mode, setMode] = useState<'view' | 'edit'>(initial && !startInEdit ? 'view' : 'edit');
  const conditionSex = initial?.athleteProfileAnswers?.sex ?? athlete?.sex ?? null;
  // Questions and answers in the language the athlete used in the form (switchable when the template
  // has a translation); answers are stored the same way in every language
  const [displayLang, setDisplayLang] = useState<AnamnesisLang>(
    formLanguage === 'en' || formLanguage === 'de' ? formLanguage : (initial?.templateSnapshot.language ?? 'de'));

  const [showNewTemplate, setShowNewTemplate] = useState(false);
  const [savingNewTemplate, setSavingNewTemplate] = useState(false);
  const [showEditTemplate, setShowEditTemplate] = useState(false);
  const [savingEditTemplate, setSavingEditTemplate] = useState(false);
  const [savingEditAsNew, setSavingEditAsNew] = useState(false);
  const [deletingTemplate, setDeletingTemplate] = useState(false);

  const [conductedAt, setConductedAt] = useState(initial?.conductedAt ?? todayIso());
  const [templateId, setTemplateId] = useState<string | null>(initial?.templateId ?? null);
  const [templateSnapshot, setTemplateSnapshot] = useState(
    initial?.templateSnapshot ?? { name: '', sections: [] },
  );
  const [customQuestions, setCustomQuestions] = useState<AnamnesisField[]>(
    initial?.customQuestions ?? [],
  );
  const [fieldValues, setFieldValues] = useState<Record<string, string>>(
    initial?.fieldValues ?? {},
  );
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, string>>(
    initial?.customFieldValues ?? {},
  );
  const [noteEntries, setNoteEntries] = useState<AnamnesisNote[]>(() => (initial ? noteEntriesOf(initial) : []));
  const [aiSummary, setAiSummary] = useState<string | null>(initial?.aiSummary ?? null);
  const [generatingSummary, setGeneratingSummary] = useState(false);
  // What the AI could not make out when summarising — asked here instead of written into the summary
  const [summaryQuestions, setSummaryQuestions] = useState<string[]>([]);
  const [summaryAnswers, setSummaryAnswers] = useState<string[]>([]);
  // The coach's answers to the AI's questions — stored with the anamnesis, used by every later summary
  const [summaryClarified, setSummaryClarified] = useState<BriefClarification[]>(initial?.aiClarifications ?? []);
  const [showClarified, setShowClarified] = useState(false);
  const [attachments, setAttachments] = useState<AnamnesisAttachment[]>(initial?.attachments ?? []);
  const [signedUrls, setSignedUrls] = useState<Record<string, string>>({});
  const [uploadingFile, setUploadingFile] = useState(false);
  /** A saved attachment to remove in the read-only view (asks first — it is deleted right away) */
  const [removeTarget, setRemoveTarget] = useState<AnamnesisAttachment | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  // Last saved answers — for "Cancel" in edit mode and the change history
  const [savedAnswers, setSavedAnswers] = useState<(AnamnesisAnswersSnapshot & { templateId: string | null }) | null>(() => (initial
    ? {
        conductedAt: initial.conductedAt,
        templateId: initial.templateId,
        templateSnapshot: initial.templateSnapshot,
        customQuestions: initial.customQuestions,
        fieldValues: initial.fieldValues,
        customFieldValues: initial.customFieldValues,
        attachments: initial.attachments ?? [],
      }
    : null));
  // Saved attachments removed in edit mode: their files are deleted only when the edit is saved
  const [removedPaths, setRemovedPaths] = useState<string[]>([]);
  const currentAnswers = (): AnamnesisAnswersSnapshot & { templateId: string | null } => ({
    conductedAt, templateId, templateSnapshot, customQuestions, fieldValues, customFieldValues, attachments,
  });
  const dirty = mode === 'edit' && (savedAnswers
    ? JSON.stringify(currentAnswers()) !== JSON.stringify(savedAnswers)
    : templateId !== null || customQuestions.length > 0 || attachments.length > 0 || noteEntries.length > 0
      || Object.values(fieldValues).some((v) => v?.trim()));
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);

  const discardEdits = () => {
    if (!savedAnswers) return;
    const savedPaths = new Set(savedAnswers.attachments.map((a) => a.path));
    // Files uploaded during this edit are not needed any more
    attachments.filter((a) => !savedPaths.has(a.path)).forEach((a) => { deleteFile(a.path).catch(() => {}); });
    setConductedAt(savedAnswers.conductedAt);
    setTemplateId(savedAnswers.templateId);
    setTemplateSnapshot(savedAnswers.templateSnapshot);
    setCustomQuestions(savedAnswers.customQuestions);
    setFieldValues(savedAnswers.fieldValues);
    setCustomFieldValues(savedAnswers.customFieldValues);
    setAttachments(savedAnswers.attachments);
    setRemovedPaths([]);
    setMode('view');
  };

  /** Notes are additions and are saved right away (and logged). On a new record the first note stores
   *  the record itself, with what is filled in so far — a note must never wait for the Save button. */
  const handleNotesChange = async (next: AnamnesisNote[], change: NotesChange): Promise<boolean> => {
    if (!recordId && onCreateEarly) {
      const answers = currentAnswers();
      const id = await onCreateEarly({
        athleteLocalId, templateId, templateSnapshot, conductedAt, customQuestions, fieldValues, customFieldValues,
        notes: notesAsText(next), noteEntries: next, aiSummary, aiClarifications: summaryClarified, attachments,
      });
      if (!id) {
        toast({ title: 'Note not saved', description: 'Please try again.', variant: 'destructive' });
        return false;
      }
      setNoteEntries(next);
      // What is stored now — later answers count as unsaved changes until Save
      setSavedAnswers(answers);
      void logAnamnesisChange(id, changedByName, 'Anamnesis created').then(() =>
        logAnamnesisChange(id, changedByName, change.summary, change.changes));
      return true;
    }
    if (!onPatch || !recordId) { setNoteEntries(next); return true; }
    const ok = await onPatch({ noteEntries: next, notes: notesAsText(next) });
    if (!ok) {
      toast({ title: 'Note not saved', description: 'Please try again.', variant: 'destructive' });
      return false;
    }
    setNoteEntries(next);
    void logAnamnesisChange(recordId, changedByName, change.summary, change.changes);
    return true;
  };

  // Load signed URLs for any attachment that doesn't have one yet
  useEffect(() => {
    const missing = attachments.filter((a) => !signedUrls[a.path]);
    if (missing.length === 0) return;
    (async () => {
      const updates: Record<string, string> = {};
      await Promise.all(
        missing.map(async (a) => {
          try { updates[a.path] = await getSignedUrl(a.path, 3600); } catch { /* ignore */ }
        }),
      );
      if (Object.keys(updates).length > 0) setSignedUrls((prev) => ({ ...prev, ...updates }));
    })();
  }, [attachments]); // eslint-disable-line react-hooks/exhaustive-deps

  // A saved record in the read-only view: attachments are additions like notes — saved right away
  // (e.g. videos from the appointment) and logged in the change history
  const attachDirectly = mode === 'view' && !!onPatch && !!recordId;
  const persistAttachments = async (next: AnamnesisAttachment[], summary: string, what: { from: string; to: string }): Promise<boolean> => {
    if (!onPatch || !recordId) return false;
    const ok = await onPatch({ attachments: next });
    if (!ok) return false;
    setAttachments(next);
    setSavedAnswers((prev) => (prev ? { ...prev, attachments: next } : prev));
    void logAnamnesisChange(recordId, changedByName, summary, [{ what: 'Attachments', ...what }]);
    return true;
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    e.target.value = '';
    // Videos up to 50 MB (as for test results), everything else up to 20 MB
    const oversized = files.filter((f) => f.size > (f.type.startsWith('video/') ? 50 : 20) * 1024 * 1024);
    if (oversized.length > 0) {
      toast({
        title: 'File too large',
        description: `${oversized.map((f) => f.name).join(', ')} — videos max 50 MB, images and documents max 20 MB.`,
        variant: 'destructive',
      });
      return;
    }
    setUploadingFile(true);
    try {
      const uploaded = await Promise.all(
        files.map((f) => uploadAnamnesisFile(coachUserId, athleteLocalId, f)),
      );
      if (attachDirectly) {
        const ok = await persistAttachments([...attachments, ...uploaded],
          uploaded.length === 1 ? 'Attachment added' : `${uploaded.length} attachments added`,
          { from: '—', to: uploaded.map((a) => a.name).join(', ') });
        if (!ok) {
          uploaded.forEach((a) => { deleteFile(a.path).catch(() => {}); });
          toast({ title: 'Attachment not saved', description: 'Please try again.', variant: 'destructive' });
        }
      } else {
        setAttachments((prev) => [...prev, ...uploaded]);
      }
    } catch (err) {
      console.error('[AnamnesisTab] upload error', err);
      toast({ title: 'Upload failed', description: 'Could not upload file.', variant: 'destructive' });
    } finally {
      setUploadingFile(false);
    }
  };

  const handleRemoveAttachment = async (path: string) => {
    if (attachDirectly) {
      const att = attachments.find((a) => a.path === path);
      if (att) setRemoveTarget(att);
      return;
    }
    setAttachments((prev) => prev.filter((a) => a.path !== path));
    setSignedUrls((prev) => { const next = { ...prev }; delete next[path]; return next; });
    // A saved attachment stays until the edit is saved (Cancel brings it back)
    if (savedAnswers?.attachments.some((a) => a.path === path)) setRemovedPaths((prev) => [...prev, path]);
    else deleteFile(path).catch(() => {});
  };

  /** Read-only view: removes a saved attachment and its file right away */
  const confirmRemoveAttachment = async () => {
    const att = removeTarget;
    setRemoveTarget(null);
    if (!att) return;
    const ok = await persistAttachments(attachments.filter((a) => a.path !== att.path), 'Attachment removed', { from: att.name, to: '—' });
    if (!ok) {
      toast({ title: 'Attachment not removed', description: 'Please try again.', variant: 'destructive' });
      return;
    }
    setSignedUrls((prev) => { const next = { ...prev }; delete next[att.path]; return next; });
    deleteFile(att.path).catch(() => {});
  };

  const handleTemplateChange = (id: string) => {
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    setTemplateId(id);
    setTemplateSnapshot(snapshotOf(t));
    setFieldValues({});
    setCustomFieldValues({});
    setAiSummary(null);
  };

  const handleSaveNewTemplate = async ({ name, sections, introText, language, translations, profileSteps }: AnamnesisTemplateDraft) => {
    setSavingNewTemplate(true);
    const created = await createTemplate(name, sections, introText, { language, translations, profileSteps });
    setSavingNewTemplate(false);
    if (created) {
      setShowNewTemplate(false);
      handleTemplateChange(created.id);
    }
  };

  const handleSaveEditTemplate = async ({ name, sections, introText, language, translations, profileSteps }: AnamnesisTemplateDraft) => {
    if (!templateId) return;
    setSavingEditTemplate(true);
    const ok = await updateTemplate(templateId, { name, sections, introText, language, translations, profileSteps });
    setSavingEditTemplate(false);
    if (ok) {
      setShowEditTemplate(false);
      setTemplateSnapshot(snapshotOf({ name, sections, introText, language, translations, profileSteps }));
    }
  };

  const handleSaveEditAsNewTemplate = async ({ name, sections, introText, language, translations, profileSteps }: AnamnesisTemplateDraft) => {
    setSavingEditAsNew(true);
    const created = await createTemplate(name, sections, introText, { language, translations, profileSteps });
    setSavingEditAsNew(false);
    if (created) {
      setShowEditTemplate(false);
      handleTemplateChange(created.id);
    }
  };

  const handleDeleteEditTemplate = async () => {
    if (!templateId) return;
    setDeletingTemplate(true);
    const ok = await deleteTemplate(templateId);
    setDeletingTemplate(false);
    if (ok) {
      setShowEditTemplate(false);
      setTemplateId(null);
      setTemplateSnapshot({ name: '', sections: [] });
      setFieldValues({});
      setCustomFieldValues({});
    }
  };

  const setFieldValue = (fieldId: string, value: string) => {
    setFieldValues((prev) => ({ ...prev, [fieldId]: value }));
  };

  const setCustomFieldValue = (fieldId: string, value: string) => {
    setCustomFieldValues((prev) => ({ ...prev, [fieldId]: value }));
  };

  const addCustomQuestion = () => {
    setCustomQuestions((prev) => [...prev, blankCustomField()]);
  };

  const updateCustomQuestion = (idx: number, updated: AnamnesisField) => {
    setCustomQuestions((prev) => prev.map((f, i) => (i === idx ? updated : f)));
  };

  const deleteCustomQuestion = (idx: number) => {
    const removed = customQuestions[idx];
    setCustomQuestions((prev) => prev.filter((_, i) => i !== idx));
    setCustomFieldValues((prev) => {
      const next = { ...prev };
      delete next[removed.id];
      return next;
    });
  };

  const moveCustomQuestion = (idx: number, dir: -1 | 1) => {
    const next = [...customQuestions];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    setCustomQuestions(next);
  };

  /**
   * Short report (Kurzbefund) for an external physio / physician — written per export from the same
   * data as the summary, not saved with the record. Condenses and restructures only; the coach's
   * reason for referral is printed as written (it is only context here).
   */
  const generateBrief = async (reason: string, lang: 'de' | 'en', clarifications: BriefClarification[]): Promise<{ text: string; questions: string[] }> => {
    const dataSnapshot: Omit<AthleteAnamnesis, 'id' | 'coachUserId' | 'createdAt' | 'updatedAt'> = {
      athleteLocalId, templateId, templateSnapshot, conductedAt, customQuestions, fieldValues, customFieldValues,
      notes: '', noteEntries, aiSummary: null, attachments,
    };
    // The answers given for the summary count here too
    const allClarified = [...summaryClarified, ...clarifications];
    const clarificationText = allClarified.length
      ? `\n\nClarifications from the coach (answers to your earlier questions — they count as stated information):\n${allClarified.map((c) => `- Q: ${c.question}\n  A: ${c.answer}`).join('\n')}`
      : '';
    const prompt = `${buildSummaryPrompt(dataSnapshot, athleteName, conditionSex)}\n\nReason for referral (written by the coach — context only, do not repeat it):\n${reason.trim() || '(none given)'}${clarificationText}`;
    const german = lang === 'de';
    const raw = await sendMessage(
      [{ role: 'user', content: prompt }],
      `You write a short report (Kurzbefund) of an athlete's intake assessment that the coach forwards to an external physiotherapist or physician.
You receive the intake answers (partly filled in by the athlete online), the coach's notes from the appointment and the coach's reason for referral.

You only CONDENSE and RESTRUCTURE what is written. Strict rules:
- Use only information explicitly stated in the answers or notes. Nothing of your own: no diagnoses, interpretations, assessments, recommendations, and no causal links between findings unless the source states them.
- Keep the level of certainty of the source ("Verdacht auf …", "possibly" stays).
- Positive findings only: leave out everything negative, empty or unremarkable. For screening checklists (warning signs, exercise / heart check) write one short line when all were denied, e.g. "Red Flags: verneint"; list a screening item only when answered yes.
- Focus on the musculoskeletal and medical picture. Leave out lifestyle details (nutrition, schedule, training availability, personal goals) unless the reason for referral concerns them. Give most detail to the body region / topic of the reason for referral, but do not drop other current complaints.
- Compact clinical style as in a referral note: short phrases instead of sentences, e.g. "Knie re.: Schmerzen seit 6–12 Wo., NRS 6/10, belastungsabhängig, Treppensteigen ↑". Common abbreviations (re./li., Wo., Mon., NRS, Z. n. = Zustand nach, OP, ca.). No filler, no repetition, no names.
- Group by body region within each heading ("Knie re.: …", "LWS/Becken: …"), wherever it came up in the answers or the notes.
- Keep what the athlete states and what was observed in the appointment apart through the headings below.
- Dictated notes are speech-to-text: fix obvious recognition errors only where the meaning is unambiguous.
- Length: at most about 250–350 words.

UNCLEAR POINTS — never write into the report that something is unclear, contradictory or could not be understood (no "unklar", "nicht eindeutig", "?" or similar). Leave such a point out of the report and ask the coach about it instead: after the report, add a block
<questions>
- <one short, concrete question per unclear point, in ${german ? 'German' : 'English'}>
</questions>
Ask only about what matters for the recipient (e.g. an ambiguous dictated word, which side, since when, contradictory statements) — at most 5 questions. Answers the coach already gave are listed under "Clarifications" — use them and do not ask again. When nothing is unclear, leave the block out.

Write in ${german ? 'German' : 'English'}. Structure (easy to scan for a busy reader):
- These headings in this order, only those with content, each as a Markdown "## " heading:
${german
    ? '  Aktuelle Beschwerden (Angaben) / Relevante Vorgeschichte / Befunde aus dem Termin / Bisherige Diagnostik & Therapie / Medikation & relevante Vorerkrankungen'
    : '  Current complaints (as reported) / Relevant history / Findings from the appointment / Previous diagnostics & treatment / Medication & relevant conditions'}
- Under a heading with more than one body region / topic: one "### " subheading per region (e.g. "### Sprunggelenk re.", "### LWS / Becken") with short "- " bullet points below; with a single region, bullets directly under the heading.
- **Bold** only the key facts a reader should catch at a glance — pain intensity, sides, diagnoses as stated, dates of injuries / operations, positive test results (e.g. "**NRS 6/10**", "**Z. n. Volkmann-Fraktur 07/2026**"). At most one or two bold parts per bullet; never whole sentences.
Do not add a heading for the reason for referral — it is printed separately above your text.`,
      AI_MODEL,
      4096,
    );
    // The questions block → asked in the dialog, not part of the report
    const block = raw.match(/<questions>([\s\S]*?)(<\/questions>|$)/i);
    const questions = (block?.[1] ?? '').split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean).slice(0, 5);
    return { text: block ? raw.slice(0, block.index).trim() : raw.trim(), questions };
  };

  const handleGenerateSummary = async () => {
    // Answered questions count from now on (also for later rewrites); unanswered ones may come back
    const clarified = [
      ...summaryClarified,
      ...summaryQuestions.map((q, i) => ({ question: q, answer: (summaryAnswers[i] ?? '').trim() })).filter((c) => c.answer),
    ];
    setGeneratingSummary(true);
    try {
      const dataSnapshot: Omit<AthleteAnamnesis, 'id' | 'coachUserId' | 'createdAt' | 'updatedAt'> = {
        athleteLocalId,
        templateId,
        templateSnapshot,
        conductedAt,
        customQuestions,
        fieldValues,
        customFieldValues,
        notes: '',
        noteEntries,
        aiSummary: null,
        attachments,
      };
      const prompt = buildSummaryPrompt(dataSnapshot, athleteName, conditionSex) + (clarified.length
        ? `\n\nClarifications from the coach (answers to your earlier questions — they count as stated information):\n${clarified.map((c) => `- Q: ${c.question}\n  A: ${c.answer}`).join('\n')}`
        : '');
      const raw = await sendMessage(
        [{ role: 'user', content: prompt }],
        `You summarise an athlete's intake assessment (anamnesis) for the coach's documentation.
You receive the intake answers (partly filled in by the athlete through an online form) and the coach's notes from the appointment.

Your only task is to SUMMARISE what is written. Strict rules:
- Use only information that is explicitly stated in the answers or notes. Do not add anything.
- No interpretation, conclusions, diagnoses, assessments, recommendations or advice of your own.
- Do NOT derive contraindications, precautions, training consequences or goals from findings. List them only when the answers or notes state them explicitly — then as stated.
- Keep the meaning and the level of certainty of the source ("suspected", "possibly" stays as it is). Condense wording, keep all facts (values, sides, dates, durations, medications).
- Leave out what is negative or empty: no complaints, no medication, no allergies, no concussion, "none" / "nothing" answers, denied single items. Exception: for the screening checklists (warning signs, exercise / heart check) write ONE short line when everything was denied (e.g. "Warnzeichen und Belastungs-Check: unauffällig"); list a screening item only when it was answered with yes.
- Dictated notes are speech-to-text: correct obvious recognition errors only where the meaning is unambiguous; otherwise keep the wording.
- Group by topic: within each heading, put everything about the same body region or topic together in one bullet, starting with it (e.g. "Becken: …" / "Pelvis: …") — no matter where it appears in the answers or at which point of the appointment it was noted (a remark from the first note and one from the last note on the same region belong together). Use the same topic labels under every heading, so the athlete's statements and the findings from the appointment on one region are easy to match.
- Grouping is not a connection: list the grouped statements side by side as stated. Never write that one thing causes, explains, results from or is related to another unless the answers or notes say so explicitly.

Structure: these headings in this order (only those with content), each as a Markdown "## " heading, with short "- " bullet points below:
English: Current status & complaints / Relevant history / Findings from the appointment / Contraindications & precautions (as stated) / Goals & training focus (as stated) / Open points (as noted)
German: Aktueller Stand & Beschwerden / Relevante Vorgeschichte / Befunde aus dem Termin / Kontraindikationen & Vorsichtsmaßnahmen (laut Angaben) / Ziele & Trainingsfokus (laut Angaben) / Offene Punkte (laut Notizen)
Write in the language most of the answers and notes are in (German or English), headings included.
Leave out a heading completely when nothing is stated for it.

UNCLEAR POINTS — never write into the summary that something is unclear, contradictory or could not be understood (no "unklar", "nicht eindeutig", "?" or similar; "Open points" is only for what the coach noted as open). Leave such a point out and ask the coach instead: after the summary, add a block
<questions>
- <one short, concrete question per unclear point, in the language of the summary>
</questions>
At most 5 questions (e.g. an ambiguous dictated word, which side, since when, contradictory statements). Answers the coach already gave are listed under "Clarifications" — use them and do not ask again. When nothing is unclear, leave the block out.`,
        AI_MODEL,
        // Room for long notes — at 1,500 tokens the summary was cut off mid-sentence
        4096,
      );
      const block = raw.match(/<questions>([\s\S]*?)(<\/questions>|$)/i);
      const asked = (block?.[1] ?? '').split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean).slice(0, 5);
      const summary = block ? raw.slice(0, block.index).trim() : raw.trim();
      setSummaryClarified(clarified);
      setSummaryQuestions(asked);
      setSummaryAnswers(asked.map(() => ''));
      const previous = aiSummary;
      setAiSummary(summary);
      // A saved record keeps the summary right away (no need to switch to edit mode)
      if (onPatch && recordId) {
        const ok = await onPatch({ aiSummary: summary, aiClarifications: clarified });
        if (ok) {
          void logAnamnesisChange(recordId, changedByName, previous ? 'AI summary updated' : 'AI summary created',
            [{ what: 'AI summary', from: previous ?? '—', to: summary }]);
        }
      }
    } catch (err) {
      console.error('[AnamnesisTab] AI summary error', err);
      toast({ title: 'Summary failed', description: 'Could not generate summary.', variant: 'destructive' });
    } finally {
      setGeneratingSummary(false);
    }
  };

  /** A remembered answer that no longer holds: not used by the next summary */
  const forgetClarification = (index: number) => {
    const next = summaryClarified.filter((_, i) => i !== index);
    setSummaryClarified(next);
    if (next.length === 0) setShowClarified(false);
    if (onPatch && recordId) void onPatch({ aiClarifications: next });
  };

  /** PDF of what is in the form right now (also unsaved changes) — for the first appointment */
  const handlePrint = async (lang: AnamnesisPdfLang) => {
    setPrinting(true);
    try {
      const [{ pdf }, { AnamnesisPDF }] = await Promise.all([
        import('@react-pdf/renderer'),
        import('@/components/pdf/AnamnesisPDF'),
      ]);
      const blob = await pdf(
        <AnamnesisPDF
          lang={lang}
          templateName={templateSnapshot.name}
          sections={templateSnapshot.sections}
          customQuestions={customQuestions}
          fieldValues={fieldValues}
          customFieldValues={customFieldValues}
          conductedAt={conductedAt}
          consent={consent}
          athlete={{
            name: athleteName,
            birthday: athlete?.birthday,
            sex: athlete?.sex,
            sports: athlete?.sports?.length ? athlete.sports : athlete?.sport ? [athlete.sport] : [],
            occupation: athlete?.occupation,
          }}
          branding={orgBranding}
          coachName={coachProfile?.name}
        />,
      ).toBlob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${lang === 'de' ? 'Anamnese' : 'Anamnesis'}_${athleteName.replace(/[^\p{L}\p{N}]+/gu, '_')}_${conductedAt}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('[AnamnesisTab] PDF error', err);
      const message = err instanceof Error ? err.message : String(err);
      // The PDF code is loaded on demand — after an update of the app an open tab still asks for the
      // old file, which no longer exists
      const stale = /dynamically imported module|Importing a module script failed|Loading chunk|error loading dynamically/i.test(message);
      toast({
        title: 'PDF failed',
        description: stale ? 'The app was updated in the meantime — reload the page and try again.' : `Could not create the PDF: ${message}`,
        variant: 'destructive',
      });
    } finally {
      setPrinting(false);
    }
  };
  const printLangs: AnamnesisPdfLang[] = formLanguage === 'en' ? ['en', 'de'] : ['de', 'en'];
  // Report (Befundbericht) after the appointment — saved records only (the export is recorded)
  const [reportOpen, setReportOpen] = useState(false);
  const pdfAthlete = {
    name: athleteName,
    birthday: athlete?.birthday,
    sex: athlete?.sex,
    sports: athlete?.sports?.length ? athlete.sports : athlete?.sport ? [athlete.sport] : [],
    occupation: athlete?.occupation,
  };

  const handleSave = async () => {
    const answers = currentAnswers();
    // A saved record goes back to the read-only view at once and is stored in the background; if
    // that fails, edit mode comes back with the changes still there (the message says so)
    const optimistic = !!savedAnswers;
    const before = savedAnswers;
    if (optimistic) { setSavingInBackground(true); setSavedAnswers(answers); setMode('view'); }
    const id = await onSave({
      athleteLocalId,
      templateId,
      templateSnapshot,
      conductedAt,
      customQuestions,
      fieldValues,
      customFieldValues,
      notes: notesAsText(noteEntries),
      noteEntries,
      aiSummary,
      aiClarifications: summaryClarified,
      attachments,
    });
    setSavingInBackground(false);
    if (!id) {
      if (optimistic) { setSavedAnswers(before); setMode('edit'); }
      return;
    }
    removedPaths.forEach((p) => { deleteFile(p).catch(() => {}); });
    setRemovedPaths([]);
    if (before) {
      const changes = diffAnamnesis(before, answers);
      if (changes.length > 0) {
        void logAnamnesisChange(id, changedByName, `Answers edited (${changes.length} change${changes.length === 1 ? '' : 's'})`, changes);
      }
    } else {
      void logAnamnesisChange(id, changedByName, 'Anamnesis created');
    }
    setSavedAnswers(answers);
    setMode('view');
  };

  // Edit mode holds the athlete's edit lock; an owner taking it over ends the edit
  // (kept while a save is still being stored in the background, so nobody starts editing on top of it)
  const [savingInBackground, setSavingInBackground] = useState(false);
  const { lostTo } = useAthleteEditSession(athleteLocalId, recordId ? `anamnesis:${recordId}` : null, (mode === 'edit' || savingInBackground) && !locked);
  useEffect(() => {
    if (!lostTo) return;
    notifyEditTakenOver(lostTo);
    if (savedAnswers) discardEdits();
    else onEditLost?.();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lostTo]);

  const conductedLabel = (() => {
    try { return format(parseISO(`${conductedAt}T12:00:00`), 'd MMM yyyy'); } catch { return conductedAt; }
  })();
  const readOnly = mode === 'view';
  const customWithLabels = customQuestions.filter((f) => f.label.trim());

  const allSections: (AnamnesisSection & { isCustom?: boolean })[] = templateSnapshot.sections;
  const hasTranslation = templateSnapshot.sections.some((sec) => sec.fields.some((f) => f.translations && Object.keys(f.translations).length > 0));
  // "Show only if" — the same questions as in the athlete's form (sex: as entered in the form, else the profile)
  const conditionCtx = contextFor(templateSnapshot.sections, fieldValues, conditionSex);

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Sticky meta row */}
      <div className="shrink-0 px-6 pb-4 border-b space-y-3">
        {readOnly ? (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
            <span><span className="text-xs text-muted-foreground mr-1.5">Date of session</span>{conductedLabel}</span>
            <span><span className="text-xs text-muted-foreground mr-1.5">Template</span>{templateSnapshot.name || '—'}</span>
            {hasTranslation && (
              <span className="flex items-center gap-1.5">
                <span className="text-xs text-muted-foreground">Shown in</span>
                <span className="flex rounded-md border overflow-hidden text-xs">
                  {(['de', 'en'] as const).map((l) => (
                    <button key={l} type="button" onClick={() => setDisplayLang(l)}
                      className={cn('px-2 py-0.5', displayLang === l ? 'bg-primary text-primary-foreground' : 'bg-background hover:bg-accent')}>
                      {l.toUpperCase()}
                    </button>
                  ))}
                </span>
              </span>
            )}
            <span className="text-xs text-muted-foreground ml-auto">Read-only — click "Edit" to change answers</span>
          </div>
        ) : (
        <div className="flex gap-3">
          <div className="flex-1 space-y-1">
            <Label className="text-xs">Date of Session</Label>
            <Input
              type="date"
              className="h-9 text-sm"
              value={conductedAt}
              onChange={(e) => setConductedAt(e.target.value)}
            />
          </div>
          <div className="flex-1 space-y-1">
            <Label className="text-xs">Template</Label>
            <div className="flex gap-1.5">
              <Select value={templateId ?? ''} onValueChange={handleTemplateChange}>
                <SelectTrigger className="h-9 text-sm flex-1">
                  <SelectValue placeholder={templates.length === 0 ? 'No templates yet…' : 'Select template…'} />
                </SelectTrigger>
                <SelectContent>
                  {templates.map((t) => (
                    <SelectItem key={t.id} value={t.id} className="text-sm">{t.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {templateId && (
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-9 w-9 shrink-0"
                  onClick={() => setShowEditTemplate(true)}
                  title="Edit selected template"
                >
                  <Pencil className="h-4 w-4" />
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-9 w-9 shrink-0"
                onClick={() => setShowNewTemplate(true)}
                title="Create new template"
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {showNewTemplate && (
            <TemplateEditorDialog
              key="new-from-anamnesis"
              initial={{ name: '', sections: [{ id: uid(), title: '', fields: [{ id: uid(), label: '', fieldType: 'text' as const }] }] }}
              open
              onClose={() => setShowNewTemplate(false)}
              onSave={handleSaveNewTemplate}
              showPresets
              isSaving={savingNewTemplate}
            />
          )}
          {showEditTemplate && templateId && (() => {
            const t = templates.find((x) => x.id === templateId);
            return t ? (
              <TemplateEditorDialog
                key={`edit-${templateId}`}
                initial={{ name: t.name, sections: t.sections, introText: t.introText, language: t.language, translations: t.translations, profileSteps: t.profileSteps }}
                open
                onClose={() => setShowEditTemplate(false)}
                onSave={handleSaveEditTemplate}
                isSaving={savingEditTemplate}
                onSaveAsNew={handleSaveEditAsNewTemplate}
                isSavingAsNew={savingEditAsNew}
                onDelete={handleDeleteEditTemplate}
                isDeleting={deletingTemplate}
              />
            ) : null;
          })()}
        </div>
        )}
      </div>

      {/* Scrollable form body */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="px-6 py-4 space-y-6">
          {allSections.length === 0 && !initial && (
            <p className="text-sm text-muted-foreground text-center py-6">
              Select a template above to load the form fields.
            </p>
          )}

          {/* Template sections */}
          {allSections.map((section) => {
            const shownFields = section.fields.filter((f) => fieldState(section, f, conditionCtx) === 'met');
            const hiddenCount = section.fields.length - shownFields.length;
            if (shownFields.length === 0 && hiddenCount > 0) {
              return (
                <p key={section.id} className="text-xs text-muted-foreground border-b pb-1">
                  <span className="font-semibold text-foreground">{section.title}</span> — not shown (its condition isn't met)
                </p>
              );
            }
            return (
            <div key={section.id} className="space-y-3">
              <div className="flex items-end justify-between gap-3 border-b pb-1">
                <h3 className="text-sm font-semibold text-foreground">{localizeSection(section, displayLang).title}</h3>
                {/* Whether the athlete fills in this section through the form link — for this anamnesis */}
                {readOnly ? (
                  isAthleteSection(section) && <span className="text-xs text-muted-foreground shrink-0">Filled in by athlete</span>
                ) : (
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer shrink-0">
                  <Checkbox
                    checked={isAthleteSection(section)}
                    onCheckedChange={(v) => setTemplateSnapshot((prev) => ({
                      ...prev,
                      sections: prev.sections.map((s) => (s.id === section.id ? { ...s, athleteFills: v === true } : s)),
                    }))}
                    className="h-3.5 w-3.5"
                  />
                  Filled in by athlete
                </label>
                )}
              </div>
              {localizeSection(section, displayLang).helpText && (
                <p className="text-xs text-muted-foreground -mt-1.5 whitespace-pre-wrap">{localizeSection(section, displayLang).helpText}</p>
              )}
              <div className="space-y-3">
                {shownFields.map((original) => {
                  const field = localizeField(original, displayLang);
                  return (
                  <div key={field.id} className="space-y-1">
                    <Label className={cn(field.fieldType === 'info' ? 'text-sm font-semibold' : 'text-xs')}>{field.label}</Label>
                    {field.helpText && field.fieldType !== 'info' && (
                      <p className="text-xs text-muted-foreground whitespace-pre-wrap">{field.helpText}</p>
                    )}
                    <AnamnesisFieldInput
                      field={field}
                      lang={displayLang}
                      value={fieldValues[field.id] ?? ''}
                      onChange={(v) => setFieldValue(field.id, v)}
                      readOnly={readOnly}
                    />
                    {/* Files the athlete uploaded below this answer */}
                    <AnswerFiles value={fieldValues[filesKey(field.id)]} />
                  </div>
                  );
                })}
                {hiddenCount > 0 && (
                  <p className="text-xs text-muted-foreground italic">
                    {hiddenCount} question{hiddenCount === 1 ? '' : 's'} not shown — {hiddenCount === 1 ? 'its' : 'their'} "show only if" condition isn't met.
                  </p>
                )}
              </div>
            </div>
            );
          })}

          {/* Custom questions */}
          {readOnly ? (
            customWithLabels.length > 0 && (
              <div className="space-y-3">
                <h3 className="text-sm font-semibold border-b pb-1">Custom Questions</h3>
                {customWithLabels.map((field) => (
                  <div key={field.id} className="space-y-1">
                    <Label className="text-xs">{field.label}</Label>
                    <AnamnesisFieldInput field={field} value={customFieldValues[field.id] ?? ''} onChange={() => {}} readOnly />
                  </div>
                ))}
              </div>
            )
          ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Custom Questions</h3>
              <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs" onClick={addCustomQuestion}>
                <Plus className="h-3 w-3" />
                Add question
              </Button>
            </div>
            {customQuestions.length === 0 && (
              <p className="text-xs text-muted-foreground">
                Add questions specific to this athlete or session.
              </p>
            )}
            {customQuestions.map((field, idx) => (
              <div key={field.id} className="space-y-1.5">
                <AnamnesisQuestionEditor
                  field={field}
                  isFirst={idx === 0}
                  isLast={idx === customQuestions.length - 1}
                  onChange={(u) => updateCustomQuestion(idx, u)}
                  onDelete={() => deleteCustomQuestion(idx)}
                  onMoveUp={() => moveCustomQuestion(idx, -1)}
                  onMoveDown={() => moveCustomQuestion(idx, 1)}
                />
                {(field.label || field.fieldType !== 'text') && (
                  <div className="pl-1 space-y-1">
                    {field.helpText && field.fieldType !== 'info' && (
                      <p className="text-xs text-muted-foreground whitespace-pre-wrap">{field.helpText}</p>
                    )}
                    <AnamnesisFieldInput
                      field={field}
                      value={customFieldValues[field.id] ?? ''}
                      onChange={(v) => setCustomFieldValue(field.id, v)}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>

          )}

          {/* Notes — below the answers, above the attachments; typed or dictated (the field and Dictate side by
              side); work in the read-only view too (not when health data is view only) */}
          <fieldset disabled={locked} className="contents">
          <AnamnesisNotesPanel
            entries={noteEntries}
            onChange={handleNotesChange}
            coachUserId={coachUserId}
            athleteLocalId={athleteLocalId}
            athleteName={athleteName}
          />
          </fieldset>

          {/* Attachments */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-sm font-semibold">Attachments</Label>
              {(!readOnly || attachDirectly) && !locked && <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 text-xs"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadingFile}
              >
                {uploadingFile
                  ? <Loader2 className="h-3 w-3 animate-spin" />
                  : <Paperclip className="h-3 w-3" />}
                {uploadingFile ? 'Uploading…' : 'Add file'}
              </Button>}
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                accept="image/*,video/*,application/pdf,.doc,.docx,.xls,.xlsx"
                multiple
                onChange={handleFileSelect}
              />
            </div>
            {attachments.length === 0 && !uploadingFile && (
              <p className="text-xs text-muted-foreground">
                {readOnly && !attachDirectly
                  ? 'No attachments.'
                  : `Attach images, videos (e.g. from the appointment) or documents — images and documents max 20 MB, videos max 50 MB.${attachDirectly ? ' Saved right away.' : ''}`}
              </p>
            )}
            <div className="space-y-1.5">
              {attachments.map((att) => (
                <div
                  key={att.path}
                  className="flex items-center gap-2 p-2 rounded border bg-background"
                >
                  {att.type === 'image' && signedUrls[att.path] ? (
                    <img
                      src={signedUrls[att.path]}
                      alt={att.name}
                      className="h-10 w-10 rounded object-cover shrink-0 cursor-pointer"
                      onClick={() => window.open(signedUrls[att.path], '_blank')}
                    />
                  ) : (
                    <div className="h-10 w-10 rounded bg-muted flex items-center justify-center shrink-0">
                      {att.type === 'image'
                        ? <FileImage className="h-5 w-5 text-muted-foreground" />
                        : att.type === 'video'
                          ? <Film className="h-5 w-5 text-muted-foreground" />
                          : <FileText className="h-5 w-5 text-muted-foreground" />}
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium truncate">{att.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {att.size >= 1024 * 1024
                        ? `${(att.size / 1024 / 1024).toFixed(1)} MB`
                        : `${Math.round(att.size / 1024)} KB`}
                    </p>
                  </div>
                  {signedUrls[att.path] && (
                    <a
                      href={signedUrls[att.path]}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Button type="button" variant="ghost" size="icon" className="h-7 w-7">
                        <ExternalLink className="h-3.5 w-3.5" />
                      </Button>
                    </a>
                  )}
                  {(!readOnly || attachDirectly) && !locked && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive shrink-0"
                      title="Remove attachment"
                      onClick={() => handleRemoveAttachment(att.path)}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
            <AlertDialog open={removeTarget !== null} onOpenChange={(o) => { if (!o) setRemoveTarget(null); }}>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Remove this attachment?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {removeTarget?.name} is deleted from the anamnesis and from the storage. This cannot be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    onClick={() => { void confirmRemoveAttachment(); }}>
                    Remove
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>

          {/* AI Summary */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-sm font-semibold">AI Summary</Label>
              {!locked && <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 text-xs"
                onClick={handleGenerateSummary}
                disabled={generatingSummary}
              >
                {generatingSummary
                  ? <Loader2 className="h-3 w-3 animate-spin" />
                  : <Sparkles className="h-3 w-3" />}
                {aiSummary ? 'Regenerate' : 'Generate'}
              </Button>}
            </div>
            {summaryQuestions.length > 0 && !generatingSummary && (
              <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-2.5 space-y-2">
                <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
                  {summaryQuestions.length === 1 ? 'The AI has one question' : `The AI has ${summaryQuestions.length} questions`} — left out of the summary until answered
                </p>
                {summaryQuestions.map((q, i) => (
                  <div key={i} className="space-y-1">
                    <p className="text-sm">{q}</p>
                    <Input className="h-8 text-sm bg-background" value={summaryAnswers[i] ?? ''} placeholder="Your answer (leave empty to skip)"
                      onChange={(e) => setSummaryAnswers((prev) => prev.map((a, j) => (j === i ? e.target.value : a)))} />
                  </div>
                ))}
                <Button size="sm" className="h-7 gap-1.5 text-xs" disabled={!summaryAnswers.some((a) => a.trim())} onClick={handleGenerateSummary}>
                  <Sparkles className="h-3 w-3" />Answer &amp; write again
                </Button>
              </div>
            )}
            {summaryClarified.length > 0 && (
              <div className="text-xs">
                <button type="button" className="text-muted-foreground hover:text-foreground underline-offset-2 hover:underline"
                  onClick={() => setShowClarified((v) => !v)}>
                  {summaryClarified.length === 1 ? '1 earlier answer is used' : `${summaryClarified.length} earlier answers are used`}
                  {showClarified ? ' — hide' : ' — show'}
                </button>
                {showClarified && (
                  <ul className="mt-1.5 space-y-1">
                    {summaryClarified.map((c, i) => (
                      <li key={`${i}-${c.question}`} className="flex items-start gap-2 rounded border bg-muted/20 px-2 py-1.5">
                        <span className="flex-1 min-w-0">
                          <span className="text-muted-foreground">{c.question}</span>
                          <span className="block">{c.answer}</span>
                        </span>
                        {!locked && (
                          <button type="button" title="Don't use this answer any more" onClick={() => forgetClarification(i)}
                            className="shrink-0 p-0.5 text-muted-foreground hover:text-destructive">
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {aiSummary ? (
              <div className="rounded-md border bg-muted/30 p-3 text-sm whitespace-pre-wrap">
                {renderMarkdown(aiSummary)}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Click "Generate" for a structured summary of the answers and your notes — only what is stated, nothing added.
              </p>
            )}
          </div>

          {recordId && <AnamnesisChangeHistory anamnesisId={recordId} />}
        </div>
      </div>

      {/* Footer */}
      <div className="shrink-0 px-6 py-4 border-t flex items-center justify-between gap-3">
        {onDelete ? (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive gap-1.5" disabled={isDeleting}>
                {isDeleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                Delete
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete this anamnesis record?</AlertDialogTitle>
                <AlertDialogDescription>
                  This record will be permanently deleted. This action cannot be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  onClick={onDelete}
                >
                  Delete
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        ) : (
          <div />
        )}
        <div className="flex items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                disabled={printing || templateSnapshot.sections.length === 0}
                title="Worksheet for the appointment: answers given so far, space to write for everything else"
              >
                {printing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Printer className="h-3.5 w-3.5" />}
                Print PDF
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="z-[100]">
              {printLangs.map((l) => (
                <DropdownMenuItem key={l} onClick={() => handlePrint(l)}>
                  {l === 'de' ? 'German labels (Deutsch)' : 'English labels'}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {recordId && (
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={templateSnapshot.sections.length === 0 || (mode === 'edit' && dirty)}
              title={mode === 'edit' && dirty ? 'Save your changes first' : 'Compact report after the appointment: answered questions, notes, summary'}
              onClick={() => setReportOpen(true)}
            >
              <FileText className="h-3.5 w-3.5" />
              Report
            </Button>
          )}
          {recordId && reportOpen && (
            <AnamnesisReportDialog
              open
              onClose={() => setReportOpen(false)}
              recordId={recordId}
              defaultLang={printLangs[0]}
              changedByName={changedByName}
              generatingSummary={generatingSummary}
              onGenerateSummary={handleGenerateSummary}
              onGenerateBrief={generateBrief}
              source={{
                templateName: templateSnapshot.name,
                sections: templateSnapshot.sections,
                customQuestions,
                fieldValues,
                customFieldValues,
                conductedAt,
                consent,
                athlete: pdfAthlete,
                branding: orgBranding,
                coachName: coachProfile?.name,
                contactEmail: coachProfile?.contactEmail,
                notes: noteEntries,
                aiSummary,
                attachments,
                formSubmittedAt: initial?.formSubmittedAt ?? null,
              }}
            />
          )}
          {locked ? (
            <ViewOnlyBadge show label="health data" title={HEALTH_VIEW_ONLY_TITLE} />
          ) : readOnly ? (
            <>
              <EditingByChip name={lockHolder} />
              <Button size="sm" className="gap-1.5" disabled={editBusy} onClick={() => (onBeginEdit ? onBeginEdit(() => setMode('edit')) : setMode('edit'))}>
                {editBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pencil className="h-3.5 w-3.5" />}
                Edit
              </Button>
            </>
          ) : (
            <>
              {savedAnswers && (
                <Button variant="ghost" size="sm" onClick={discardEdits} disabled={isSaving}>
                  Cancel
                </Button>
              )}
              <Button
                size="sm"
                onClick={handleSave}
                disabled={isSaving}
              >
                {isSaving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                Save
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Record list item ──────────────────────────────────────────────────────────

function RecordCard({
  record,
  onClick,
  editingBy = null,
}: {
  record: AthleteAnamnesis;
  onClick: () => void;
  /** Someone else is editing this anamnesis right now */
  editingBy?: string | null;
}) {
  const dateLabel = (() => {
    try {
      return format(parseISO(record.conductedAt + 'T12:00:00'), 'd MMM yyyy');
    } catch {
      return record.conductedAt;
    }
  })();

  const preview = record.aiSummary
    ? (() => { const s = stripMarkdown(record.aiSummary!); return s.slice(0, 120) + (s.length > 120 ? '…' : ''); })()
    : record.notes.slice(0, 120) + (record.notes.length > 120 ? '…' : '');

  const totalFields = record.templateSnapshot.sections.reduce((s, sec) => s + sec.fields.length, 0);

  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left p-4 rounded-lg border bg-card hover:bg-accent/50 transition-colors flex items-start gap-3"
    >
      <div className="mt-0.5 shrink-0 h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center">
        <ClipboardList className="h-4 w-4 text-primary" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-2 flex-wrap">
          <span className="text-sm font-medium">{dateLabel}</span>
          {record.templateSnapshot.name && (
            <Badge variant="secondary" className="text-xs px-1.5 py-0">
              {record.templateSnapshot.name}
            </Badge>
          )}
          {record.aiSummary && (
            <Badge variant="outline" className="text-xs px-1.5 py-0 gap-1">
              <Sparkles className="h-2.5 w-2.5" />
              AI Summary
            </Badge>
          )}
          {(record.attachments?.length ?? 0) > 0 && (
            <Badge variant="outline" className="text-xs px-1.5 py-0 gap-1">
              <Paperclip className="h-2.5 w-2.5" />
              {record.attachments.length}
            </Badge>
          )}
          {record.formStatus === 'sent' && (
            <Badge variant="outline" className="text-xs px-1.5 py-0 border-amber-300 text-amber-800 bg-amber-50">
              {record.formExpiresAt && new Date(record.formExpiresAt) < new Date() ? 'Form link expired' : 'Waiting for athlete'}
            </Badge>
          )}
          {record.formStatus === 'submitted' && (
            <Badge variant="outline" className="text-xs px-1.5 py-0 border-blue-300 text-blue-800 bg-blue-50">
              Filled in by athlete
            </Badge>
          )}
          <EditingByChip name={editingBy} />
        </div>
        {preview && (
          <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{preview}</p>
        )}
        {!preview && (
          <p className="text-xs text-muted-foreground mt-0.5 italic">
            {totalFields} fields · {record.customQuestions.length} custom question{record.customQuestions.length !== 1 ? 's' : ''}
          </p>
        )}
      </div>
      <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0 mt-1" />
    </button>
  );
}

// ── Main tab component ────────────────────────────────────────────────────────

interface AthleteAnamnesisTabProps {
  athlete: Athlete;
  /** Open the "New Anamnesis" dialog immediately (hand-off from the Add Athlete dialog). */
  autoOpenNew?: boolean;
  onAutoOpenHandled?: () => void;
  /** Saves profile changes the athlete made in the anamnesis form ("About you") */
  onUpdateAthlete?: (updates: Partial<Athlete>) => Promise<void>;
}

export function AthleteAnamnesisTab({ athlete, autoOpenNew = false, onAutoOpenHandled, onUpdateAthlete }: AthleteAnamnesisTabProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  // The account holding the anamneses (the organization's for members, lib/dataScope)
  const { dataId: athletesId } = useDataScope('athletes');
  // Health unticked in the rights grid: anamneses can be read, not created, changed or deleted
  const healthLocked = useHealthReadOnly();
  const {
    anamneses, loading, createAnamnesis, updateAnamnesis, updateAnamnesisRecord, fetchUpdatedAt, fetchOne, deleteAnamnesis,
    sendFormLink, updateFormLink, markProfileApplied,
  } = useAthleteAnamneses(athlete.id);
  const privacy = useCoachPrivacyNotice();
  const [sendOpen, setSendOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);

  const athleteName = [athlete.firstName, athlete.lastName].filter(Boolean).join(' ') || 'Athlete';

  // Basic profile info shown above the form so the coach has context without re-entering it
  const athleteInfoLine = useMemo(() => {
    const age = athlete.birthday
      ? Math.floor((Date.now() - new Date(athlete.birthday + 'T12:00:00').getTime()) / (365.25 * 24 * 60 * 60 * 1000))
      : null;
    const sports = athlete.sports?.length ? athlete.sports : athlete.sport ? [athlete.sport] : [];
    return [
      athleteName,
      age !== null ? `${age} years` : null,
      athlete.sex ? SEX_LABELS[athlete.sex] : null,
      sports.length ? sports.join(', ') : null,
      athlete.occupation,
    ].filter(Boolean).join(' · ');
  }, [athlete, athleteName]);

  const [sheetOpen, setSheetOpen] = useState(false);
  const [selectedRecord, setSelectedRecord] = useState<AthleteAnamnesis | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  // Unsaved changes in edit mode → ask before the dialog closes
  const [formDirty, setFormDirty] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const handleDialogOpenChange = (open: boolean) => {
    if (!open && formDirty) { setConfirmDiscardOpen(true); return; }
    setSheetOpen(open);
    if (!open) setFormDirty(false);
  };

  // Creating or editing an anamnesis locks the athlete for other coaches (lib/athleteLock)
  const editGate = useBeginAthleteEdit(athlete.id);
  const lockHolders = useAthleteLockHolders(athlete.id, user?.id);
  // Remounts the form (fresh data, edit mode) when editing starts on a newer version of the record
  const [formEpoch, setFormEpoch] = useState(0);
  const [startInEdit, setStartInEdit] = useState(false);
  // The open form (a new record keeps its form when its first note stores it)
  const [formKey, setFormKey] = useState('new');

  // A new anamnesis locks nothing (nobody else can be editing it)
  const openNew = () => {
    setSelectedRecord(null);
    setFormKey('new');
    setStartInEdit(false);
    setFormEpoch((e) => e + 1);
    setSheetOpen(true);
  };

  /** The stored version the open form shows (its change time) — moves on with this coach's own saves */
  const basisRef = useRef<{ id: string; updatedAt: string } | null>(null);
  const noteOwnSave = (stored: AthleteAnamnesis) => {
    if (basisRef.current?.id === stored.id) basisRef.current = { id: stored.id, updatedAt: stored.updatedAt };
  };

  /** Edit on a saved record: the lock and "did someone else save it?" at the same time */
  const beginRecordEdit = (go: () => void) => {
    const record = selectedRecord;
    if (!record) { go(); return; }
    const storedAt = fetchUpdatedAt(record.id);
    void editGate.begin(`anamnesis:${record.id}`, 'this anamnesis', async () => {
      const at = await storedAt;
      const basis = basisRef.current?.id === record.id ? basisRef.current.updatedAt : record.updatedAt;
      if (at && at !== basis) {
        // Someone saved meanwhile: open their version in edit mode
        const fresh = await fetchOne(record.id);
        if (fresh) {
          basisRef.current = { id: fresh.id, updatedAt: fresh.updatedAt };
          setSelectedRecord(fresh);
          setFormKey(fresh.id);
          setStartInEdit(true);
          setFormEpoch((e) => e + 1);
          return;
        }
      }
      go();
    });
  };

  useEffect(() => {
    if (autoOpenNew) {
      openNew();
      onAutoOpenHandled?.();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenNew]);

  const openRecord = (record: AthleteAnamnesis) => {
    basisRef.current = { id: record.id, updatedAt: record.updatedAt };
    setSelectedRecord(record);
    setFormKey(record.id);
    setStartInEdit(false);
    setFormEpoch((e) => e + 1);
    setSheetOpen(true);
  };

  /** Resolves with the record's id when saved. An edited record stays open (back in the read-only view). */
  const handleSave = async (data: Omit<AthleteAnamnesis, 'id' | 'coachUserId' | 'createdAt' | 'updatedAt'>): Promise<string | null> => {
    setIsSaving(true);
    try {
      if (selectedRecord) {
        const stored = await updateAnamnesisRecord(selectedRecord.id, data);
        if (stored) noteOwnSave(stored);
        if (stored) {
          toast({ title: 'Anamnesis saved' });
          return selectedRecord.id;
        }
        toast({ title: 'Error', description: 'Could not save.', variant: 'destructive' });
        return null;
      }
      const created = await createAnamnesis(data);
      if (created) {
        toast({ title: 'Anamnesis created' });
        setFormDirty(false);
        setSheetOpen(false);
        return created.id;
      }
      toast({ title: 'Error', description: 'Could not create record.', variant: 'destructive' });
      return null;
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedRecord) return;
    // Fire-and-forget cleanup of stored files
    (selectedRecord.attachments ?? []).forEach((att) => {
      deleteFile(att.path).catch(() => {});
    });
    setIsDeleting(true);
    const ok = await deleteAnamnesis(selectedRecord.id);
    setIsDeleting(false);
    if (ok) {
      toast({ title: 'Deleted' });
      setSheetOpen(false);
    } else {
      toast({ title: 'Error', description: 'Could not delete.', variant: 'destructive' });
    }
  };

  return (
    <div className="flex flex-col h-full">
      {editGate.dialog}
      {/* Header */}
      <div className="flex items-center justify-between px-1 py-2 shrink-0">
        <div>
          <p className="text-xs text-muted-foreground">
            {loading
              ? 'Loading…'
              : anamneses.length > 0
                ? `${anamneses.length} record${anamneses.length !== 1 ? 's' : ''}`
                : 'No records yet'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" className="h-8 gap-1.5 text-muted-foreground" onClick={() => setPrivacyOpen(true)} title="Privacy notice shown in the form link">
            <ShieldCheck className="h-3.5 w-3.5" />
            Privacy notice
          </Button>
          {healthLocked ? <ViewOnlyBadge show label="health data" title={HEALTH_VIEW_ONLY_TITLE} /> : (
            <>
              <Button size="sm" variant="outline" className="gap-1.5 h-8" onClick={() => setSendOpen(true)}>
                <Send className="h-3.5 w-3.5" />
                Send form link
              </Button>
              <Button size="sm" className="gap-1.5 h-8" onClick={openNew}>
                <Plus className="h-3.5 w-3.5" />
                New Anamnesis
              </Button>
            </>
          )}
        </div>
      </div>

      {/* List */}
      <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-1">
        {loading && (
          <div className="flex justify-center py-10">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        )}

        {!loading && anamneses.length === 0 && (
          <div className="flex flex-col items-center justify-center py-16 text-center px-4">
            <ClipboardList className="h-8 w-8 text-muted-foreground mb-2" />
            <p className="text-sm font-medium mb-1">No anamnesis records</p>
            {!healthLocked && (
              <>
                <p className="text-xs text-muted-foreground mb-4">
                  Create the first record to document this athlete's intake assessment.
                </p>
                <Button size="sm" onClick={openNew} className="gap-1.5">
                  <Plus className="h-3.5 w-3.5" />
                  New Anamnesis
                </Button>
              </>
            )}
          </div>
        )}

        {!loading && onUpdateAthlete && anamneses.map((record) => (
          <ProfileAnswersBanner
            key={`profile-${record.id}`}
            athlete={athlete}
            record={record}
            onApply={async (patch) => {
              await onUpdateAthlete(patch);
              await markProfileApplied(record.id);
              toast({ title: 'Profile updated' });
            }}
            onDismiss={() => markProfileApplied(record.id)}
          />
        ))}

        {!loading && anamneses.map((record) => (
          <RecordCard key={record.id} record={record} onClick={() => openRecord(record)} editingBy={lockHolders.get(`anamnesis:${record.id}`) ?? null} />
        ))}
      </div>

      {/* Dialog for create / edit */}
      <Dialog open={sheetOpen} onOpenChange={handleDialogOpenChange}>
        <DialogContent className="max-w-[720px] w-full max-h-[90vh] flex flex-col gap-0 p-0">
          <DialogHeader className="px-6 pt-6 pb-4 shrink-0">
            <DialogTitle>
              {selectedRecord
                ? `Anamnesis · ${(() => {
                    try { return format(parseISO(selectedRecord.conductedAt + 'T12:00:00'), 'd MMM yyyy'); }
                    catch { return selectedRecord.conductedAt; }
                  })()}`
                : 'New Anamnesis'}
            </DialogTitle>
            <DialogDescription>{athleteInfoLine}</DialogDescription>
          </DialogHeader>
          {selectedRecord && (() => {
            const live = anamneses.find(a => a.id === selectedRecord.id) ?? selectedRecord;
            const consent = live.consent;
            if (live.formStatus !== 'sent' && !consent) {
              const noticeReady = isPrivacyNoticeComplete(privacy);
              return (
                <div className="px-6 pb-3 shrink-0 flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5"
                    disabled={!noticeReady}
                    onClick={async () => {
                      const ok = await updateFormLink(live.id, 'renew');
                      toast(ok
                        ? { title: 'Form link created', description: 'Copy it from the box above the form.' }
                        : { title: 'Could not create the link', variant: 'destructive' });
                    }}
                  >
                    <Send className="h-3.5 w-3.5" />
                    Send form link for this anamnesis
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    {noticeReady
                      ? 'The athlete fills in the sections ticked "Filled in by athlete". Save your changes first.'
                      : 'Add your privacy notice first (button above the list), plus business name and contact email in your Coach Profile.'}
                  </span>
                </div>
              );
            }
            return (
              <div className="px-6 pb-3 space-y-2 shrink-0">
                <FormLinkBox
                  record={live}
                  athleteName={athleteName}
                  onRenew={() => updateFormLink(live.id, 'renew')}
                  onWithdraw={() => updateFormLink(live.id, 'withdraw')}
                />
                {live.formStatus === 'sent' && (
                  <p className="text-xs text-muted-foreground">
                    Saving here while the athlete is still filling in the form can overwrite their latest answers.
                  </p>
                )}
                {consent && (
                  <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-green-600 shrink-0" />
                    Filled in by the athlete on {format(parseISO(consent.consentedAt), 'd MMM yyyy, HH:mm')} · consent given
                    {consent.guardianName ? ` by parent/guardian ${consent.guardianName}` : ''}
                    {consent.noticeVersion ? ` · privacy notice v${consent.noticeVersion}` : ''}
                    {consent.language ? ` · ${consent.language.toUpperCase()}` : ''}
                  </p>
                )}
              </div>
            );
          })()}
          <RecordForm
            key={`${formKey}-${formEpoch}`}
            startInEdit={startInEdit}
            onBeginEdit={beginRecordEdit}
            onEditLost={() => { setFormDirty(false); setSheetOpen(false); }}
            lockHolder={selectedRecord ? lockHolders.get(`anamnesis:${selectedRecord.id}`) ?? null : null}
            initial={selectedRecord
              ? {
                  athleteLocalId: athlete.id,
                  templateId: selectedRecord.templateId,
                  templateSnapshot: selectedRecord.templateSnapshot,
                  conductedAt: selectedRecord.conductedAt,
                  customQuestions: selectedRecord.customQuestions,
                  fieldValues: selectedRecord.fieldValues,
                  customFieldValues: selectedRecord.customFieldValues,
                  notes: selectedRecord.notes,
                  noteEntries: selectedRecord.noteEntries,
                  aiSummary: selectedRecord.aiSummary,
                  aiClarifications: selectedRecord.aiClarifications ?? [],
                  attachments: selectedRecord.attachments ?? [],
                }
              : null}
            athleteLocalId={athlete.id}
            athleteName={athleteName}
            athlete={athlete}
            consent={selectedRecord ? (anamneses.find(a => a.id === selectedRecord.id) ?? selectedRecord).consent : null}
            formLanguage={selectedRecord?.formLanguage}
            coachUserId={athletesId ?? ''}
            onSave={handleSave}
            onCreateEarly={async (data) => {
              const created = await createAnamnesis(data);
              if (!created) return null;
              basisRef.current = { id: created.id, updatedAt: created.updatedAt };
              setSelectedRecord(created);
              return created.id;
            }}
            recordId={selectedRecord?.id}
            onPatch={selectedRecord ? async (updates) => {
              const stored = await updateAnamnesisRecord(selectedRecord.id, updates);
              if (stored) noteOwnSave(stored);
              return !!stored;
            } : undefined}
            editBusy={editGate.busy}
            onDirtyChange={setFormDirty}
            onDelete={selectedRecord && !healthLocked ? handleDelete : undefined}
            isSaving={isSaving}
            isDeleting={isDeleting}
            locked={healthLocked}
          />
        </DialogContent>
      </Dialog>

      <SendFormLinkDialog
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        athleteName={athleteName}
        privacy={privacy}
        onCreate={(templateId, snapshot) => sendFormLink(templateId, snapshot)}
        onRenew={(id) => updateFormLink(id, 'renew')}
        onWithdraw={(id) => updateFormLink(id, 'withdraw')}
      />
      <PrivacyNoticeDialog open={privacyOpen} onClose={() => setPrivacyOpen(false)} privacy={privacy} />

      <AlertDialog open={confirmDiscardOpen} onOpenChange={setConfirmDiscardOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              You changed answers in edit mode without saving. Notes and the AI summary are already saved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { setConfirmDiscardOpen(false); setFormDirty(false); setSheetOpen(false); }}
            >
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
