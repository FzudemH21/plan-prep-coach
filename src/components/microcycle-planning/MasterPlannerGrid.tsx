import React, { useEffect, useMemo, useState } from 'react';
import { format, getDay } from 'date-fns';
import { MasterPlannerColumn } from './MasterPlannerColumn';
import { IntensityLevel, SubGoal, Event } from '@/types/training';
import { ScrollArea, ScrollBar } from '@/components/ui/scroll-area';
import { ExtendedMesocycle } from '@/features/planner/types';
import { ToolboxDatabase } from '@/types/toolbox';
import { ExerciseDistribution, SessionSection, SupersetMapping } from '@/types/microcycle-planning';
import { Button } from '@/components/ui/button';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { AthletePerformanceParameter, BiometricDefinition, AthleteBiometric } from '@/types/athlete';
import type { CoachSessionLog } from '@/components/athletes/CompletedSessionSheet';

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

interface MasterPlannerGridProps {
  calendarDays: CalendarDay[];
  selectedDayOfWeek: number; // 1=Monday, 7=Sunday
  onSessionClick?: (dayDate: string, sessionIndex: number, exercises: ExerciseDistribution[]) => void;
  /** The athlete's session logs (key: session id) — logged sessions show green like in the calendar */
  sessionLogs?: Map<string, CoachSessionLog>;
  /** Opens a logged session's results (the calendar's completed-session sheet) */
  onCompletedSessionClick?: (log: CoachSessionLog) => void;
  onAddSession?: (dayDate: string) => void;
  dailyIntensityData?: any[];
  parameterValues?: Record<string, Record<number, Record<string, Record<number, Record<string, string | number>>>>>;
  currentMesocycle?: ExtendedMesocycle;
  /** All mesocycles of the plan (each column resolves its own day's mesocycle) */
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
  /** Several parameter changes of one exercise at once (see MasterPlannerColumn) */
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
  // New props for Phase 2 - editable notes and eachSide
  onExerciseNotesChange?: (exerciseId: string, notes: string) => void;
  onExerciseEachSideChange?: (exerciseId: string, eachSide: boolean) => void;
  onExerciseSessionSlotChange?: (exerciseId: string, slot: number | undefined) => void;
  onExerciseVisibilityChange?: (exerciseId: string, overrides: Record<string, boolean>) => void;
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
  // Full exercise distribution for chronological session index calculation
  allExerciseDistribution?: ExerciseDistribution[];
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
  biometricDefinitions?: BiometricDefinition[];
  athleteBiometrics?: AthleteBiometric[];
  weeksToDisplay?: number;
  onWeeksToDisplayChange?: (n: number) => void;
  /** "Jump to" a mesocycle: the view moves to its first week whenever the nonce changes. Without
   *  it, the view moves whenever currentMesocycle changes. */
  jumpRequest?: { mesocycleId: string; nonce: number };
  /** The mesocycle of the first week shown — keeps a "Jump to" selector in sync while scrolling */
  onVisibleMesocycleChange?: (mesocycleId: string) => void;
}

const DEFAULT_WEEKS_DISPLAY = 4;

export function MasterPlannerGrid({
  calendarDays,
  selectedDayOfWeek,
  onSessionClick,
  sessionLogs,
  onCompletedSessionClick,
  onAddSession,
  dailyIntensityData,
  parameterValues,
  currentMesocycle,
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
  onSectionCommentChange,
  sessionNoteOf,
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
  weeksToDisplay: weeksToDisplayProp,
  onWeeksToDisplayChange,
  jumpRequest,
  onVisibleMesocycleChange,
}: MasterPlannerGridProps) {
  const [startWeekOffset, setStartWeekOffset] = useState(0);
  const weeksToDisplay = weeksToDisplayProp ?? DEFAULT_WEEKS_DISPLAY;

  // Filter days that match the selected day of week
  // getDay returns 0=Sunday, 1=Monday, etc.
  // Our selectedDayOfWeek: 1=Monday, 7=Sunday
  const allMatchingDays = useMemo(() => {
    const targetDay = selectedDayOfWeek === 7 ? 0 : selectedDayOfWeek;
    return calendarDays
      .filter(day => getDay(day.date) === targetDay)
      .sort((a, b) => a.date.getTime() - b.date.getTime());
  }, [calendarDays, selectedDayOfWeek]);

  // Apply pagination for mesocycles with more than 6 weeks
  const filteredDays = useMemo(() => {
    return allMatchingDays.slice(startWeekOffset, startWeekOffset + weeksToDisplay);
  }, [allMatchingDays, startWeekOffset, weeksToDisplay]);

  const totalWeeksInMesocycle = allMatchingDays.length;
  const hasMoreWeeks = totalWeeksInMesocycle > weeksToDisplay;
  const canGoBack = startWeekOffset > 0;
  const canGoForward = startWeekOffset + weeksToDisplay < totalWeeksInMesocycle;

  // The grid spans the whole plan; when a mesocycle is selected, jump to its first week
  // (first matching day on/after its start date)
  const jumpMesocycle = jumpRequest
    ? mesocycles?.find(m => m.id === jumpRequest.mesocycleId) ?? currentMesocycle
    : currentMesocycle;
  const mesoStartKey = jumpMesocycle?.startDate
    ? format(new Date(jumpMesocycle.startDate), 'yyyy-MM-dd')
    : undefined;
  useEffect(() => {
    if (!mesoStartKey || allMatchingDays.length <= weeksToDisplay) { setStartWeekOffset(0); return; }
    const idx = allMatchingDays.findIndex(d => d.dateString >= mesoStartKey);
    setStartWeekOffset(idx > 0 ? idx : 0);
  // Only on a jump / weeks-per-view change, and once when the plan's days arrive (opened before they
  // were loaded) — not when the day of week, other data or the scroll changes
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpRequest ? jumpRequest.nonce : currentMesocycle?.id, mesoStartKey, weeksToDisplay, allMatchingDays.length > weeksToDisplay]);

  // Report the mesocycle of the first week shown (scrolling with the arrows keeps "Jump to" in sync)
  const firstShownDate = filteredDays[0]?.dateString;
  useEffect(() => {
    if (!onVisibleMesocycleChange || !firstShownDate) return;
    const microcycleId = trainingDays?.find(td => td.date === firstShownDate)?.microcycleId;
    const meso = microcycleId
      ? mesocycles?.find(m => m.microcycles?.some(mc => mc.id === microcycleId))
      : mesocycles?.find(m => {
          const start = format(new Date(m.startDate), 'yyyy-MM-dd');
          const end = format(new Date(m.endDate), 'yyyy-MM-dd');
          return firstShownDate >= start && firstShownDate <= end;
        });
    if (meso) onVisibleMesocycleChange(meso.id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstShownDate]);

  if (filteredDays.length === 0) {
    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground">
        No training days found for the selected day of week.
      </div>
    );
  }

  return (
    <div className="w-full">
      {/* Week Navigation - always show indicator, buttons only for 6+ weeks */}
      <div className="flex items-center justify-between mb-2 px-2">
        {hasMoreWeeks ? (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setStartWeekOffset(prev => Math.max(0, prev - 1))}
              disabled={!canGoBack}
              className="h-7"
            >
              <ChevronLeft className="h-4 w-4 mr-1" />
              Previous
            </Button>
            <span className="text-xs text-muted-foreground">
              Weeks {startWeekOffset + 1}-{Math.min(startWeekOffset + weeksToDisplay, totalWeeksInMesocycle)} of {totalWeeksInMesocycle}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setStartWeekOffset(prev => Math.min(totalWeeksInMesocycle - weeksToDisplay, prev + 1))}
              disabled={!canGoForward}
              className="h-7"
            >
              Next
              <ChevronRight className="h-4 w-4 ml-1" />
            </Button>
          </>
        ) : (
          <div className="w-full text-center">
            <span className="text-xs text-muted-foreground">
              {totalWeeksInMesocycle === 1 
                ? `Week 1 of 1`
                : `Weeks 1-${totalWeeksInMesocycle} of ${totalWeeksInMesocycle}`
              }
            </span>
          </div>
        )}
      </div>

      <ScrollArea className="w-full">
        <div className="flex min-h-[500px]">
          {filteredDays.map((day, idx) => (
            <MasterPlannerColumn
              key={day.dateString}
              day={day}
              weekNumber={startWeekOffset + idx + 1}
              onSessionClick={onSessionClick}
              sessionLogs={sessionLogs}
              onCompletedSessionClick={onCompletedSessionClick}
              onAddSession={onAddSession}
              dailyIntensityData={dailyIntensityData}
              parameterValues={parameterValues}
              currentMesocycle={currentMesocycle}
              mesocycles={mesocycles}
              sessionMetaScope={sessionMetaScope}
              trainingDays={trainingDays}
              toolboxData={toolboxData}
              onParameterChange={onParameterChange}
              onParameterChanges={onParameterChanges}
              sessionSections={sessionSections}
              supersets={supersets}
              onSessionNameChange={onSessionNameChange}
              onSessionCommentChange={onSessionCommentChange}
              onSectionCommentChange={onSectionCommentChange}
              sessionNoteOf={sessionNoteOf}
              totalWeeks={filteredDays.length}
              onExerciseNotesChange={onExerciseNotesChange}
              onExerciseEachSideChange={onExerciseEachSideChange}
              onExerciseSessionSlotChange={onExerciseSessionSlotChange}
              onExerciseVisibilityChange={onExerciseVisibilityChange}
              onSupersetRestChange={onSupersetRestChange}
              onExerciseOverridesReset={onExerciseOverridesReset}
              onDayIntensityChange={onDayIntensityChange}
              onSessionIntensityChange={onSessionIntensityChange}
              onSectionReorder={onSectionReorder}
              onExerciseReorder={onExerciseReorder}
              onAddSectionToSession={onAddSectionToSession}
              onAddExerciseToSection={onAddExerciseToSection}
              onExerciseDuplicate={onExerciseDuplicate}
              onExerciseDelete={onExerciseDelete}
              onToggleSuperset={onToggleSuperset}
              onSectionDuplicate={onSectionDuplicate}
              onSectionDelete={onSectionDelete}
              onCopySession={onCopySession}
              onDeleteSession={onDeleteSession}
              onPasteSession={onPasteSession}
              copiedSession={copiedSession}
              onCopyDay={onCopyDay}
              onClearDay={onClearDay}
              onPasteDay={onPasteDay}
              copiedDay={copiedDay}
              onCopyExercise={onCopyExercise}
              onPasteExercise={onPasteExercise}
              copiedExercise={copiedExercise}
              onAddTestEvent={onAddTestEvent}
              onDeleteTestEvent={onDeleteTestEvent}
              onUpdateTestComment={onUpdateTestComment}
              onUpdateTestValues={onUpdateTestValues}
              onUpdateEventComment={onUpdateEventComment}
              availableTests={availableTests}
              availableEvents={availableEvents}
              allExerciseDistribution={allExerciseDistribution}
              onOpenExerciseDetail={onOpenExerciseDetail}
              onExerciseChange={onExerciseChange}
              selectedAthleteId={selectedAthleteId}
              athleteConnectionId={athleteConnectionId}
              athletePerformanceParameters={athletePerformanceParameters}
              biometricDefinitions={biometricDefinitions}
              athleteBiometrics={athleteBiometrics}
            />
          ))}
        </div>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>
    </div>
  );
}
