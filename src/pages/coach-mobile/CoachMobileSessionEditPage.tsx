import { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ChevronLeft, ChevronDown, ChevronRight, Plus, Minus, Check,
  Info, RefreshCw, Dumbbell, Trash2, Link2, AlignLeft,
  GripVertical, Settings2, MoreVertical, Copy, ClipboardList, CheckCircle2, History, Lock, Pencil, X, PlayCircle,
  Hourglass, ArrowLeftRight,
} from 'lucide-react';
import { DragDropContext, Droppable, Draggable } from '@hello-pangea/dnd';
import type { DropResult, DragStart } from '@hello-pangea/dnd';
import { cn } from '@/lib/utils';
import { supabase } from '@/lib/supabase';
import { checkSessionLock, type SessionLockInfo } from '@/utils/sessionLock';
import type { AthleteScheduleEntry, ExerciseSummary, SessionSummary } from '@/hooks/useAthleteApp';
import { IntensityBadge, INTENSITY_CONFIG } from '@/components/athlete-app/IntensityBadge';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from 'react-i18next';
import { useCustomLibraries } from '@/contexts/CustomLibrariesContext';
import { useToolboxData } from '@/hooks/useToolboxData';
import type { CustomLibrary, CustomExercise, Circuit } from '@/contexts/CustomLibrariesContext';
import type { ToolboxEntry } from '@/types/toolbox';
import { ExerciseHistorySheet } from '@/components/shared/ExerciseHistorySheet';
import { SessionCommentsPanel } from '@/components/coach-mobile/SessionCommentsPanel';
import { parseExerciseComments, selectWithOptionalColumns, type ExerciseComment } from '@/utils/sessionComments';
import { LoggedExerciseResult, type LoggedEntry } from '@/components/workout/LoggedExerciseResult';
import { UnfinishedSessionDialog } from '@/components/workout/UnfinishedSessionDialog';
import { EditLoggedTiming, EditTimingButton } from '@/components/workout/SessionTiming';
import { findUnfinishedLogId } from '@/utils/unfinishedSession';
import { useMyAthletes } from '@/hooks/useMyAthletes';
import { notifyEditTakenOver, useBeginAthleteEdit, useCalendarWriteGate } from '@/components/athletes/AthleteEditGate';
import { useAthleteEditSession } from '@/lib/athleteLock';
import { exerciseLibrariesOnly } from '@/contexts/CustomLibrariesContext';

// ── Section helpers ───────────────────────────────────────────────────────────

interface SectionData {
  id: string;
  name: string;
  order: number;
  notes?: string;
  exercises: ExerciseSummary[];
}

function groupIntoSections(exercises: ExerciseSummary[]): SectionData[] {
  if (exercises.length === 0) return [];
  const map = new Map<string, SectionData>();
  for (const ex of exercises) {
    const sid = ex.sectionId ?? '__none__';
    if (!map.has(sid)) {
      map.set(sid, {
        id: sid,
        name: ex.sectionName ?? (sid === '__none__' ? 'Session' : 'Section'),
        order: ex.sectionOrder ?? 0,
        notes: ex.sectionNotes || undefined,
        exercises: [],
      });
    }
    map.get(sid)!.exercises.push(ex);
  }
  return Array.from(map.values())
    .sort((a, b) => a.order - b.order)
    .map(s => ({ ...s, exercises: [...s.exercises].sort((a, b) => a.order - b.order) }));
}

/** The session's date for headers, e.g. "Mon 6 Oct" */
function sessionDateLabel(date?: string): string {
  if (!date) return '';
  const d = new Date(date.slice(0, 10) + 'T12:00:00');
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

function getSetCount(ex: ExerciseSummary): number {
  if (ex.isCircuit) return Math.max(1, Number(ex.circuitRounds ?? 3));
  if (ex.plannedParams) {
    const setsKey = Object.keys(ex.plannedParams).find(k => /^sets?$/i.test(k));
    if (setsKey) {
      const n = Number(ex.plannedParams[setsKey]);
      if (n > 0) return n;
    }
  }
  return ex.plannedSets && ex.plannedSets > 0 ? ex.plannedSets : 3;
}

/**
 * Get the columns to display for an exercise.
 * If `visibleParams` is explicitly set, always use those — do NOT filter by
 * "has a value yet", because that causes all other columns to vanish the moment
 * the user fills in the first set of one param.
 */
function getParamColumns(ex: ExerciseSummary): string[] {
  // Only the rest parameter flagged in the Training Toolbox (restParamName) is left out — not
  // everything named "…rest…" (e.g. rest between reps in intervals is a normal column)

  // visibleParams are the columns the coach chose (per exercise, synced from the session sheet) —
  // show them all, also those without a planned value yet (e.g. Weight when the intensity is
  // prescribed via RiR: the athlete enters the weight while logging)
  if (ex.visibleParams && ex.visibleParams.length > 0) {
    const candidates = ex.visibleParams.filter(p => p !== ex.restParamName);
    if (candidates.length > 0) return candidates;
  }

  // Fall back: derive from plannedParams keys (strip _setN suffix)
  if (ex.plannedParams) {
    const bases = new Set<string>();
    for (const key of Object.keys(ex.plannedParams)) {
      if (/^sets?$/i.test(key)) continue;
      const m = key.match(/^(.+)_set\d+$/);
      if (m) bases.add(m[1]);
    }
    const candidates = Array.from(bases).filter(p => p !== ex.restParamName);
    if (candidates.length > 0) return candidates;
  }

  return ['Reps'];
}

function getPlannedValue(ex: ExerciseSummary, paramName: string, setIdx: number): string {
  if (!ex.plannedParams) return '';
  const perSetVal = ex.plannedParams[`${paramName}_set${setIdx + 1}`];
  if (perSetVal !== undefined && perSetVal !== null && perSetVal !== '') return String(perSetVal);
  const plainVal = ex.plannedParams[paramName];
  if (plainVal !== undefined && plainVal !== null && plainVal !== '') return String(plainVal);
  return '';
}

function initSectionNotesMap(exercises: ExerciseSummary[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const ex of exercises) {
    if (ex.sectionId && ex.sectionNotes && !map[ex.sectionId]) {
      map[ex.sectionId] = ex.sectionNotes;
    }
  }
  return map;
}

/** Collect all candidate param names an exercise could display. */
function getCandidateParams(ex: ExerciseSummary, toolboxEntries: ToolboxEntry[]): string[] {
  // Only the rest parameter flagged in the Training Toolbox (restParamName) is left out — not
  // everything named "…rest…" (e.g. rest between reps in intervals is a normal column)
  const params = new Set<string>();

  if (ex.visibleParams) {
    for (const p of ex.visibleParams) params.add(p);
  }
  if (ex.plannedParams) {
    for (const key of Object.keys(ex.plannedParams)) {
      if (/^sets?$/i.test(key)) continue;
      const m = key.match(/^(.+)_set\d+$/);
      if (m) params.add(m[1]);
      else params.add(key);
    }
  }
  if (ex.methodKey) {
    const stripped = ex.methodKey.includes('::') ? ex.methodKey.split('::')[0] : ex.methodKey;
    for (const entry of toolboxEntries) {
      const methodId = entry.subCategory ? `${entry.category} - ${entry.subCategory}` : entry.category;
      if (methodId !== stripped) continue;
      if (entry.isFrequencyParameter || entry.isSetParameter) continue;
      params.add(entry.parameterName);
    }
  }
  return Array.from(params).filter(
    p => p !== ex.restParamName && !/^sets?$/i.test(p) && !/_unit$/i.test(p),
  );
}

// ── Exercise detail dialog ─────────────────────────────────────────────────────

interface ExerciseDetailTarget { name: string; videoUrl?: string; description?: string; exerciseLibraryId?: string }

function normalizeUrl(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

function getYouTubeVideoId(raw: string): string | null {
  const s = raw.trim();
  const m = s.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  return null;
}

/** Looks up the current video/description for an exercise by its library ID —
 *  shared by the detail dialog's fallback and the save-time snapshot refresh. */
function resolveExerciseDetail(
  libraries: CustomLibrary[],
  exerciseLibraryId: string | undefined,
): { videoUrl?: string; description?: string } {
  if (!exerciseLibraryId) return {};
  for (const lib of libraries) {
    const ex = lib.exercises.find(e => e.id === exerciseLibraryId);
    if (!ex) continue;
    let videoUrl = ex.videoUrl;
    if (!videoUrl) {
      const vidCol = lib.columns.find(c => c.role === 'video');
      if (vidCol) { const v = ex.data[vidCol.id]; if (typeof v === 'string' && v) videoUrl = v; }
    }
    let description = ex.description;
    if (!description) {
      const descCol = lib.columns.find(c => c.role === 'description');
      if (descCol) { const d = ex.data[descCol.id]; if (typeof d === 'string' && d) description = d; }
    }
    return { videoUrl, description };
  }
  return {};
}

function ExerciseDetailDialog({ target, onClose }: { target: ExerciseDetailTarget | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { libraries } = useCustomLibraries();

  // Fall back to live library data when the session snapshot didn't carry video/description
  const fallback = resolveExerciseDetail(libraries, target?.exerciseLibraryId);
  const resolvedVideoUrl = target?.videoUrl || fallback.videoUrl;
  const resolvedDescription = target?.description || fallback.description;

  const videoId = resolvedVideoUrl ? getYouTubeVideoId(resolvedVideoUrl) : null;
  const safeUrl = videoId ? `https://www.youtube.com/watch?v=${videoId}` : (resolvedVideoUrl ? normalizeUrl(resolvedVideoUrl) : null);
  const thumbnailUrl = videoId ? `https://img.youtube.com/vi/${videoId}/hqdefault.jpg` : null;

  if (!target) return null;
  const hasContent = !!(safeUrl || resolvedDescription);
  return (
    <Dialog open={!!target} onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="w-[calc(100vw-32px)] max-w-[400px] rounded-2xl max-h-[80vh] overflow-y-auto p-0">
        <div className="px-5 pt-5 pb-7 space-y-4">
          <DialogHeader>
            <DialogTitle className="text-left">{target.name}</DialogTitle>
          </DialogHeader>
          {!hasContent && (
            <p className="text-sm text-muted-foreground text-center py-6">{t('coachMobile.sessionEdit.exerciseDetail.noDetails')}</p>
          )}
          {thumbnailUrl && safeUrl && (
            <a href={safeUrl} target="_blank" rel="noopener noreferrer"
              className="block rounded-xl overflow-hidden relative group">
              <img src={thumbnailUrl} alt={`${target.name} video`}
                className="w-full object-cover aspect-video bg-muted"
                onError={e => {
                  const img = e.currentTarget;
                  if (img.src.includes('hqdefault')) img.src = img.src.replace('hqdefault', 'mqdefault');
                  else if (img.src.includes('mqdefault')) img.src = img.src.replace('mqdefault', 'sddefault');
                }} />
              <div className="absolute inset-0 flex items-center justify-center bg-black/20 group-active:bg-black/30 transition-colors">
                <div className="w-12 h-12 rounded-full bg-white/90 flex items-center justify-center shadow-lg">
                  <svg className="w-5 h-5 text-red-600 ml-0.5" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                </div>
              </div>
            </a>
          )}
          {safeUrl && !thumbnailUrl && (
            <a href={safeUrl} target="_blank" rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 w-full rounded-xl border py-2.5 text-sm font-medium text-primary hover:bg-primary/5 active:bg-primary/10 transition-colors">
              {t('coachMobile.sessionEdit.exerciseDetail.watchVideo')}
            </a>
          )}
          {resolvedDescription && (
            <div className="space-y-1">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">{t('coachMobile.sessionEdit.exerciseDetail.description')}</p>
              <p className="text-sm text-foreground leading-relaxed whitespace-pre-line">{resolvedDescription}</p>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Shared constraint for portal sheets (phone-shell centering on desktop) ────
const SHEET_CENTER = 'sm:w-[480px] sm:left-1/2 sm:right-auto sm:-translate-x-1/2';

// ── Intensity picker sheet ─────────────────────────────────────────────────────

function IntensityPickerSheet({
  open, title, current, onSelect, onClose,
}: {
  open: boolean; title: string; current: string | null | undefined;
  onSelect: (v: string | null) => void; onClose: () => void;
}) {
  const { t } = useTranslation();
  const levels = Object.entries(INTENSITY_CONFIG)
    .filter(([k]) => /^\d+$/.test(k))
    .sort((a, b) => parseInt(a[0]) - parseInt(b[0]));
  return (
    <Sheet open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <SheetContent side="bottom" className={cn('rounded-t-2xl flex flex-col', SHEET_CENTER)}
        style={{ maxHeight: '75vh', paddingBottom: 'max(env(safe-area-inset-bottom), 24px)' }}>
        <SheetHeader className="mb-4 px-4 pt-4 shrink-0">
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        <div className="overflow-y-auto flex-1 px-4">
          <div className="grid grid-cols-1 gap-2 pb-4">
            {levels.map(([key, cfg]) => (
              <button key={key} onClick={() => onSelect(key)}
                className={cn('flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left active:opacity-70 transition-colors',
                  current === key ? 'border-primary bg-primary/5' : 'hover:bg-muted/50')}>
                {current === key ? <Check className="h-4 w-4 text-primary shrink-0" /> : <div className="w-4 shrink-0" />}
                <span className={cn('text-sm font-medium px-2.5 py-1 rounded-full', cfg.color)}>{cfg.label}</span>
              </button>
            ))}
            <button onClick={() => onSelect(null)} className="text-xs text-muted-foreground py-3 text-center active:opacity-70">
              {t('coachMobile.sessionEdit.intensityPicker.clearIntensity')}
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

// ── Exercise / Circuit picker (centered dialog) ───────────────────────────────

/** A long list is cut here — searching narrows it down (a phone shouldn't draw thousands of rows) */
const PICKER_LIMIT = 150;
const ALL_LIBRARIES = '__all__';

function exerciseNameIn(lib: CustomLibrary, ex: CustomExercise): string {
  const col = lib.columns.find(c => c.required) ?? lib.columns.find(c => !c.role) ?? lib.columns[0];
  return col ? (String(ex.data[col.id] ?? '') || 'Exercise') : 'Exercise';
}

/** Library dropdown: "All libraries" + each library */
function PickerLibrarySelect({ value, onChange, libraries }: {
  value: string; onChange: (id: string) => void; libraries: CustomLibrary[];
}) {
  const { t } = useTranslation();
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-10 shrink-0 text-sm" aria-label={t('coachMobile.sessionEdit.exercisePicker.library')}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-[50vh] bg-background">
        <SelectItem value={ALL_LIBRARIES} className="min-h-[40px]">{t('coachMobile.sessionEdit.exercisePicker.allLibraries')}</SelectItem>
        {libraries.map(l => (
          <SelectItem key={l.id} value={l.id} className="min-h-[40px]">{l.name}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ExercisePickerSheet({
  open, onClose, onSelectExercise, onSelectCircuit,
}: {
  open: boolean; onClose: () => void;
  onSelectExercise: (lib: CustomLibrary, ex: CustomExercise) => void;
  onSelectCircuit: (circuit: Circuit, lib: CustomLibrary) => void;
}) {
  const { t } = useTranslation();
  const { libraries } = useCustomLibraries();
  const [tab, setTab] = useState<'exercises' | 'circuits'>('exercises');
  // All libraries at first: a search finds an exercise wherever it is
  const [libId, setLibId] = useState(ALL_LIBRARIES);
  const [search, setSearch] = useState('');
  const [circuitSearch, setCircuitSearch] = useState('');
  const [circuitLibId, setCircuitLibId] = useState(ALL_LIBRARIES);

  useEffect(() => {
    if (open) { setSearch(''); setLibId(ALL_LIBRARIES); setTab('exercises'); setCircuitSearch(''); setCircuitLibId(ALL_LIBRARIES); }
  }, [open]);

  // Exercise libraries only (the circuit library holds circuits — those are on the Circuits tab)
  const exerciseLibs = useMemo(() => exerciseLibrariesOnly(libraries), [libraries]);
  const shownLibs = useMemo(
    () => (libId === ALL_LIBRARIES ? exerciseLibs : exerciseLibs.filter(l => l.id === libId)),
    [exerciseLibs, libId],
  );
  const multiLib = exerciseLibs.length > 1;
  const query = search.trim().toLowerCase();
  const matches = useMemo(() => shownLibs.flatMap(lib => lib.exercises
    .map(ex => ({ lib, ex, name: exerciseNameIn(lib, ex) }))
    .filter(m => !query || m.name.toLowerCase().includes(query))),
  [shownLibs, query]);
  // Searching across libraries: names that start with the search first
  const sorted = query
    ? [...matches].sort((a, b) => Number(!a.name.toLowerCase().startsWith(query)) - Number(!b.name.toLowerCase().startsWith(query)))
    : matches;
  const visible = sorted.slice(0, PICKER_LIMIT);

  const librariesWithCircuits = libraries.filter(l => (l.circuits ?? []).length > 0);
  const allCircuits = (circuitLibId === ALL_LIBRARIES
    ? libraries
    : libraries.filter(l => l.id === circuitLibId)
  ).flatMap(lib => (lib.circuits ?? []).map(c => ({ circuit: c, lib })));
  const filteredCircuits = circuitSearch
    ? allCircuits.filter(({ circuit }) => circuit.name.toLowerCase().includes(circuitSearch.toLowerCase()))
    : allCircuits;

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="p-0 flex flex-col gap-0 w-[92vw] sm:w-[480px] max-h-[85vh]"
        style={{ maxHeight: '85vh' }}>
        <div className="px-4 pt-4 pb-3 border-b shrink-0">
          <DialogHeader><DialogTitle>{t('coachMobile.sessionEdit.exercisePicker.title')}</DialogTitle></DialogHeader>
          <div className="flex gap-0 border rounded-lg overflow-hidden mt-3">
            {(['exercises', 'circuits'] as const).map(t => (
              <button key={t} onClick={() => setTab(t)}
                className={cn('flex-1 py-2 text-sm font-medium capitalize transition-colors',
                  tab === t ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground bg-background')}>
                {t}
              </button>
            ))}
          </div>
        </div>

        {tab === 'exercises' ? (
          <div className="flex flex-col flex-1 min-h-0 px-4 pt-3 gap-2">
            {multiLib && <PickerLibrarySelect value={libId} onChange={setLibId} libraries={exerciseLibs} />}
            <input type="text" value={search} onChange={e => setSearch(e.target.value)}
              placeholder={libId === ALL_LIBRARIES && multiLib
                ? t('coachMobile.sessionEdit.exercisePicker.searchAllLibraries')
                : t('coachMobile.sessionEdit.exercisePicker.searchExercises')}
              className="w-full h-10 border rounded-lg px-3 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-primary shrink-0" />
            <div className="flex-1 overflow-y-auto -mx-1">
              <div className="space-y-0.5 pb-6 px-1">
                {libraries.length === 0 && <p className="text-sm text-muted-foreground text-center py-8">{t('coachMobile.sessionEdit.exercisePicker.noLibraries')}</p>}
                {matches.length === 0 && libraries.length > 0 && <p className="text-sm text-muted-foreground text-center py-8">{t('coachMobile.sessionEdit.exercisePicker.noResults')}</p>}
                {visible.map(({ lib, ex, name }) => (
                  <button key={`${lib.id}/${ex.id}`} onClick={() => onSelectExercise(lib, ex)}
                    className="w-full flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-lg hover:bg-muted/50 active:bg-muted text-left transition-colors">
                    <Plus className="h-4 w-4 text-primary shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm">{name}</span>
                      {/* Which library — when several are listed together */}
                      {libId === ALL_LIBRARIES && multiLib && <span className="block text-xs text-muted-foreground truncate">{lib.name}</span>}
                    </span>
                  </button>
                ))}
                {sorted.length > visible.length && (
                  <p className="text-xs text-muted-foreground text-center py-3">
                    {t('coachMobile.sessionEdit.exercisePicker.moreResults', { shown: visible.length, total: sorted.length })}
                  </p>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col flex-1 min-h-0 px-4 pt-3 gap-2">
            {librariesWithCircuits.length > 1 && (
              <PickerLibrarySelect value={circuitLibId} onChange={setCircuitLibId} libraries={librariesWithCircuits} />
            )}
            <input type="text" value={circuitSearch} onChange={e => setCircuitSearch(e.target.value)}
              placeholder={t('coachMobile.sessionEdit.exercisePicker.searchCircuits')}
              className="w-full h-10 border rounded-lg px-3 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-primary shrink-0" />
            <div className="flex-1 overflow-y-auto -mx-1">
              <div className="space-y-0.5 pb-6 px-1">
                {filteredCircuits.length === 0
                  ? <p className="text-sm text-muted-foreground text-center py-8">{allCircuits.length === 0 ? t('coachMobile.sessionEdit.exercisePicker.noCircuits') : t('coachMobile.sessionEdit.exercisePicker.noCircuitsMatch')}</p>
                  : filteredCircuits.map(({ circuit, lib: cLib }) => (
                    <button key={`${cLib.id}/${circuit.id}`} onClick={() => onSelectCircuit(circuit, cLib)}
                      className="w-full flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-lg hover:bg-muted/50 active:bg-muted text-left transition-colors">
                      <RefreshCw className="h-4 w-4 text-muted-foreground shrink-0" />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium">{circuit.name}</p>
                        <p className="text-xs text-muted-foreground">{t('coachMobile.sessionEdit.exercisePicker.circuitInfo', { count: circuit.exercises.length, rounds: circuit.rounds ?? 3, lib: cLib.name })}</p>
                      </div>
                    </button>
                  ))}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Circuit-in-session editor (centered dialog) ───────────────────────────────

function CircuitInSessionEditor({
  circuit, open, onClose, onSave,
}: {
  circuit: ExerciseSummary | null;
  open: boolean;
  onClose: () => void;
  /** Called with the updated fields to apply to the session exercise. */
  onSave: (exId: string, updates: Partial<ExerciseSummary>, saveToLib?: { libraryId: string; mode: 'new' | 'overwrite' }) => void;
}) {
  const { t } = useTranslation();
  const { libraries, addCircuitToLibrary, updateCircuitInLibrary } = useCustomLibraries();
  const [name, setName] = useState('');
  const [rounds, setRounds] = useState('3');
  const [restBetweenRounds, setRestBetweenRounds] = useState('60');
  const [restBetweenExercises, setRestBetweenExercises] = useState('15');
  const [comments, setComments] = useState('');
  const [exercises, setExercises] = useState<NonNullable<ExerciseSummary['circuitExercises']>>([]);
  const [saveLibDialogOpen, setSaveLibDialogOpen] = useState(false);
  const [saveLibId, setSaveLibId] = useState<string>('');
  const [saveMode, setSaveMode] = useState<'new' | 'overwrite'>('new');

  // Fill the form once per opening — re-running on every new `circuit` / `libraries` object reset
  // the form mid-edit (typed rounds jumped back)
  const populatedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open || !circuit) { populatedForRef.current = null; return; }
    if (populatedForRef.current === circuit.id) return;
    populatedForRef.current = circuit.id;
    setName(circuit.name);
    setRounds(circuit.circuitRounds ?? '3');
    setRestBetweenRounds(circuit.circuitRestBetweenRounds ?? '60');
    setRestBetweenExercises(circuit.circuitRestBetweenExercises ?? '15');
    setComments(circuit.circuitComments ?? '');
    setExercises(circuit.circuitExercises ? [...circuit.circuitExercises] : []);
    setSaveLibDialogOpen(false);
    // Default target library to source library or first library
    const firstLib = libraries[0];
    setSaveLibId(circuit.circuitSourceLibraryId ?? firstLib?.id ?? '');
    setSaveMode(circuit.circuitSourceId ? 'overwrite' : 'new');
  }, [open, circuit, libraries]);

  if (!circuit) return null;

  const updates: Partial<ExerciseSummary> = {
    name,
    circuitRounds: rounds,
    circuitRestBetweenRounds: restBetweenRounds,
    circuitRestBetweenExercises: restBetweenExercises,
    circuitComments: comments,
    circuitExercises: exercises,
  };

  function handleSaveSession() {
    onSave(circuit!.id, updates);
    onClose();
  }

  function handleSaveToLib() {
    if (!saveLibId) return;
    const circuitData = {
      name,
      exercises: exercises.map((e, i) => ({
        id: e.id,
        exerciseId: e.exerciseId ?? e.id,
        exerciseName: e.exerciseName,
        libraryId: '',
        sets: '1',
        reps: e.reps,
        time: e.time,
        distance: e.distance,
        enabledParams: e.enabledParams,
        order: i,
      })),
      rounds,
      restBetweenRounds,
      restBetweenExercises,
      comments,
    };
    if (saveMode === 'overwrite' && circuit!.circuitSourceId) {
      updateCircuitInLibrary(saveLibId, circuit!.circuitSourceId, circuitData);
    } else {
      addCircuitToLibrary(saveLibId, circuitData);
    }
    onSave(circuit!.id, { ...updates, circuitSourceLibraryId: saveLibId });
    setSaveLibDialogOpen(false);
    onClose();
  }

  // Find existing circuit with same name in the selected library (for overwrite hint)
  const targetLib = libraries.find(l => l.id === saveLibId);
  const existingMatch = targetLib?.circuits?.find(c => c.name.toLowerCase() === name.toLowerCase() && c.id !== circuit.circuitSourceId);

  return (
    <>
      <Dialog open={open && !saveLibDialogOpen} onOpenChange={o => { if (!o) onClose(); }}>
        <DialogContent className="p-0 flex flex-col gap-0 w-[92vw] sm:w-[480px] max-h-[85vh]">
          <div className="px-4 pt-4 pb-3 border-b shrink-0 flex items-center gap-3">
            <DialogHeader className="flex-1 min-w-0">
              <DialogTitle className="text-base">{t('coachMobile.sessionEdit.circuitEditor.title')}</DialogTitle>
            </DialogHeader>
          </div>

          <div className="flex-1 overflow-y-auto min-h-0 px-4 py-4 space-y-4">
            {/* Name */}
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t('coachMobile.sessionEdit.circuitEditor.name')}</label>
              <input value={name} onChange={e => setName(e.target.value)}
                className="w-full h-9 border rounded-lg px-3 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-primary" />
            </div>

            {/* Rounds */}
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t('coachMobile.sessionEdit.circuitEditor.rounds')}</label>
              <div className="flex items-center gap-3">
                <button onClick={() => setRounds(r => String(Math.max(1, Number(r) - 1)))}
                  className="w-9 h-9 rounded-full border bg-background flex items-center justify-center active:bg-accent">
                  <Minus className="h-4 w-4" />
                </button>
                <span className="text-base font-bold w-6 text-center tabular-nums">{rounds}</span>
                <button onClick={() => setRounds(r => String(Number(r) + 1))}
                  className="w-9 h-9 rounded-full border bg-background flex items-center justify-center active:bg-accent">
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Rest times */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t('coachMobile.sessionEdit.circuitEditor.restBetweenRounds')}</label>
                <input type="number" inputMode="numeric" value={restBetweenRounds} onChange={e => setRestBetweenRounds(e.target.value)}
                  className="w-full h-9 border rounded-lg px-3 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-primary" />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t('coachMobile.sessionEdit.circuitEditor.restBetweenExercises')}</label>
                <input type="number" inputMode="numeric" value={restBetweenExercises} onChange={e => setRestBetweenExercises(e.target.value)}
                  className="w-full h-9 border rounded-lg px-3 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-primary" />
              </div>
            </div>

            {/* Exercises */}
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t('coachMobile.sessionEdit.circuitEditor.exercisesCount', { count: exercises.length })}</label>
              <div className="border rounded-xl overflow-hidden divide-y">
                {exercises.length === 0 && (
                  <p className="text-xs text-muted-foreground text-center py-4">{t('coachMobile.sessionEdit.circuitEditor.noExercises')}</p>
                )}
                {exercises.map((e, i) => (
                  <div key={e.id} className="flex items-center gap-2 px-3 py-2">
                    <span className="text-xs text-muted-foreground w-4 text-right shrink-0">{i + 1}</span>
                    <span className="text-sm flex-1 min-w-0 truncate">{e.exerciseName}</span>
                    <span className="text-xs text-muted-foreground shrink-0">{e.reps ? `${e.reps} ${t('coachMobile.sessionEdit.repsUnit')}` : e.time ? `${e.time}s` : ''}</span>
                    <button onClick={() => setExercises(prev => prev.filter((_, j) => j !== i))}
                      className="w-6 h-6 flex items-center justify-center text-muted-foreground hover:text-destructive active:opacity-60 transition-colors shrink-0">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Comments */}
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{t('coachMobile.sessionEdit.circuitEditor.notes')}</label>
              <textarea value={comments} onChange={e => setComments(e.target.value)}
                placeholder={t('coachMobile.sessionEdit.circuitEditor.notesPlaceholder')} rows={2}
                className="w-full text-sm border rounded-lg px-3 py-2 bg-background resize-none focus:outline-none focus:ring-1 focus:ring-primary placeholder:text-muted-foreground/50" />
            </div>
          </div>

          <div className="px-4 py-3 border-t shrink-0 flex gap-2">
            <Button variant="outline" className="flex-1" onClick={handleSaveSession}>{t('coachMobile.sessionEdit.circuitEditor.applyToSession')}</Button>
            <Button className="flex-1" onClick={() => setSaveLibDialogOpen(true)}>{t('coachMobile.sessionEdit.circuitEditor.saveToLibrary')}</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Library save sub-dialog */}
      <Dialog open={saveLibDialogOpen} onOpenChange={o => { if (!o) setSaveLibDialogOpen(false); }}>
        <DialogContent className="w-[92vw] sm:w-[400px]">
          <DialogHeader><DialogTitle>{t('coachMobile.sessionEdit.circuitEditor.saveToLibraryTitle')}</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">{t('coachMobile.sessionEdit.circuitEditor.library')}</label>
              <select value={saveLibId} onChange={e => setSaveLibId(e.target.value)}
                className="w-full h-9 border rounded-lg px-3 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-primary">
                {libraries.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </div>

            {circuit.circuitSourceId && circuit.circuitSourceLibraryId === saveLibId && (
              <div className="flex rounded-lg border overflow-hidden">
                {(['overwrite', 'new'] as const).map(m => (
                  <button key={m} onClick={() => setSaveMode(m)}
                    className={cn('flex-1 py-2 text-sm font-medium transition-colors',
                      saveMode === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground bg-background hover:text-foreground')}>
                    {m === 'overwrite' ? t('coachMobile.sessionEdit.circuitEditor.overwrite', { name: circuit.name }) : t('coachMobile.sessionEdit.circuitEditor.saveAsNew')}
                  </button>
                ))}
              </div>
            )}

            {existingMatch && saveMode === 'new' && (
              <p className="text-xs text-amber-600">{t('coachMobile.sessionEdit.circuitEditor.duplicateWarning', { name })}</p>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setSaveLibDialogOpen(false)}>{t('coachMobile.sessionEdit.circuitEditor.cancel')}</Button>
            <Button onClick={handleSaveToLib} disabled={!saveLibId}>{t('coachMobile.sessionEdit.circuitEditor.save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ── Superset picker sheet ─────────────────────────────────────────────────────

function SupersetPickerSheet({
  open, sourceId, sectionExercises, onLink, onClose,
}: {
  open: boolean; sourceId: string | null; sectionExercises: ExerciseSummary[];
  onLink: (targetId: string) => void; onClose: () => void;
}) {
  const { t } = useTranslation();
  const sourceEx = sectionExercises.find(e => e.id === sourceId);
  const candidates = sectionExercises.filter(e => {
    if (e.id === sourceId || e.isCircuit) return false;
    if (sourceEx?.supersetId && e.supersetId === sourceEx.supersetId) return false;
    return true;
  });
  return (
    <Sheet open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <SheetContent side="bottom" className={cn('rounded-t-2xl', SHEET_CENTER)}
        style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 32px)' }}>
        <SheetHeader className="mb-4"><SheetTitle>{t('coachMobile.sessionEdit.supersetPicker.title')}</SheetTitle></SheetHeader>
        {sourceEx && <p className="text-xs text-muted-foreground mb-3 px-1">{t('coachMobile.sessionEdit.supersetPicker.linkingWith')} <span className="font-semibold text-foreground">{sourceEx.name}</span></p>}
        {candidates.length === 0
          ? <p className="text-sm text-muted-foreground text-center py-6">{t('coachMobile.sessionEdit.supersetPicker.noAvailable')}</p>
          : <div className="space-y-2">
              {candidates.map(ex => (
                <button key={ex.id} onClick={() => onLink(ex.id)}
                  className="w-full flex items-center gap-3 px-3 py-3 rounded-xl border hover:bg-muted/50 active:bg-muted transition-colors text-left">
                  <Link2 className="h-4 w-4 text-primary shrink-0" />
                  <span className="text-sm font-medium">{ex.name}</span>
                </button>
              ))}
            </div>}
      </SheetContent>
    </Sheet>
  );
}

// ── Method selection sheet ────────────────────────────────────────────────────

interface MethodEntry { id: string; category: string; subCategory: string; params: ToolboxEntry[] }

function MethodSelectionSheet({ open, onClose, onConfirm }: {
  open: boolean; onClose: () => void;
  onConfirm: (methodId: string, visibleParams: string[], initialParams: Record<string, string | number>) => void;
}) {
  const { t } = useTranslation();
  const { data: toolboxData } = useToolboxData();
  const [step, setStep] = useState<'method' | 'params'>('method');
  const [search, setSearch] = useState('');
  const [selectedMethodId, setSelectedMethodId] = useState('');
  const [expandedCats, setExpandedCats] = useState<Set<string>>(new Set());
  const [paramVisibility, setParamVisibility] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (open) { setStep('method'); setSearch(''); setSelectedMethodId(''); setExpandedCats(new Set()); setParamVisibility({}); }
  }, [open]);

  const allMethods: MethodEntry[] = useMemo(() => {
    const map = new Map<string, MethodEntry>();
    for (const entry of toolboxData?.entries ?? []) {
      const id = entry.subCategory ? `${entry.category} - ${entry.subCategory}` : entry.category;
      if (!map.has(id)) map.set(id, { id, category: entry.category, subCategory: entry.subCategory ?? '', params: [] });
      map.get(id)!.params.push(entry);
    }
    return Array.from(map.values());
  }, [toolboxData]);

  const byCategory = useMemo(() => {
    const groups: Record<string, MethodEntry[]> = {};
    for (const m of allMethods) { if (!groups[m.category]) groups[m.category] = []; groups[m.category].push(m); }
    return groups;
  }, [allMethods]);

  const filteredByCategory = useMemo(() => {
    const q = search.toLowerCase();
    if (!q) return byCategory;
    const result: Record<string, MethodEntry[]> = {};
    for (const [cat, methods] of Object.entries(byCategory)) {
      const matching = methods.filter(m => m.id.toLowerCase().includes(q) || m.subCategory.toLowerCase().includes(q));
      if (matching.length > 0) result[cat] = matching;
    }
    return result;
  }, [byCategory, search]);

  const selectedMethod = allMethods.find(m => m.id === selectedMethodId) ?? null;
  const displayParams = selectedMethod?.params.filter(p => !p.isFrequencyParameter && !p.isSetParameter) ?? [];

  function handleSelectMethod(methodId: string) {
    setSelectedMethodId(methodId);
    const method = allMethods.find(m => m.id === methodId);
    const init: Record<string, boolean> = {};
    for (const p of method?.params ?? []) {
      if (p.isFrequencyParameter || p.isSetParameter) continue;
      init[p.parameterName] = p.showInGridByDefault !== false;
    }
    setParamVisibility(init);
    setStep('params');
  }

  function buildAndConfirm(methodId: string) {
    const method = allMethods.find(m => m.id === methodId);
    const vis = displayParams.filter(p => paramVisibility[p.parameterName] !== false).map(p => p.parameterName);
    const setParam = method?.params.find(p => p.isSetParameter);
    const setsKey = setParam?.parameterName ?? 'Sets';
    const initial: Record<string, string | number> = { [setsKey]: 3 };
    for (const p of (method?.params ?? [])) {
      if (p.isFrequencyParameter || p.isSetParameter) continue;
      initial[p.parameterName] = '';
      for (let i = 1; i <= 3; i++) initial[`${p.parameterName}_set${i}`] = '';
    }
    onConfirm(methodId, vis.length > 0 ? vis : ['Reps'], initial);
  }

  return (
    <Sheet open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <SheetContent side="bottom" className={cn('rounded-t-2xl flex flex-col gap-0 p-0', SHEET_CENTER)} style={{ maxHeight: '85vh' }}>
        <div className="px-4 pt-4 pb-3 border-b shrink-0 flex items-center gap-3">
          {step === 'params' && (
            <button onClick={() => setStep('method')}
              className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-muted transition-colors shrink-0">
              <ChevronLeft className="h-5 w-5" />
            </button>
          )}
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-semibold leading-snug">{step === 'method' ? t('coachMobile.sessionEdit.methodSheet.selectMethod') : t('coachMobile.sessionEdit.methodSheet.configureParams')}</h2>
            {step === 'params' && selectedMethod && <p className="text-xs text-muted-foreground truncate mt-0.5">{selectedMethod.subCategory || selectedMethod.category}</p>}
          </div>
        </div>

        {step === 'method' && (
          <>
            <div className="px-4 pt-3 shrink-0">
              <input type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder={t('coachMobile.sessionEdit.methodSheet.searchPlaceholder')}
                className="w-full h-9 border rounded-lg px-3 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-primary" />
            </div>
            <div className="flex-1 overflow-y-auto px-4 pt-3 pb-4">
              {allMethods.length === 0
                ? <p className="text-sm text-muted-foreground text-center py-8">{t('coachMobile.sessionEdit.methodSheet.noMethods')}</p>
                : Object.entries(filteredByCategory).map(([cat, methods]) => {
                    const isOpen = expandedCats.has(cat);
                    return (
                      <div key={cat} className="mb-1">
                        <button onClick={() => setExpandedCats(prev => { const n = new Set(prev); n.has(cat) ? n.delete(cat) : n.add(cat); return n; })}
                          className="w-full flex items-center justify-between py-2.5 text-left">
                          <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">{cat}</span>
                          <ChevronDown className={cn('h-4 w-4 text-muted-foreground transition-transform', isOpen && 'rotate-180')} />
                        </button>
                        {isOpen && (
                          <div className="space-y-1 pb-1">
                            {methods.map(m => (
                              <button key={m.id} onClick={() => handleSelectMethod(m.id)}
                                className="w-full flex items-center justify-between px-3 py-2.5 rounded-xl border hover:bg-muted/50 active:bg-muted transition-colors text-left gap-2">
                                <span className="text-sm">{m.subCategory || m.category}</span>
                                <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
              <button onClick={() => onConfirm('', ['Reps'], { Sets: 3, Reps_set1: '', Reps_set2: '', Reps_set3: '' })}
                className="w-full text-xs text-muted-foreground py-4 text-center hover:text-foreground transition-colors">
                {t('coachMobile.sessionEdit.methodSheet.skipNoMethod')}
              </button>
            </div>
          </>
        )}

        {step === 'params' && (
          <>
            <div className="flex-1 overflow-y-auto px-4 pt-3">
              {displayParams.length === 0
                ? <p className="text-sm text-muted-foreground text-center py-8">{t('coachMobile.sessionEdit.methodSheet.noParams')}</p>
                : (
                  <div className="space-y-2 pb-4">
                    <p className="text-xs text-muted-foreground mb-3">{t('coachMobile.sessionEdit.methodSheet.chooseParams')}</p>
                    {displayParams.map(p => {
                      const isOn = paramVisibility[p.parameterName] !== false;
                      return (
                        <button key={p.parameterName}
                          onClick={() => setParamVisibility(prev => ({ ...prev, [p.parameterName]: !isOn }))}
                          className={cn('w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border transition-colors text-left',
                            isOn ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/50')}>
                          <div className={cn('w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 transition-colors',
                            isOn ? 'bg-primary border-primary' : 'border-muted-foreground/40')}>
                            {isOn && <Check className="h-2.5 w-2.5 text-primary-foreground" />}
                          </div>
                          <span className="text-sm font-medium">{p.parameterName}</span>
                          {p.parameterType === 'qualitative' && <span className="text-xs text-muted-foreground ml-auto">{t('coachMobile.sessionEdit.methodSheet.qualitative')}</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
            </div>
            <div className="px-4 pb-6 pt-3 border-t shrink-0">
              <Button className="w-full" onClick={() => buildAndConfirm(selectedMethodId)}>{t('coachMobile.sessionEdit.methodSheet.addExercise')}</Button>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

// ── Param config sheet ────────────────────────────────────────────────────────

function ParamConfigSheet({ open, exercise, toolboxEntries, onSave, onClose }: {
  open: boolean; exercise: ExerciseSummary | null; toolboxEntries: ToolboxEntry[];
  onSave: (exId: string, visibleParams: string[]) => void; onClose: () => void;
}) {
  const { t } = useTranslation();
  const [localVisible, setLocalVisible] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!exercise || !open) return;
    const all = getCandidateParams(exercise, toolboxEntries);
    const cur = new Set(exercise.visibleParams ?? all);
    const init: Record<string, boolean> = {};
    for (const p of all) init[p] = cur.has(p);
    setLocalVisible(init);
  }, [exercise, open, toolboxEntries]);

  if (!exercise) return null;
  const candidates = getCandidateParams(exercise, toolboxEntries);

  return (
    <Sheet open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <SheetContent side="bottom" className={cn('rounded-t-2xl flex flex-col gap-0 p-0', SHEET_CENTER)} style={{ maxHeight: '70vh' }}>
        <SheetHeader className="px-4 pt-4 pb-3 border-b shrink-0">
          <SheetTitle className="text-base truncate">{exercise.name}</SheetTitle>
          <p className="text-xs text-muted-foreground">{t('coachMobile.sessionEdit.paramConfig.toggleHint')}</p>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-4 pt-3">
          {candidates.length === 0
            ? <p className="text-sm text-muted-foreground text-center py-8">{t('coachMobile.sessionEdit.paramConfig.noParams')}</p>
            : (
              <div className="space-y-2 pb-4">
                {candidates.map(p => {
                  const isOn = localVisible[p] !== false;
                  return (
                    <button key={p} onClick={() => setLocalVisible(prev => ({ ...prev, [p]: !isOn }))}
                      className={cn('w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border transition-colors text-left',
                        isOn ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/50')}>
                      <div className={cn('w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 transition-colors',
                        isOn ? 'bg-primary border-primary' : 'border-muted-foreground/40')}>
                        {isOn && <Check className="h-2.5 w-2.5 text-primary-foreground" />}
                      </div>
                      <span className="text-sm font-medium">{p}</span>
                    </button>
                  );
                })}
              </div>
            )}
        </div>
        <div className="px-4 pb-6 pt-3 border-t shrink-0">
          <Button className="w-full" onClick={() => {
            const chosen = candidates.filter(p => localVisible[p] !== false);
            onSave(exercise.id, chosen.length > 0 ? chosen : ['Reps']);
          }}>{t('coachMobile.sessionEdit.paramConfig.done')}</Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

// ── Superset connector (between exercises) ────────────────────────────────────

function SupersetConnector({
  exA, exB, onLink, onOpen, editMode,
}: {
  exA: ExerciseSummary; exB: ExerciseSummary;
  /** Edit mode: link the two */
  onLink: () => void;
  /** Edit mode: open the superset (rest, unlink) */
  onOpen: () => void;
  editMode: boolean;
}) {
  const { t } = useTranslation();
  const linked = !!(exA.supersetId && exB.supersetId && exA.supersetId === exB.supersetId);
  if (!editMode && !linked) return null;
  // The superset's own rest (written on all its exercises)
  const after = exA.supersetRestAfter ?? exB.supersetRestAfter;
  const between = exA.supersetRestBetween ?? exB.supersetRestBetween;
  const restLabel = [after ? `${after} s` : null, between ? t('coachMobile.sessionEdit.supersetSheet.betweenShort', { s: between }) : null]
    .filter(Boolean).join(' · ');
  const badge = (
    <>
      <Link2 className="h-3 w-3" /> SS
      {restLabel && <span className="flex items-center gap-0.5 font-medium"><Hourglass className="h-3 w-3" />{restLabel}</span>}
    </>
  );

  return (
    <div className="flex items-center gap-2 py-0 px-3">
      <div className="flex-1 border-t border-dashed border-muted-foreground/20" />
      {linked ? (
        editMode ? (
          <button onClick={onOpen}
            title={t('coachMobile.sessionEdit.supersetSheet.title')}
            className="flex items-center gap-1 px-2.5 py-1 min-h-[28px] text-xs font-bold text-primary border border-primary/40 bg-primary/5 rounded-full hover:bg-primary/10 transition-colors shrink-0 active:opacity-60">
            {badge}
          </button>
        ) : (
          <span className="flex items-center gap-1 px-2 py-0.5 text-xs font-bold text-primary border border-primary/30 bg-primary/5 rounded-full shrink-0">
            {badge}
          </span>
        )
      ) : (
        editMode && (
          <button onClick={onLink}
            title={t('coachMobile.sessionEdit.linkToSuperset')}
            className="flex items-center justify-center w-6 h-6 rounded-full text-muted-foreground/30 hover:text-muted-foreground hover:bg-muted transition-colors shrink-0 active:opacity-60">
            <Link2 className="h-3 w-3" />
          </button>
        )
      )}
      <div className="flex-1 border-t border-dashed border-muted-foreground/20" />
    </div>
  );
}

// ── Superset sheet (tap the SS badge): its rest, unlink ───────────────────────

/** "" → unset; otherwise whole seconds ≥ 1 */
const restSecondsFrom = (raw: string): number | undefined =>
  (raw.trim() === '' ? undefined : Math.max(0, Math.round(Number(raw)) || 0) || undefined);

function SupersetSheet({
  open, members, onChangeRest, onUnlink, onClose,
}: {
  open: boolean;
  /** The superset's exercises, in order */
  members: ExerciseSummary[];
  onChangeRest: (rest: { after?: number; between?: number }) => void;
  onUnlink: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const carrier = members.find(m => (m.supersetRestAfter ?? 0) > 0 || (m.supersetRestBetween ?? 0) > 0);
  const rest = { after: carrier?.supersetRestAfter, between: carrier?.supersetRestBetween };
  const field = (key: 'after' | 'between', label: string) => (
    <label className="flex items-center justify-between gap-3 min-h-[44px]">
      <span className="text-sm">{label}</span>
      <span className="flex items-center gap-1.5 shrink-0">
        <Input type="number" min={0} inputMode="numeric" value={rest[key] ?? ''} placeholder="—"
          onChange={e => onChangeRest({ ...rest, [key]: restSecondsFrom(e.target.value) })}
          className="h-10 w-20 text-right" />
        <span className="text-sm text-muted-foreground">s</span>
      </span>
    </label>
  );
  return (
    <Sheet open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <SheetContent side="bottom" className={cn('rounded-t-2xl px-4 pt-4', SHEET_CENTER)}
        style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 24px)' }}
        // No keyboard popping up on opening — the coach taps the field they want
        onOpenAutoFocus={e => e.preventDefault()}>
        <SheetHeader className="mb-1"><SheetTitle>{t('coachMobile.sessionEdit.supersetSheet.title')}</SheetTitle></SheetHeader>
        <p className="text-xs text-muted-foreground mb-3 truncate">{members.map(m => m.name).join(' + ')}</p>
        <div className="divide-y">
          {field('after', t('coachMobile.sessionEdit.supersetSheet.restAfter'))}
          {field('between', t('coachMobile.sessionEdit.supersetSheet.restBetween'))}
        </div>
        <div className="flex gap-2 mt-4">
          <Button variant="outline" className="flex-1 h-11 text-destructive hover:text-destructive" onClick={onUnlink}>
            {t('coachMobile.sessionEdit.supersetSheet.unlink')}
          </Button>
          <Button className="flex-1 h-11" onClick={onClose}>{t('coachMobile.sessionEdit.supersetSheet.done')}</Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

// ── Circuit exercise list (inline) ────────────────────────────────────────────

function CircuitExerciseList({ ex, onShowDetail }: { ex: ExerciseSummary; onShowDetail?: (target: ExerciseDetailTarget) => void }) {
  if (!ex.circuitExercises || ex.circuitExercises.length === 0) return null;
  return (
    <div className="border-t divide-y divide-border/30">
      {ex.circuitExercises.map((ce, ci) => {
        const canShowDetail = !!(ce.exerciseId || ce.exerciseVideoUrl || ce.exerciseDescription);
        return (
          <div key={ce.id} className="flex items-center gap-2 pl-7 pr-4 py-1.5">
            <span className="text-xs text-muted-foreground w-4 tabular-nums shrink-0">{ci + 1}</span>
            {canShowDetail && onShowDetail ? (
              <button
                onClick={() => onShowDetail({ name: ce.exerciseName, videoUrl: ce.exerciseVideoUrl, description: ce.exerciseDescription, exerciseLibraryId: ce.exerciseId })}
                className="text-xs flex-1 min-w-0 text-left hover:text-primary hover:underline active:opacity-60 transition-colors truncate">
                {ce.exerciseName}
              </button>
            ) : (
              <span className="text-xs flex-1 truncate">{ce.exerciseName}</span>
            )}
            {ce.reps && <span className="text-xs text-muted-foreground shrink-0">{ce.reps}</span>}
          </div>
        );
      })}
    </div>
  );
}

// ── Types ─────────────────────────────────────────────────────────────────────

type Mode = 'view' | 'edit';
interface LocationState {
  entry: AthleteScheduleEntry;
  sessionIdx: number;
  connectionId?: string;
  /** Path to navigate back to instead of history -1 (e.g. athlete profile so the correct tab is restored) */
  returnPath?: string;
  returnState?: Record<string, unknown>;
}

// ── Main component ────────────────────────────────────────────────────────────

export default function CoachMobileSessionEditPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const { t } = useTranslation();
  const { libraries } = useCustomLibraries();
  const { data: toolboxData } = useToolboxData();

  const state = location.state as LocationState | null;
  // Several coaches: only the athlete's assigned coaches reply in the chat (hooks/useMyAthletes)
  const { athleteId: routeAthleteId } = useParams<{ athleteId: string }>();
  const { canWrite: canWriteTo } = useMyAthletes();
  const originalEntry = useRef<AthleteScheduleEntry | null>(state?.entry ?? null);
  // connectionId from navigation state — used to identify the row by (athlete_connection_id, date)
  // instead of by the row UUID (which changes after every loadSync/autoSync DELETE+UPSERT).
  const connectionId = state?.connectionId ?? null;

  const [mode, setMode] = useState<Mode>('view');
  const [entry, setEntry] = useState<AthleteScheduleEntry | null>(state?.entry ?? null);

  // Several coaches: editing takes the athlete calendar's edit lock (the desktop calendar's) and holds
  // it while the edit mode is open; while another coach edits the calendar a dialog says who
  // (owners can take over). The quick intensity changes take it for the moment of the change.
  const { begin: beginCalendarEdit, dialog: beginEditDialog } = useBeginAthleteEdit(routeAthleteId);
  const { allowWrite: allowCalendarWrite, dialog: calendarBusyDialog } = useCalendarWriteGate(routeAthleteId);
  const { lostTo: calendarLostTo } = useAthleteEditSession(routeAthleteId, 'calendar', mode === 'edit');
  const startEdit = () => { void beginCalendarEdit('calendar', "this athlete's calendar", () => setMode('edit')); };
  useEffect(() => {
    if (!calendarLostTo) return;
    setMode('view');
    notifyEditTakenOver(calendarLostTo);
  }, [calendarLostTo]);
  const sessionIdx = state?.sessionIdx ?? 0;
  const [saving, setSaving] = useState(false);

  // ── Section state ──────────────────────────────────────────────────────────
  const [sectionNotesMap, setSectionNotesMap] = useState<Record<string, string>>({});
  const [sectionNotesOpen, setSectionNotesOpen] = useState<Set<string>>(new Set());
  const [extraSections, setExtraSections] = useState<Array<{ id: string; name: string; order: number }>>([]);
  const [newSectionDialogOpen, setNewSectionDialogOpen] = useState(false);
  const [newSectionName, setNewSectionName] = useState('');

  // ── Exercise notes state ───────────────────────────────────────────────────
  const [exerciseNotesOpen, setExerciseNotesOpen] = useState<Set<string>>(new Set());

  // ── Intensity pickers ──────────────────────────────────────────────────────
  const [dayIntensityOpen, setDayIntensityOpen] = useState(false);
  const [sessionIntensityOpen, setSessionIntensityOpen] = useState(false);

  // ── Exercise/circuit picker ────────────────────────────────────────────────
  const [exercisePickerOpen, setExercisePickerOpen] = useState(false);
  const [pickerTargetSectionId, setPickerTargetSectionId] = useState<string | null>(null);

  // ── Method selection ───────────────────────────────────────────────────────
  const [pendingExercise, setPendingExercise] = useState<{ lib: CustomLibrary; ex: CustomExercise } | null>(null);
  const [methodSheetOpen, setMethodSheetOpen] = useState(false);

  // ── Param config ───────────────────────────────────────────────────────────
  const [paramConfigTarget, setParamConfigTarget] = useState<ExerciseSummary | null>(null);
  const [paramConfigOpen, setParamConfigOpen] = useState(false);

  // ── Superset picker ────────────────────────────────────────────────────────
  const [supersetPickerOpen, setSupersetPickerOpen] = useState(false);
  const [supersetSourceId, setSupersetSourceId] = useState<string | null>(null);
  const [supersetSectionId, setSupersetSectionId] = useState<string | null>(null);
  // The superset sheet (tap SS): the two exercises around the tapped badge
  const [supersetSheet, setSupersetSheet] = useState<{ supersetId: string; sectionId: string; unlinkId: string } | null>(null);

  // ── Exercise detail dialog ─────────────────────────────────────────────────
  const [detailTarget, setDetailTarget] = useState<ExerciseDetailTarget | null>(null);
  const [historyTarget, setHistoryTarget] = useState<string | null>(null);
  const [circuitEditTarget, setCircuitEditTarget] = useState<ExerciseSummary | null>(null);

  // ── Change exercise (replace name/id/media, keep params) ──────────────────
  const [changeExerciseTargetId, setChangeExerciseTargetId] = useState<string | null>(null);

  // ── Per-exercise action menu (⋮) ──────────────────────────────────────────
  const [exerciseActionsOpen, setExerciseActionsOpen] = useState<string | null>(null);

  // ── Session log (to show "completed" banner + actual logged values) ─────────
  const [sessionLog, setSessionLog] = useState<{
    id: string;
    startedBy: string | null;
    exerciseComments: ExerciseComment[];
    startedAt: string | null;
    completedAt: string | null;
    borgRating: number | null;
    durationSeconds: number | null;
    comment: string | null;
    setsLogged: Record<string, Record<string, Record<string, string>>> | null;
  } | null>(null);
  const session_ref_id = state?.entry?.sessions[state?.sessionIdx ?? 0]?.id ?? null;
  // Bumped after the coach closed / reset an unfinished session — reloads the logs
  const [logVersion, setLogVersion] = useState(0);
  const [editingTiming, setEditingTiming] = useState(false);
  useEffect(() => {
    if (!connectionId || !state?.entry?.date || !session_ref_id) return;
    const query = (columns: string) => supabase
      .from('athlete_session_logs')
      .select(columns)
      .eq('athlete_connection_id', connectionId)
      .eq('date', state.entry.date)
      .eq('session_id', session_ref_id)
      .not('completed_at', 'is', null)
      .maybeSingle();
    const base = 'id, started_at, completed_at, borg_rating, duration_seconds, comment, sets_logged';
    // started_by / exercise_comments need their migrations — a missing one is left out on its own
    selectWithOptionalColumns(query, base, ['started_by', 'exercise_comments'])
      .then(({ data: raw }) => {
        const data = raw as unknown as Record<string, unknown> | null;
        if (data) {
          setSessionLog({
            id: data.id as string,
            startedBy: (data.started_by as string | null) ?? null,
            exerciseComments: parseExerciseComments(data.exercise_comments),
            startedAt: data.started_at as string | null,
            completedAt: data.completed_at as string | null,
            borgRating: data.borg_rating as number | null,
            durationSeconds: data.duration_seconds as number | null,
            comment: data.comment as string | null,
            setsLogged: (data.sets_logged as Record<string, Record<string, Record<string, string>>> | null) ?? null,
          });
        }
      });
  }, [connectionId, state?.entry?.date, session_ref_id, logVersion]);

  // A started, unfinished log of this session (athlete or coach) — the coach can close or reset it
  const [unfinishedLogId, setUnfinishedLogId] = useState<string | null>(null);
  const [unfinishedDialogOpen, setUnfinishedDialogOpen] = useState(false);
  useEffect(() => {
    if (!connectionId || !state?.entry?.date || !session_ref_id) return;
    let cancelled = false;
    void findUnfinishedLogId(connectionId, state.entry.date, session_ref_id)
      .then(id => { if (!cancelled) setUnfinishedLogId(id); });
    return () => { cancelled = true; };
  }, [connectionId, state?.entry?.date, session_ref_id, logVersion]);

  // Logged entries by exercise name (sets_logged is an array of exercise entries)
  const loggedByName = useMemo(() => {
    const map = new Map<string, LoggedEntry>();
    const raw = sessionLog?.setsLogged as unknown;
    if (Array.isArray(raw)) (raw as LoggedEntry[]).forEach(e => { if (e?.exerciseName) map.set(e.exerciseName, e); });
    return map;
  }, [sessionLog]);

  // ── Session lock (athlete in progress → block edit/log) ───────────────────
  const [sessionLock, setSessionLock] = useState<SessionLockInfo | null>(null);
  useEffect(() => {
    if (!connectionId || !state?.entry?.date || !session_ref_id) return;
    checkSessionLock(connectionId, state.entry.date, session_ref_id, 'coach').then(setSessionLock);
  }, [connectionId, state?.entry?.date, session_ref_id, logVersion]);


  // ── Derived sections ───────────────────────────────────────────────────────
  const sections = useMemo(
    () => groupIntoSections(entry?.sessions[sessionIdx]?.exercises ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entry?.sessions[sessionIdx]?.exercises],
  );

  const allSections = useMemo(() => {
    const existingIds = new Set(sections.map(s => s.id));
    const extra = extraSections.filter(s => !existingIds.has(s.id)).map(s => ({
      id: s.id, name: s.name, order: s.order, notes: undefined as string | undefined, exercises: [] as ExerciseSummary[],
    }));
    return [...sections, ...extra].sort((a, b) => a.order - b.order);
  }, [sections, extraSections]);

  // ── Expanded sections: view=all open, edit=all collapsed ──────────────────
  const [expandedSections, setExpandedSections] = useState<Set<string>>(() => {
    const init = groupIntoSections(state?.entry?.sessions[state?.sessionIdx ?? 0]?.exercises ?? []);
    return new Set(init.map(s => s.id));
  });

  // Saved expand state while a drag gesture is in progress (auto-expand for cross-section drop)
  const [expandedBeforeDrag, setExpandedBeforeDrag] = useState<Set<string> | null>(null);

  const prevModeRef = useRef<Mode>('view');
  useEffect(() => {
    if (prevModeRef.current === mode) return;
    prevModeRef.current = mode;
    setExpandedSections(mode === 'edit' ? new Set() : new Set(allSections.map(s => s.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // Init section notes once
  const sectionNotesInitRef = useRef(false);
  useEffect(() => {
    if (!entry || sectionNotesInitRef.current) return;
    sectionNotesInitRef.current = true;
    setSectionNotesMap(initSectionNotesMap(entry.sessions[sessionIdx]?.exercises ?? []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry?.id]);

  // ── Guards ─────────────────────────────────────────────────────────────────
  if (!entry || !state) {
    return <div className="flex items-center justify-center h-64 text-sm text-muted-foreground">{t('coachMobile.sessionEdit.sessionNotFound')}</div>;
  }
  const session: SessionSummary = entry.sessions[sessionIdx];

  // ── Helpers ────────────────────────────────────────────────────────────────
  function toggleSection(id: string) {
    setExpandedSections(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }

  // ── Edit helpers ───────────────────────────────────────────────────────────
  function updateSession(updater: (s: SessionSummary) => SessionSummary) {
    setEntry(prev => prev ? ({ ...prev, sessions: prev.sessions.map((s, i) => i !== sessionIdx ? s : updater(s)) }) : prev);
  }

  function updateExercise(exId: string, updater: (ex: ExerciseSummary) => ExerciseSummary) {
    updateSession(s => ({ ...s, exercises: s.exercises.map(ex => ex.id === exId ? updater(ex) : ex) }));
  }

  function setParamValue(exId: string, paramName: string, setIdx: number, value: string) {
    updateExercise(exId, ex => {
      const params = { ...(ex.plannedParams ?? {}) };
      params[`${paramName}_set${setIdx + 1}`] = value;
      // Keep the plain key in sync with set 1 so existing code that reads it works
      if (setIdx === 0) params[paramName] = value;
      return { ...ex, plannedParams: params, mobileEdited: true };
    });
  }

  function restoreFormulaValue(exId: string, paramName: string, setIdx: number, computed: string | number) {
    updateExercise(exId, ex => {
      const params = { ...(ex.plannedParams ?? {}) };
      const v = String(computed);
      params[`${paramName}_set${setIdx + 1}`] = v;
      if (setIdx === 0) params[paramName] = v;
      // Keep mobileEdited so other manually changed params are still preserved on re-sync.
      // The restored param now matches formulaComputedParams, so it will be idempotent.
      return { ...ex, plannedParams: params };
    });
  }

  function changeSetCount(exId: string, delta: number) {
    const ex = session.exercises.find(e => e.id === exId);
    if (!ex) return;
    const current = getSetCount(ex);
    const next = Math.max(1, current + delta);
    updateExercise(exId, e => {
      const newParams = { ...(e.plannedParams ?? {}) };
      const setsKey = Object.keys(newParams).find(k => /^sets?$/i.test(k)) ?? 'Sets';
      newParams[setsKey] = next;
      const paramBases = new Set<string>();
      for (const key of Object.keys(newParams)) {
        const m = key.match(/^(.+)_set\d+$/);
        if (m && m[1] !== setsKey) paramBases.add(m[1]);
      }
      if (next > current) {
        for (const base of paramBases)
          for (let i = current + 1; i <= next; i++) { const k = `${base}_set${i}`; if (!(k in newParams)) newParams[k] = ''; }
      } else {
        for (const base of paramBases)
          for (let i = next + 1; i <= current; i++) delete newParams[`${base}_set${i}`];
      }
      return { ...e, plannedSets: next, plannedParams: newParams };
    });
  }

  function deleteExercise(exId: string) {
    updateSession(s => ({ ...s, exercises: s.exercises.filter(ex => ex.id !== exId) }));
  }

  function deleteSection(sectionId: string) {
    setExtraSections(prev => prev.filter(s => s.id !== sectionId));
    updateSession(s => ({ ...s, exercises: s.exercises.filter(ex => ex.sectionId !== sectionId) }));
  }

  function addSection() {
    const name = newSectionName.trim() || 'New Section';
    const id = `mobile_sec_${Date.now()}`;
    const maxOrder = allSections.reduce((m, s) => Math.max(m, s.order), -1);
    setExtraSections(prev => [...prev, { id, name, order: maxOrder + 1 }]);
    setNewSectionName('');
    setNewSectionDialogOpen(false);
    setExpandedSections(prev => new Set([...prev, id]));
  }

  const moveSection = useCallback((sectionId: string, direction: 'up' | 'down') => {
    const sorted = allSections;
    const idx = sorted.findIndex(s => s.id === sectionId);
    if (direction === 'up' && idx <= 0) return;
    if (direction === 'down' && idx >= sorted.length - 1) return;
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    // Fresh positions 0, 1, 2 … (swapping two equal order values changed nothing); marked so the
    // desktop takes the new order over instead of its next sync undoing it
    const reordered = [...sorted];
    [reordered[idx], reordered[swapIdx]] = [reordered[swapIdx], reordered[idx]];
    const orderMap = new Map(reordered.map((s, i) => [s.id, i]));
    updateSession(s => ({ ...s, exercises: s.exercises.map(ex => {
      const sid = ex.sectionId ?? '__none__';
      return orderMap.has(sid) ? { ...ex, sectionOrder: orderMap.get(sid)!, sectionOrderFromApp: true } : ex;
    }) }));
    setExtraSections(prev => prev.map(s => (orderMap.has(s.id) ? { ...s, order: orderMap.get(s.id)! } : s)));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allSections]);

  const moveExercise = useCallback((exId: string, direction: 'up' | 'down') => {
    const ex = session.exercises.find(e => e.id === exId);
    if (!ex) return;
    const section = allSections.find(s => s.id === (ex.sectionId ?? '__none__'));
    if (!section) return;
    const idx = section.exercises.findIndex(e => e.id === exId);
    if (direction === 'up' && idx <= 0) return;
    if (direction === 'down' && idx >= section.exercises.length - 1) return;
    const swapEx = section.exercises[direction === 'up' ? idx - 1 : idx + 1];
    updateSession(s => ({ ...s, exercises: s.exercises.map(e => {
      if (e.id === exId) return { ...e, order: swapEx.order };
      if (e.id === swapEx.id) return { ...e, order: ex.order };
      return e;
    }) }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allSections, session]);

  // ── Drag-and-drop handlers ─────────────────────────────────────────────────
  function onDragStart(initial: DragStart) {
    if (initial.type === 'EXERCISE') {
      // Expand all sections so cross-section drop targets are visible
      setExpandedBeforeDrag(expandedSections);
      setExpandedSections(new Set(allSections.map(s => s.id)));
    }
  }

  function onDragEnd(result: DropResult) {
    // Restore pre-drag expand state if we auto-expanded
    if (expandedBeforeDrag !== null) {
      setExpandedSections(expandedBeforeDrag);
      setExpandedBeforeDrag(null);
    }

    const { source, destination, type } = result;
    if (!destination) return;
    if (source.droppableId === destination.droppableId && source.index === destination.index) return;

    if (type === 'SECTION') {
      // Reorder sections — assign fresh sequential order values
      const reordered = [...allSections];
      const [moved] = reordered.splice(source.index, 1);
      reordered.splice(destination.index, 0, moved);
      const orderMap = new Map(reordered.map((s, i) => [s.id, i]));

      updateSession(s => ({
        ...s,
        exercises: s.exercises.map(ex => (orderMap.has(ex.sectionId ?? '__none__')
          ? { ...ex, sectionOrder: orderMap.get(ex.sectionId ?? '__none__')!, sectionOrderFromApp: true }
          : ex)),
      }));
      setExtraSections(prev => prev.map(sec => ({
        ...sec,
        order: orderMap.has(sec.id) ? orderMap.get(sec.id)! : sec.order,
      })));
      return;
    }

    if (type === 'EXERCISE') {
      const sourceSectionId = source.droppableId;
      const destSectionId = destination.droppableId;
      const sourceSection = allSections.find(s => s.id === sourceSectionId);
      const destSection = allSections.find(s => s.id === destSectionId);
      if (!sourceSection || !destSection) return;

      if (sourceSectionId === destSectionId) {
        // Within-section reorder
        const exs = [...sourceSection.exercises];
        const [movedEx] = exs.splice(source.index, 1);
        exs.splice(destination.index, 0, movedEx);
        const orderMap = new Map(exs.map((ex, i) => [ex.id, i]));
        updateSession(s => ({
          ...s,
          exercises: s.exercises.map(ex => ({
            ...ex,
            order: orderMap.has(ex.id) ? orderMap.get(ex.id)! : ex.order,
          })),
        }));
      } else {
        // Cross-section move
        const srcExs = [...sourceSection.exercises];
        const [movedEx] = srcExs.splice(source.index, 1);
        const dstExs = [...destSection.exercises];
        dstExs.splice(destination.index, 0, movedEx);
        const srcOrderMap = new Map(srcExs.map((ex, i) => [ex.id, i]));
        const dstOrderMap = new Map(dstExs.map((ex, i) => [ex.id, i]));

        updateSession(s => ({
          ...s,
          exercises: s.exercises.map(ex => {
            if (ex.id === movedEx.id) {
              return {
                ...ex,
                sectionId: destSectionId,
                sectionName: destSection.name,
                sectionOrder: destSection.order,
                order: dstOrderMap.get(ex.id) ?? destination.index,
                mobileEdited: true,
              };
            }
            if (srcOrderMap.has(ex.id)) return { ...ex, order: srcOrderMap.get(ex.id)! };
            if (dstOrderMap.has(ex.id)) return { ...ex, order: dstOrderMap.get(ex.id)! };
            return ex;
          }),
        }));
      }
    }
  }

  function handleSupersetLink(targetId: string) {
    if (!supersetSourceId) return;
    const sourceEx = session.exercises.find(e => e.id === supersetSourceId);
    const newSupersetId = sourceEx?.supersetId ?? `ss_mobile_${Date.now()}`;
    updateSession(s => ({ ...s, exercises: s.exercises.map(ex => {
      if (ex.id === supersetSourceId || ex.id === targetId) return { ...ex, supersetId: newSupersetId };
      return ex;
    }) }));
    setSupersetPickerOpen(false); setSupersetSourceId(null); setSupersetSectionId(null);
  }

  /** The exercises of one superset: same superset id in the same section (a plan can use the same
   *  id in several sections, e.g. "Circuit 1" and "Circuit 2" — those are different supersets) */
  const inSuperset = (ex: ExerciseSummary, supersetId: string, sectionId: string) =>
    ex.supersetId === supersetId && (ex.sectionId ?? '__none__') === sectionId;

  function removeFromSuperset(exId: string) {
    const strip = (ex: ExerciseSummary): ExerciseSummary => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { supersetId: _r, supersetRestAfter: _a, supersetRestBetween: _b, ...rest } = ex;
      return rest as ExerciseSummary;
    };
    updateSession(s => {
      const removed = s.exercises.find(ex => ex.id === exId);
      const ssId = removed?.supersetId;
      const sid = removed?.sectionId ?? '__none__';
      // An exercise left alone in its superset isn't a superset any more
      const left = s.exercises.filter(ex => ex.id !== exId && !!ssId && inSuperset(ex, ssId, sid));
      return { ...s, exercises: s.exercises.map(ex => (ex.id === exId || (left.length === 1 && ex.id === left[0].id) ? strip(ex) : ex)) };
    });
  }

  /** A superset's own rest — written on all its exercises (as the planner does) */
  function setSupersetRest(supersetId: string, sectionId: string, rest: { after?: number; between?: number }) {
    updateSession(s => ({ ...s, exercises: s.exercises.map(ex => (inSuperset(ex, supersetId, sectionId)
      ? { ...ex, supersetRestAfter: rest.after, supersetRestBetween: rest.between, mobileEdited: true }
      : ex)) }));
  }

  /** "Each side": the athlete does the reps on the left and the right side */
  function toggleEachSide(exId: string) {
    updateExercise(exId, ex => ({ ...ex, eachSide: !ex.eachSide, mobileEdited: true }));
  }

  function linkAdjacentAsSuperset(exA: ExerciseSummary, exB: ExerciseSummary) {
    const newSupersetId = exA.supersetId ?? exB.supersetId ?? `ss_mobile_${Date.now()}`;
    updateSession(s => ({ ...s, exercises: s.exercises.map(ex => {
      if (ex.id === exA.id || ex.id === exB.id) return { ...ex, supersetId: newSupersetId };
      return ex;
    }) }));
  }

  function handleExerciseFromLibraryPick(lib: CustomLibrary, ex: CustomExercise) {
    setPendingExercise({ lib, ex });
    setExercisePickerOpen(false);
    setMethodSheetOpen(true);
  }

  function handleMethodConfirm(methodId: string, visibleParams: string[], initialParams: Record<string, string | number>) {
    if (!pendingExercise) return;
    const { lib, ex } = pendingExercise;
    const targetSection = allSections.find(s => s.id === pickerTargetSectionId);
    const nameCol = lib.columns.find(c => c.required) ?? lib.columns.find(c => !c.role) ?? lib.columns[0];
    const name = nameCol ? (String(ex.data[nameCol.id] ?? '') || 'Exercise') : 'Exercise';
    const videoCol = lib.columns.find(c => c.role === 'video');
    const descCol = lib.columns.find(c => c.role === 'description');
    const newEx: ExerciseSummary = {
      id: `mobile_ex_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name, order: entry?.sessions[sessionIdx]?.exercises.length ?? 0,
      sectionId: targetSection?.id, sectionName: targetSection?.name, sectionOrder: targetSection?.order,
      exerciseLibraryId: ex.id,
      exerciseVideoUrl: (videoCol ? String(ex.data[videoCol.id] ?? '') : '') || (ex.videoUrl ?? undefined) || undefined,
      exerciseDescription: (descCol ? String(ex.data[descCol.id] ?? '') : '') || (ex.description ?? undefined) || undefined,
      mobileEdited: true, mobileAdded: true,
      methodKey: methodId || undefined,
      plannedSets: Number(initialParams['Sets'] ?? 3),
      plannedParams: initialParams,
      visibleParams: visibleParams.length > 0 ? visibleParams : ['Reps'],
    };
    updateSession(s => ({ ...s, exercises: [...s.exercises, newEx] }));
    setPendingExercise(null); setMethodSheetOpen(false);
    if (targetSection?.id) setExpandedSections(prev => new Set([...prev, targetSection.id]));
  }

  function addCircuitFromLibrary(circuit: Circuit, sourceLib?: CustomLibrary) {
    const targetSection = allSections.find(s => s.id === pickerTargetSectionId);
    const newEx: ExerciseSummary = {
      id: `mobile_circuit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: circuit.name, order: entry?.sessions[sessionIdx]?.exercises.length ?? 0,
      sectionId: targetSection?.id, sectionName: targetSection?.name, sectionOrder: targetSection?.order,
      isCircuit: true,
      circuitRounds: circuit.rounds ?? '3',
      circuitRestBetweenRounds: circuit.restBetweenRounds,
      circuitRestBetweenExercises: circuit.restBetweenExercises,
      circuitComments: circuit.comments,
      circuitExercises: circuit.exercises.map(e => ({
        id: e.id, exerciseId: e.exerciseId, exerciseName: e.exerciseName,
        reps: e.reps, time: e.time, distance: e.distance, enabledParams: e.enabledParams, order: e.order,
      })),
      circuitSourceLibraryId: sourceLib?.id,
      circuitSourceId: circuit.id,
      mobileEdited: true, mobileAdded: true,
      plannedSets: 1, plannedParams: { Sets: 1 },
    };
    updateSession(s => ({ ...s, exercises: [...s.exercises, newEx] }));
    setExercisePickerOpen(false);
    if (targetSection?.id) setExpandedSections(prev => new Set([...prev, targetSection.id]));
  }

  function updateExerciseVisibleParams(exId: string, params: string[]) {
    updateExercise(exId, ex => ({ ...ex, visibleParams: params }));
    setParamConfigOpen(false); setParamConfigTarget(null);
  }

  function handleExerciseChange(lib: CustomLibrary, ex: CustomExercise) {
    if (!changeExerciseTargetId) return;
    const nameCol = lib.columns.find(c => c.required) ?? lib.columns.find(c => !c.role) ?? lib.columns[0];
    const name = nameCol ? (String(ex.data[nameCol.id] ?? '') || 'Exercise') : 'Exercise';
    const videoCol = lib.columns.find(c => c.role === 'video');
    const descCol = lib.columns.find(c => c.role === 'description');
    updateExercise(changeExerciseTargetId, old => ({
      ...old,
      name,
      exerciseLibraryId: ex.id,
      exerciseVideoUrl: (videoCol ? String(ex.data[videoCol.id] ?? '') : '') || (ex.videoUrl ?? undefined) || undefined,
      exerciseDescription: (descCol ? String(ex.data[descCol.id] ?? '') : '') || (ex.description ?? undefined) || undefined,
      mobileEdited: true,
    }));
    setChangeExerciseTargetId(null);
    setExercisePickerOpen(false);
  }

  function duplicateExercise(exId: string) {
    const exercises = entry.sessions[sessionIdx]?.exercises ?? [];
    const original = exercises.find(ex => ex.id === exId);
    if (!original) return;
    const duplicate: ExerciseSummary = {
      ...original,
      id: `mobile_ex_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      order: original.order + 0.5,
      mobileEdited: true,
      mobileAdded: true,
    };
    updateSession(s => {
      const idx = s.exercises.findIndex(ex => ex.id === exId);
      const updated = [...s.exercises];
      updated.splice(idx + 1, 0, duplicate);
      return { ...s, exercises: updated.map((ex, i) => ({ ...ex, order: i })) };
    });
  }

  function handleCancel() {
    setEntry(originalEntry.current);
    setExtraSections([]);
    setSectionNotesMap(initSectionNotesMap(originalEntry.current?.sessions[sessionIdx]?.exercises ?? []));
    setSectionNotesOpen(new Set());
    setExerciseNotesOpen(new Set());
    setMode('view');
  }

  // ── Auto-save intensity from view mode ────────────────────────────────────

  /** Build a Supabase query filter that targets the row by (connection_id, date) when possible,
   *  falling back to the UUID. This is critical because loadSync/autoSync DELETEs and re-INSERTs
   *  rows (generating new UUIDs), so a stale UUID from the initial fetch will miss the row. */
  function buildRowFilter(query: unknown) {
    if (connectionId) {
      return (query as any).eq('athlete_connection_id', connectionId).eq('date', entry!.date);
    }
    return (query as any).eq('id', entry!.id);
  }

  async function autoSaveDayIntensity(newIntensity: string | null) {
    if (!(await allowCalendarWrite())) { setDayIntensityOpen(false); return; }
    const updated = { ...entry, intensity: newIntensity };
    setEntry(updated);
    try {
      await buildRowFilter(supabase.from('athlete_schedule').update({ intensity: newIntensity }));
      originalEntry.current = updated;
    } catch { toast({ title: t('coachMobile.sessionEdit.toastIntensityError'), variant: 'destructive' }); }
    setDayIntensityOpen(false);
  }

  async function autoSaveSessionIntensity(newIntensity: string | null) {
    if (!(await allowCalendarWrite())) { setSessionIntensityOpen(false); return; }
    const updatedSessions = entry.sessions.map((s, i) => i !== sessionIdx ? s : { ...s, intensity: newIntensity ?? undefined });
    setEntry(prev => prev ? { ...prev, sessions: updatedSessions } : prev);
    try {
      await buildRowFilter(supabase.from('athlete_schedule').update({ sessions: updatedSessions }));
      originalEntry.current = { ...entry, sessions: updatedSessions };
    } catch { toast({ title: t('coachMobile.sessionEdit.toastIntensityError'), variant: 'destructive' }); }
    setSessionIntensityOpen(false);
  }

  // ── Save ───────────────────────────────────────────────────────────────────

  async function handleSave() {
    if (!entry) return;
    setSaving(true);
    try {
      const sessionsWithFlag = entry.sessions.map((s, i) =>
        i !== sessionIdx ? s : {
          ...s,
          exercises: s.exercises.map(ex => {
            // Ensure plannedParams always contains the set count so the desktop
            // WorkoutSectionCard knows how many parameter rows to render.
            const effectiveSets = getSetCount(ex);
            const params = { ...(ex.plannedParams ?? {}) };
            const hasSetsKey = Object.keys(params).some(k => /^sets?$/i.test(k));
            if (!hasSetsKey && !ex.isCircuit) params['Sets'] = effectiveSets;

            // Propagate plain-key values to empty per-set keys so the desktop
            // shows the same values as mobile. Mobile's getPlannedValue() falls back
            // to the plain key when a per-set key is empty, giving the appearance
            // of "all sets filled" — but the stored data stays empty. Fix at save
            // time so both apps agree on the actual stored values.
            if (!ex.isCircuit) {
              const paramBases = new Set<string>();
              for (const key of Object.keys(params)) {
                if (/^sets?$/i.test(key)) continue;
                const m = key.match(/^(.+)_set\d+$/);
                if (m) paramBases.add(m[1]);
                else paramBases.add(key);
              }
              for (const base of paramBases) {
                const plainVal = params[base];
                if (plainVal === undefined || plainVal === null || plainVal === '') continue;
                for (let si = 1; si <= effectiveSets; si++) {
                  const k = `${base}_set${si}`;
                  if (!(k in params) || params[k] === '' || params[k] === null || params[k] === undefined) {
                    params[k] = plainVal;
                  }
                }
              }
            }

            // Refresh the video/description snapshot from the live library on every save.
            // The athlete app can only ever see this snapshot (it has no read access to the
            // coach's exercise library), so this is what keeps "Exercise details" accurate
            // there — heals exercises that were added before this field existed, or whose
            // library entry was edited since.
            const detail = !ex.isCircuit ? resolveExerciseDetail(libraries, ex.exerciseLibraryId) : null;

            return {
              ...ex,
              plannedParams: params,
              plannedSets: effectiveSets,
              mobileEdited: true,
              sectionNotes: ex.sectionId ? (sectionNotesMap[ex.sectionId] ?? ex.sectionNotes) : ex.sectionNotes,
              exerciseVideoUrl: detail ? (detail.videoUrl ?? ex.exerciseVideoUrl) : ex.exerciseVideoUrl,
              exerciseDescription: detail ? (detail.description ?? ex.exerciseDescription) : ex.exerciseDescription,
              circuitExercises: ex.isCircuit
                ? ex.circuitExercises?.map(cex => {
                    const cexDetail = resolveExerciseDetail(libraries, cex.exerciseId);
                    return {
                      ...cex,
                      exerciseVideoUrl: cexDetail.videoUrl ?? cex.exerciseVideoUrl,
                      exerciseDescription: cexDetail.description ?? cex.exerciseDescription,
                    };
                  })
                : ex.circuitExercises,
            };
          }),
          exerciseCount: s.exercises.filter(e => !e.isCircuit).length,
        },
      );
      // Identify the row by (athlete_connection_id, date) rather than by the row UUID.
      // The UUID changes after every loadSync/autoSync DELETE+UPSERT, so updating by UUID
      // silently hits 0 rows when the desktop has re-synced since the mobile app last fetched.
      let queryError: unknown = null;
      if (connectionId) {
        const { error } = await supabase
          .from('athlete_schedule')
          .update({ sessions: sessionsWithFlag, intensity: entry.intensity })
          .eq('athlete_connection_id', connectionId)
          .eq('date', entry.date);
        queryError = error;
      } else {
        // Fallback: use the row UUID (works if the row hasn't been re-synced since mobile fetched)
        const { error } = await supabase
          .from('athlete_schedule')
          .update({ sessions: sessionsWithFlag, intensity: entry.intensity })
          .eq('id', entry.id);
        queryError = error;
      }
      if (queryError) throw queryError;
      originalEntry.current = { ...entry, sessions: sessionsWithFlag };
      toast({ title: t('coachMobile.sessionEdit.toastSavedTitle'), description: t('coachMobile.sessionEdit.toastSavedDesc') });
      setMode('view');
    } catch {
      toast({ title: t('coachMobile.sessionEdit.toastErrorTitle'), description: t('coachMobile.sessionEdit.toastErrorDesc'), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  }

  // ── VIEW MODE ──────────────────────────────────────────────────────────────

  if (mode === 'view') {
    return (
      <div className="flex flex-col h-full bg-background">
        <div className="flex items-center gap-3 px-4 py-3 border-b shrink-0">
          <button onClick={() => state?.returnPath ? navigate(state.returnPath, { state: state.returnState ?? null }) : navigate(-1)}
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-muted transition-colors shrink-0">
            <ChevronLeft className="h-5 w-5" />
          </button>
          <div className="flex-1 min-w-0 text-center">
            <h1 className="font-semibold text-base truncate">{session?.name || t('coachMobile.sessionEdit.sessionLabel')}</h1>
            {entry?.date && <p className="text-xs text-muted-foreground">{sessionDateLabel(entry.date)}</p>}
          </div>
          <button onClick={startEdit}
            className="text-sm font-medium text-primary hover:opacity-80 active:opacity-60 transition-opacity w-8 text-right shrink-0">
            {t('coachMobile.sessionEdit.edit')}
          </button>
        </div>

        {sections.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 text-muted-foreground">
            <Dumbbell className="h-8 w-8 opacity-30" />
            <p className="text-sm">{t('coachMobile.sessionEdit.noExercises')}</p>
            <Button size="sm" variant="outline" onClick={startEdit}>{t('coachMobile.sessionEdit.editSession')}</Button>
          </div>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto">
              <div className="px-4 py-4 space-y-3">
                {/* Day intensity — tappable */}
                <button onClick={() => setDayIntensityOpen(true)}
                  className="flex items-center gap-3 w-full py-1 text-left active:opacity-70">
                  <p className="text-xs text-muted-foreground min-w-[96px]">{t('coachMobile.sessionEdit.dayIntensity')}</p>
                  {entry.intensity ? <IntensityBadge intensity={entry.intensity} /> : <span className="text-xs text-muted-foreground/50 italic">{t('coachMobile.sessionEdit.tapToSet')}</span>}
                </button>
                {/* Session intensity — tappable */}
                <button onClick={() => setSessionIntensityOpen(true)}
                  className="flex items-center gap-3 w-full py-1 text-left active:opacity-70">
                  <p className="text-xs text-muted-foreground min-w-[96px]">{t('coachMobile.sessionEdit.sessionIntensity')}</p>
                  {session.intensity ? <IntensityBadge intensity={session.intensity} /> : <span className="text-xs text-muted-foreground/50 italic">{t('coachMobile.sessionEdit.tapToSet')}</span>}
                </button>
                {/* Session logged banner */}
                {sessionLog && (
                  <div className="rounded-xl bg-green-50 border border-green-200 p-3 flex items-start gap-3">
                    <CheckCircle2 className="h-5 w-5 text-green-600 shrink-0 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 text-green-800">
                        <p className="text-sm font-semibold">{t('coachMobile.sessionEdit.sessionCompleted')}</p>
                        {connectionId && !editingTiming && <EditTimingButton onClick={() => setEditingTiming(true)} />}
                      </div>
                      <p className="text-xs text-green-700 mt-0.5">
                        {sessionLog.completedAt ? new Date(sessionLog.completedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}
                        {` · ${sessionLog.durationSeconds ? Math.round(sessionLog.durationSeconds / 60) : 0} min`}
                        {sessionLog.borgRating !== null ? ` · RPE ${sessionLog.borgRating}` : ''}
                        {sessionLog.borgRating !== null && ` · sRPE: ${Math.round((sessionLog.borgRating) * (sessionLog.durationSeconds ? sessionLog.durationSeconds / 60 : 0))} AU`}
                      </p>
                    </div>
                  </div>
                )}
                {sessionLog && connectionId && editingTiming && (
                  <EditLoggedTiming
                    connectionId={connectionId}
                    log={{ id: sessionLog.id, date: entry.date, sessionId: session.id, startedAt: sessionLog.startedAt, completedAt: sessionLog.completedAt, durationSeconds: sessionLog.durationSeconds }}
                    onCancel={() => setEditingTiming(false)}
                    onSaved={({ moved }) => {
                      setEditingTiming(false);
                      if (!moved) { setLogVersion(v => v + 1); return; }
                      // On another day now — back to the calendar, which shows it there
                      if (state?.returnPath) navigate(state.returnPath, { state: state.returnState ?? null });
                      else navigate(-1);
                    }}
                  />
                )}
                {/* Feedback, exercise comments (with Reply) and the coach's private remarks */}
                {sessionLog && connectionId && (
                  <SessionCommentsPanel
                    connectionId={connectionId}
                    logId={sessionLog.id}
                    date={entry.date}
                    sessionName={session.name}
                    feedback={sessionLog.comment}
                    startedBy={sessionLog.startedBy}
                    exerciseComments={sessionLog.exerciseComments}
                    canReply={canWriteTo(routeAthleteId)}
                  />
                )}

                {session.notes && <p className="text-sm text-muted-foreground leading-relaxed pb-1 whitespace-pre-line">{session.notes}</p>}

                {/* Section cards */}
                {sections.map(sec => {
                  const isOpen = expandedSections.has(sec.id);
                  return (
                    <Card key={sec.id} className="overflow-hidden">
                      <button className="w-full flex items-center justify-between px-4 py-3 hover:bg-muted/40 active:bg-muted/60 transition-colors"
                        onClick={() => toggleSection(sec.id)}>
                        <div className="text-left">
                          <p className="font-semibold text-sm">{sec.name}</p>
                          {sec.notes && <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">{sec.notes}</p>}
                          <p className="text-xs text-muted-foreground mt-0.5">{t('coachMobile.sessionEdit.exercises', { count: sec.exercises.length })}</p>
                        </div>
                        <ChevronDown className={cn('h-4 w-4 text-muted-foreground transition-transform duration-200 shrink-0', isOpen && 'rotate-180')} />
                      </button>

                      {isOpen && (
                        <div className="border-t">
                          {sec.exercises.map((ex, i) => (
                            <div key={ex.id}>
                              {/* Exercise row */}
                              <div className={cn('px-4 py-2.5', i > 0 && 'border-t border-border/50')}>
                                <div className="flex items-center gap-3">
                                  <span className="text-xs text-muted-foreground w-4 shrink-0 text-right tabular-nums">{i + 1}</span>
                                  <div className="flex items-center gap-1.5 flex-1 min-w-0">
                                    {ex.isCircuit && <RefreshCw className="h-3 w-3 text-muted-foreground shrink-0" />}
                                    {ex.isCircuit ? (
                                      <span className="text-sm truncate">{ex.name}</span>
                                    ) : (
                                      <button onClick={() => setDetailTarget({ name: ex.name, videoUrl: ex.exerciseVideoUrl, description: ex.exerciseDescription, exerciseLibraryId: ex.exerciseLibraryId })}
                                        className="text-sm truncate text-left hover:text-primary active:opacity-60 transition-colors">
                                        {ex.name}
                                      </button>
                                    )}
                                  </div>
                                  {!ex.isCircuit && connectionId && (
                                    <button
                                      onClick={() => setHistoryTarget(ex.name)}
                                      className="shrink-0 text-muted-foreground hover:text-foreground active:opacity-60 transition-colors"
                                      aria-label="Exercise history"
                                    >
                                      <History className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                  {ex.isCircuit
                                    ? <span className="text-xs text-muted-foreground shrink-0">{t('coachMobile.sessionEdit.rounds', { count: Number(ex.circuitRounds ?? 3) })}</span>
                                    : <span className="text-xs text-muted-foreground shrink-0">{t('coachMobile.sessionEdit.sets', { count: getSetCount(ex) })}</span>}
                                </div>
                                {/* Exercise notes in view mode */}
                                {ex.notes && (
                                  <p className="text-xs text-muted-foreground mt-1 ml-7 leading-snug whitespace-pre-line">{ex.notes}</p>
                                )}
                              </div>
                              {/* Logged session: what was done (coloured status) + the logged sets on tap */}
                              {sessionLog && (
                                <LoggedExerciseResult
                                  logged={loggedByName.get(ex.name)}
                                  isCircuit={ex.isCircuit}
                                  plannedCount={ex.isCircuit ? Math.max(1, Number(ex.circuitRounds ?? 3)) : getSetCount(ex)}
                                  units={Object.fromEntries(Object.entries(ex.plannedParams ?? {})
                                    .filter(([k]) => k.endsWith('_unit'))
                                    .map(([k, v]) => [k.slice(0, -'_unit'.length), v ? String(v) : undefined]))}
                                />
                              )}
                              {/* Circuit exercise list */}
                              {ex.isCircuit && <CircuitExerciseList ex={ex} onShowDetail={setDetailTarget} />}
                              {/* Superset connector in view mode */}
                              {i < sec.exercises.length - 1 && (
                                <SupersetConnector
                                  exA={ex} exB={sec.exercises[i + 1]}
                                  onLink={() => {}} onOpen={() => {}} editMode={false}
                                />
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </Card>
                  );
                })}
              </div>
            </div>
            <div className="border-t shrink-0">
              {sessionLock && !sessionLog && (
                <div className="px-4 pt-3 pb-1">
                  <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 flex items-center gap-2">
                    <Lock className="h-4 w-4 text-amber-600 shrink-0" />
                    <p className="text-xs text-amber-800 leading-snug">
                      {t('coachMobile.sessionEdit.athleteLogging')}
                    </p>
                  </div>
                </div>
              )}
              {/* Started but never finished — the coach can mark it as done or reset it */}
              {unfinishedLogId && !sessionLog && (
                <div className="px-4 pt-3 pb-1">
                  <button
                    type="button"
                    onClick={() => setUnfinishedDialogOpen(true)}
                    className="w-full min-h-[44px] rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 flex items-center gap-2 text-left active:opacity-70"
                  >
                    <PlayCircle className="h-4 w-4 text-amber-600 shrink-0" />
                    <span className="flex-1 text-xs text-amber-800 leading-snug">
                      {sessionLock ? 'Started and not finished yet.' : 'Started but never finished.'} Tap to mark it as done or reset it.
                    </span>
                  </button>
                </div>
              )}
              <div className="p-4 flex gap-2">
              {sessionLog ? (
                <Button variant="outline" className="w-full" onClick={() => navigate(-1)}>{t('coachMobile.sessionEdit.close')}</Button>
              ) : (
                <>
                  <Button variant="outline" className="flex-1" disabled={!!sessionLock} onClick={startEdit}>{t('coachMobile.sessionEdit.editSession')}</Button>
                  <Button className="flex-1 gap-1.5" disabled={!!sessionLock} onClick={() => navigate(
                    `/coach-mobile/athletes/${connectionId ?? 'unknown'}/session/log`,
                    { state: { entry, sessionIdx, connectionId, returnPath: location.pathname, returnState: state } }
                  )}>
                    <ClipboardList className="h-4 w-4" /> {t('coachMobile.sessionEdit.logSession')}
                  </Button>
                </>
              )}
              </div>
            </div>
          </>
        )}

        <UnfinishedSessionDialog
          open={unfinishedDialogOpen}
          logId={unfinishedLogId}
          connectionId={connectionId ?? null}
          onClose={() => setUnfinishedDialogOpen(false)}
          onChanged={() => setLogVersion(v => v + 1)}
        />

        {/* Intensity pickers in view mode (auto-save) */}
        <IntensityPickerSheet open={dayIntensityOpen} title={t('coachMobile.sessionEdit.dayIntensity')} current={entry.intensity}
          onSelect={v => autoSaveDayIntensity(v)} onClose={() => setDayIntensityOpen(false)} />
        <IntensityPickerSheet open={sessionIntensityOpen} title={t('coachMobile.sessionEdit.sessionIntensity')} current={session.intensity}
          onSelect={v => autoSaveSessionIntensity(v)} onClose={() => setSessionIntensityOpen(false)} />
        <ExerciseDetailDialog target={detailTarget} onClose={() => setDetailTarget(null)} />
        {connectionId && historyTarget && (
          <ExerciseHistorySheet
            open={!!historyTarget}
            onClose={() => setHistoryTarget(null)}
            exerciseName={historyTarget}
            athleteConnectionId={connectionId}
          />
        )}
        {beginEditDialog}
        {calendarBusyDialog}
      </div>
    );
  }

  // ── EDIT MODE ──────────────────────────────────────────────────────────────

  const supersetSectionExercises = supersetSectionId
    ? (allSections.find(s => s.id === supersetSectionId)?.exercises ?? [])
    : [];

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-2 px-4 pt-4 pb-3 border-b shrink-0">
        <button onClick={handleCancel}
          className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-accent -ml-1 shrink-0">
          <ChevronLeft className="h-5 w-5" />
        </button>
        <p className="flex-1 text-sm font-semibold truncate text-center">{session?.name || t('coachMobile.sessionEdit.sessionLabel')}</p>
        <Button size="sm" onClick={handleSave} disabled={saving} className="shrink-0">
          {saving ? t('coachMobile.sessionEdit.saving') : t('coachMobile.sessionEdit.save')}
        </Button>
      </div>

      {/* Session notes */}
      <div className="px-4 pt-3 pb-2 border-b shrink-0">
        <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground mb-1.5">{t('coachMobile.sessionEdit.sessionNotes')}</p>
        <textarea value={session.notes ?? ''} onChange={e => updateSession(s => ({ ...s, notes: e.target.value }))}
          placeholder={t('coachMobile.sessionEdit.sessionNotesPlaceholder')} rows={2}
          className="w-full text-sm border rounded-lg px-3 py-2 bg-background resize-none focus:outline-none focus:ring-1 focus:ring-primary placeholder:text-muted-foreground/50" />
      </div>

      {/* Day intensity */}
      <button onClick={() => setDayIntensityOpen(true)}
        className="flex items-center justify-between px-4 py-3 border-b shrink-0 w-full text-left active:bg-accent/40">
        <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">{t('coachMobile.sessionEdit.dayIntensity')}</p>
        {entry.intensity ? <IntensityBadge intensity={entry.intensity} /> : <span className="text-xs text-muted-foreground italic">{t('coachMobile.sessionEdit.tapToSet')}</span>}
      </button>

      {/* Session intensity */}
      <button onClick={() => setSessionIntensityOpen(true)}
        className="flex items-center justify-between px-4 py-3 border-b shrink-0 w-full text-left active:bg-accent/40">
        <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">{t('coachMobile.sessionEdit.sessionIntensity')}</p>
        {session.intensity ? <IntensityBadge intensity={session.intensity} /> : <span className="text-xs text-muted-foreground italic">{t('coachMobile.sessionEdit.tapToSet')}</span>}
      </button>

      {allSections.length > 0 && expandedSections.size === 0 && expandedBeforeDrag === null && (
        <p className="px-4 pt-3 pb-1 text-xs text-muted-foreground shrink-0">{t('coachMobile.sessionEdit.tapToExpandHint')}</p>
      )}

      {/* Section list — drag & drop for both sections and exercises (incl. cross-section) */}
      <div className="flex-1 overflow-y-auto">
        <DragDropContext onDragStart={onDragStart} onDragEnd={onDragEnd}>
          <Droppable droppableId="sections" type="SECTION">
            {(secListDrop) => (
              <div ref={secListDrop.innerRef} {...secListDrop.droppableProps}
                className="px-4 py-4 space-y-3 pb-10">
                {allSections.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">{t('coachMobile.sessionEdit.noSections')}</p>
                ) : allSections.map((section, secIdx) => {
                  const isExpanded = expandedSections.has(section.id);
                  return (
                    <Draggable key={section.id} draggableId={section.id} index={secIdx}>
                      {(secDrag, secSnap) => (
                        <div ref={secDrag.innerRef} {...secDrag.draggableProps}
                          className={cn('rounded-xl border bg-card overflow-hidden',
                            secSnap.isDragging && 'shadow-lg ring-1 ring-primary/30 opacity-95')}>

                          {/* Section header — grip handle + expand button + actions */}
                          <div className="flex items-center gap-1.5 px-3 py-2.5 bg-muted/30">
                            {/* Section drag handle */}
                            <div {...secDrag.dragHandleProps}
                              className="flex items-center justify-center w-6 h-6 text-muted-foreground/50 shrink-0 cursor-grab active:cursor-grabbing touch-none">
                              <GripVertical className="h-4 w-4" />
                            </div>

                            {/* Expand/collapse — takes remaining space */}
                            <button onClick={() => toggleSection(section.id)}
                              className="flex-1 flex items-center gap-2 text-left min-w-0">
                              <span className="flex-1 text-sm font-semibold truncate">{section.name}</span>
                              <span className="text-xs text-muted-foreground shrink-0">{t('coachMobile.sessionEdit.exerciseCount', { count: section.exercises.length })}</span>
                              <ChevronDown className={cn('h-4 w-4 text-muted-foreground transition-transform shrink-0', isExpanded && 'rotate-180')} />
                            </button>

                            {/* Notes toggle */}
                            <button
                              onClick={() => setSectionNotesOpen(prev => { const n = new Set(prev); n.has(section.id) ? n.delete(section.id) : n.add(section.id); return n; })}
                              className={cn('w-7 h-7 rounded-full flex items-center justify-center transition-colors shrink-0',
                                sectionNotesOpen.has(section.id) ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground hover:bg-muted')}>
                              <AlignLeft className="h-3.5 w-3.5" />
                            </button>

                            {/* Delete section */}
                            <button onClick={() => deleteSection(section.id)}
                              className="w-7 h-7 rounded-full flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors shrink-0">
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          {/* Section notes */}
                          {sectionNotesOpen.has(section.id) && (
                            <div className="px-3 pb-2 border-b bg-muted/10">
                              <textarea value={sectionNotesMap[section.id] ?? section.notes ?? ''}
                                onChange={e => setSectionNotesMap(prev => ({ ...prev, [section.id]: e.target.value }))}
                                placeholder={t('coachMobile.sessionEdit.sectionNotesPlaceholder')} rows={2}
                                className="w-full text-sm border rounded-lg px-3 py-2 bg-background resize-none focus:outline-none focus:ring-1 focus:ring-primary placeholder:text-muted-foreground/50 mt-2" />
                            </div>
                          )}

                          {/* Exercise droppable — always mounted for cross-section drops */}
                          <Droppable droppableId={section.id} type="EXERCISE">
                            {(exListDrop, exListSnap) => (
                              <div ref={exListDrop.innerRef} {...exListDrop.droppableProps}
                                className={cn('transition-colors',
                                  exListSnap.isDraggingOver && !isExpanded && 'min-h-12 bg-primary/5 border-t',
                                  exListSnap.isDraggingOver && isExpanded && 'bg-primary/5')}>
                                {isExpanded && (
                                  <>
                                    {section.exercises.length === 0 ? (
                                      <p className="text-xs text-muted-foreground text-center py-4 px-3 border border-dashed rounded-lg mx-3 my-2">
                                        {t('coachMobile.sessionEdit.noExercisesInSection')}
                                      </p>
                                    ) : section.exercises.map((ex, exIdx) => {
                                      const params = getParamColumns(ex);
                                      const sets = getSetCount(ex);
                                      const hasNotes = exerciseNotesOpen.has(ex.id);
                                      return (
                                        <Draggable key={ex.id} draggableId={ex.id} index={exIdx}>
                                          {(exDrag, exSnap) => (
                                            <div ref={exDrag.innerRef} {...exDrag.draggableProps}
                                              className={cn(exSnap.isDragging && 'shadow-md opacity-95')}>
                                              {/* Exercise card */}
                                              <div className="border-t">
                                                {/* Exercise header */}
                                                <div className="flex items-center justify-between px-3 py-2 bg-muted/10 gap-1.5">
                                                  {/* Exercise drag handle */}
                                                  <div {...exDrag.dragHandleProps}
                                                    className="flex items-center justify-center w-6 h-6 text-muted-foreground/40 shrink-0 cursor-grab active:cursor-grabbing touch-none">
                                                    <GripVertical className="h-4 w-4" />
                                                  </div>

                                                  {ex.isCircuit && <RefreshCw className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
                                                  {ex.isCircuit ? (
                                                    <p className="text-sm font-semibold truncate flex-1 min-w-0">{ex.name}</p>
                                                  ) : (
                                                    <button onClick={() => setDetailTarget({ name: ex.name, videoUrl: ex.exerciseVideoUrl, description: ex.exerciseDescription, exerciseLibraryId: ex.exerciseLibraryId })}
                                                      className="text-sm font-semibold truncate flex-1 min-w-0 text-left hover:text-primary active:opacity-60 transition-colors">
                                                      {ex.name}
                                                    </button>
                                                  )}

                                                  {/* Param config */}
                                                  {!ex.isCircuit && (
                                                    <button onClick={() => { setParamConfigTarget(ex); setParamConfigOpen(true); }}
                                                      className="w-7 h-7 rounded-full flex items-center justify-center transition-colors text-muted-foreground hover:text-primary hover:bg-primary/10 shrink-0"
                                                      title={t('coachMobile.sessionEdit.configureParams')}>
                                                      <Settings2 className="h-3.5 w-3.5" />
                                                    </button>
                                                  )}

                                                  {/* Exercise notes toggle */}
                                                  <button
                                                    onClick={() => setExerciseNotesOpen(prev => { const n = new Set(prev); n.has(ex.id) ? n.delete(ex.id) : n.add(ex.id); return n; })}
                                                    className={cn('w-7 h-7 rounded-full flex items-center justify-center transition-colors shrink-0',
                                                      hasNotes || ex.notes ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-primary hover:bg-primary/10')}
                                                    title={t('coachMobile.sessionEdit.exerciseNotesPlaceholder')}>
                                                    <AlignLeft className="h-3.5 w-3.5" />
                                                  </button>

                                                  {/* ⋮ actions menu */}
                                                  <div className="relative shrink-0">
                                                    <button
                                                      onClick={() => setExerciseActionsOpen(prev => prev === ex.id ? null : ex.id)}
                                                      className="w-7 h-7 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors">
                                                      <MoreVertical className="h-3.5 w-3.5" />
                                                    </button>
                                                    {exerciseActionsOpen === ex.id && (
                                                      <>
                                                        <div className="fixed inset-0 z-40" onClick={() => setExerciseActionsOpen(null)} />
                                                        <div className="absolute right-0 top-8 z-50 bg-popover border rounded-xl shadow-lg py-1 min-w-[160px] w-max">
                                                          {!ex.isCircuit && (ex.exerciseVideoUrl || ex.exerciseDescription || ex.exerciseLibraryId) && (
                                                            <button
                                                              onClick={() => { setDetailTarget({ name: ex.name, videoUrl: ex.exerciseVideoUrl, description: ex.exerciseDescription, exerciseLibraryId: ex.exerciseLibraryId }); setExerciseActionsOpen(null); }}
                                                              className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-accent active:bg-accent/80 text-left">
                                                              <Info className="h-3.5 w-3.5" /> {t('coachMobile.sessionEdit.detailsAction')}
                                                            </button>
                                                          )}
                                                          {!ex.isCircuit && (
                                                            <button
                                                              onClick={() => { setChangeExerciseTargetId(ex.id); setExercisePickerOpen(true); setExerciseActionsOpen(null); }}
                                                              className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-accent active:bg-accent/80 text-left">
                                                              <RefreshCw className="h-3.5 w-3.5" /> {t('coachMobile.sessionEdit.changeExercise')}
                                                            </button>
                                                          )}
                                                          {ex.isCircuit && (
                                                            <button
                                                              onClick={() => { setCircuitEditTarget(ex); setExerciseActionsOpen(null); }}
                                                              className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-accent active:bg-accent/80 text-left">
                                                              <Pencil className="h-3.5 w-3.5" /> {t('coachMobile.sessionEdit.editCircuitAction')}
                                                            </button>
                                                          )}
                                                          {!ex.isCircuit && (
                                                            <button
                                                              onClick={() => { toggleEachSide(ex.id); setExerciseActionsOpen(null); }}
                                                              className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-accent active:bg-accent/80 text-left">
                                                              <ArrowLeftRight className="h-3.5 w-3.5" />
                                                              <span className="flex-1">{t('coachMobile.sessionEdit.eachSide')}</span>
                                                              {ex.eachSide && <Check className="h-3.5 w-3.5 text-primary" />}
                                                            </button>
                                                          )}
                                                          <button
                                                            onClick={() => { duplicateExercise(ex.id); setExerciseActionsOpen(null); }}
                                                            className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-accent active:bg-accent/80 text-left">
                                                            <Copy className="h-3.5 w-3.5" /> {t('coachMobile.sessionEdit.duplicate')}
                                                          </button>
                                                          <button
                                                            onClick={() => { deleteExercise(ex.id); setExerciseActionsOpen(null); }}
                                                            className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-accent active:bg-accent/80 text-left text-destructive">
                                                            <Trash2 className="h-3.5 w-3.5" /> {t('coachMobile.sessionEdit.delete')}
                                                          </button>
                                                        </div>
                                                      </>
                                                    )}
                                                  </div>
                                                </div>

                                                {/* Exercise notes textarea */}
                                                {(hasNotes || ex.notes) && (
                                                  <div className="px-3 pt-1.5 pb-2 bg-muted/5">
                                                    <textarea value={ex.notes ?? ''} onChange={e => updateExercise(ex.id, x => ({ ...x, notes: e.target.value, mobileEdited: true }))}
                                                      placeholder={t('coachMobile.sessionEdit.exerciseNotesPlaceholder')} rows={2}
                                                      className="w-full text-sm border rounded-lg px-3 py-2 bg-background resize-none focus:outline-none focus:ring-1 focus:ring-primary placeholder:text-muted-foreground/50" />
                                                  </div>
                                                )}

                                                {/* Sets ± */}
                                                {!ex.isCircuit && (
                                                  <div className="flex items-center gap-2 px-3 py-2 border-b">
                                                    <span className="text-xs text-muted-foreground flex-1 flex items-center gap-2">
                                                      {t('coachMobile.sessionEdit.setsLabel')}
                                                      {ex.eachSide && (
                                                        <button onClick={() => toggleEachSide(ex.id)}
                                                          title={t('coachMobile.sessionEdit.eachSideOff')}
                                                          className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/5 px-2 py-0.5 text-[11px] font-medium text-primary active:opacity-60">
                                                          <ArrowLeftRight className="h-3 w-3" /> {t('coachMobile.sessionEdit.eachSideBadge')}
                                                        </button>
                                                      )}
                                                    </span>
                                                    <button onClick={() => changeSetCount(ex.id, -1)}
                                                      className="w-7 h-7 rounded-full border bg-background flex items-center justify-center active:bg-accent">
                                                      <Minus className="h-3.5 w-3.5" />
                                                    </button>
                                                    <span className="text-sm font-bold w-5 text-center tabular-nums">{sets}</span>
                                                    <button onClick={() => changeSetCount(ex.id, +1)}
                                                      className="w-7 h-7 rounded-full border bg-background flex items-center justify-center active:bg-accent">
                                                      <Plus className="h-3.5 w-3.5" />
                                                    </button>
                                                  </div>
                                                )}

                                                {/* Params table */}
                                                {params.length > 0 && !ex.isCircuit && (
                                                  <div className="overflow-x-auto">
                                                    <table className="w-full">
                                                      <thead>
                                                        <tr className="border-b bg-muted/10">
                                                          <th className="text-left px-3 py-1.5 text-xs font-medium text-muted-foreground w-8">{t('coachMobile.sessionEdit.setHeader')}</th>
                                                          {params.map(p => (
                                                            <th key={p} className="text-left px-2 py-1.5 text-xs font-medium text-muted-foreground">{p}</th>
                                                          ))}
                                                        </tr>
                                                      </thead>
                                                      <tbody>
                                                        {Array.from({ length: sets }, (_, i) => (
                                                          <tr key={i} className={cn('border-b last:border-0', i % 2 === 1 && 'bg-muted/10')}>
                                                            <td className="px-3 py-2 text-xs font-medium text-muted-foreground">{i + 1}</td>
                                                            {params.map(p => {
                                                              const computedKey = `${p}_set${i + 1}`;
                                                              const computed = ex.formulaComputedParams?.[computedKey];
                                                              const current = getPlannedValue(ex, p, i);
                                                              const canRestore = computed !== undefined && computed !== '' && String(computed) !== current;
                                                              return (
                                                                <td key={p} className="px-2 py-1.5">
                                                                  <div className="flex items-center gap-1">
                                                                    <input type="text" inputMode="decimal" value={current}
                                                                      onChange={e => setParamValue(ex.id, p, i, e.target.value)}
                                                                      className="w-16 h-7 text-xs border rounded-md px-2 bg-background focus:outline-none focus:ring-1 focus:ring-primary" />
                                                                    {canRestore && (
                                                                      <button
                                                                        type="button"
                                                                        title={`Restore to ${computed}`}
                                                                        onClick={() => restoreFormulaValue(ex.id, p, i, computed)}
                                                                        className="text-muted-foreground hover:text-primary active:text-primary shrink-0 p-0.5"
                                                                      >
                                                                        <RefreshCw className="h-3 w-3" />
                                                                      </button>
                                                                    )}
                                                                  </div>
                                                                </td>
                                                              );
                                                            })}
                                                          </tr>
                                                        ))}
                                                      </tbody>
                                                    </table>
                                                  </div>
                                                )}

                                                {/* Circuit info + exercise list */}
                                                {ex.isCircuit && (
                                                  <>
                                                    <div className="px-3 py-2 text-xs text-muted-foreground border-b">
                                                      {t('coachMobile.sessionEdit.rounds', { count: Number(ex.circuitRounds ?? 3) })} · {t('coachMobile.sessionEdit.exercises', { count: ex.circuitExercises?.length ?? 0 })}
                                                    </div>
                                                    <CircuitExerciseList ex={ex} onShowDetail={setDetailTarget} />
                                                  </>
                                                )}
                                              </div>

                                              {/* Superset connector BETWEEN exercises */}
                                              {exIdx < section.exercises.length - 1 && (
                                                <SupersetConnector
                                                  exA={ex} exB={section.exercises[exIdx + 1]}
                                                  onLink={() => linkAdjacentAsSuperset(ex, section.exercises[exIdx + 1])}
                                                  onOpen={() => { if (ex.supersetId) setSupersetSheet({ supersetId: ex.supersetId, sectionId: ex.sectionId ?? '__none__', unlinkId: section.exercises[exIdx + 1].id }); }}
                                                  editMode
                                                />
                                              )}
                                            </div>
                                          )}
                                        </Draggable>
                                      );
                                    })}
                                  </>
                                )}
                                {exListDrop.placeholder}
                              </div>
                            )}
                          </Droppable>

                          {/* Add to Session button — shown when expanded */}
                          {isExpanded && (
                            <div className="p-3 border-t">
                              <button onClick={() => { setPickerTargetSectionId(section.id); setExercisePickerOpen(true); }}
                                className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg border border-dashed text-xs text-muted-foreground hover:text-primary hover:border-primary active:opacity-60 transition-colors">
                                <Plus className="h-3.5 w-3.5" /> {t('coachMobile.sessionEdit.addExerciseCircuit')}
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </Draggable>
                  );
                })}
                {secListDrop.placeholder}

                <button onClick={() => setNewSectionDialogOpen(true)}
                  className="w-full flex items-center justify-center gap-2 py-3 rounded-xl border-2 border-dashed text-sm text-muted-foreground hover:text-primary hover:border-primary active:opacity-60 transition-colors">
                  <Plus className="h-4 w-4" /> {t('coachMobile.sessionEdit.newSection')}
                </button>
              </div>
            )}
          </Droppable>
        </DragDropContext>
      </div>

      {/* ── Sheets & Dialogs ── */}
      <IntensityPickerSheet open={dayIntensityOpen} title={t('coachMobile.sessionEdit.dayIntensity')} current={entry.intensity}
        onSelect={v => { setEntry(prev => prev ? { ...prev, intensity: v } : prev); setDayIntensityOpen(false); }}
        onClose={() => setDayIntensityOpen(false)} />
      <IntensityPickerSheet open={sessionIntensityOpen} title={t('coachMobile.sessionEdit.sessionIntensity')} current={session.intensity}
        onSelect={v => { updateSession(s => ({ ...s, intensity: v ?? undefined })); setSessionIntensityOpen(false); }}
        onClose={() => setSessionIntensityOpen(false)} />

      <ExercisePickerSheet open={exercisePickerOpen} onClose={() => { setExercisePickerOpen(false); setChangeExerciseTargetId(null); }}
        onSelectExercise={(lib, ex) => changeExerciseTargetId ? handleExerciseChange(lib, ex) : handleExerciseFromLibraryPick(lib, ex)}
        onSelectCircuit={(circuit, lib) => addCircuitFromLibrary(circuit, lib)} />

      <MethodSelectionSheet open={methodSheetOpen} onClose={() => { setMethodSheetOpen(false); setPendingExercise(null); }} onConfirm={handleMethodConfirm} />

      <ParamConfigSheet open={paramConfigOpen} exercise={paramConfigTarget}
        toolboxEntries={toolboxData?.entries ?? []} onSave={updateExerciseVisibleParams}
        onClose={() => { setParamConfigOpen(false); setParamConfigTarget(null); }} />

      <SupersetSheet
        open={!!supersetSheet}
        members={supersetSheet ? session.exercises.filter(e => inSuperset(e, supersetSheet.supersetId, supersetSheet.sectionId)).sort((a, b) => a.order - b.order) : []}
        onChangeRest={rest => { if (supersetSheet) setSupersetRest(supersetSheet.supersetId, supersetSheet.sectionId, rest); }}
        onUnlink={() => { if (supersetSheet) removeFromSuperset(supersetSheet.unlinkId); setSupersetSheet(null); }}
        onClose={() => setSupersetSheet(null)}
      />
      <SupersetPickerSheet open={supersetPickerOpen} sourceId={supersetSourceId} sectionExercises={supersetSectionExercises}
        onLink={handleSupersetLink} onClose={() => { setSupersetPickerOpen(false); setSupersetSourceId(null); setSupersetSectionId(null); }} />

      <Dialog open={newSectionDialogOpen} onOpenChange={o => { if (!o) setNewSectionDialogOpen(false); }}>
        <DialogContent className="w-[calc(100vw-32px)] max-w-[380px] rounded-2xl">
          <DialogHeader><DialogTitle>{t('coachMobile.sessionEdit.newSection')}</DialogTitle></DialogHeader>
          <div className="py-2">
            <Input value={newSectionName} onChange={e => setNewSectionName(e.target.value)}
              placeholder={t('coachMobile.sessionEdit.sectionNamePlaceholder')} onKeyDown={e => { if (e.key === 'Enter') addSection(); }} autoFocus />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setNewSectionDialogOpen(false)}>{t('coachMobile.sessionEdit.cancel')}</Button>
            <Button onClick={addSection}>{t('coachMobile.sessionEdit.create')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ExerciseDetailDialog target={detailTarget} onClose={() => setDetailTarget(null)} />

      {connectionId && historyTarget && (
        <ExerciseHistorySheet
          open={!!historyTarget}
          onClose={() => setHistoryTarget(null)}
          exerciseName={historyTarget}
          athleteConnectionId={connectionId}
        />
      )}

      <CircuitInSessionEditor
        circuit={circuitEditTarget}
        open={!!circuitEditTarget}
        onClose={() => setCircuitEditTarget(null)}
        onSave={(exId, updates) => {
          updateExercise(exId, ex => ({ ...ex, ...updates, mobileEdited: true }));
          setCircuitEditTarget(null);
        }}
      />
      {beginEditDialog}
    </div>
  );
}
