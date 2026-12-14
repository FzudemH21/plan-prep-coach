/** The onboarding mode's controls for components outside the provider (start page card, wizard guide) */
import { createContext, useContext } from 'react';
import type { ItemId } from './onboardingItems';

export interface OnboardingContextValue {
  /** Onboarding mode on (this device) */
  active: boolean;
  /** The wizard guide must not open by itself now (a tour is running or about to) */
  holdGuide: boolean;
  /** Shows a step: its tour, "How planning works" or the phone link */
  startItem: (id: ItemId) => void;
  /** Turns the mode on and shows the next open step */
  enter: () => void;
  leave: () => void;
}

export const OnboardingContext = createContext<OnboardingContextValue | null>(null);

export function useOnboardingMode(): OnboardingContextValue | null {
  return useContext(OnboardingContext);
}
