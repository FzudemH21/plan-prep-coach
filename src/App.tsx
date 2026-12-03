import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { AppLayout } from "@/components/layout/AppLayout";
import { WizardTabGuard } from "@/components/programs/WizardTabGuard";
import { PlannerGate } from "@/components/programs/PlannerGate";
import { DisplayModeProvider } from "@/contexts/DisplayModeContext";
import { CustomLibrariesProvider } from "@/contexts/CustomLibrariesContext";
import { WizardDataProvider } from "@/contexts/WizardDataContext";
import { AIChatProvider } from "@/contexts/AIChatContext";
import { AthleteAppLayout } from "@/components/athlete-app/AthleteAppLayout";
import { CoachMobileLayout } from "@/components/coach-mobile/CoachMobileLayout";
import CoachMobileAthletesPage from "./pages/coach-mobile/CoachMobileAthletesPage";
import CoachMobileAthleteProfilePage from "./pages/coach-mobile/CoachMobileAthleteProfilePage";
import CoachMobileTrainingPage from "./pages/coach-mobile/CoachMobileTrainingPage";
import CoachMobileProfilePage from "./pages/coach-mobile/CoachMobileProfilePage";
import CoachMobileSessionEditPage from "./pages/coach-mobile/CoachMobileSessionEditPage";
import CoachMobileSessionLoggingPage from "./pages/coach-mobile/CoachMobileSessionLoggingPage";
import CoachMobileMessagesPage from "./pages/coach-mobile/CoachMobileMessagesPage";
import CoachMobileAthleteThreadPage from "./pages/coach-mobile/CoachMobileAthleteThreadPage";
import CoachMobileAssignProgramPage from "./pages/coach-mobile/CoachMobileAssignProgramPage";
import HomePage from "./pages/HomePage";
import MacrocyclePage from "./pages/MacrocyclePage";
import MesocyclePage from "./pages/MesocyclePage";
import MicrocyclePlanningPage from "./pages/MicrocyclePlanningPage";
import TrainingProgramsPage from "./pages/TrainingProgramsPage";
import RestoreProgramsPage from "./pages/RestoreProgramsPage";
import AthleticismDatabaseV2 from "./pages/AthleticismDatabaseV2";
import ToolboxDatabase from "./pages/ToolboxDatabase";
import LibraryPage from "./pages/LibraryPage";
import ExerciseLibrariesPage from "./pages/ExerciseLibrariesPage";
import CircuitsPage from "./pages/CircuitsPage";
import ProgramTemplatesPage from "./pages/ProgramTemplatesPage";
import AthleteDatabase from "./pages/AthleteDatabase";
import NotFound from "./pages/NotFound";
import OnboardingPage from "./pages/OnboardingPage";
import CoachProfilePage from "./pages/CoachProfilePage";
import CoachMessagesPage from "./pages/CoachMessagesPage";
import BillingPage from "./pages/BillingPage";
import SessionLibraryPage from "./pages/SessionLibraryPage";
import PrintPreviewPage from "./pages/dev/PrintPreviewPage";
import LoginPage from "./pages/LoginPage";
import SignupPage from "./pages/SignupPage";
import JoinOrganizationPage from "./pages/JoinOrganizationPage";
import AthleteLoginPage from "./pages/athlete/AthleteLoginPage";
import AthleteConnectPage from "./pages/athlete/AthleteConnectPage";
import AnamnesisFormPage from "./pages/AnamnesisFormPage";
import AthleteOnboardingPage from "./pages/athlete/AthleteOnboardingPage";
import AthleteTodayPage from "./pages/athlete/AthleteTodayPage";
import AthletePlanPage from "./pages/athlete/AthletePlanPage";
import AthleteMessagesPage from "./pages/athlete/AthleteMessagesPage";
import AthleteProfilePage from "./pages/athlete/AthleteProfilePage";
import AthleteSessionPage from "./pages/athlete/AthleteSessionPage";
import { hasCoachProfile } from "./hooks/useCoachProfile";
import { useAuth } from "./hooks/useAuth";
import { useEffect, useState } from "react";
import { LanguagePickerModal } from "./components/LanguagePickerModal";
import { isFirstOpen } from "./i18n";
import { ErrorBoundary, RouteErrorBoundary } from './components/ErrorBoundary';
import ResetPasswordPage from "./pages/ResetPasswordPage";
import { MfaGate } from "@/components/auth/TwoStepLogin";
import { WeakPasswordPrompt } from "@/components/auth/WeakPasswordPrompt";

const queryClient = new QueryClient();

/** Blocks access until a Supabase session exists; redirects to /login otherwise.
 *  Also redirects athletes away from the coach app. */
function AuthGuard({ children }: { children: React.ReactNode }) {
  const { session, user, loading } = useAuth();
  if (loading) return null; // wait for session hydration — avoids flash redirect
  if (!session) return <Navigate to="/login" replace />;
  // Athletes belong in the athlete app, not the coach app
  if (user?.user_metadata?.role === 'athlete') return <Navigate to="/athlete" replace />;
  // Two-step login (if set up): the code first; then a weak password is replaced
  return <MfaGate token={session.access_token}>{children}<WeakPasswordPrompt /></MfaGate>;
}

/** Blocks athlete app routes until a Supabase session with role=athlete exists. */
function AthleteAuthGuard({ children }: { children: React.ReactNode }) {
  const { session, user, loading } = useAuth();
  if (loading) return null;
  if (!session) return <Navigate to="/athlete/login" replace />;
  if (user?.user_metadata?.role !== 'athlete') return <Navigate to="/" replace />;
  return <>{children}<WeakPasswordPrompt /></>;
}

/** Redirects to /onboarding if no coach profile exists yet */
function HomeGuard() {
  if (!hasCoachProfile()) {
    return <Navigate to="/onboarding" replace />;
  }
  return <HomePage />;
}

function AppWithLanguagePicker() {
  const [languagePicked, setLanguagePicked] = useState(() => !isFirstOpen());

  if (!languagePicked) {
    return <LanguagePickerModal onSelect={() => setLanguagePicked(true)} />;
  }

  return <AppRoutes />;
}

/**
 * Marks the body while a phone app (athlete app incl. the full-screen session, coach mobile) is
 * shown — index.css then gives text fields 16px on iOS so Safari doesn't zoom in on focus. On the
 * body because sheets and dialogs render outside the page layouts.
 */
function PhoneAppBodyClass() {
  const { pathname } = useLocation();
  const isPhoneApp = /^\/(athlete|coach-mobile)(\/|$)/.test(pathname);
  useEffect(() => {
    document.body.classList.toggle('phone-app', isPhoneApp);
  }, [isPhoneApp]);
  return null;
}

function AppRoutes() {
  return (
    <ErrorBoundary>
    <BrowserRouter>
      <PhoneAppBodyClass />
      {/* Public + standalone routes live outside AppLayout and AuthGuard */}
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/join" element={<JoinOrganizationPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/onboarding" element={<OnboardingPage />} />
        <Route path="/dev/print-preview" element={<PrintPreviewPage />} />

        {/* Athlete app — public routes (no auth required) */}
        <Route path="/athlete/login" element={<AthleteLoginPage />} />
        <Route path="/athlete/connect" element={<AthleteConnectPage />} />
        {/* Anamnesis form link — public, token-checked in the database */}
        <Route path="/anamnesis/:token" element={<AnamnesisFormPage />} />
        <Route path="/athlete/onboarding" element={<AthleteAuthGuard><AthleteOnboardingPage /></AthleteAuthGuard>} />

        {/* Athlete session — full-screen, no nav shell */}
        <Route
          path="/athlete/session"
          element={
            <AthleteAuthGuard>
              <AthleteSessionPage />
            </AthleteAuthGuard>
          }
        />

        {/* Athlete app — protected shell with nested tabs */}
        <Route
          path="/athlete"
          element={
            <AthleteAuthGuard>
              <AthleteAppLayout />
            </AthleteAuthGuard>
          }
        >
          <Route index element={<Navigate to="/athlete/today" replace />} />
          <Route path="today" element={<AthleteTodayPage />} />
          <Route path="plan" element={<AthletePlanPage />} />
          <Route path="messages" element={<AthleteMessagesPage />} />
          <Route path="profile" element={<AthleteProfilePage />} />
        </Route>

        {/* Coach mobile app — must come before the "*" catch-all */}
        <Route
          path="/coach-mobile"
          element={
            <AuthGuard>
              <CoachMobileLayout />
            </AuthGuard>
          }
        >
          <Route index element={<Navigate to="/coach-mobile/athletes" replace />} />
          <Route path="athletes" element={<CoachMobileAthletesPage />} />
          <Route path="athletes/:athleteId" element={<CoachMobileAthleteProfilePage />} />
          <Route path="athletes/:athleteId/session" element={<CoachMobileSessionEditPage />} />
          <Route path="athletes/:athleteId/session/log" element={<CoachMobileSessionLoggingPage />} />
          <Route path="athletes/:athleteId/chat" element={<CoachMobileAthleteThreadPage />} />
          <Route path="athletes/:athleteId/assign-program" element={<CoachMobileAssignProgramPage />} />
          <Route path="messages" element={<CoachMobileMessagesPage />} />
          <Route path="training" element={<CoachMobileTrainingPage />} />
          <Route path="profile" element={<CoachMobileProfilePage />} />
        </Route>

        <Route
          path="*"
          element={
            <AuthGuard>
              <AppLayout>
                <WizardTabGuard />
                <RouteErrorBoundary>
                <Routes>
                  <Route path="/" element={<HomeGuard />} />
                  <Route path="/macrocycle" element={<PlannerGate><MacrocyclePage /></PlannerGate>} />
                  <Route path="/mesocycle" element={<PlannerGate><MesocyclePage /></PlannerGate>} />
                  <Route path="/microcycle" element={<PlannerGate><MicrocyclePlanningPage /></PlannerGate>} />
                  <Route path="/athletes" element={<AthleteDatabase />} />
                  {/* The old "Templates & Libraries" overview is gone from the menu — its pages are sidebar entries now */}
                  <Route path="/templates" element={<Navigate to="/" replace />} />
                  <Route path="/templates/programs" element={<TrainingProgramsPage />} />
                  <Route path="/restore-programs" element={<RestoreProgramsPage />} />
                  <Route path="/templates/athleticism" element={<AthleticismDatabaseV2 />} />
                  <Route path="/templates/athleticism-v2" element={<Navigate to="/templates/athleticism" replace />} />
                  <Route path="/templates/toolbox" element={<ToolboxDatabase />} />
                  <Route path="/templates/libraries/:libraryName" element={<LibraryPage />} />
                  <Route path="/templates/exercise-libraries" element={<ExerciseLibrariesPage />} />
                  <Route path="/templates/circuits" element={<CircuitsPage />} />
                  <Route path="/templates/sessions" element={<SessionLibraryPage />} />
                  <Route path="/templates/program-templates" element={<ProgramTemplatesPage />} />
                  <Route path="/coach-profile" element={<CoachProfilePage />} />
                  <Route path="/messages" element={<CoachMessagesPage />} />
                  <Route path="/billing" element={<BillingPage />} />
                  <Route path="/analytics" element={<div className="text-center py-12">Analytics coming soon...</div>} />
                  {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
                  <Route path="*" element={<NotFound />} />
                </Routes>
                </RouteErrorBoundary>
              </AppLayout>
            </AuthGuard>
          }
        />
      </Routes>
    </BrowserRouter>
    </ErrorBoundary>
  );
}

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <DisplayModeProvider>
        <CustomLibrariesProvider>
          <AIChatProvider>
          <WizardDataProvider>
          <Toaster />
          <Sonner />
          <AppWithLanguagePicker />
          </WizardDataProvider>
          </AIChatProvider>
        </CustomLibrariesProvider>
      </DisplayModeProvider>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
