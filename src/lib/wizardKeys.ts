/**
 * The keys of the wizard's working copy of the open program.
 *
 * The open program used to be kept in browser storage (localStorage, ~5 MB per site, shared with
 * offline copies and the athletes' plans). When that was full, parts of a program couldn't be
 * written — e.g. a plan opened with its exercises but without their sections. Now these keys live
 * only in the page's memory (utils/storageGuard keeps them there, the code still reads and writes
 * them through localStorage): Supabase holds the program, and after a reload the planner loads it
 * from there again (components/programs/PlannerGate → WizardSessionRestore).
 *
 * Small preferences (which step is open, which program, carry-over settings) stay in localStorage.
 */

/** The program's own fields (TrainingProgram) */
export const PLAN_KEYS = [
  'macrocycleData', 'mesocycleData', 'trainingDays', 'exerciseDistribution', 'parameterValues',
  'dailyIntensityData', 'daySplitStates', 'sessionSections', 'supersets', 'methodAllocations',
] as const;

/**
 * Wizard state that belongs to one program but has no TrainingProgram field of its own (saved in
 * extraSessionState). These used to survive program switches and show up as ghost data in other
 * programs — now saved, restored and cleared per program.
 */
export const EXTRA_SESSION_KEYS = [
  'dayMethodAssignments',     // Microcycle step 1: which methods sit on which day
  'microcyclePlanningState',  // Microcycle planning table cell data
  'exerciseSelectionData',    // Mesocycle step 5: exercises per method × mesocycle
  'mesocycleNotes',           // Mesocycle descriptions
  'categorySplitStates',      // Methods split by exercise category in the periodization table
  'manuallyAddedMethods',     // Legacy Mesocycle-level manual methods
] as const;

/**
 * Settings that used to be one per browser (never stored in Supabase) and are now saved with the
 * program: which parameters each method shows in the periodization table, and the order of the
 * method categories. A program saved before this has none — it keeps the current settings (so
 * nothing set up disappears) and stores them with its next save. Never cleared; stay in
 * localStorage (they carry over to the next program).
 */
export const CARRY_OVER_KEYS = ['methodParameterVisibility', 'methodCategoryOrder'] as const;

/**
 * Per-session keys ({prefix}{mesocycleId}_{yyyy-MM-dd}_{sessionIndex}): session comments +
 * parameter visibility, session intensities, the session sheet's saved sections. Saved with the
 * program inside extraSessionState, restored on load, cleared on switch.
 */
export const SESSION_KEY_PREFIXES = ['workoutSessions_', 'sessionIntensity_', 'workoutSections_'] as const;
// Keys scoped to an athlete-calendar assignment ("{prefix}@{assignmentId}@…") are not the program's
export const isSessionKey = (key: string) => SESSION_KEY_PREFIXES.some(p => key.startsWith(p) && !key.startsWith(`${p}@`));
// Legacy prefixes that are only ever cleared
export const LEGACY_SESSION_KEY_PREFIXES = ['sessionIntensities_', 'sessionNames_', 'exercises_', 'sessionComments_'];

const MEMORY_KEYS = new Set<string>([...PLAN_KEYS, ...EXTRA_SESSION_KEYS]);

/** Part of the open program's working copy: kept in memory only, never in browser storage */
export function isProgramWorkingKey(key: string): boolean {
  return MEMORY_KEYS.has(key) || isSessionKey(key) || LEGACY_SESSION_KEY_PREFIXES.some(p => key.startsWith(p));
}
