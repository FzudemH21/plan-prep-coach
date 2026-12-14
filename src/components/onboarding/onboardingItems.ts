/**
 * The onboarding: its steps (start page checklist, in order — the onboarding mode leads through
 * them) and the guided tours. A tour runs on one page and highlights elements marked with
 * `data-tour="…"` (or another selector); a step whose element isn't on the page is shown in the
 * middle. Texts: i18n `onboarding.items.<item>` and `onboarding.tours.<tour>.<step>`.
 */
import type { OnboardingMark } from '@/lib/onboarding';

export type TourId =
  | 'start' | 'parameters' | 'toolbox' | 'exercises' | 'athletes' | 'invite' | 'programs' | 'wizard'
  | 'assign' | 'ai' | 'documents';

export interface TourStep {
  id: string;
  /** CSS selector of the element to highlight (none: the card in the middle) */
  target?: string;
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
      { id: 'menu', target: tour('app-menu') },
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
  wizard: {
    path: '/macrocycle',
    mark: 'wizard',
    steps: [
      { id: 'intro' },
      { id: 'progress', target: tour('wizard-progress') },
      { id: 'guide', target: tour('wizard-guide') },
      { id: 'menu', target: tour('wizard-menu') },
      { id: 'save', target: tour('wizard-save') },
      { id: 'next', target: tour('wizard-next') },
      { id: 'ai', target: '[data-ai-assistant]' },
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
