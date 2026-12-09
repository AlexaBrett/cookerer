import { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom';
import { BookOpen, ChefHat, Plus, Settings } from 'lucide-react';
import { api } from './api/client';
import { CookbookPage } from './pages/CookbookPage';
import { ImportRecipePage } from './pages/ImportRecipePage';
import { RecipeDetailPage } from './pages/RecipeDetailPage';
import { SettingsPage } from './pages/SettingsPage';
import type { HealthResponse } from './types/recipe';

export const HEALTH_REFRESH_EVENT = 'cookerer:health-refresh';

function Layout({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const [health, setHealth] = useState<HealthResponse | null>(null);

  const healthAbortRef = useRef<AbortController | null>(null);

  const refreshHealth = useCallback(() => {
    healthAbortRef.current?.abort();
    const controller = new AbortController();
    healthAbortRef.current = controller;
    api
      .health(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setHealth(res);
      })
      .catch(() => {
        if (!controller.signal.aborted) setHealth(null);
      });
  }, []);

  useEffect(() => {
    refreshHealth();

    const onRefresh = () => refreshHealth();
    window.addEventListener(HEALTH_REFRESH_EVENT, onRefresh);
    return () => {
      healthAbortRef.current?.abort();
      window.removeEventListener(HEALTH_REFRESH_EVENT, onRefresh);
    };
  }, [location.pathname, refreshHealth]);

  const navLinkClass = (path: string) =>
    `inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-medium transition ${
      location.pathname === path
        ? 'bg-[#1F1B18] text-white'
        : 'text-[#6B6056] hover:bg-[#F2ECE3] hover:text-[#1F1B18]'
    }`;

  const llmStatus = (() => {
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
      const missingKey =
        llm.provider === 'gemini' && Boolean(llm.error?.toLowerCase().includes('not configured'));
      return {
        dot: 'bg-rose-500',
        pill: 'border-rose-200 bg-rose-50 text-rose-900',
        label: missingKey ? 'Gemini key needed' : `${providerName} offline`,
        title: llm.error ?? `${providerName} unreachable`,
      };
    }
    if (!llm.model_available) {
      return {
        dot: 'bg-amber-500',
        pill: 'border-amber-200 bg-amber-50 text-amber-900',
        label: `Model missing (${llm.model})`,
        title: `Connected to ${llm.target}, but '${llm.model}' is not available`,
      };
    }
    return {
      dot: 'bg-emerald-500',
      pill: 'border-emerald-200 bg-emerald-50 text-emerald-800',
      label: llm.provider === 'gemini' ? `Gemini · ${llm.model}` : llm.model,
      title: `Connected to ${llm.target}`,
    };
  })();

  return (
    <div className="min-h-screen bg-[#FAF7F2]">
      <header className="sticky top-0 z-30 border-b border-[#E5DDD2] bg-[#FAF7F2]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#C8553D] text-white shadow-xs">
              <ChefHat className="h-5 w-5" />
            </span>
            <span className="font-display text-xl font-bold tracking-tight text-[#1F1B18]">
              Cookerer
            </span>
          </Link>

          <nav className="flex items-center gap-1.5" aria-label="Main navigation">
            <Link
              to="/"
              aria-current={location.pathname === '/' ? 'page' : undefined}
              className={navLinkClass('/')}
            >
              <BookOpen className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Cookbook</span>
            </Link>
            <Link
              to="/import"
              aria-current={location.pathname === '/import' ? 'page' : undefined}
              className={navLinkClass('/import')}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Add Recipe</span>
            </Link>
            <Link
              to="/settings"
              aria-current={location.pathname === '/settings' ? 'page' : undefined}
              className={navLinkClass('/settings')}
            >
              <Settings className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Settings</span>
            </Link>

            {llmStatus && (
              <Link
                to="/settings"
                className={`ml-1 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] ${llmStatus.pill}`}
                title={llmStatus.title}
                aria-label={`${llmStatus.label} — ${llmStatus.title}`}
              >
                <span className={`h-2 w-2 rounded-full ${llmStatus.dot}`} />
                <span className="hidden md:inline">{llmStatus.label}</span>
              </Link>
            )}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-7 sm:px-6">{children}</main>
    </div>
  );
}

function NotFoundPage() {
  return (
    <div className="mx-auto max-w-md rounded-2xl border border-[#E5DDD2] bg-white p-8 text-center">
      <h1 className="font-display text-2xl font-semibold text-[#1F1B18]">Page not found</h1>
      <p className="mt-2 text-sm text-[#6B6056]">The page you requested does not exist.</p>
      <Link
        to="/"
        className="mt-4 inline-block rounded-xl bg-[#C8553D] px-4 py-2 text-sm font-semibold text-white hover:bg-[#A9422D]"
      >
        Back to Cookbook
      </Link>
    </div>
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
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Layout>
    </BrowserRouter>
  );
}
