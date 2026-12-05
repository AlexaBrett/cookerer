import { useEffect, useState } from 'react';
import { BrowserRouter, Link, Route, Routes, useLocation } from 'react-router-dom';
import { BookOpen, ChefHat, Plus, Settings } from 'lucide-react';
import { api } from './api/client';
import { CookbookPage } from './pages/CookbookPage';
import { ImportRecipePage } from './pages/ImportRecipePage';
import { RecipeDetailPage } from './pages/RecipeDetailPage';
import { SettingsPage } from './pages/SettingsPage';
import type { HealthResponse } from './types/recipe';

function Layout({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const [health, setHealth] = useState<HealthResponse | null>(null);

  useEffect(() => {
    api.health().then(setHealth).catch(() => setHealth(null));
  }, [location.pathname]);

  const navLinkClass = (path: string) =>
    `inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-medium transition ${
      location.pathname === path
        ? 'bg-[#1F1B18] text-white'
        : 'text-[#6B6056] hover:bg-[#F2ECE3] hover:text-[#1F1B18]'
    }`;

  return (
    <div className="min-h-screen bg-[#FAF7F2]">
      <header className="sticky top-0 z-30 border-b border-[#E5DDD2] bg-[#FAF7F2]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#C8553D] text-white shadow-xs">
              <ChefHat className="h-5 w-5" />
            </span>
            <div>
              <span className="font-display text-xl font-bold tracking-tight text-[#1F1B18]">
                Cookerer
              </span>
            </div>
          </Link>

          <nav className="flex items-center gap-1.5">
            <Link to="/" className={navLinkClass('/')}>
              <BookOpen className="h-4 w-4" />
              <span className="hidden sm:inline">Cookbook</span>
            </Link>
            <Link to="/import" className={navLinkClass('/import')}>
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">Add Recipe</span>
            </Link>
            <Link to="/settings" className={navLinkClass('/settings')}>
              <Settings className="h-4 w-4" />
              <span className="hidden sm:inline">Settings</span>
            </Link>

            {health && (
              <Link
                to="/settings"
                className={`ml-1 hidden md:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] ${
                  health.ollama.reachable
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-amber-200 bg-amber-50 text-amber-900'
                }`}
                title={
                  health.ollama.reachable
                    ? `Connected to ${health.ollama.base_url}`
                    : health.ollama.error ?? 'Ollama unreachable'
                }
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    health.ollama.reachable ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
                {health.ollama.reachable ? health.ollama.model : 'Ollama offline'}
              </Link>
            )}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-7 sm:px-6">{children}</main>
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
        </Routes>
      </Layout>
    </BrowserRouter>
  );
}
