/**
 * The onboarding: its steps (start page checklist, in order — the onboarding mode leads through
 * them) and the guided tours. A tour runs on one page and highlights elements marked with
 * `data-tour="…"` (or another selector); a step whose element isn't on the page is shown in the
 * middle. Texts: i18n `onboarding.items.<item>` and `onboarding.tours.<tour>.<step>`.
 *
 * The wizard has a tour per step (`macrocycle-1` … `microcycle-3`): in onboarding mode it runs the
 * first time the step is reached and shows what the step does to the plan. The very first one
 * starts with the wizard's controls (WIZARD_INTRO).
 */
import type { OnboardingMark } from '@/lib/onboarding';

export type WizardStepId =
  | 'macrocycle-1' | 'macrocycle-2' | 'macrocycle-3'
  | 'mesocycle-1' | 'mesocycle-2' | 'mesocycle-3' | 'mesocycle-4' | 'mesocycle-5'
  | 'microcycle-1' | 'microcycle-2' | 'microcycle-3';

export type TourId =
  | 'start' | 'parameters' | 'toolbox' | 'exercises' | 'athletes' | 'invite' | 'programs'
  | 'assign' | 'ai' | 'documents' | WizardStepId;

export interface TourStep {
  id: string;
  /** CSS selector of the element to highlight (none: the card in the middle) */
  target?: string;
  /** i18n base of the step's texts, if not the tour's own (`onboarding.tours.<tour>`) */
  text?: string;
  /** Opened while the step shows: 'nav' = the app menu */
  ui?: 'nav';
}

export interface TourDef {
  /** The page the tour runs on */
  path: string;
  /** Opens the first athlete's profile on this tab */
  athleteTab?: string;
  /** Opens the coach profile on this tab */
  profileTab?: string;
  steps: TourStep[];
  /** Marked done when the tour is finished */
  mark?: OnboardingMark;
}

const tour = (id: string) => `[data-tour="${id}"]`;

export const TOURS: Record<TourId, TourDef> = {
  start: {
    path: '/',
    mark: 'start',
    steps: [
      { id: 'today', target: tour('home-today') },
      { id: 'athletes', target: tour('home-athletes') },
      { id: 'menu', target: tour('app-nav'), ui: 'nav' },
      { id: 'bell', target: tour('app-bell') },
      { id: 'messages', target: tour('app-messages') },
    ],
  },
  parameters: {
    path: '/templates/athleticism',
    mark: 'parameters',
    steps: [
      { id: 'intro' },
      { id: 'list', target: tour('param-list') },
      { id: 'open', target: tour('param-row') },
      { id: 'add', target: tour('param-add') },
      { id: 'ai', target: '[data-ai-assistant]' },
      { id: 'use' },
    ],
  },
  toolbox: {
    path: '/templates/toolbox',
    mark: 'toolbox',
    steps: [
      { id: 'intro' },
      { id: 'list', target: tour('toolbox-list') },
      { id: 'edit', target: tour('toolbox-edit') },
      { id: 'categories', target: tour('toolbox-categories') },
      { id: 'templates', target: tour('toolbox-templates') },
      { id: 'add', target: tour('toolbox-add') },
      { id: 'use' },
    ],
  },
  exercises: {
    path: '/templates/exercise-libraries',
    mark: 'exercises',
    steps: [
      { id: 'intro' },
      { id: 'list', target: tour('library-list') },
      { id: 'open', target: tour('library-row') },
      { id: 'circuits', target: tour('library-circuits') },
      { id: 'add', target: tour('library-add') },
      { id: 'use' },
    ],
  },
  athletes: {
    path: '/athletes',
    athleteTab: 'profile',
    steps: [
      { id: 'list', target: tour('athlete-list') },
      { id: 'new', target: tour('athlete-new') },
      { id: 'tabs', target: tour('athlete-tabs') },
      { id: 'task' },
    ],
  },
  invite: {
    path: '/athletes',
    athleteTab: 'settings',
    steps: [
      { id: 'account', target: tour('app-account') },
      { id: 'task' },
    ],
  },
  programs: {
    path: '/templates/programs',
    steps: [
      { id: 'list', target: tour('program-list') },
      { id: 'new', target: tour('program-new') },
    ],
  },
  // ── The wizard: what each step does to the plan ─────────────────────────
  'macrocycle-1': {
    path: '/macrocycle',
    steps: [
      { id: 'plan', target: tour('w-plan') },
      { id: 'duration', target: tour('w-duration') },
      { id: 'goals', target: tour('w-goals') },
      { id: 'strategy', target: tour('w-strategy') },
    ],
  },
  'macrocycle-2': {
    path: '/macrocycle',
    steps: [
      { id: 'subgoals', target: tour('w-subgoals') },
      { id: 'calendar', target: tour('w-test-calendar') },
      { id: 'events', target: tour('w-events') },
    ],
  },
  'macrocycle-3': {
    path: '/macrocycle',
    steps: [
      { id: 'list', target: tour('w-methods-list') },
      { id: 'add', target: tour('w-methods-add') },
    ],
  },
  'mesocycle-1': {
    path: '/mesocycle',
    steps: [
      { id: 'count', target: tour('w-meso-count') },
      { id: 'first', target: tour('w-meso-first') },
      { id: 'wave', target: tour('w-meso-wave') },
    ],
  },
  'mesocycle-2': {
    path: '/mesocycle',
    steps: [
      { id: 'daily', target: tour('w-daily') },
    ],
  },
  'mesocycle-3': {
    path: '/mesocycle',
    steps: [
      { id: 'allocation', target: tour('w-allocation') },
    ],
  },
  'mesocycle-4': {
    path: '/mesocycle',
    steps: [
      { id: 'table', target: tour('w-periodization') },
      { id: 'template', target: tour('w-template') },
      { id: 'flow' },
    ],
  },
  'mesocycle-5': {
    path: '/mesocycle',
    steps: [
      { id: 'selection', target: tour('w-exercise-selection') },
    ],
  },
  'microcycle-1': {
    path: '/microcycle',
    steps: [
      { id: 'pool', target: tour('w-method-pool') },
      { id: 'days', target: tour('w-day-sessions') },
    ],
  },
  'microcycle-2': {
    path: '/microcycle',
    steps: [
      { id: 'pool', target: tour('w-exercise-pool') },
      { id: 'sessions', target: tour('w-session-columns') },
    ],
  },
  'microcycle-3': {
    path: '/microcycle',
    steps: [
      { id: 'calendar', target: tour('w-calendar') },
      { id: 'assign' },
    ],
  },
  assign: {
    path: '/athletes',
    athleteTab: 'calendar',
    steps: [
      { id: 'calendar', target: tour('athlete-calendar') },
      { id: 'after' },
    ],
  },
  ai: {
    path: '/templates/toolbox',
    mark: 'ai',
    steps: [
      { id: 'button', target: '[data-ai-assistant]' },
    ],
  },
  documents: {
    path: '/coach-profile',
    profileTab: 'documents',
    steps: [
      { id: 'area', target: tour('documents') },
    ],
  },
};

/** The wizard's controls — shown before the first wizard step tour (texts: `onboarding.tours.wizard`) */
const WIZARD_TEXT = 'onboarding.tours.wizard';
export const WIZARD_INTRO: TourStep[] = [
  { id: 'intro', text: WIZARD_TEXT },
  { id: 'progress', target: tour('wizard-progress'), text: WIZARD_TEXT },
  { id: 'guide', target: tour('wizard-guide'), text: WIZARD_TEXT },
  { id: 'menu', target: tour('wizard-menu'), text: WIZARD_TEXT },
  { id: 'next', target: tour('wizard-next'), text: WIZARD_TEXT },
  { id: 'ai', target: '[data-ai-assistant]', text: WIZARD_TEXT },
];

export const isWizardStepId = (id: string): id is WizardStepId => /^(macrocycle|mesocycle|microcycle)-\d$/.test(id) && id in TOURS;

export type ItemId =
  | 'overview' | 'start' | 'parameters' | 'toolbox' | 'exercises'
  | 'athlete' | 'invite' | 'program' | 'assign'
  | 'ai' | 'document' | 'phone';

export interface ItemDef {
  id: ItemId;
  group: 'learn' | 'do' | 'extra';
  /** What "Show me" does */
  action: { kind: 'overview' } | { kind: 'tour'; tour: TourId } | { kind: 'phone' };
}

export const ITEMS: ItemDef[] = [
  { id: 'overview', group: 'learn', action: { kind: 'overview' } },
  { id: 'start', group: 'learn', action: { kind: 'tour', tour: 'start' } },
  { id: 'parameters', group: 'learn', action: { kind: 'tour', tour: 'parameters' } },
  { id: 'toolbox', group: 'learn', action: { kind: 'tour', tour: 'toolbox' } },
  { id: 'exercises', group: 'learn', action: { kind: 'tour', tour: 'exercises' } },
  { id: 'athlete', group: 'do', action: { kind: 'tour', tour: 'athletes' } },
  { id: 'invite', group: 'do', action: { kind: 'tour', tour: 'invite' } },
  { id: 'program', group: 'do', action: { kind: 'tour', tour: 'programs' } },
  { id: 'assign', group: 'do', action: { kind: 'tour', tour: 'assign' } },
  { id: 'ai', group: 'extra', action: { kind: 'tour', tour: 'ai' } },
  { id: 'document', group: 'extra', action: { kind: 'tour', tour: 'documents' } },
  { id: 'phone', group: 'extra', action: { kind: 'phone' } },
];
