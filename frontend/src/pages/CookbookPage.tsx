import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock, GitBranch, MessageSquareText, Plus, Search, Star, UtensilsCrossed } from 'lucide-react';
import { api } from '../api/client';
import type { RecipeListItemOut } from '../types/recipe';

export function CookbookPage() {
  const [recipes, setRecipes] = useState<RecipeListItemOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState('');

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        setLoading(true);
        const list = await api.listRecipes(query, selectedTag);
        if (active) {
          setRecipes(list);
          setError(null);
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load recipes');
      } finally {
        if (active) setLoading(false);
      }
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query, selectedTag]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of recipes) {
      for (const t of r.tags) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([t]) => t);
  }, [recipes]);

  return (
    <div className="space-y-6">
      {/* Hero & Search */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-[#1F1B18]">
            Your Cookbook
          </h1>
          <p className="mt-1 text-sm text-[#6B6056]">
            Save recipes from anywhere, iterate versions with diffs, and cook alongside your local
            LLM.
          </p>
        </div>
        <Link
          to="/import"
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#C8553D] px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#A9422D]"
        >
          <Plus className="h-4 w-4" /> Add Recipe
        </Link>
      </div>

      {/* Search & Tag Filter */}
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B6056]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by recipe title, ingredient, or tag..."
            className="w-full rounded-2xl border border-[#E5DDD2] bg-white py-3 pl-10 pr-4 text-sm shadow-2xs focus:border-[#C8553D] focus:outline-none"
          />
        </div>

        {allTags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedTag('')}
              className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                selectedTag === ''
                  ? 'bg-[#1F1B18] text-white'
                  : 'border border-[#E5DDD2] bg-white text-[#6B6056] hover:text-[#1F1B18]'
              }`}
            >
              All
            </button>
            {allTags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setSelectedTag((cur) => (cur === tag ? '' : tag))}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  selectedTag === tag
                    ? 'bg-[#C8553D] text-white'
                    : 'border border-[#E5DDD2] bg-white text-[#6B6056] hover:border-[#C8553D]/50 hover:text-[#1F1B18]'
                }`}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* Recipe Grid */}
      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-44 animate-pulse rounded-2xl border border-[#E5DDD2] bg-white/70 p-5"
            />
          ))}
        </div>
      ) : recipes.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-[#D8CEC0] bg-white/60 px-6 py-16 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FDF1EE] text-[#C8553D]">
            <UtensilsCrossed className="h-6 w-6" />
          </div>
          <h2 className="font-display text-xl font-semibold text-[#1F1B18]">
            {query || selectedTag ? 'No matching recipes' : 'Your recipe lab is empty'}
          </h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-[#6B6056]">
            {query || selectedTag
              ? 'Try clearing your search or tag filter.'
              : 'Paste an Instagram caption, food blog URL, or rough cooking notes — your local Ollama model will turn it into v1 with ingredients, steps, and mise en place.'}
          </p>
          {!query && !selectedTag && (
            <Link
              to="/import"
              className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#C8553D] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#A9422D]"
            >
              <Plus className="h-4 w-4" /> Import Your First Recipe
            </Link>
          )}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {recipes.map((recipe) => {
            const totalTime =
              (recipe.prep_time_minutes ?? 0) + (recipe.cook_time_minutes ?? 0);
            return (
              <Link
                key={recipe.id}
                to={`/recipes/${recipe.id}`}
                className="group flex flex-col justify-between rounded-2xl border border-[#E5DDD2] bg-white p-5 shadow-2xs transition hover:-translate-y-0.5 hover:border-[#C8553D]/45 hover:shadow-md"
              >
                <div>
                  <div className="mb-2 flex items-start justify-between gap-2">
                    <h2 className="font-display text-lg font-semibold leading-snug text-[#1F1B18] group-hover:text-[#C8553D] transition">
                      {recipe.title}
                    </h2>
                    <span className="shrink-0 rounded-md bg-[#FAF7F2] px-2 py-0.5 font-mono text-xs font-semibold text-[#C8553D] border border-[#E5DDD2]">
                      v{recipe.current_version_number}
                    </span>
                  </div>

                  {recipe.description && (
                    <p className="line-clamp-2 text-sm text-[#6B6056]">{recipe.description}</p>
                  )}

                  {recipe.tags.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {recipe.tags.slice(0, 4).map((t) => (
                        <span
                          key={t}
                          className="rounded-full bg-[#FAF7F2] px-2.5 py-0.5 text-[11px] font-medium text-[#6B6056]"
                        >
                          #{t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#F2ECE3] pt-3 text-xs text-[#6B6056]">
                  <div className="flex items-center gap-3">
                    {totalTime > 0 && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5" />
                        {totalTime}m
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <GitBranch className="h-3.5 w-3.5" />
                      {recipe.versions_count} {recipe.versions_count === 1 ? 'ver' : 'vers'}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <MessageSquareText className="h-3.5 w-3.5" />
                      {recipe.notes_count}
                    </span>
                  </div>

                  {recipe.latest_rating != null && (
                    <span className="inline-flex items-center gap-0.5 font-semibold text-amber-600">
                      <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
                      {recipe.latest_rating}/5
                    </span>
                  )}
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
