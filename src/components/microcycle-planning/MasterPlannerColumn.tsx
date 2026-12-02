import { SupersetRestControl, supersetRestOf } from './SupersetRestControl';
import { parseMeasuredNumber } from '@/utils/latestParameterValue';
import React, { useState, useCallback, useEffect, memo, useMemo, useRef } from 'react';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Dumbbell, Plus, Trophy, Calendar, ChevronDown, ChevronRight, MessageSquare, Pencil, StickyNote, Calculator, ArrowUp, ArrowDown, Copy, Trash2, MoreVertical, Link2, ClipboardPaste, ClipboardCopy, RefreshCw, Maximize2, CheckCircle2, PlayCircle } from 'lucide-react';
import { SessionExercises, type CoachSessionLog } from '@/components/athletes/CompletedSessionSheet';
import { ExerciseLibraryPopup } from './ExerciseLibraryPopup';
import { SubGoal, Event } from '@/types/training';
import { CombinedTestEventDialog } from './CombinedTestEventDialog';
import { IntensityLevel } from '@/types/training';
import { ExtendedMesocycle } from '@/features/planner/types';
import { ToolboxDatabase } from '@/types/toolbox';
import { ExerciseDistribution, SessionSection, SupersetMapping } from '@/types/microcycle-planning';
import { sessionSupersetLabels } from '@/utils/supersetUtils';
import { getMethodSessionIndex, getModuloSessionIndex } from '@/utils/sessionIndexUtils';
import { BORG_LEVELS, getBorgBg, getBorgFg, getBorgLabelFull, migrateLegacyIntensity } from '@/utils/intensityScale';
import { useParametersDataV2 } from '@/hooks/useParametersDataV2';
import { useToolboxData } from '@/hooks/useToolboxData';
import { useExerciseMetrics } from '@/hooks/useExerciseMetrics';
import { evaluateFormula, parseNumeric } from '@/utils/formulaEvaluator';
import { isParameterVisible, ParameterVisibilityPopover, type ParameterVisibilityOverrides } from './ParameterVisibilityPopover';
import { placementVisibility, readSessionMeta, updateExerciseVisibility, writeSessionMeta } from '@/utils/parameterVisibility';
import { AthletePerformanceParameter } from '@/types/athlete';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  HoverCard,
  HoverCardTrigger,
  HoverCardContent,
} from '@/components/ui/hover-card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { usePersistentFlags } from '@/hooks/usePersistentState';
import { SessionSlotInline } from './SessionSlotPicker';
import { findSessionLog } from '@/utils/sessionLogMatch';

interface TrainingDay {
  date: string;
  dayOfWeek: number;
  dayName: string;
  mesocycleId: string;
  microcycleId: string;
  isTestDay: boolean;
  isEventDay: boolean;
  isTrainingDay: boolean;
  testNames?: string[];
  eventNames?: string[];
  sessionNames?: string[];
}

interface CalendarDay {
  date: Date;
  dateString: string;
  isCurrentMonth: boolean;
  trainingDay?: TrainingDay;
  sessions: {
    id: string;
    sessionIndex: number;
    sessionName: string;
    exercises: ExerciseDistribution[];
    methods: string[];
    sessionIntensity?: IntensityLevel;
  }[];
  totalExercises: number;
}

interface MethodParameter {
  name: string;
  displayName?: string;
  type: 'number' | 'text' | 'select';
  options?: string[];
  isSetParameter?: boolean;
  isFrequencyParameter?: boolean;
  showInGridByDefault?: boolean;
  unit?: string;
}

interface MasterPlannerColumnProps {
  day: CalendarDay;
  weekNumber: number;
  onSessionClick?: (dayDate: string, sessionIndex: number, exercises: ExerciseDistribution[]) => void;
  /** The athlete's session logs (key: session id) — logged sessions show green like in the calendar */
  sessionLogs?: Map<string, CoachSessionLog>;
  /** Opens a logged session's results (the calendar's completed-session sheet) */
  onCompletedSessionClick?: (log: CoachSessionLog) => void;
  onAddSession?: (dayDate: string) => void;
  dailyIntensityData?: any[];
  parameterValues?: Record<string, Record<number, Record<string, Record<number, Record<string, string | number>>>>>;
  currentMesocycle?: ExtendedMesocycle;
  /** All mesocycles of the plan — each column resolves the mesocycle its own day belongs to */
  mesocycles?: ExtendedMesocycle[];
  /** Scope of the sessions' stored settings (athlete calendar: assignment id) */
  sessionMetaScope?: string;
  trainingDays?: TrainingDay[];
  toolboxData?: ToolboxDatabase;
  onParameterChange?: (
    dayDate: string,
    sessionIndex: number,
    methodId: string,
    categoryName: string,
    parameterName: string,
    value: string | number,
    /** Distribution id of the exercise (edits are stored as its per-exercise overrides) */
    exerciseId?: string
  ) => void;
  /** Several parameter changes of one exercise at once (e.g. deleting a set shifts the later sets'
   *  values) — `undefined` removes the exercise's own value (back to the planned one) */
  onParameterChanges?: (
    dayDate: string,
    sessionIndex: number,
    changes: Record<string, string | number | undefined>,
    exerciseId: string
  ) => void;
  // New props for Phase 1
  sessionSections?: SessionSection[];
  supersets?: SupersetMapping;
  onSessionNameChange?: (dayDate: string, sessionIndex: number, newName: string) => void;
  onSessionCommentChange?: (dayDate: string, sessionIndex: number, comment: string) => void;
  onSectionCommentChange?: (sectionId: string, comment: string) => void;
  /** A session's notes as the athlete app has them (athlete calendar) — undefined: not known there */
  sessionNoteOf?: (dayDate: string, sessionIndex: number) => string | undefined;
  totalWeeks?: number;
  // New props for Phase 2 - editable notes and eachSide
  onExerciseNotesChange?: (exerciseId: string, notes: string) => void;
  onExerciseEachSideChange?: (exerciseId: string, eachSide: boolean) => void;
  /** "Values from": the periodization session the exercise takes its values from (undefined = automatic) */
  onExerciseSessionSlotChange?: (exerciseId: string, slot: number | undefined) => void;
  /** An exercise's parameter visibility changed — kept on its distribution entry (copied with it) */
  onExerciseVisibilityChange?: (exerciseId: string, overrides: Record<string, boolean>) => void;
  /** A superset's rest (after its round / between its exercises) — set on all its exercises */
  onSupersetRestChange?: (exerciseIds: string[], rest: { after?: number; between?: number }) => void;
  /** Drop this placement's own parameter edits (session sheet / Master Planner) → Periodization Table values again */
  onExerciseOverridesReset?: (exerciseDistributionId: string) => void;
  // New props for Phase 4 - intensity editing
  onDayIntensityChange?: (dayDate: string, intensity: IntensityLevel) => void;
  onSessionIntensityChange?: (dayDate: string, sessionIndex: number, intensity: IntensityLevel) => void;
  // New props for Phase 5 - section and exercise reordering
  onSectionReorder?: (dayDate: string, sessionIndex: number, sectionId: string, direction: 'up' | 'down') => void;
  onExerciseReorder?: (dayDate: string, sessionIndex: number, sectionId: string, exerciseId: string, direction: 'up' | 'down') => void;
  // New props for Phase 6 - add section and exercise buttons
  onAddSectionToSession?: (dayDate: string, sessionIndex: number) => void;
  onAddExerciseToSection?: (dayDate: string, sessionIndex: number, sectionId: string) => void;
  // New props for duplicate/delete exercise
  onExerciseDuplicate?: (dayDate: string, sessionIndex: number, sectionId: string, exerciseId: string) => void;
  onExerciseDelete?: (dayDate: string, sessionIndex: number, sectionId: string, exerciseId: string) => void;
  // New prop for superset toggling
  onToggleSuperset?: (dayDate: string, sessionIndex: number, exerciseId1: string, exerciseId2: string, sectionId?: string) => void;
  // New props for section duplicate/delete
  onSectionDuplicate?: (dayDate: string, sessionIndex: number, sectionId: string) => void;
  onSectionDelete?: (dayDate: string, sessionIndex: number, sectionId: string) => void;
  // New props for session copy/delete/paste
  onCopySession?: (dayDate: string, sessionIndex: number) => void;
  onDeleteSession?: (dayDate: string, sessionIndex: number) => void;
  onPasteSession?: (dayDate: string) => void;
  copiedSession?: { exercises: ExerciseDistribution[]; sections?: any[]; sourceDate: string; sessionIndex: number } | null;
  // New props for day management
  onCopyDay?: (dayDate: string) => void;
  onClearDay?: (dayDate: string) => void;
  onPasteDay?: (dayDate: string) => void;
  copiedDay?: { exercises: ExerciseDistribution[]; sourceDate: string } | null;
  /** Copy an exercise with the values it shows here, and paste it into a section of another day */
  onCopyExercise?: (exercise: ExerciseDistribution, resolvedParams: Record<string, string | number>, sessionSlot: number) => void;
  onPasteExercise?: (dayDate: string, sessionIndex: number, sectionId: string) => void;
  copiedExercise?: ExerciseDistribution | null;
  // Test/Event management props
  onAddTestEvent?: (dayDate: string, type: 'test' | 'event', testEventId: string, testEventName: string, isNew: boolean, comments?: string) => void;
  onDeleteTestEvent?: (dayDate: string, type: 'test' | 'event', name: string) => void;
  onUpdateTestComment?: (testId: string, comments: string) => void;
  onUpdateTestValues?: (testId: string, updates: { preTestValue?: number; goalValue?: number; comments?: string }) => void;
  onUpdateEventComment?: (eventId: string, comments: string) => void;
  availableTests?: SubGoal[];
  availableEvents?: Event[];
  // Full exercise distribution for chronological session index calculation (flexible type)
  allExerciseDistribution?: Array<{
    id?: string;
    exerciseId: string;
    methodId: string;
    categoryName?: string;
    dayDate: string;
    sessionIndex: number;
    order?: number;
  }>;
  // Exercise detail dialog
  onOpenExerciseDetail?: (exercise: ExerciseDistribution) => void;
  // Exercise change
  onExerciseChange?: (
    dayDate: string,
    sessionIndex: number,
    sectionId: string,
    exerciseId: string,
    newExercise: { exerciseId: string; exerciseName: string; libraryId: string }
  ) => void;
  // Athlete context for baseline value auto-fill
  selectedAthleteId?: string;
  athleteConnectionId?: string;
  athletePerformanceParameters?: AthletePerformanceParameter[];
  // Body Metrics
  biometricDefinitions?: import('@/types/athlete').BiometricDefinition[];
  athleteBiometrics?: import('@/types/athlete').AthleteBiometric[];
}

// Parameter names as written in the Training Toolbox (as in the session sheet) — only shortened
// for space. The capitalisation stays: re-casing every word turned "RiR" into "Rir" and
// "Inter-Rep" into "Inter-rep".
const formatParamName = (name: string): string => {
  return name
    .replace(/_/g, ' ')
    .replace(/per week/gi, '/wk')
    .replace(/between/gi, 'b/w')
    .replace(/percent/gi, '%');
};

// Props interface for EditableParamInput - defined OUTSIDE the component
interface EditableParamInputProps {
  dayDateString: string;
  exercise: ExerciseDistribution;
  paramName: string;
  paramType: 'number' | 'text' | 'select';
  currentValue: string | number | undefined;
  options?: string[];
  displayName?: string;
  setIndex?: number; // 1-based set number for per-set parameter storage
  onParameterChange?: (
    dayDate: string,
    sessionIndex: number,
    methodId: string,
    categoryName: string,
    parameterName: string,
    value: string | number,
    /** Distribution id of the exercise (edits are stored as its per-exercise overrides) */
    exerciseId?: string
  ) => void;
}

// Editable input component - defined OUTSIDE the parent to maintain stable identity
const EditableParamInput = memo(({ 
  dayDateString,
  exercise, 
  paramName, 
  paramType, 
  currentValue,
  options,
  displayName,
  setIndex,
  onParameterChange
}: EditableParamInputProps) => {
  const [localValue, setLocalValue] = useState(currentValue ?? '');
  
  // Sync local value with prop changes
  useEffect(() => {
    setLocalValue(currentValue ?? '');
  }, [currentValue]);

  // Compute the actual parameter key - use per-set key when setIndex is provided
  const actualParamName = setIndex ? `${paramName}_set${setIndex}` : paramName;
  
  const handleBlur = useCallback(() => {
    const finalValue = paramType === 'number' && localValue !== ''
      ? Number(localValue)
      : localValue;
    // Skip if value hasn't changed — prevents spurious writes that corrupt storedParams
    const propComparable = paramType === 'number' && currentValue !== undefined && currentValue !== ''
      ? Number(currentValue)
      : (currentValue ?? '');
    if (String(finalValue) === String(propComparable)) return;
    onParameterChange?.(
      dayDateString,
      exercise.sessionIndex,
      exercise.methodId,
      exercise.categoryName,
      actualParamName,
      finalValue,
      exercise.id || exercise.exerciseId
    );
  }, [dayDateString, exercise.sessionIndex, exercise.methodId, exercise.categoryName, exercise.id, exercise.exerciseId, actualParamName, paramType, localValue, currentValue, onParameterChange]);

  const handleSelectChange = useCallback((value: string) => {
    setLocalValue(value);
    // Save immediately for select inputs
    onParameterChange?.(
      dayDateString,
      exercise.sessionIndex,
      exercise.methodId,
      exercise.categoryName,
      actualParamName,
      value,
      exercise.id || exercise.exerciseId
    );
  }, [dayDateString, exercise.sessionIndex, exercise.methodId, exercise.categoryName, exercise.id, exercise.exerciseId, actualParamName, onParameterChange]);

  // Render Select dropdown for select type with options
  if (paramType === 'select' && options && options.length > 0) {
    return (
      <Select value={String(localValue)} onValueChange={handleSelectChange}>
        <SelectTrigger 
          className="h-6 w-full text-[10px] px-1 border-muted bg-background/50 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/60 focus-visible:ring-offset-0 focus:ring-1 focus:ring-inset focus:ring-primary/60 focus:ring-offset-0 focus-visible:outline-none focus:outline-none" 
          onClick={(e) => e.stopPropagation()}
        >
          <SelectValue placeholder="-" />
        </SelectTrigger>
        <SelectContent className="z-[300] bg-background border">
          {options.map((opt) => (
            <SelectItem key={opt} value={opt} className="text-[10px]">
              {opt}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  // Render Input for number/text types
  return (
    <Input
      type={paramType === 'number' ? 'number' : 'text'}
      value={localValue}
      onChange={(e) => setLocalValue(e.target.value)}
      onBlur={handleBlur}
      onClick={(e) => e.stopPropagation()}
      className="h-6 w-full text-[10px] px-1 py-0 text-center border-muted bg-background/50 focus:bg-background focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/60 focus-visible:ring-offset-0 focus:ring-1 focus:ring-inset focus:ring-primary/60 focus:ring-offset-0 focus-visible:outline-none focus:outline-none"
    />
  );
});

EditableParamInput.displayName = 'EditableParamInput';

// Session name edit component
const EditableSessionName = memo(({ 
  sessionName, 
  onSave,
}: { 
  sessionName: string; 
  onSave: (name: string) => void;
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const [localName, setLocalName] = useState(sessionName);

  useEffect(() => {
    setLocalName(sessionName);
  }, [sessionName]);

  // Keep a pending edit if the column unmounts before the input blurs (e.g. switching the day
  // or mesocycle while still typing)
  const pendingRef = useRef<{ editing: boolean; name: string; original: string; onSave: (name: string) => void }>();
  pendingRef.current = { editing: isEditing, name: localName, original: sessionName, onSave };
  useEffect(() => () => {
    const p = pendingRef.current;
    if (p?.editing && p.name.trim() && p.name.trim() !== p.original) p.onSave(p.name.trim());
  }, []);

  const handleSave = () => {
    // Always close editing mode
    setIsEditing(false);
    // Only save if there's a change and the name is not empty
    if (localName.trim() && localName.trim() !== sessionName) {
      onSave(localName.trim());
    } else {
      // Reset to original if empty
      setLocalName(sessionName);
    }
  };

  if (isEditing) {
    return (
      <Input
        autoFocus
        value={localName}
        onChange={(e) => setLocalName(e.target.value)}
        onBlur={handleSave}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            handleSave();
          }
          if (e.key === 'Escape') {
            setLocalName(sessionName);
            setIsEditing(false);
          }
        }}
        className="h-6 text-sm font-medium px-1 w-full"
        onClick={(e) => e.stopPropagation()}
      />
    );
  }

  return (
    <div 
      data-edit
      className="flex items-center gap-1 cursor-pointer group"
      onClick={(e) => {
        e.stopPropagation();
        setIsEditing(true);
      }}
    >
      <span className="text-sm font-medium text-primary">{sessionName}</span>
      <Pencil className="h-3 w-3 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
    </div>
  );
});

EditableSessionName.displayName = 'EditableSessionName';

// Session/Section comment component
const EditableComment = memo(({
  comment,
  placeholder,
  onSave,
}: {
  comment: string;
  placeholder: string;
  onSave: (comment: string) => void;
}) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [localComment, setLocalComment] = useState(comment);

  useEffect(() => {
    setLocalComment(comment);
  }, [comment]);

  const handleSave = () => {
    // Always save (even if empty) and close
    onSave(localComment);
  };

  if (!isExpanded && !comment) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="h-5 px-1.5 text-xs text-muted-foreground"
        onClick={(e) => {
          e.stopPropagation();
          setIsExpanded(true);
        }}
      >
        <MessageSquare className="h-3 w-3 mr-1" />
        Add note
      </Button>
    );
  }

  return (
    <div className="mt-1" onClick={(e) => e.stopPropagation()}>
      {isExpanded ? (
        <Textarea
          autoFocus
          value={localComment}
          onChange={(e) => setLocalComment(e.target.value)}
          onBlur={() => {
            handleSave();
            setIsExpanded(false);
          }}
          placeholder={placeholder}
          className="text-xs min-h-[40px] resize-none"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setLocalComment(comment);
              setIsExpanded(false);
            }
          }}
        />
      ) : (
        <div 
          data-edit
          className="text-xs text-muted-foreground bg-muted/30 rounded px-2 py-1 cursor-pointer hover:bg-muted/50"
          onClick={() => setIsExpanded(true)}
        >
          {comment}
        </div>
      )}
    </div>
  );
});

EditableComment.displayName = 'EditableComment';

export function MasterPlannerColumn({
  day,
  weekNumber,
  onSessionClick,
  onAddSession,
  dailyIntensityData,
  parameterValues,
  currentMesocycle: viewedMesocycle,
  mesocycles,
  sessionMetaScope,
  trainingDays,
  toolboxData,
  onParameterChange,
  onParameterChanges,
  sessionSections,
  supersets,
  onSessionNameChange,
  onSessionCommentChange,
  sessionNoteOf,
  onSectionCommentChange,
  totalWeeks = 6,
  onExerciseNotesChange,
  onExerciseEachSideChange,
  onExerciseSessionSlotChange,
  onExerciseVisibilityChange,
  onSupersetRestChange,
  onExerciseOverridesReset,
  onDayIntensityChange,
  onSessionIntensityChange,
  onSectionReorder,
  onExerciseReorder,
  onAddSectionToSession,
  onAddExerciseToSection,
  onExerciseDuplicate,
  onExerciseDelete,
  onToggleSuperset,
  onSectionDuplicate,
  onSectionDelete,
  onCopySession,
  onDeleteSession,
  onPasteSession,
  copiedSession,
  onCopyDay,
  onClearDay,
  onPasteDay,
  copiedDay,
  onCopyExercise,
  onPasteExercise,
  copiedExercise,
  onAddTestEvent,
  onDeleteTestEvent,
  onUpdateTestComment,
  onUpdateTestValues,
  onUpdateEventComment,
  availableTests,
  availableEvents,
  allExerciseDistribution,
  onOpenExerciseDetail,
  onExerciseChange,
  selectedAthleteId,
  athleteConnectionId,
  athletePerformanceParameters,
  biometricDefinitions,
  athleteBiometrics,
  sessionLogs,
  onCompletedSessionClick,
}: MasterPlannerColumnProps) {
  /** Logged in the athlete app: completed (green) or started (amber) — same rule as the calendar */
  const logStateOf = (session: { id: string; sessionName: string }) => {
    const log = findSessionLog(sessionLogs, { id: session.id, name: session.sessionName }, day.dateString);
    const completed = !!log?.completed_at;
    const inProgress = !!log?.started_at && !log?.completed_at;
    return { log, completed, inProgress };
  };
  const [dayIntensityPopoverOpen, setDayIntensityPopoverOpen] = useState(false);
  const [sessionIntensityPopovers, setSessionIntensityPopovers] = useState<Record<number, boolean>>({});
  // Default all exercises to collapsed (true = collapsed)
  const [expandedExercises, setExpandedExercises] = usePersistentFlags('fold:calendar:exercises');
  // Open sections (collapsed by default), kept in this browser — before, they were only in the
  // column's own state and all closed again whenever the column was redrawn (e.g. after a delete)
  const [expandedSections, setExpandedSections] = usePersistentFlags('fold:calendar:sections');
  const [combinedDialogOpen, setCombinedDialogOpen] = useState(false);
  // State for Change Exercise via full library popup
  const [changeExerciseTarget, setChangeExerciseTarget] = useState<{
    dayDate: string;
    sessionIndex: number;
    sectionId: string;
    exerciseId: string;
  } | null>(null);
  
  // Parameters database hook for test method dropdown
  const { data: parametersData, addParameter } = useParametersDataV2();
  const { data: parametersToolboxData } = useToolboxData();
  const { getExerciseHistory } = useExerciseMetrics(athleteConnectionId ?? null);
  
  const toggleExerciseCollapse = (exerciseId: string) => {
    setExpandedExercises(prev => ({
      ...prev,
      [exerciseId]: !prev[exerciseId]
    }));
  };
  
  // Helper: check if exercise is collapsed (default is collapsed = true, so check if NOT in expanded)
  const isExerciseCollapsed = (exerciseId: string) => !expandedExercises[exerciseId];
  const hasTraining = day.sessions.length > 0;
  const isSingleSession = day.sessions.length === 1;
  // The mesocycle this day belongs to (the grid spans the whole plan, the selected one is only
  // where it starts) — same resolution as the Workout Session Sheet
  const currentMesocycle = useMemo(() => {
    const microcycleId = trainingDays?.find(td => td.date === day.dateString)?.microcycleId;
    return (microcycleId && mesocycles?.find(m => m.microcycles?.some(mc => mc.id === microcycleId))) || viewedMesocycle;
  }, [trainingDays, day.dateString, mesocycles, viewedMesocycle]);

  // Parameter show/hide choices per exercise — shared with the Workout Session Sheet (same storage)
  const [, setVisibilityVersion] = useState(0);
  const getExerciseParamVisibility = useCallback((exercise: ExerciseDistribution): ParameterVisibilityOverrides => {
    if (!currentMesocycle) return exercise.parameterVisibility ?? {};
    // Athlete calendar: the plan's setting first (every coach's), this browser's copy only for
    // exercises the plan has none for
    if (sessionMetaScope && exercise.parameterVisibility) return exercise.parameterVisibility;
    return placementVisibility(readSessionMeta(currentMesocycle.id, day.dateString, exercise.sessionIndex, sessionMetaScope), exercise);
  }, [currentMesocycle, day.dateString, sessionMetaScope]);
  const updateExerciseParamVisibility = useCallback((
    exercise: ExerciseDistribution,
    update: (prev: ParameterVisibilityOverrides) => ParameterVisibilityOverrides,
  ) => {
    const exerciseKey = exercise.id || exercise.exerciseId;
    const next = update(getExerciseParamVisibility(exercise));
    if (currentMesocycle) {
      const meta = readSessionMeta(currentMesocycle.id, day.dateString, exercise.sessionIndex, sessionMetaScope);
      writeSessionMeta(currentMesocycle.id, day.dateString, exercise.sessionIndex, updateExerciseVisibility(meta, exerciseKey, () => next), sessionMetaScope);
    }
    // Also on the exercise itself, so copying it carries the choice
    onExerciseVisibilityChange?.(exerciseKey, next);
    setVisibilityVersion(v => v + 1);
  }, [currentMesocycle, day.dateString, sessionMetaScope, getExerciseParamVisibility, onExerciseVisibilityChange]);

  const currentIntensity: IntensityLevel = migrateLegacyIntensity(dailyIntensityData?.find(di => di.date === day.dateString)?.intensity || '5') as IntensityLevel;

  // Helper: check if two exercises are linked in a superset
  // Uses distribution id (exercise.id) which is what Step 1 uses when creating supersets
  /** The exercises of the superset an exercise is in (its own id alone when it isn't in one) */
  const supersetMembersOf = (exercise: ExerciseDistribution, sessionIndex: number, sectionId?: string): string[] => {
    const id = exercise.id || exercise.exerciseId;
    const groups = supersets?.[day.dateString]?.[sessionIndex]?.[sectionId || '__unsectioned__'] ?? {};
    return Object.values(groups).find(ids => ids.includes(id)) ?? [id];
  };

  const areExercisesLinked = useCallback((id1: string, id2: string, sessionIndex: number, sectionId?: string): boolean => {
    const sectionKey = sectionId || '__unsectioned__';
    const daySupersets = supersets?.[day.dateString];
    if (!daySupersets) return false;
    
    const sessionSupersets = daySupersets[sessionIndex];
    if (!sessionSupersets) return false;
    
    const sectionSupersets = sessionSupersets[sectionKey];
    if (!sectionSupersets) return false;
    
    for (const [, exerciseIds] of Object.entries(sectionSupersets)) {
      if (exerciseIds.includes(id1) && exerciseIds.includes(id2)) {
        return true;
      }
    }
    return false;
  }, [supersets, day.dateString]);

  // Handle day intensity change with coupled/decoupled logic
  const handleDayIntensityChange = (newIntensity: IntensityLevel) => {
    onDayIntensityChange?.(day.dateString, newIntensity);
    // If single session, also update session intensity (coupled)
    if (isSingleSession) {
      onSessionIntensityChange?.(day.dateString, 0, newIntensity);
    }
    setDayIntensityPopoverOpen(false);
  };

  // Handle session intensity change with coupled/decoupled logic
  const handleSessionIntensityChange = (sessionIndex: number, newIntensity: IntensityLevel) => {
    onSessionIntensityChange?.(day.dateString, sessionIndex, newIntensity);
    // If single session, also update day intensity (coupled)
    if (isSingleSession) {
      onDayIntensityChange?.(day.dateString, newIntensity);
    }
    setSessionIntensityPopovers(prev => ({ ...prev, [sessionIndex]: false }));
  };

  // Get sections for this day and session
  const getSectionsForSession = useCallback((sessionIndex: number): SessionSection[] => {
    if (!sessionSections || !Array.isArray(sessionSections)) {
      return [];
    }
    const filtered = sessionSections
      .filter(s => s.dayDate === day.dateString && s.sessionIndex === sessionIndex)
      .sort((a, b) => a.order - b.order);

    return filtered;
  }, [sessionSections, day.dateString]);

  // Session notes: as the athlete app has them (athlete calendar), else the copy in this browser —
  // the athlete calendar's under its plan's key (sessionMetaScope), older ones without it
  const getSessionComment = useCallback((sessionIndex: number): string => {
    const fromApp = sessionNoteOf?.(day.dateString, sessionIndex);
    if (fromApp !== undefined) return fromApp;
    if (!currentMesocycle) return '';
    const comments = readSessionMeta(currentMesocycle.id, day.dateString, sessionIndex, sessionMetaScope).comments;
    return typeof comments === 'string' ? comments : '';
  }, [currentMesocycle, day.dateString, sessionNoteOf, sessionMetaScope]);

  // Helper to normalize method keys for consistent lookup
  const normalizeMethodKey = (key: string | undefined): string => {
    if (!key) return '';
    return key.replace(/ Tier/g, '-Tier').replace(/ tier/g, '-tier');
  };

  // Get all exercises for the current microcycle (for chronological session index calculation)
  const getMicrocycleDates = useCallback((): string[] => {
    if (!currentMesocycle || !trainingDays) return [];
    
    const trainingDay = trainingDays.find(td => td.date === day.dateString);
    const microcycleId = trainingDay?.microcycleId;
    
    if (!microcycleId) return [];
    
    return trainingDays
      .filter(td => td.microcycleId === microcycleId)
      .map(td => td.date);
  }, [currentMesocycle, trainingDays, day.dateString]);

  // Get parameters for an exercise from toolbox data
  const getExerciseParams = useCallback((exercise: ExerciseDistribution) => {
    if (!currentMesocycle || !parameterValues) {
      return { storedParams: {}, methodParams: [] as MethodParameter[], chronologicalSessionIndex: 0, sessionCount: 0 };
    }

    const trainingDay = trainingDays?.find(td => td.date === day.dateString);
    const microcycleId = trainingDay?.microcycleId;
    
    let microcycleIndex = currentMesocycle.microcycles?.findIndex(m => m.id === microcycleId) ?? -1;
    if (microcycleIndex < 0) {
      microcycleIndex = Math.max(0, weekNumber - 1);
    }

    // Calculate chronological session index for this exercise within its method
    const microcycleDates = getMicrocycleDates();
    // Convert local ExerciseDistribution to the type expected by getMethodSessionIndex
    const exerciseForLookup = {
      ...exercise,
      id: exercise.id || exercise.exerciseId, // Ensure id is always present
    };
    const rawChronologicalIndex = getMethodSessionIndex(
      exerciseForLookup,
      (allExerciseDistribution || []).map(ex => ({ ...ex, id: ex.id || ex.exerciseId })),
      microcycleDates
    );

    const hasValidCategory = exercise.categoryName && exercise.categoryName !== 'Uncategorized' && exercise.categoryName !== '';
    const fullMethodKey = hasValidCategory
      ? `${exercise.methodId}::${exercise.categoryName}` 
      : exercise.methodId;

    const normalizedMethodId = normalizeMethodKey(exercise.methodId);
    const normalizedFullMethodKey = normalizeMethodKey(fullMethodKey);

    const mesocycleParams = parameterValues[currentMesocycle.id];
    const microcycleParams = mesocycleParams?.[microcycleIndex];
    
    // Count how many session parameter sets are defined for this method
    const methodParamsForSession = microcycleParams?.[fullMethodKey] ||
      microcycleParams?.[normalizedFullMethodKey] ||
      microcycleParams?.[exercise.methodId] ||
      microcycleParams?.[normalizedMethodId] || {};
    const sessionCount = Object.keys(methodParamsForSession).filter(k => !isNaN(Number(k))).length;
    
    // Apply modulo if there are more exercises than sessions
    const chronologicalSessionIndex = sessionCount > 0 
      ? getModuloSessionIndex(rawChronologicalIndex, sessionCount)
      : rawChronologicalIndex;
    
    // Merge ALL matching key-format paths so base params (from Periodization Table,
    // stored under exercise.methodId) are always visible even after per-set edits
    // are stored under fullMethodKey. More specific entries spread last and win.
    // Added from the toolbox (not from the Periodization Table): its own values — the same the
    // session view and the athlete app show
    const isToolboxExercise = exercise.parameterSource === 'toolbox';
    const storedParams = isToolboxExercise ? {
      ...(exercise.adhocPlannedParams || {}),
    } as Record<string, string | number> : {
      // Base session 0 – all key formats (less specific first)
      ...(microcycleParams?.[exercise.methodId]?.[0] || {}),
      ...(microcycleParams?.[normalizedMethodId]?.[0] || {}),
      ...(microcycleParams?.[fullMethodKey]?.[0] || {}),
      ...(microcycleParams?.[normalizedFullMethodKey]?.[0] || {}),
      // Chronological session overrides – all key formats (wins over session 0)
      ...(microcycleParams?.[exercise.methodId]?.[chronologicalSessionIndex] || {}),
      ...(microcycleParams?.[normalizedMethodId]?.[chronologicalSessionIndex] || {}),
      ...(microcycleParams?.[fullMethodKey]?.[chronologicalSessionIndex] || {}),
      ...(microcycleParams?.[normalizedFullMethodKey]?.[chronologicalSessionIndex] || {}),
      // This exercise's own edits (session sheet / inline) win over the Periodization Table
      ...(exercise.parameterOverrides || {}),
    } as Record<string, string | number>;

    const methodParts = (exercise.methodId || '').split(' - ');
    const methodMain = methodParts[0] || '';
    const methodSubCategory = methodParts[1] || '';

    // Get toolbox entries for metadata enrichment
    const toolboxEntries = toolboxData?.entries.filter(entry => {
      if (methodSubCategory) {
        return entry.category === methodMain && entry.subCategory === methodSubCategory;
      }
      return entry.category === methodMain && (!entry.subCategory || entry.subCategory === '');
    }) || [];

    // Parameters with a value from the Periodization Table (or the exercise's own edits), plus every
    // other parameter of the method in the Training Toolbox — hidden by default, can be shown via
    // Parameter Visibility (same as the Workout Session Card)
    // In the method's Training Toolbox order (parameters no longer in the toolbox last)
    const tbIndex = (name: string) => {
      const i = toolboxEntries.findIndex(entry => entry.parameterName === name);
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    };
    // A parameter counts as planned when the exercise has a value for it — also only per set (e.g.
    // Duration entered here for a parameter without a value in the Periodization Table)
    const storedParamKeys = [...new Set(Object.keys(storedParams)
      .filter(k => !k.endsWith('_unit'))
      .map(k => k.replace(/_set\d+$/i, '')))]
      .map((k, i) => ({ k, i }))
      .sort((a, b) => (tbIndex(a.k) - tbIndex(b.k)) || (a.i - b.i))
      .map(({ k }) => k);

    const methodParams: MethodParameter[] = storedParamKeys.map(paramName => {
      // Find matching toolbox entry for metadata
      const toolboxEntry = toolboxEntries.find(entry => entry.parameterName === paramName);
      
      const isQualitative = toolboxEntry?.parameterType === 'qualitative';
      const hasOptions = toolboxEntry?.options && toolboxEntry.options.length > 0;
      // Unit chosen in the Periodization Table for this session (or the exercise's own override),
      // else the toolbox default
      const chosenUnit = storedParams[`${paramName}_unit`];
      const unit = typeof chosenUnit === 'string' && chosenUnit !== ''
        ? chosenUnit
        : toolboxEntry?.parameterType === 'quantitative' && toolboxEntry.options?.[0]
          ? toolboxEntry.options[0]
          : undefined;
      
      return {
        name: paramName,
        displayName: paramName.replace(/\s*\[.*?\]\s*$/, '').trim(),
        type: (isQualitative && hasOptions) ? 'select' : 'number',
        options: (isQualitative && hasOptions) ? toolboxEntry.options : undefined,
        isSetParameter: toolboxEntry?.isSetParameter || /^sets?$/i.test(paramName) || /ground contacts/i.test(paramName),
        isFrequencyParameter: toolboxEntry?.isFrequencyParameter || false,
        showInGridByDefault: toolboxEntry?.showInGridByDefault ?? true,
        unit,
      };
    });

    const plannedNames = new Set(storedParamKeys);
    toolboxEntries.forEach(entry => {
      if (plannedNames.has(entry.parameterName) || entry.isCalculated || entry.isSetParameter) return;
      const isQualitative = entry.parameterType === 'qualitative';
      const hasOptions = !!entry.options && entry.options.length > 0;
      methodParams.push({
        name: entry.parameterName,
        displayName: entry.parameterName.replace(/\s*\[.*?\]\s*$/, '').trim(),
        type: (isQualitative && hasOptions) ? 'select' : 'number',
        options: (isQualitative && hasOptions) ? entry.options : undefined,
        isSetParameter: false,
        isFrequencyParameter: !!entry.isFrequencyParameter || /^frequency/i.test(entry.parameterName),
        showInGridByDefault: false,
        unit: entry.parameterType === 'quantitative' && entry.options?.[0] ? entry.options[0] : undefined,
      });
    });
    // Toolbox order (same as the Periodization Table)
    methodParams.sort((a, b) => tbIndex(a.name) - tbIndex(b.name));

    return { storedParams, methodParams, chronologicalSessionIndex, sessionCount };
  }, [currentMesocycle, parameterValues, trainingDays, day.dateString, toolboxData, weekNumber, getMicrocycleDates, allExerciseDistribution]);

  // Superset labels (A1, A2, B1 …) per session: letters in session order — sections top to bottom,
  // exercises in their order — the same rule in every view (sessionSupersetLabels)
  const supersetLabelsBySession = useMemo(() => {
    const result = new Map<number, Map<string, string>>();
    const byOrder = (a: ExerciseDistribution, b: ExerciseDistribution) => (a.order ?? 0) - (b.order ?? 0);
    day.sessions.forEach(session => {
      const sections = getSectionsForSession(session.sessionIndex);
      const sectionIds = new Set(sections.map(s => s.id));
      const ordered = [
        ...sections.flatMap(sec => session.exercises.filter(ex => ex.sectionId === sec.id).sort(byOrder)),
        ...session.exercises.filter(ex => !ex.sectionId || !sectionIds.has(ex.sectionId)).sort(byOrder),
      ];
      result.set(session.sessionIndex, sessionSupersetLabels(
        ordered.map(ex => ({ key: ex.id || ex.exerciseId, ids: [ex.id, ex.exerciseId].filter((v): v is string => !!v) })),
        supersets?.[day.dateString]?.[session.sessionIndex],
      ));
    });
    return result;
  }, [day.sessions, day.dateString, getSectionsForSession, supersets]);

  const getSupersetLabel = useCallback((exercise: ExerciseDistribution): string | null =>
    supersetLabelsBySession.get(exercise.sessionIndex)?.get(exercise.id || exercise.exerciseId) ?? null,
  [supersetLabelsBySession]);

  /** A circuit has no parameter grid of its own: rounds, rest and its exercises in order */
  const renderCircuitSummary = (exercise: ExerciseDistribution) => {
    const items = (exercise.circuitExercises ?? []).slice().sort((a, b) => a.order - b.order);
    const rest = [
      exercise.circuitRestBetweenExercises ? `${exercise.circuitRestBetweenExercises} s between exercises` : '',
      exercise.circuitRestBetweenRounds ? `${exercise.circuitRestBetweenRounds} s between rounds` : '',
    ].filter(Boolean).join(' · ');
    return (
      <div className="mt-1 rounded border border-dashed bg-muted/20 px-2 py-1.5 space-y-1">
        <p className="text-[11px] font-medium flex items-center gap-1">
          <RefreshCw className="h-3 w-3 text-primary shrink-0" />
          Circuit · {exercise.circuitRounds ? `${exercise.circuitRounds} rounds` : 'rounds not set'}
        </p>
        {rest && <p className="text-[10px] text-muted-foreground">{rest}</p>}
        {items.length === 0 ? (
          <p className="text-[11px] text-muted-foreground italic">No exercises in this circuit</p>
        ) : (
          <ol className="space-y-0.5">
            {items.map((ce, i) => {
              const enabled = ce.enabledParams ?? ['reps'];
              const dose = [
                enabled.includes('reps') && ce.reps ? `${ce.reps} reps` : '',
                enabled.includes('time') && ce.time ? `${ce.time} s` : '',
                enabled.includes('distance') && ce.distance ? `${ce.distance} m` : '',
              ].filter(Boolean).join(' · ');
              return (
                <li key={ce.id} className="text-[11px] flex items-baseline gap-1.5">
                  <span className="text-muted-foreground w-3 shrink-0 text-right">{i + 1}.</span>
                  <span className="flex-1 min-w-0 truncate">{ce.exerciseName}</span>
                  {dose && <span className="text-muted-foreground shrink-0">{dose}</span>}
                </li>
              );
            })}
          </ol>
        )}
        {exercise.circuitComments && <p className="text-[10px] text-muted-foreground italic">{exercise.circuitComments}</p>}
      </div>
    );
  };

  // Render parameter values for an exercise
  const renderExerciseParams = (exercise: ExerciseDistribution) => {
    if (exercise.isCircuit) return renderCircuitSummary(exercise);
    const { storedParams, methodParams } = getExerciseParams(exercise);
    
    if (methodParams.length === 0 && Object.keys(storedParams).length === 0) {
      return null;
    }

    const setParam = methodParams.find(p => p.isSetParameter);
    const setCount = setParam 
      ? Number(storedParams[setParam.name] || 0) 
      : 0;

    // Split params into visible (grid) and hidden (badges) — same rules as the Workout Session
    // Sheet: toolbox "show in grid" default + the session's show/hide choices
    const visibilityExerciseId = exercise.id || exercise.exerciseId;
    const visibility = getExerciseParamVisibility(exercise);
    const displayableParams = methodParams.filter(p =>
      !p.isSetParameter &&
      !p.isFrequencyParameter &&
      p.name !== 'frequency_per_week' &&
      p.name !== 'Frequency'
    );
    const visibleParams = displayableParams.filter(p =>
      isParameterVisible(p.name, p.showInGridByDefault ?? true, visibility)
    );
    const hiddenParams = displayableParams.filter(p =>
      !isParameterVisible(p.name, p.showInGridByDefault ?? true, visibility)
    );

    const rowCount = Math.max(setCount, 1);

    // Delete / add a set right here (like in the Workout Session Sheet): the later sets move up,
    // a new set copies the last one. One change for all values (they must not overwrite each other).
    const perSetNames = new Set(
      Object.keys(storedParams).map(key => key.match(/^(.+)_set\d+$/)?.[1]).filter((n): n is string => !!n),
    );
    const exerciseKey = exercise.id || exercise.exerciseId;
    const canEditSets = !!setParam && !!onParameterChanges && !!exerciseKey;
    const deleteSet = (setNumber: number) => {
      if (!canEditSets || setCount <= 1) return;
      const changes: Record<string, string | number | undefined> = { [setParam!.name]: setCount - 1 };
      perSetNames.forEach(name => {
        for (let i = setNumber; i < setCount; i++) changes[`${name}_set${i}`] = storedParams[`${name}_set${i + 1}`];
        changes[`${name}_set${setCount}`] = undefined;
      });
      onParameterChanges!(day.dateString, exercise.sessionIndex, changes, exerciseKey);
    };
    const addSet = () => {
      if (!canEditSets) return;
      const count = Math.max(setCount, 1);
      const changes: Record<string, string | number | undefined> = { [setParam!.name]: count + 1 };
      perSetNames.forEach(name => {
        const last = storedParams[`${name}_set${count}`];
        if (last !== undefined && last !== '') changes[`${name}_set${count + 1}`] = last;
      });
      onParameterChanges!(day.dateString, exercise.sessionIndex, changes, exerciseKey);
    };

    // Generic isCalculated entries from toolbox for this method
    const methodParts2 = (exercise.methodId || '').split(' - ');
    const methodMain2 = methodParts2[0] || '';
    const methodSub2 = methodParts2[1] || '';
    const allCalcEntries = toolboxData
      ? toolboxData.entries.filter(tp => {
          const catMatch = methodSub2
            ? tp.category === methodMain2 && tp.subCategory === methodSub2
            : tp.category === methodMain2 && (!tp.subCategory || tp.subCategory === '');
          return catMatch && tp.isCalculated && !!tp.formula;
        })
      : [];
    const calcEntries = allCalcEntries.filter(tp => isParameterVisible(tp.parameterName, tp.showInGridByDefault ?? true, visibility));

    // Grid columns — regular and calculated parameters together, in the method's Training Toolbox
    // order (same order as the Periodization Table and the session sheet)
    const methodToolboxNames = (toolboxData?.entries ?? [])
      .filter(tp => methodSub2
        ? tp.category === methodMain2 && tp.subCategory === methodSub2
        : tp.category === methodMain2 && (!tp.subCategory || tp.subCategory === ''))
      .map(tp => tp.parameterName);
    const toolboxIndex = (name: string) => {
      const i = methodToolboxNames.indexOf(name);
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    };
    type GridColumn =
      | { kind: 'param'; name: string; param: MethodParameter }
      | { kind: 'calc'; name: string; entry: (typeof calcEntries)[number] };
    const gridColumns: GridColumn[] = [
      ...visibleParams
        .filter(p => !calcEntries.some(ce => ce.parameterName === p.name))
        .map(p => ({ kind: 'param' as const, name: p.name, param: p })),
      ...calcEntries.map(ce => ({ kind: 'calc' as const, name: ce.parameterName, entry: ce })),
    ]
      .map((col, i) => ({ col, i }))
      .sort((a, b) => (toolboxIndex(a.col.name) - toolboxIndex(b.col.name)) || (a.i - b.i))
      .map(({ col }) => col);

    const renderCalcCell = (ce: (typeof calcEntries)[number], setNumber: number) => {
      const computed = computeCalcValue(ce, setNumber);
      const overrideKey = `${ce.parameterName}_set${setNumber}`;
      const storedOverride = storedParams[overrideKey] ?? storedParams[ce.parameterName];
      const hasOverride = computed !== null &&
        storedOverride !== undefined &&
        storedOverride !== '' &&
        String(storedOverride) !== String(computed);
      const displayValue = (storedOverride !== undefined && storedOverride !== '')
        ? storedOverride
        : (computed !== null ? computed : undefined);
      return (
        <TableCell key={ce.parameterName} className="py-0 px-1 min-w-[70px]">
          <div className="flex items-center gap-0.5">
            <EditableParamInput
              dayDateString={day.dateString}
              exercise={exercise}
              paramName={ce.parameterName}
              paramType="number"
              currentValue={displayValue}
              setIndex={setNumber}
              onParameterChange={onParameterChange}
            />
            {hasOverride && (
              <button
                className="shrink-0 text-primary hover:text-primary/70 p-0.5 rounded"
                title={`Restore calculated value (${computed})`}
                onClick={(e) => {
                  e.stopPropagation();
                  onParameterChange?.(
                    day.dateString,
                    exercise.sessionIndex,
                    exercise.methodId,
                    exercise.categoryName,
                    overrideKey,
                    computed!,
                    exercise.id || exercise.exerciseId
                  );
                }}
              >
                <RefreshCw className="h-3 w-3" />
              </button>
            )}
          </div>
        </TableCell>
      );
    };

    // Parameters offered in the visibility picker (same list as the session sheet: regular + calculated)
    const pickerParams = [
      ...displayableParams.map(p => ({ name: p.name, showInGridByDefault: p.showInGridByDefault ?? true })),
      ...allCalcEntries
        .filter(tp => !displayableParams.some(p => p.name === tp.parameterName))
        .map(tp => ({ name: tp.parameterName, showInGridByDefault: tp.showInGridByDefault ?? true })),
    ];

    const PCT_UNITS_LOCAL = new Set(['%', '%1RM', '%BW', '%maxV', '%maxHR']);
    const computeCalcValue = (ce: (typeof calcEntries)[0], setNumber: number): number | null => {
      if (!ce.formula) return null;
      const ctx: Record<string, number> = {};
      const methodSiblings = toolboxData
        ? toolboxData.entries.filter(tp => {
            const catMatch = methodSub2
              ? tp.category === methodMain2 && tp.subCategory === methodSub2
              : tp.category === methodMain2 && (!tp.subCategory || tp.subCategory === '');
            return catMatch && !tp.isCalculated;
          })
        : [];
      // Primary: resolve by source parameter ID
      for (const srcId of ce.sourceParameterIds ?? []) {
        const srcEntry = toolboxData?.entries.find(te => te.id === srcId);
        if (!srcEntry) continue;
        const raw = storedParams[`${srcEntry.parameterName}_set${setNumber}`] ?? storedParams[srcEntry.parameterName];
        if (raw === undefined || raw === '') continue;
        const unit = (storedParams[`${srcEntry.parameterName}_unit`] as string | undefined)
          ?? (srcEntry.parameterType === 'quantitative' && srcEntry.options.length > 0 ? srcEntry.options[0] : undefined);
        let n = parseNumeric(raw);
        if (!isNaN(n)) {
          if (unit && PCT_UNITS_LOCAL.has(unit)) n /= 100;
          ctx[srcEntry.parameterName] = n;
        }
      }
      // Fallback: resolve by parameter name for anything still missing
      for (const sibling of methodSiblings) {
        if (ctx[sibling.parameterName] !== undefined) continue;
        const raw = storedParams[`${sibling.parameterName}_set${setNumber}`] ?? storedParams[sibling.parameterName];
        if (raw === undefined || raw === '') continue;
        const unit = (storedParams[`${sibling.parameterName}_unit`] as string | undefined)
          ?? (sibling.parameterType === 'quantitative' && sibling.options.length > 0 ? sibling.options[0] : undefined);
        let n = parseNumeric(raw);
        if (!isNaN(n)) {
          if (unit && PCT_UNITS_LOCAL.has(unit)) n /= 100;
          ctx[sibling.parameterName] = n;
        }
      }
      // Athlete data refs: 'e1RM' token, biometric def IDs, or performance param IDs
      for (const ref of ce.athleteDataRefs ?? []) {
        if (ref === 'e1RM') {
          // Primary: exercise session history (e1RM configured in exercise metrics tab)
          const history = getExerciseHistory(exercise.exerciseName);
          const recent = [...history].reverse().find(s => s.e1rm !== null);
          if (recent?.e1rm != null) {
            ctx['e1RM'] = recent.e1rm;
          } else {
            // Fallback: performance parameter named 'e1rm'
            const e1rmParam = parametersData?.parameters.find(p => p.name.toLowerCase() === 'e1rm');
            if (e1rmParam && selectedAthleteId) {
              const perfEntry = (athletePerformanceParameters ?? []).find(
                p => p.athleteId === selectedAthleteId && p.athleticismParameterId === e1rmParam.id
              );
              if (perfEntry?.values.length) {
                const sorted = [...perfEntry.values].sort(
                  (a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime()
                );
                const n = (parseMeasuredNumber(sorted[0].value) ?? NaN);
                if (!isNaN(n)) ctx['e1RM'] = n;
              }
            }
          }
        } else {
          // Try biometric definition ID first
          const bioDef = biometricDefinitions?.find(d => d.id === ref);
          if (bioDef) {
            const bioEntry = athleteBiometrics?.find(
              ab => ab.athleteId === selectedAthleteId && ab.biometricDefinitionId === ref
            );
            if (bioEntry?.values.length) {
              const sorted = [...bioEntry.values].sort(
                (a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime()
              );
              const n = (parseMeasuredNumber(sorted[0].value) ?? NaN);
              if (!isNaN(n)) ctx[bioDef.name] = n;
            }
            continue;
          }
          // Try performance parameter ID
          const perfDef = parametersData?.parameters.find(p => p.id === ref);
          if (perfDef) {
            const perfEntry = (athletePerformanceParameters ?? []).find(
              p => p.athleteId === selectedAthleteId && p.athleticismParameterId === ref
            );
            if (perfEntry?.values.length) {
              const sorted = [...perfEntry.values].sort(
                (a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime()
              );
              const n = (parseMeasuredNumber(sorted[0].value) ?? NaN);
              if (!isNaN(n)) ctx[perfDef.name] = n;
            }
          }
        }
      }
      const result = evaluateFormula(ce.formula, ctx);
      if (result === null) return null;
      return Math.round(result * 2) / 2;
    };

    // (An exercise from the toolbox has only its own values — nothing to reset it to)
    const editedParamNames = exercise.parameterSource === 'toolbox' ? [] : Object.keys(exercise.parameterOverrides ?? {});

    return (
      <>
        {/* Values edited for this exercise on this day win over the Periodization Table — so later
            changes there don't reach them. Offer the way back. */}
        {editedParamNames.length > 0 && onExerciseOverridesReset && (
          <div className="flex items-center gap-1 mt-1 text-[10px] text-amber-700 dark:text-amber-400" onClick={(e) => e.stopPropagation()}>
            <span title={`Edited here or in the session sheet: ${editedParamNames.map(n => n.replace(/_set(\d+)$/, ' (set $1)')).join(', ')}`}>
              Edited for this session
            </span>
            <button
              type="button"
              className="inline-flex items-center gap-0.5 rounded px-1 hover:bg-amber-100 dark:hover:bg-amber-950/40 underline-offset-2 hover:underline"
              title="Discard this exercise's own edits and use the Periodization Table values again"
              onClick={() => onExerciseOverridesReset(exercise.id || exercise.exerciseId)}
            >
              <RefreshCw className="h-2.5 w-2.5" />
              Reset to periodization
            </button>
          </div>
        )}
        {/* Parameter visibility — per session, shared with the Workout Session Sheet */}
        {pickerParams.length > 0 && (
          <div className="flex justify-end mt-1" onClick={(e) => e.stopPropagation()}>
            <ParameterVisibilityPopover
              parameters={pickerParams}
              note="Applies to this exercise, here and in the session sheet"
              visibilityOverrides={visibility}
              onVisibilityChange={(name, visible) =>
                updateExerciseParamVisibility(exercise, prev => ({ ...prev, [name]: visible }))}
              onShowAll={() =>
                updateExerciseParamVisibility(exercise, prev => ({
                  ...prev,
                  ...Object.fromEntries(pickerParams.map(p => [p.name, true])),
                }))}
              onResetToDefaults={() =>
                updateExerciseParamVisibility(exercise, () => ({}))}
            />
          </div>
        )}

        {/* Hidden parameter badges */}
        {hiddenParams.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-1">
            {hiddenParams.map(param => {
              const value = storedParams[param.name];
              if (!value) return null;
              return (
                <Badge key={param.name} variant="secondary" className="text-[11px] h-4 px-1 font-normal">
                  {param.displayName || param.name}: {value}
                </Badge>
              );
            })}
          </div>
        )}

        {/* Visible parameter grid with set numbers - horizontal scroll for overflow */}
        {visibleParams.length > 0 && (
          <div className="mt-1 overflow-x-auto">
            <Table className="text-[11px] w-auto min-w-full">
              <TableHeader>
                <TableRow className="h-6 border-b">
                  <TableHead className="py-0.5 px-1 font-medium h-6 min-w-[40px] w-[40px] text-center whitespace-nowrap">{setParam?.name || 'Set'}</TableHead>
                  {gridColumns.map(col => {
                    if (col.kind === 'param') {
                      const p = col.param;
                      return (
                        <TableHead key={p.name} className="py-0.5 px-1 font-medium h-6 min-w-[80px] whitespace-nowrap">
                          {formatParamName(p.displayName || p.name)}
                          {p.unit && (
                            <span className="text-muted-foreground ml-0.5 font-normal">[{p.unit}]</span>
                          )}
                        </TableHead>
                      );
                    }
                    const ce = col.entry;
                    const chosenUnit = storedParams[`${ce.parameterName}_unit`];
                    const calcUnit = typeof chosenUnit === 'string' && chosenUnit !== ''
                      ? chosenUnit
                      : ce.parameterType === 'quantitative' ? ce.options?.[0] : undefined;
                    return (
                      <TableHead key={ce.parameterName} className="py-0.5 px-1 font-medium h-6 min-w-[70px] whitespace-nowrap text-primary">
                        <div className="flex items-center gap-0.5">
                          <Calculator className="h-3 w-3" />
                          <span>{ce.parameterName}{calcUnit ? ` [${calcUnit}]` : ''}</span>
                        </div>
                      </TableHead>
                    );
                  })}
                  {canEditSets && <TableHead className="h-6 w-6 p-0" />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {Array.from({ length: rowCount }, (_, idx) => {
                  const setNumber = idx + 1;
                  return (
                    <TableRow key={idx} className="group/set h-7 border-0">
                      <TableCell className="py-0 px-1 text-center text-muted-foreground min-w-[40px] w-[40px]">{setNumber}</TableCell>
                      {gridColumns.map(col => {
                        if (col.kind === 'calc') return renderCalcCell(col.entry, setNumber);
                        const p = col.param;
                        const perSetKey = `${p.name}_set${setNumber}`;
                        const currentValue = storedParams[perSetKey] ?? storedParams[p.name];
                        return (
                          <TableCell key={p.name} className="py-0 px-1 min-w-[80px]">
                            <EditableParamInput
                              dayDateString={day.dateString}
                              exercise={exercise}
                              paramName={p.name}
                              paramType={p.type as 'number' | 'text' | 'select'}
                              currentValue={currentValue}
                              options={p.options}
                              displayName={p.displayName}
                              setIndex={setNumber}
                              onParameterChange={onParameterChange}
                            />
                          </TableCell>
                        );
                      })}
                      {canEditSets && (
                        <TableCell className="py-0 px-0 w-6">
                          {setCount > 1 && (
                            <button
                              type="button"
                              title={`Delete set ${setNumber}`}
                              className="rounded p-0.5 text-muted-foreground/60 hover:text-destructive hover:bg-destructive/10"
                              onClick={(e) => { e.stopPropagation(); deleteSet(setNumber); }}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {canEditSets && (
              <button
                type="button"
                className="mt-0.5 inline-flex items-center gap-0.5 rounded px-1 text-[10px] text-muted-foreground hover:text-foreground hover:bg-muted"
                onClick={(e) => { e.stopPropagation(); addSet(); }}
              >
                <Plus className="h-2.5 w-2.5" /> Set
              </button>
            )}
          </div>
        )}
      </>
    );
  };

  // Group exercises by section
  const renderSessionContent = (session: typeof day.sessions[0]) => {
    const { log: sessionLog, completed: isCompleted, inProgress: isInProgress } = logStateOf(session);
    const sections = getSectionsForSession(session.sessionIndex);
    const sessionComment = getSessionComment(session.sessionIndex);

    // Get exercises grouped by section (no hook here - just compute directly)
    const getExercisesBySection = () => {
      const grouped: Record<string, ExerciseDistribution[]> = {};
      const unsectioned: ExerciseDistribution[] = [];

      session.exercises.forEach(ex => {
        if (ex.sectionId) {
          if (!grouped[ex.sectionId]) {
            grouped[ex.sectionId] = [];
          }
          grouped[ex.sectionId].push(ex);
        } else {
          unsectioned.push(ex);
        }
      });

      // Sort exercises by order within each section
      for (const sectionId of Object.keys(grouped)) {
        grouped[sectionId].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      }
      unsectioned.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

      return { grouped, unsectioned };
    };
    
    const exercisesBySection = getExercisesBySection();

    // Finished in the athlete app: no editing any more — what was done, like the calendar's
    // completed-session view (the "Done · RPE · min · AU" line is above, on the session card)
    if (isCompleted && sessionLog) {
      const openLog = () => onCompletedSessionClick?.(sessionLog);
      const logged = sessionLog.sets_logged ?? [];
      return (
        <div className="space-y-2">
          <div className="flex items-center gap-2 mb-2">
            <button
              data-open
              type="button"
              className="shrink-0 rounded p-0.5 hover:bg-green-500/15"
              title="Open the logged session"
              onClick={(e) => { e.stopPropagation(); openLog(); }}
            >
              <CheckCircle2 className="h-4 w-4 text-green-500" />
            </button>
            <span className="text-sm font-medium truncate flex-1 min-w-0" title={session.sessionName}>
              {session.sessionName || `Session ${session.sessionIndex + 1}`}
            </span>
            {session.sessionIntensity && (
              <div
                className="w-3.5 h-3.5 rounded-sm border shrink-0"
                style={{ backgroundColor: getBorgBg(migrateLegacyIntensity(session.sessionIntensity)) }}
                title={`Planned intensity: ${getBorgLabelFull(migrateLegacyIntensity(session.sessionIntensity))}`}
              />
            )}
            {onCompletedSessionClick && (
              <Button
                data-open
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0 shrink-0 ml-1"
                title="Open the logged session"
                onClick={(e) => { e.stopPropagation(); openLog(); }}
              >
                <Maximize2 className="h-3.5 w-3.5 text-muted-foreground" />
              </Button>
            )}
            {onCopySession && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                  <Button variant="ghost" size="sm" className="h-6 w-6 p-0 shrink-0 ml-1">
                    <MoreVertical className="h-4 w-4 text-muted-foreground" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40 z-[200] bg-popover">
                  <DropdownMenuItem onClick={(e) => { e.stopPropagation(); onCopySession(day.dateString, session.sessionIndex); }}>
                    <Copy className="mr-2 h-4 w-4" />
                    Copy session
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          {sessionLog.comment && (
            <p className="text-xs text-muted-foreground italic whitespace-pre-line">“{sessionLog.comment}”</p>
          )}
          {logged.length > 0
            ? <SessionExercises entries={logged} />
            : <p className="text-xs text-muted-foreground">No exercises logged.</p>}
        </div>
      );
    }

    return (
      <div className="space-y-2">
        {/* Session Header */}
        <div className="flex items-center gap-2 mb-2">
          <button
            data-open
            type="button"
            className={cn('shrink-0 rounded p-0.5', isCompleted ? 'hover:bg-green-500/15' : isInProgress ? 'hover:bg-amber-500/15' : 'hover:bg-primary/10')}
            title={isCompleted ? 'Open the logged session' : 'Open the workout session'}
            onClick={(e) => {
              e.stopPropagation();
              if (isCompleted && sessionLog && onCompletedSessionClick) onCompletedSessionClick(sessionLog);
              else onSessionClick?.(day.dateString, session.sessionIndex, session.exercises);
            }}
          >
            {isCompleted
              ? <CheckCircle2 className="h-4 w-4 text-green-500" />
              : isInProgress
              ? <PlayCircle className="h-4 w-4 text-amber-500" />
              : <Dumbbell className="h-4 w-4 text-primary" />}
          </button>
          <EditableSessionName
            sessionName={session.sessionName || `Session ${session.sessionIndex + 1}`}
            onSave={(name) => onSessionNameChange?.(day.dateString, session.sessionIndex, name)}
          />
          {session.sessionIntensity && onSessionIntensityChange ? (
            <Popover
              open={sessionIntensityPopovers[session.sessionIndex] || false}
              onOpenChange={(open) => setSessionIntensityPopovers(prev => ({ ...prev, [session.sessionIndex]: open }))}
            >
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-auto text-[10px] font-medium px-1.5 py-0.5 h-auto hover:opacity-80"
                  style={{ backgroundColor: getBorgBg(migrateLegacyIntensity(session.sessionIntensity)), color: getBorgFg(migrateLegacyIntensity(session.sessionIntensity)) }}
                  onClick={(e) => e.stopPropagation()}
                >
                  {getBorgLabelFull(migrateLegacyIntensity(session.sessionIntensity))}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-48 p-2 z-[200]" align="end" onClick={(e) => e.stopPropagation()}>
                <div className="space-y-1">
                  <div className="text-xs font-medium mb-2">
                    {isSingleSession ? 'Change Intensity' : 'Session Intensity'}
                  </div>
                  {BORG_LEVELS.map((level) => (
                    <Button
                      key={level}
                      variant="ghost"
                      size="sm"
                      className={cn("w-full justify-start text-xs h-7", level === migrateLegacyIntensity(session.sessionIntensity) && "bg-accent")}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSessionIntensityChange(session.sessionIndex, level as IntensityLevel);
                      }}
                    >
                      <span className="inline-block w-2.5 h-2.5 rounded-full mr-2" style={{ backgroundColor: getBorgBg(level) }} />
                      {getBorgLabelFull(level)}
                    </Button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          ) : session.sessionIntensity ? (
            <div
              className="w-3.5 h-3.5 rounded-sm border ml-auto"
              style={{ backgroundColor: getBorgBg(migrateLegacyIntensity(session.sessionIntensity)) }}
              title={`Session intensity: ${getBorgLabelFull(migrateLegacyIntensity(session.sessionIntensity))}`}
            />
          ) : null}

          {/* Opens the Workout Session Sheet — only from here (and the dumbbell): clicks while
              editing the session in place used to open it by accident */}
          {onSessionClick && (
            <Button
              data-open
              variant="ghost"
              size="sm"
              className="h-6 w-6 p-0 shrink-0 ml-1"
              title="Open the workout session"
              onClick={(e) => { e.stopPropagation(); onSessionClick(day.dateString, session.sessionIndex, session.exercises); }}
            >
              <Maximize2 className="h-3.5 w-3.5 text-muted-foreground" />
            </Button>
          )}

          {/* Session 3-dot menu for copy/delete */}
          {(onCopySession || onDeleteSession) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                <Button variant="ghost" size="sm" className="h-6 w-6 p-0 shrink-0 ml-1">
                  <MoreVertical className="h-4 w-4 text-muted-foreground" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-40 z-[200] bg-popover">
                {onCopySession && (
                  <DropdownMenuItem onClick={(e) => {
                    e.stopPropagation();
                    onCopySession(day.dateString, session.sessionIndex);
                  }}>
                    <Copy className="mr-2 h-4 w-4" />
                    Copy session
                  </DropdownMenuItem>
                )}
                {onDeleteSession && (
                  <DropdownMenuItem 
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteSession(day.dateString, session.sessionIndex);
                    }}
                    className="text-destructive focus:text-destructive"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete session
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {/* Session Comment */}
        <EditableComment
          comment={sessionComment}
          placeholder="Session notes..."
          onSave={(comment) => onSessionCommentChange?.(day.dateString, session.sessionIndex, comment)}
        />

        {/* Sections with exercises */}
        {sections.length > 0 ? (
          <div className="space-y-2">
            {sections.map((section, sectionIdx) => {
              const sectionExercises = exercisesBySection.grouped[section.id] || [];
              const isFirstSection = sectionIdx === 0;
              const isLastSection = sectionIdx === sections.length - 1;
              
              return (
                <Collapsible
                  key={section.id}
                  open={!!expandedSections[section.id]}
                  onOpenChange={(open) => setExpandedSections(prev => ({ ...prev, [section.id]: open }))}
                >
                  <div className="border rounded-lg bg-card shadow-sm">
                    <div className="flex items-center gap-1 w-full px-3 py-2 hover:bg-muted/30 border-b bg-muted/20">
                      <CollapsibleTrigger 
                        className="flex items-center gap-1 flex-1 text-left"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <ChevronDown className="h-3 w-3 text-muted-foreground collapsible-chevron" />
                        <span className="text-xs font-semibold">{section.name}</span>
                        <Badge variant="outline" className="ml-auto text-[10px] h-4">
                          {sectionExercises.length}
                        </Badge>
                      </CollapsibleTrigger>
                      {/* Section reorder arrows - only when 2+ sections */}
                      {sections.length > 1 && (
                        <div className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                          {!isFirstSection && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-5 w-5 p-0"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSectionReorder?.(day.dateString, session.sessionIndex, section.id, 'up');
                              }}
                              title="Move section up"
                            >
                              <ArrowUp className="h-3 w-3" />
                            </Button>
                          )}
                          {!isLastSection && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-5 w-5 p-0"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSectionReorder?.(day.dateString, session.sessionIndex, section.id, 'down');
                              }}
                              title="Move section down"
                            >
                              <ArrowDown className="h-3 w-3" />
                            </Button>
                          )}
                        </div>
                      )}
                      {/* Section dropdown menu - always visible */}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                          <Button 
                            variant="ghost" 
                            size="sm" 
                            className="h-6 w-6 p-0 shrink-0 ml-1"
                            title="Section options"
                          >
                            <MoreVertical className="h-4 w-4 text-muted-foreground" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="z-[300] bg-background border">
                          <DropdownMenuItem
                            onClick={(e) => {
                              e.stopPropagation();
                              onSectionDuplicate?.(day.dateString, session.sessionIndex, section.id);
                            }}
                          >
                            <Copy className="h-3.5 w-3.5 mr-2" />
                            Duplicate Section
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={(e) => {
                              e.stopPropagation();
                              onSectionDelete?.(day.dateString, session.sessionIndex, section.id);
                            }}
                            className="text-destructive focus:text-destructive"
                          >
                            <Trash2 className="h-3.5 w-3.5 mr-2" />
                            Delete Section
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    <CollapsibleContent>
                      <div className="px-2 pb-2">
                        {/* Section Comment - Editable */}
                        <EditableComment
                          comment={section.comments || ''}
                          placeholder="Section notes..."
                          onSave={(comment) => onSectionCommentChange?.(section.id, comment)}
                        />
                        
                        {/* Section Exercises */}
                        <div className="space-y-0 mt-2">
                          {sectionExercises.map((exercise, exIdx) => {
                            const supersetLabel = getSupersetLabel(exercise);
                            const isFirstExercise = exIdx === 0;
                            const isLastExercise = exIdx === sectionExercises.length - 1;
                            const nextExercise = !isLastExercise ? sectionExercises[exIdx + 1] : null;
                            const isLinkedToNext = nextExercise ? areExercisesLinked(exercise.id || exercise.exerciseId, nextExercise.id || nextExercise.exerciseId, session.sessionIndex, section.id) : false;
                            
                            return (
                              <React.Fragment key={`${exercise.exerciseId}-${exIdx}`}>
                                <div
                                  className={cn(
                                    "text-xs bg-muted/50 border rounded-md p-2.5 shadow-sm",
                                    supersetLabel && "border-l-4 border-l-primary"
                                  )}
                                >
                                  <div className="flex items-start gap-1.5">
                                    {/* Collapse toggle - first position */}
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      tabIndex={-1}
                                      className="h-4 w-4 p-0 shrink-0 mt-0.5"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleExerciseCollapse(exercise.exerciseId);
                                      }}
                                      title={isExerciseCollapsed(exercise.exerciseId) ? "Expand" : "Collapse"}
                                    >
                                      {isExerciseCollapsed(exercise.exerciseId) ? (
                                        <ChevronRight className="h-3 w-3" />
                                      ) : (
                                        <ChevronDown className="h-3 w-3" />
                                      )}
                                    </Button>
                                    <div className="flex-1 min-w-0">
                                      <div className="flex items-center gap-1 flex-wrap">
                                        {supersetLabel && (
                                          <Badge variant="default" className="text-[9px] h-4 px-1 font-semibold">
                                            {supersetLabel}
                                          </Badge>
                                        )}
                                        <button
                                          tabIndex={-1}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            if (!exercise.isCircuit) onOpenExerciseDetail?.(exercise);
                                          }}
                                          className={cn('font-semibold truncate flex-1 text-left', !exercise.isCircuit && 'hover:underline cursor-pointer')}
                                        >
                                          {exercise.exerciseName}
                                        </button>
                                        {/* Exercise reorder arrows */}
                                        {sectionExercises.length > 1 && (
                                          <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                                            {!isFirstExercise && (
                                              <Button
                                                variant="ghost"
                                                size="sm"
                                                tabIndex={-1}
                                                className="h-4 w-4 p-0"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  onExerciseReorder?.(day.dateString, session.sessionIndex, section.id, exercise.id || exercise.exerciseId, 'up');
                                                }}
                                                title="Move exercise up"
                                              >
                                                <ArrowUp className="h-2.5 w-2.5" />
                                              </Button>
                                            )}
                                            {!isLastExercise && (
                                              <Button
                                                variant="ghost"
                                                size="sm"
                                                tabIndex={-1}
                                                className="h-4 w-4 p-0"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  onExerciseReorder?.(day.dateString, session.sessionIndex, section.id, exercise.id || exercise.exerciseId, 'down');
                                                }}
                                                title="Move exercise down"
                                              >
                                                <ArrowDown className="h-2.5 w-2.5" />
                                              </Button>
                                            )}
                                          </div>
                                        )}
                                        {/* Dropdown menu for duplicate/delete */}
                                        <DropdownMenu>
                                          <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                                            <Button variant="ghost" size="sm" tabIndex={-1} className="h-4 w-4 p-0 shrink-0">
                                              <MoreVertical className="h-3 w-3" />
                                            </Button>
                                          </DropdownMenuTrigger>
                                          <DropdownMenuContent align="end" className="z-[300] bg-background border">
                                            <DropdownMenuItem
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                setChangeExerciseTarget({
                                                  dayDate: day.dateString,
                                                  sessionIndex: session.sessionIndex,
                                                  sectionId: section.id,
                                                  exerciseId: exercise.id || exercise.exerciseId,
                                                });
                                              }}
                                            >
                                              <RefreshCw className="h-3.5 w-3.5 mr-2" />
                                              Change Exercise
                                            </DropdownMenuItem>
                                            <DropdownMenuItem
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                onExerciseDuplicate?.(day.dateString, session.sessionIndex, section.id, exercise.id || exercise.exerciseId);
                                              }}
                                            >
                                              <Copy className="h-3.5 w-3.5 mr-2" />
                                              Duplicate
                                            </DropdownMenuItem>
                                            {onCopyExercise && (
                                              <DropdownMenuItem
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  { const p = getExerciseParams(exercise); onCopyExercise(exercise, p.storedParams, p.chronologicalSessionIndex); }
                                                }}
                                              >
                                                <ClipboardCopy className="h-3.5 w-3.5 mr-2" />
                                                Copy exercise
                                              </DropdownMenuItem>
                                            )}
                                            <DropdownMenuItem
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                onExerciseDelete?.(day.dateString, session.sessionIndex, section.id, exercise.id || exercise.exerciseId);
                                              }}
                                              className="text-destructive focus:text-destructive"
                                            >
                                              <Trash2 className="h-3.5 w-3.5 mr-2" />
                                              Delete
                                            </DropdownMenuItem>
                                          </DropdownMenuContent>
                                        </DropdownMenu>
                                      </div>
                                      
                                      {/* Collapsible content */}
                                      {!isExerciseCollapsed(exercise.exerciseId) && (
                                        <>
                                          <p className="text-muted-foreground truncate text-[11px]">
                                            {exercise.methodId}
                                            {exercise.categoryName && exercise.categoryName !== 'Uncategorized' && exercise.categoryName !== '' && ` • ${exercise.categoryName}`}
                                          </p>
                                          {!exercise.isCircuit && (
                                            <div onClick={(e) => e.stopPropagation()}>
                                              <SessionSlotInline
                                                count={getExerciseParams(exercise).sessionCount}
                                                slot={exercise.methodSessionSlot}
                                                onChange={onExerciseSessionSlotChange ? (slot) => onExerciseSessionSlotChange(exercise.id || exercise.exerciseId, slot) : undefined}
                                              />
                                            </div>
                                          )}
                                          {renderExerciseParams(exercise)}
                                          {/* Editable Each Side Toggle - below parameter grid */}
                                          <div className={cn("flex items-center gap-1.5 mt-1.5", exercise.isCircuit && "hidden")} onClick={(e) => e.stopPropagation()}>
                                            <Checkbox
                                              id={`each-side-section-${exercise.id || exercise.exerciseId}`}
                                              checked={exercise.eachSide || false}
                                              onCheckedChange={(checked) => onExerciseEachSideChange?.(exercise.id || exercise.exerciseId, !!checked)}
                                              onClick={(e) => e.stopPropagation()}
                                              className="h-3.5 w-3.5"
                                            />
                                            <label
                                              htmlFor={`each-side-section-${exercise.id || exercise.exerciseId}`}
                                              className="text-xs text-muted-foreground cursor-pointer"
                                              onClick={(e) => e.stopPropagation()}
                                            >
                                              Each side
                                            </label>
                                          </div>
                                          {/* Editable Notes - below each side toggle */}
                                          <div className="mt-1.5" onClick={(e) => e.stopPropagation()}>
                                            <div className="flex items-center gap-1 mb-0.5">
                                              <StickyNote className="h-3 w-3 text-muted-foreground" />
                                              <span className="text-xs text-muted-foreground">Notes</span>
                                            </div>
                                            <Textarea
                                              value={exercise.notes || ''}
                                              onChange={(e) => onExerciseNotesChange?.(exercise.id || exercise.exerciseId, e.target.value)}
                                              onClick={(e) => e.stopPropagation()}
                                              placeholder="Add notes..."
                                              className="text-xs min-h-[36px] resize-none p-1"
                                            />
                                          </div>
                                        </>
                                      )}
                                    </div>
                                  </div>
                                </div>
                                
                                {/* The superset's rest, after its last exercise */}
                                {onSupersetRestChange && (() => {
                                  const members = supersetMembersOf(exercise, session.sessionIndex, section.id);
                                  if (members.length < 2 || isLinkedToNext) return null;
                                  return (
                                    <div className="flex justify-end" onClick={e => e.stopPropagation()}>
                                      <SupersetRestControl
                                        rest={supersetRestOf(members, session.exercises)}
                                        onChange={rest => onSupersetRestChange(members, rest)}
                                      />
                                    </div>
                                  );
                                })()}
                                {/* Chain icon between exercises - always visible */}
                                {!isLastExercise && nextExercise && (
                                  <div className="flex justify-center py-0.5 relative z-10">
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      className={cn(
                                        "h-5 w-5 rounded-full p-0",
                                        isLinkedToNext
                                          ? "bg-primary/20 text-primary hover:bg-primary/30"
                                          : "text-muted-foreground hover:text-foreground hover:bg-accent"
                                      )}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onToggleSuperset?.(
                                          day.dateString, 
                                          session.sessionIndex, 
                                          exercise.id || exercise.exerciseId, 
                                          nextExercise.id || nextExercise.exerciseId, 
                                          section.id
                                        );
                                      }}
                                      title={isLinkedToNext ? "Remove from superset" : "Add to superset"}
                                    >
                                      <Link2 className="h-3 w-3" />
                                    </Button>
                                  </div>
                                )}
                              </React.Fragment>
                            );
                          })}
                          
                          {/* Add Exercise Button */}
                          <Button
                            variant="ghost"
                            size="sm"
                            className="w-full h-6 mt-2 text-xs text-muted-foreground hover:text-foreground border border-dashed border-muted-foreground/30 hover:border-muted-foreground/50"
                            onClick={(e) => {
                              e.stopPropagation();
                              onAddExerciseToSection?.(day.dateString, session.sessionIndex, section.id);
                            }}
                          >
                            <Plus className="h-3 w-3 mr-1" />
                            Add Exercise
                          </Button>
                          {copiedExercise && onPasteExercise && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="w-full h-6 mt-1 text-xs text-primary hover:text-primary border border-dashed border-primary/40 hover:border-primary/60 hover:bg-primary/5"
                              title={`Paste ${copiedExercise.exerciseName}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onPasteExercise(day.dateString, session.sessionIndex, section.id);
                              }}
                            >
                              <ClipboardPaste className="h-3 w-3 mr-1 shrink-0" />
                              <span className="truncate">Paste {copiedExercise.exerciseName}</span>
                            </Button>
                          )}
                        </div>
                      </div>
                    </CollapsibleContent>
                  </div>
                </Collapsible>
              );
            })}

            {/* Add Section Button */}
            <Button
              variant="ghost"
              size="sm"
              className="w-full h-7 mt-2 text-xs text-muted-foreground hover:text-foreground border border-dashed border-muted-foreground/30 hover:border-muted-foreground/50"
              onClick={(e) => {
                e.stopPropagation();
                onAddSectionToSession?.(day.dateString, session.sessionIndex);
              }}
            >
              <Plus className="h-3 w-3 mr-1" />
              Add Section
            </Button>

            {/* Unsectioned exercises (fallback) */}
            {exercisesBySection.unsectioned.length > 0 && (
              <div className="space-y-0 mt-2">
                {exercisesBySection.unsectioned.map((exercise, exIdx) => {
                  const supersetLabel = getSupersetLabel(exercise);
                  const isLastExercise = exIdx === exercisesBySection.unsectioned.length - 1;
                  const nextExercise = !isLastExercise ? exercisesBySection.unsectioned[exIdx + 1] : null;
                  const isLinkedToNext = nextExercise ? areExercisesLinked(exercise.id || exercise.exerciseId, nextExercise.id || nextExercise.exerciseId, session.sessionIndex, undefined) : false;
                  
                  return (
                    <React.Fragment key={`${exercise.exerciseId}-${exIdx}`}>
                      <div
                        className={cn(
                          "text-xs bg-muted/50 border rounded-md p-2.5 shadow-sm",
                          supersetLabel && "border-l-4 border-l-primary"
                        )}
                      >
                        <div className="flex items-start gap-1.5">
                          {/* Collapse toggle - first position */}
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-4 w-4 p-0 shrink-0 mt-0.5"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleExerciseCollapse(exercise.exerciseId);
                            }}
                            title={isExerciseCollapsed(exercise.exerciseId) ? "Expand" : "Collapse"}
                          >
                            {isExerciseCollapsed(exercise.exerciseId) ? (
                              <ChevronRight className="h-3 w-3" />
                            ) : (
                              <ChevronDown className="h-3 w-3" />
                            )}
                          </Button>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1 flex-wrap">
                              {supersetLabel && (
                                <Badge variant="default" className="text-[9px] h-4 px-1 font-semibold">
                                  {supersetLabel}
                                </Badge>
                              )}
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!exercise.isCircuit) onOpenExerciseDetail?.(exercise);
                                }}
                                className={cn('font-semibold truncate flex-1 text-left', !exercise.isCircuit && 'hover:underline cursor-pointer')}
                              >
                                {exercise.exerciseName}
                              </button>
                              {/* Dropdown menu for duplicate/delete */}
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                                  <Button variant="ghost" size="sm" className="h-4 w-4 p-0 shrink-0">
                                    <MoreVertical className="h-3 w-3" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="z-[300] bg-background border">
                                  <DropdownMenuItem
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setChangeExerciseTarget({
                                        dayDate: day.dateString,
                                        sessionIndex: session.sessionIndex,
                                        sectionId: '',
                                        exerciseId: exercise.id || exercise.exerciseId,
                                      });
                                    }}
                                  >
                                    <RefreshCw className="h-3.5 w-3.5 mr-2" />
                                    Change Exercise
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onExerciseDuplicate?.(day.dateString, session.sessionIndex, '', exercise.id || exercise.exerciseId);
                                    }}
                                  >
                                    <Copy className="h-3.5 w-3.5 mr-2" />
                                    Duplicate
                                  </DropdownMenuItem>
                                {onCopyExercise && (
                                  <DropdownMenuItem
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      { const p = getExerciseParams(exercise); onCopyExercise(exercise, p.storedParams, p.chronologicalSessionIndex); }
                                    }}
                                  >
                                    <ClipboardCopy className="h-3.5 w-3.5 mr-2" />
                                    Copy exercise
                                  </DropdownMenuItem>
                                )}
                                  <DropdownMenuItem
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onExerciseDelete?.(day.dateString, session.sessionIndex, '', exercise.id || exercise.exerciseId);
                                    }}
                                    className="text-destructive focus:text-destructive"
                                  >
                                    <Trash2 className="h-3.5 w-3.5 mr-2" />
                                    Delete
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                            
                            {/* Collapsible content */}
                            {!isExerciseCollapsed(exercise.exerciseId) && (
                              <>
                                <p className="text-muted-foreground truncate text-[11px]">
                                  {exercise.methodId}
                                  {exercise.categoryName && exercise.categoryName !== 'Uncategorized' && exercise.categoryName !== '' && ` • ${exercise.categoryName}`}
                                </p>
                                {!exercise.isCircuit && (
                                  <div onClick={(e) => e.stopPropagation()}>
                                    <SessionSlotInline
                                      count={getExerciseParams(exercise).sessionCount}
                                      slot={exercise.methodSessionSlot}
                                      onChange={onExerciseSessionSlotChange ? (slot) => onExerciseSessionSlotChange(exercise.id || exercise.exerciseId, slot) : undefined}
                                    />
                                  </div>
                                )}
                                {renderExerciseParams(exercise)}
                                {/* Editable Each Side Toggle - below parameter grid */}
                                <div className={cn("flex items-center gap-1.5 mt-1.5", exercise.isCircuit && "hidden")} onClick={(e) => e.stopPropagation()}>
                                  <Checkbox
                                    id={`each-side-unsectioned-${exercise.id || exercise.exerciseId}`}
                                    checked={exercise.eachSide || false}
                                    onCheckedChange={(checked) => onExerciseEachSideChange?.(exercise.id || exercise.exerciseId, !!checked)}
                                    onClick={(e) => e.stopPropagation()}
                                    className="h-3.5 w-3.5"
                                  />
                                  <label
                                    htmlFor={`each-side-unsectioned-${exercise.id || exercise.exerciseId}`}
                                    className="text-xs text-muted-foreground cursor-pointer"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    Each side
                                  </label>
                                </div>
                                {/* Editable Notes - below each side toggle */}
                                <div className="mt-1.5" onClick={(e) => e.stopPropagation()}>
                                  <div className="flex items-center gap-1 mb-0.5">
                                    <StickyNote className="h-3 w-3 text-muted-foreground" />
                                    <span className="text-xs text-muted-foreground">Notes</span>
                                  </div>
                                  <Textarea
                                    value={exercise.notes || ''}
                                    onChange={(e) => onExerciseNotesChange?.(exercise.id || exercise.exerciseId, e.target.value)}
                                    onClick={(e) => e.stopPropagation()}
                                    placeholder="Add notes..."
                                    className="text-xs min-h-[36px] resize-none p-1"
                                  />
                                </div>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                      
                      {/* The superset's rest, after its last exercise */}
                      {onSupersetRestChange && (() => {
                        const members = supersetMembersOf(exercise, session.sessionIndex, undefined);
                        if (members.length < 2 || isLinkedToNext) return null;
                        return (
                          <div className="flex justify-end" onClick={e => e.stopPropagation()}>
                            <SupersetRestControl
                              rest={supersetRestOf(members, session.exercises)}
                              onChange={rest => onSupersetRestChange(members, rest)}
                            />
                          </div>
                        );
                      })()}
                      {/* Chain icon between exercises - always visible */}
                      {!isLastExercise && nextExercise && (
                        <div className="flex justify-center py-0.5 relative z-10">
                          <Button
                            variant="ghost"
                            size="sm"
                            className={cn(
                              "h-5 w-5 rounded-full p-0",
                              isLinkedToNext
                                ? "bg-primary/20 text-primary hover:bg-primary/30"
                                : "text-muted-foreground hover:text-foreground hover:bg-accent"
                            )}
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleSuperset?.(
                                day.dateString, 
                                session.sessionIndex, 
                                exercise.id || exercise.exerciseId, 
                                nextExercise.id || nextExercise.exerciseId, 
                                undefined
                              );
                            }}
                            title={isLinkedToNext ? "Remove from superset" : "Add to superset"}
                          >
                            <Link2 className="h-3 w-3" />
                          </Button>
                        </div>
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          // No sections - show exercises flat
          <div className="space-y-2">
            {session.exercises.map((exercise, exIdx) => {
              const supersetLabel = getSupersetLabel(exercise);
              return (
                <div
                  key={`${exercise.exerciseId}-${exIdx}`}
                  className={cn(
                    "text-xs",
                    supersetLabel && "border-l-2 border-l-primary pl-2"
                  )}
                >
                  <div className="flex items-start gap-2">
                    <span className="text-muted-foreground w-4 shrink-0">{exIdx + 1}.</span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1 flex-wrap">
                        {supersetLabel && (
                          <Badge variant="default" className="text-[9px] h-4 px-1 font-semibold">
                            {supersetLabel}
                          </Badge>
                        )}
                        <p className="font-medium truncate">{exercise.exerciseName}</p>
                      </div>
                      <p className="text-muted-foreground truncate text-[11px]">
                        {exercise.methodId}
                        {exercise.categoryName && exercise.categoryName !== 'Uncategorized' && exercise.categoryName !== '' && ` • ${exercise.categoryName}`}
                      </p>
                      {!exercise.isCircuit && (
                        <div onClick={(e) => e.stopPropagation()}>
                          <SessionSlotInline
                            count={getExerciseParams(exercise).sessionCount}
                            slot={exercise.methodSessionSlot}
                            onChange={onExerciseSessionSlotChange ? (slot) => onExerciseSessionSlotChange(exercise.id || exercise.exerciseId, slot) : undefined}
                          />
                        </div>
                      )}
                      {renderExerciseParams(exercise)}
                      {/* Editable Each Side Toggle - below parameter grid */}
                      <div className={cn("flex items-center gap-1.5 mt-1.5", exercise.isCircuit && "hidden")} onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          id={`each-side-flat-${exercise.id || exercise.exerciseId}`}
                          checked={exercise.eachSide || false}
                          onCheckedChange={(checked) => onExerciseEachSideChange?.(exercise.id || exercise.exerciseId, !!checked)}
                          onClick={(e) => e.stopPropagation()}
                          className="h-3.5 w-3.5"
                        />
                        <label
                          htmlFor={`each-side-flat-${exercise.id || exercise.exerciseId}`}
                          className="text-xs text-muted-foreground cursor-pointer"
                          onClick={(e) => e.stopPropagation()}
                        >
                          Each side
                        </label>
                      </div>
                      {/* Editable Notes - below each side toggle */}
                      <div className="mt-1.5" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center gap-1 mb-0.5">
                          <StickyNote className="h-3 w-3 text-muted-foreground" />
                          <span className="text-xs text-muted-foreground">Notes</span>
                        </div>
                        <Textarea
                          value={exercise.notes || ''}
                          onChange={(e) => onExerciseNotesChange?.(exercise.id || exercise.exerciseId, e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          placeholder="Add notes..."
                          className="text-xs min-h-[36px] resize-none p-1"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
            
            {copiedExercise && onPasteExercise && (
              <Button
                variant="ghost"
                size="sm"
                className="w-full h-7 mt-1 text-xs text-primary hover:text-primary border border-dashed border-primary/40 hover:border-primary/60 hover:bg-primary/5"
                title={`Paste ${copiedExercise.exerciseName}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onPasteExercise(day.dateString, session.sessionIndex, '');
                }}
              >
                <ClipboardPaste className="h-3 w-3 mr-1 shrink-0" />
                <span className="truncate">Paste {copiedExercise.exerciseName}</span>
              </Button>
            )}
            {/* Add Section Button - for flat view */}
            <Button
              variant="ghost"
              size="sm"
              className="w-full h-7 mt-2 text-xs text-muted-foreground hover:text-foreground border border-dashed border-muted-foreground/30 hover:border-muted-foreground/50"
              onClick={(e) => {
                e.stopPropagation();
                onAddSectionToSession?.(day.dateString, session.sessionIndex);
              }}
            >
              <Plus className="h-3 w-3 mr-1" />
              Add Section
            </Button>
          </div>
        )}
      </div>
    );
  };

  // Calculate column width based on total weeks (full width distribution)
  const columnWidth = totalWeeks <= 6 ? `calc((100% - ${(totalWeeks - 1) * 8}px) / ${totalWeeks})` : '320px';

  return (
    <div 
      className="flex-shrink-0 border-r last:border-r-0 flex flex-col bg-card"
      style={{ width: columnWidth, minWidth: '280px' }}
    >
      {/* Header with week number and date */}
      <div className="p-3 border-b bg-muted/30">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="text-xs font-semibold">
              Week {weekNumber}
            </Badge>
            {onDayIntensityChange ? (
              <Popover open={dayIntensityPopoverOpen} onOpenChange={setDayIntensityPopoverOpen}>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-[10px] font-medium px-1.5 py-0.5 h-auto hover:opacity-80"
                    style={{ backgroundColor: getBorgBg(currentIntensity), color: getBorgFg(currentIntensity) }}
                  >
                    {getBorgLabelFull(currentIntensity)}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-48 p-2 z-[200]" align="start">
                  <div className="space-y-1">
                    <div className="text-xs font-medium mb-2">
                      {isSingleSession ? 'Change Intensity' : 'Day Intensity'}
                    </div>
                    {BORG_LEVELS.map((level) => (
                      <Button
                        key={level}
                        variant="ghost"
                        size="sm"
                        className={cn("w-full justify-start text-xs h-7", level === currentIntensity && "bg-accent")}
                        onClick={() => handleDayIntensityChange(level as IntensityLevel)}
                      >
                        <span className="inline-block w-2.5 h-2.5 rounded-full mr-2" style={{ backgroundColor: getBorgBg(level) }} />
                        {getBorgLabelFull(level)}
                      </Button>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
            ) : (
              <div
                className="w-4 h-4 rounded-sm border"
                style={{ backgroundColor: getBorgBg(currentIntensity) }}
                title={`Intensity: ${getBorgLabelFull(currentIntensity)}`}
              />
            )}
          </div>
          <div className="flex gap-1 items-center">
            {day.trainingDay?.testNames && day.trainingDay.testNames.length > 0 && (
              <HoverCard openDelay={100}>
                <HoverCardTrigger asChild>
                  <div className="cursor-pointer">
                    <Badge variant="secondary" className="h-5 px-1.5 text-xs">
                      <Trophy className="h-3 w-3" />
                    </Badge>
                  </div>
                </HoverCardTrigger>
                <HoverCardContent className="w-auto max-w-xs p-3 z-[200]" side="top">
                  <div className="space-y-1">
                    <p className="text-xs font-semibold">Tests:</p>
                    <div className="text-xs text-muted-foreground space-y-0.5">
                      {day.trainingDay.testNames.map((name, idx) => (
                        <div key={idx}>• {name}</div>
                      ))}
                    </div>
                  </div>
                </HoverCardContent>
              </HoverCard>
            )}
            {day.trainingDay?.eventNames && day.trainingDay.eventNames.length > 0 && (
              <HoverCard openDelay={100}>
                <HoverCardTrigger asChild>
                  <div className="cursor-pointer">
                    <Badge variant="secondary" className="h-5 px-1.5 text-xs">
                      <Calendar className="h-3 w-3" />
                    </Badge>
                  </div>
                </HoverCardTrigger>
                <HoverCardContent className="w-auto max-w-xs p-3 z-[200]" side="top">
                  <div className="space-y-1">
                    <p className="text-xs font-semibold">Events:</p>
                    <div className="text-xs text-muted-foreground space-y-0.5">
                      {day.trainingDay.eventNames.map((name, idx) => (
                        <div key={idx}>• {name}</div>
                      ))}
                    </div>
                  </div>
                </HoverCardContent>
              </HoverCard>
            )}
            
            {/* Day Management 3-dot Menu */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="h-5 w-5 flex items-center justify-center rounded hover:bg-accent transition-colors">
                  <MoreVertical className="h-3.5 w-3.5 text-muted-foreground" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48 z-[200]">
                <DropdownMenuItem onClick={() => onCopyDay?.(day.dateString)}>
                  <Copy className="mr-2 h-4 w-4" />
                  Copy day
                </DropdownMenuItem>
                
                {copiedDay && onPasteDay && (
                  <DropdownMenuItem onClick={() => onPasteDay(day.dateString)}>
                    <ClipboardPaste className="mr-2 h-4 w-4" />
                    Paste day ({copiedDay.exercises.length})
                  </DropdownMenuItem>
                )}
                
                {hasTraining && (
                  <DropdownMenuItem 
                    onClick={() => onClearDay?.(day.dateString)}
                    className="text-destructive focus:text-destructive"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Clear day
                  </DropdownMenuItem>
                )}
                
                <DropdownMenuSeparator />
                
                <DropdownMenuItem onClick={() => setCombinedDialogOpen(true)}>
                  <Trophy className="mr-2 h-4 w-4" />
                  Manage tests/events
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <p className="text-sm font-medium mt-1">
          {format(day.date, 'MMM d')} • {format(day.date, 'EEE')}
        </p>
      </div>

      {/* Content area */}
      <div className="flex-1 p-3 overflow-y-auto">
        {hasTraining ? (
          <div className="space-y-3">
            {day.sessions.map((session) => {
              const { log, completed, inProgress } = logStateOf(session);
              const minutes = log?.duration_seconds ? Math.round(log.duration_seconds / 60) : null;
              const sRPE = log?.borg_rating && minutes ? log.borg_rating * minutes : null;
              return (
                <div
                  key={session.id}
                  className={cn(
                    'p-3 rounded-lg border',
                    completed ? 'bg-green-500/10 border-green-500/30'
                      : inProgress ? 'bg-amber-500/10 border-amber-500/30'
                      : 'bg-primary/5',
                  )}
                >
                  {/* Logged in the athlete app: the same summary as the calendar */}
                  {completed && log && (
                    <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                      <span className="text-[10px] font-semibold text-green-700 dark:text-green-400">Done</span>
                      {log.borg_rating !== null && (
                        <span className="text-[10px] text-green-600 dark:text-green-400 tabular-nums">RPE {log.borg_rating}</span>
                      )}
                      {minutes !== null && <span className="text-[10px] text-muted-foreground tabular-nums">{minutes}min</span>}
                      {sRPE !== null && <span className="text-[10px] text-muted-foreground tabular-nums">{sRPE} AU</span>}
                    </div>
                  )}
                  {inProgress && log && (
                    <div className="mb-1.5">
                      <span className="text-[10px] text-amber-600 dark:text-amber-400">
                        {log.paused_at ? 'Paused' : 'In progress…'}
                      </span>
                    </div>
                  )}
                  {renderSessionContent(session)}
                </div>
              );
            })}
            
            {/* Add Session and Paste Session buttons for days with existing sessions */}
            <div className="flex flex-col gap-2 pt-2">
              <Button
                variant="outline"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  onAddSession?.(day.dateString);
                }}
                className="gap-1.5 w-full"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Session
              </Button>
              {copiedSession && onPasteSession && (
                <Button
                  variant="default"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    onPasteSession(day.dateString);
                  }}
                  className="gap-1.5 w-full"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Paste Session ({copiedSession.exercises.length})
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center h-full text-center py-8 space-y-2">
            <p className="text-sm text-muted-foreground mb-1">No training scheduled</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onAddSession?.(day.dateString)}
              className="gap-1.5"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Session
            </Button>
            {copiedSession && onPasteSession && (
              <Button
                variant="default"
                size="sm"
                onClick={() => onPasteSession(day.dateString)}
                className="gap-1.5"
              >
                <Copy className="h-3.5 w-3.5" />
                Paste Session ({copiedSession.exercises.length})
              </Button>
            )}
            {copiedDay && onPasteDay && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onPasteDay(day.dateString)}
                className="gap-1.5"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                Paste Day ({copiedDay.exercises.length})
              </Button>
            )}
          </div>
        )}
      </div>
      
      {/* CombinedTestEventDialog for managing tests/events */}
      <CombinedTestEventDialog
        open={combinedDialogOpen}
        onOpenChange={setCombinedDialogOpen}
        existingTests={availableTests || []}
        existingEvents={availableEvents || []}
        scheduledTestNames={day.trainingDay?.testNames || []}
        scheduledEventNames={day.trainingDay?.eventNames || []}
        onSelect={(selected) => {
          onAddTestEvent?.(day.dateString, selected.type, selected.id, selected.name, selected.isNew, selected.comments);
        }}
        onDelete={(type, name) => {
          onDeleteTestEvent?.(day.dateString, type, name);
        }}
        onUpdateComment={(type, id, comments) => {
          if (type === 'test') {
            onUpdateTestComment?.(id, comments);
          } else {
            onUpdateEventComment?.(id, comments);
          }
        }}
        onUpdateTestValues={onUpdateTestValues}
        allParameters={parametersData.parameters}
        toolboxEntries={parametersToolboxData?.entries || []}
        onAddParameter={(param) => {
          addParameter({
            name: param.name,
            unit: param.unit,
            category: param.category,
            isBiometric: param.isBiometric,
            measures: param.measures,
            perSide: param.perSide,
            testInstructions: param.testInstructions,
            testVideoUrl: param.testVideoUrl,
          });
        }}
        selectedAthleteId={selectedAthleteId}
        athletePerformanceParameters={athletePerformanceParameters}
        biometricDefinitions={biometricDefinitions}
        athleteBiometrics={athleteBiometrics}
      />
      
      {/* Exercise Library Popup for changing exercise via three-dot menu */}
      {changeExerciseTarget && (
        <ExerciseLibraryPopup
          isOpen={!!changeExerciseTarget}
          onClose={() => setChangeExerciseTarget(null)}
          onSelectExercises={(exercises) => {
            if (exercises.length > 0) {
              const ex = exercises[0];
              onExerciseChange?.(
                changeExerciseTarget.dayDate,
                changeExerciseTarget.sessionIndex,
                changeExerciseTarget.sectionId,
                changeExerciseTarget.exerciseId,
                {
                  exerciseId: ex.exerciseId,
                  exerciseName: ex.exerciseName,
                  libraryId: ex.library,
                }
              );
              setChangeExerciseTarget(null);
            }
          }}
          singleSelect={true}
          selectedExerciseIds={[]}
          onExerciseCreated={() => {}}
        />
      )}
    </div>
  );
}
