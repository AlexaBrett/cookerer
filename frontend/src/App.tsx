import { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom';
import { ChefHat, Flame, Plus, Settings } from 'lucide-react';
import { api } from './api/client';
import { Button, Card, MiseEnPlaceToggle } from './components/ui';
import { CookbookPage } from './pages/CookbookPage';
import { ImportRecipePage } from './pages/ImportRecipePage';
import { RecipeDetailPage } from './pages/RecipeDetailPage';
import { RecipeUpdatePage } from './pages/RecipeUpdatePage';
import { SettingsPage } from './pages/SettingsPage';
import type { HealthResponse } from './types/recipe';
import { useMiseEnPlacePreference } from './utils/prepModePreference';
import { RecipeHeaderContext, type RecipeHeaderActions } from './utils/recipeHeaderContext';

export const HEALTH_REFRESH_EVENT = 'cookerer:health-refresh';

function getLlmStatus(health: HealthResponse | null) {
  if (!health) return null;
  const llm = health.llm ?? {
    provider: 'ollama' as const,
    target: health.ollama.base_url,
    model: health.ollama.model,
    reachable: health.ollama.reachable,
    models_count: health.ollama.models_count,
    model_available: health.ollama.model_available,
    error: health.ollama.error,
  };
  const providerName = llm.provider === 'gemini' ? 'Gemini' : 'Ollama';
  if (!llm.reachable) {
    const missingKey = llm.provider === 'gemini' && Boolean(llm.error?.toLowerCase().includes('not configured'));
    return {
      healthy: false,
      dot: 'bg-rose-500',
      pill: 'border-rose-200 bg-rose-50 text-rose-900 hover:bg-rose-100',
      label: missingKey ? 'Gemini key needed' : `${providerName} offline`,
      title: llm.error ?? `${providerName} unreachable`,
    };
  }
  if (!llm.model_available) {
    return {
      healthy: false,
      dot: 'bg-amber-500',
      pill: 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100',
      label: 'Model missing',
      title: `Connected to ${llm.target}, but '${llm.model}' is not available`,
    };
  }
  return {
    healthy: true,
    dot: 'bg-emerald-500',
    pill: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    label: llm.provider === 'gemini' ? `Gemini · ${llm.model}` : llm.model,
    title: `${providerName} (${llm.model}) — Connected`,
  };
}

function Layout({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [miseEnPlaceEnabled, setMiseEnPlaceEnabled] = useMiseEnPlacePreference();
  const [recipeActions, setRecipeActions] = useState<RecipeHeaderActions | null>(null);
  const healthAbortRef = useRef<AbortController | null>(null);

  const refreshHealth = useCallback(() => {
    healthAbortRef.current?.abort();
    const controller = new AbortController();
    healthAbortRef.current = controller;
    api
      .health(controller.signal)
      .then((res) => !controller.signal.aborted && setHealth(res))
      .catch(() => !controller.signal.aborted && setHealth(null));
  }, []);

  useEffect(() => {
    refreshHealth();
    window.addEventListener(HEALTH_REFRESH_EVENT, refreshHealth);
    return () => {
      healthAbortRef.current?.abort();
      window.removeEventListener(HEALTH_REFRESH_EVENT, refreshHealth);
    };
  }, [location.pathname, refreshHealth]);

  const llmStatus = getLlmStatus(health);
  const isImportPage = location.pathname === '/import';
  const isSettingsPage = location.pathname === '/settings';

  return (
    <RecipeHeaderContext.Provider value={setRecipeActions}>
      <div className="min-h-screen bg-[#FAF7F2]">
        <header className="sticky top-0 z-30 border-b border-[#E5DDD2] bg-[#FAF7F2]/92 backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-2.5 sm:gap-3 sm:px-6">
            <Link
              to="/"
              aria-label="Cookerer — Cookbook home"
              className="group flex shrink-0 items-center gap-2.5 rounded-xl py-0.5 pr-1 transition"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#C8553D] text-white shadow-xs transition group-hover:bg-[#A9422D]">
                <ChefHat className="h-5 w-5" />
              </span>
              <span className="hidden font-display text-xl font-bold tracking-tight text-[#1F1B18] sm:inline">
                Cookerer
              </span>
            </Link>

            <nav className="flex items-center gap-1.5 sm:gap-2" aria-label="Main navigation">
              {llmStatus && !llmStatus.healthy && (
                <Link
                  to="/settings"
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${llmStatus.pill}`}
                  title={llmStatus.title}
                  aria-label={`${llmStatus.label} — ${llmStatus.title}`}
                >
                  <span aria-hidden="true" className={`h-2 w-2 rounded-full ${llmStatus.dot}`} />
                  <span className="hidden md:inline">{llmStatus.label}</span>
                </Link>
              )}

              <MiseEnPlaceToggle enabled={miseEnPlaceEnabled} onChange={setMiseEnPlaceEnabled} />

              {recipeActions ? (
                <Button
                  variant="sage"
                  size="sm"
                  onClick={recipeActions.onStartCooking}
                  icon={
                    miseEnPlaceEnabled ? (
                      <ChefHat className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Flame className="h-4 w-4" aria-hidden="true" />
                    )
                  }
                >
                  <span className="hidden sm:inline">
                    {miseEnPlaceEnabled ? 'Prepare & Cook' : 'Start Cooking'}
                  </span>
                  <span className="sm:hidden">Cook</span>
                </Button>
              ) : (
                <Link
                  to="/import"
                  aria-current={isImportPage ? 'page' : undefined}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold shadow-2xs transition ${
                    isImportPage
                      ? 'bg-[#1F1B18] text-white'
                      : 'bg-[#C8553D] text-white hover:bg-[#A9422D]'
                  }`}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">Add Recipe</span>
                </Link>
              )}

              <Link
                to="/settings"
                aria-current={isSettingsPage ? 'page' : undefined}
                aria-label={llmStatus ? `Settings (${llmStatus.title})` : 'Settings'}
                title={llmStatus ? `Settings · ${llmStatus.title}` : 'Settings'}
                className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition ${
                  isSettingsPage
                    ? 'border-[#1F1B18] bg-[#1F1B18] text-white'
                    : 'border-[#E5DDD2] bg-white text-[#6B6056] hover:bg-[#F2ECE3] hover:text-[#1F1B18]'
                }`}
              >
                <Settings className="h-4 w-4" aria-hidden="true" />
                {llmStatus && (
                  <span
                    aria-hidden="true"
                    className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ring-2 ${
                      isSettingsPage ? 'ring-[#1F1B18]' : 'ring-white'
                    } ${llmStatus.dot}`}
                  />
                )}
              </Link>
            </nav>
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-4 py-7 sm:px-6">{children}</main>
      </div>
    </RecipeHeaderContext.Provider>
  );
}

function NotFoundPage() {
  return (
    <Card padding="lg" className="mx-auto max-w-md text-center">
      <h1 className="font-display text-2xl font-semibold text-[#1F1B18]">Page not found</h1>
      <p className="mt-2 text-sm text-[#6B6056]">The page you requested does not exist.</p>
      <Link
        to="/"
        className="mt-4 inline-block rounded-xl bg-[#C8553D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#A9422D]"
      >
        Back to Cookbook
      </Link>
    </Card>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Layout>
        <Routes>
          <Route path="/" element={<CookbookPage />} />
          <Route path="/import" element={<ImportRecipePage />} />
          <Route path="/recipes/:id" element={<RecipeDetailPage />} />
          <Route path="/recipes/:id/update" element={<RecipeUpdatePage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Layout>
    </BrowserRouter>
  );
}
