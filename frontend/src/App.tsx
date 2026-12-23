import { Component, lazy, Suspense, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { ActionIcon, Button, Indicator, MantineProvider, Paper, Skeleton } from '@mantine/core';
import { ModalsProvider, modals } from '@mantine/modals';
import { ChefHat, Flame, Plus, Settings } from 'lucide-react';
import { api } from './api/client';
import { queryClient, queryKeys } from './api/queryClient';
import { MiseEnPlaceToggle } from './components/ui';
import { CookbookPage } from './pages/CookbookPage';
import { cssVariablesResolver, theme } from './theme';
import type { HealthResponse } from './types/recipe';
import { useMiseEnPlacePreference } from './utils/prepModePreference';
import { RecipeHeaderContext, type RecipeHeaderActions } from './utils/recipeHeaderContext';

const ImportRecipePage = lazy(() => import('./pages/ImportRecipePage').then((m) => ({ default: m.ImportRecipePage })));
const RecipeDetailPage = lazy(() => import('./pages/RecipeDetailPage').then((m) => ({ default: m.RecipeDetailPage })));
const RecipeUpdatePage = lazy(() => import('./pages/RecipeUpdatePage').then((m) => ({ default: m.RecipeUpdatePage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));

const PROVIDER_NAMES = {
  ollama: 'Ollama',
  gemini: 'Gemini',
  anthropic: 'Claude',
  openai_compatible: 'OpenAI API',
} as const;

function getLlmStatus(health: HealthResponse | null) {
  if (!health) return null;
  const llm = health.llm;
  const name = PROVIDER_NAMES[llm.provider] ?? 'LLM';
  if (!llm.reachable) {
    const missingKey = (llm.provider === 'gemini' || llm.provider === 'anthropic') && Boolean(llm.error?.toLowerCase().includes('not configured'));
    return {
      healthy: false, dot: 'bg-rose-500', pill: 'border-rose-200 bg-rose-50 text-rose-900 hover:bg-rose-100',
      label: missingKey ? `${name} key needed` : `${name} offline`, title: llm.error ?? `${name} unreachable`,
    };
  }
  if (!llm.model_available) {
    return {
      healthy: false, dot: 'bg-amber-500', pill: 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100',
      label: 'Model missing', title: `Connected to ${llm.target}, but '${llm.model}' is not available`,
    };
  }
  return {
    healthy: true, dot: 'bg-emerald-500', pill: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    label: llm.provider === 'ollama' ? llm.model : `${name} · ${llm.model}`, title: `${name} (${llm.model}) — Connected`,
  };
}

function HeaderNav({
  llmStatus,
  miseEnPlaceEnabled,
  onToggleMiseEnPlace,
  recipeActions,
  pathname,
}: {
  llmStatus: ReturnType<typeof getLlmStatus>;
  miseEnPlaceEnabled: boolean;
  onToggleMiseEnPlace: (v: boolean) => void;
  recipeActions: RecipeHeaderActions | null;
  pathname: string;
}) {
  const isImportPage = pathname === '/import';
  const isSettingsPage = pathname === '/settings';
  return (
    <nav className="flex items-center gap-1.5 sm:gap-2" aria-label="Main navigation">
      {llmStatus && !llmStatus.healthy && (
        <Link to="/settings" title={llmStatus.title} aria-label={`${llmStatus.label} — ${llmStatus.title}`} className={`inline-flex min-h-6 min-w-6 items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition focus-ring ${llmStatus.pill}`}>
          <span aria-hidden="true" className={`h-2 w-2 rounded-full ${llmStatus.dot}`} />
          <span className="hidden md:inline">{llmStatus.label}</span>
        </Link>
      )}

      <MiseEnPlaceToggle enabled={miseEnPlaceEnabled} onChange={onToggleMiseEnPlace} />

      {recipeActions ? (
        <Button color="sage" size="xs" onClick={recipeActions.onStartCooking} leftSection={miseEnPlaceEnabled ? <ChefHat className="h-4 w-4" aria-hidden="true" /> : <Flame className="h-4 w-4" aria-hidden="true" />}>
          <span className="hidden sm:inline">{miseEnPlaceEnabled ? 'Prepare & Cook' : 'Start Cooking'}</span>
          <span className="sm:hidden">Cook</span>
        </Button>
      ) : (
        <Button component={Link} to="/import" aria-current={isImportPage ? 'page' : undefined} color={isImportPage ? 'ink.9' : 'terracotta'} size="xs">
          <span className="inline-flex items-center gap-1.5">
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Add Recipe</span>
          </span>
        </Button>
      )}

      <Indicator
        disabled={!llmStatus}
        color={llmStatus?.healthy ? 'teal' : llmStatus?.dot.includes('amber') ? 'yellow' : 'red'}
        size={8}
        offset={5}
        withBorder
      >
        <ActionIcon
          component={Link}
          to="/settings"
          aria-current={isSettingsPage ? 'page' : undefined}
          aria-label={llmStatus ? `Settings (${llmStatus.title})` : 'Settings'}
          title={llmStatus ? `Settings · ${llmStatus.title}` : 'Settings'}
          variant={isSettingsPage ? 'filled' : 'default'}
          color={isSettingsPage ? 'ink.9' : undefined}
          size={36}
          radius="md"
        >
          <Settings className="h-4 w-4" aria-hidden="true" />
        </ActionIcon>
      </Indicator>
    </nav>
  );
}

function Layout({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const qc = useQueryClient();
  const prevLocRef = useRef({ pathname: location.pathname, search: location.search });
  const [miseEnPlaceEnabled, setMiseEnPlaceEnabled] = useMiseEnPlacePreference();
  const [recipeActions, setRecipeActions] = useState<RecipeHeaderActions | null>(null);

  const healthQuery = useQuery({
    queryKey: queryKeys.health,
    queryFn: ({ signal }) => api.health(signal),
    staleTime: 0,
    retry: false,
  });

  useEffect(() => {
    const prev = prevLocRef.current;
    const pathChanged = prev.pathname !== location.pathname;
    if (!pathChanged && prev.search === location.search) return;
    prevLocRef.current = { pathname: location.pathname, search: location.search };
    modals.closeAll();
    if (pathChanged) void qc.invalidateQueries({ queryKey: queryKeys.health });
  }, [location.pathname, location.search, qc]);

  const llmStatus = getLlmStatus(healthQuery.isError ? null : healthQuery.data ?? null);

  return (
    <RecipeHeaderContext.Provider value={setRecipeActions}>
      <div className="min-h-screen bg-cream">
        <header className="sticky top-0 z-30 border-b border-border-warm bg-cream/92 backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-2.5 sm:gap-3 sm:px-6">
            <Link to="/" aria-label="Cookerer — Cookbook home" className="group flex shrink-0 items-center gap-2.5 rounded-xl py-0.5 pr-1 transition focus-ring">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-terracotta text-white shadow-xs transition group-hover:bg-terracotta-dark">
                <ChefHat className="h-5 w-5" />
              </span>
              <span className="hidden font-display text-xl font-bold tracking-tight text-ink sm:inline">Cookerer</span>
            </Link>
            <HeaderNav
              llmStatus={llmStatus}
              miseEnPlaceEnabled={miseEnPlaceEnabled}
              onToggleMiseEnPlace={setMiseEnPlaceEnabled}
              recipeActions={recipeActions}
              pathname={location.pathname}
            />
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-7 sm:px-6">
          <RouteErrorBoundary resetKey={`${location.pathname}${location.search}`}>
            <Suspense fallback={<RouteFallback />}>{children}</Suspense>
          </RouteErrorBoundary>
        </main>
      </div>
    </RecipeHeaderContext.Provider>
  );
}

function NotFoundPage() {
  return (
    <Paper withBorder p="xl" className="mx-auto max-w-md text-center">
      <h1 className="font-display text-2xl font-semibold text-ink">Page not found</h1>
      <p className="mt-2 text-sm text-ink-muted">The page you requested does not exist.</p>
      <Button component={Link} to="/" className="mt-4">Back to Cookbook</Button>
    </Paper>
  );
}

function RouteFallback() {
  return (
    <div className="space-y-4">
      <Skeleton height={40} width={224} radius="md" />
      <Skeleton height={288} radius="lg" />
    </div>
  );
}

class RouteErrorBoundary extends Component<{ children: ReactNode; resetKey: string }, { hasError: boolean }> {
  override state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Route rendering failed:', error, info.componentStack);
  }

  override componentDidUpdate(prevProps: { resetKey: string }) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  override render() {
    if (this.state.hasError) {
      return (
        <Paper withBorder p="xl" className="mx-auto max-w-md border-border-warm text-center">
          <h1 className="font-display text-2xl font-semibold text-ink">Couldn&apos;t load this page</h1>
          <p className="mt-2 text-sm text-ink-muted">
            A network glitch or app update interrupted loading. Reload to get the latest version.
          </p>
          <Button className="mt-4" onClick={() => window.location.reload()}>
            Reload Page
          </Button>
        </Paper>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver} forceColorScheme="light">
      <ModalsProvider>
        <QueryClientProvider client={queryClient}>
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
        </QueryClientProvider>
      </ModalsProvider>
    </MantineProvider>
  );
}
