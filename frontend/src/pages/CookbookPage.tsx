import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock, GitBranch, MessageSquareText, Plus, Search, Star, UtensilsCrossed } from 'lucide-react';
import { api } from '../api/client';
import type { RecipeListItemOut } from '../types/recipe';

export function CookbookPage() {
  const [recipes, setRecipes] = useState<RecipeListItemOut[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const isFirstMount = useRef(true);

  useEffect(() => {
    const controller = new AbortController();
    const delay = isFirstMount.current ? 0 : 150;
    isFirstMount.current = false;

    const timer = window.setTimeout(async () => {
      try {
        setFetching(true);
        const list = await api.listRecipes(query, '', controller.signal);
        if (controller.signal.aborted) return;
        setRecipes(list);
        setError(null);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Failed to load recipes');
      } finally {
        if (!controller.signal.aborted) {
          setInitialLoading(false);
          setFetching(false);
        }
      }
    }, delay);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query]);

  const hasFilters = Boolean(query.trim());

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

      {/* Search */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B6056]" />
        <input
          type="search"
          aria-label="Search recipes"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by recipe title, ingredient, or tag..."
          className="w-full rounded-2xl border border-[#E5DDD2] bg-white py-3 pl-10 pr-4 text-sm shadow-2xs focus:border-[#C8553D] focus:outline-none"
        />
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* Recipe Grid */}
      {initialLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-44 animate-pulse rounded-2xl border border-[#E5DDD2] bg-white/70 p-5"
            />
          ))}
        </div>
      ) : recipes.length === 0 && !error ? (
        <div className="rounded-3xl border border-dashed border-[#D8CEC0] bg-white/60 px-6 py-16 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FDF1EE] text-[#C8553D]">
            <UtensilsCrossed className="h-6 w-6" />
          </div>
          <h2 className="font-display text-xl font-semibold text-[#1F1B18]">
            {hasFilters ? 'No matching recipes' : 'Your recipe lab is empty'}
          </h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-[#6B6056]">
            {hasFilters
              ? 'No recipes match your current search.'
              : 'Paste an Instagram caption, food blog URL, or rough cooking notes — your AI provider will turn it into v1 with ingredients, steps, and prep bowls.'}
          </p>
          {hasFilters ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="mt-5 inline-flex items-center gap-2 rounded-xl border border-[#E5DDD2] bg-white px-4 py-2 text-sm font-semibold text-[#1F1B18] hover:bg-[#F2ECE3]"
            >
              Clear search
            </button>
          ) : (
            <Link
              to="/import"
              className="mt-5 inline-flex items-center gap-2 rounded-xl bg-[#C8553D] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#A9422D]"
            >
              <Plus className="h-4 w-4" /> Import Your First Recipe
            </Link>
          )}
        </div>
      ) : (
        <div
          className={`grid gap-4 transition-opacity sm:grid-cols-2 lg:grid-cols-3 ${
            fetching ? 'opacity-60' : 'opacity-100'
          }`}
        >
          {recipes.map((recipe) => {
            const totalTime =
              (recipe.prep_time_minutes ?? 0) + (recipe.cook_time_minutes ?? 0);
            const showCover = Boolean(recipe.image_url && !failedImages[recipe.image_url]);
            return (
              <Link
                key={recipe.id}
                to={`/recipes/${recipe.id}`}
                className="group flex flex-col justify-between overflow-hidden rounded-2xl border border-[#E5DDD2] bg-white shadow-2xs transition hover:-translate-y-0.5 hover:border-[#C8553D]/45 hover:shadow-md"
              >
                {showCover && recipe.image_url && (
                  <div className="relative h-40 w-full overflow-hidden bg-[#F2ECE3]">
                    <img
                      src={recipe.image_url}
                      alt=""
                      loading="lazy"
                      onError={() =>
                        setFailedImages((prev) =>
                          recipe.image_url ? { ...prev, [recipe.image_url]: true } : prev
                        )
                      }
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                    />
                    <span className="absolute right-3 top-3 rounded-md border border-white/60 bg-[#FAF7F2]/90 px-2 py-0.5 font-mono text-xs font-semibold text-[#C8553D] shadow-xs backdrop-blur-xs">
                      v{recipe.current_version_number}
                    </span>
                  </div>
                )}

                <div className="flex flex-1 flex-col justify-between p-5">
                  <div>
                    <div className="mb-2 flex items-start justify-between gap-2">
                      <h2 className="font-display text-lg font-semibold leading-snug text-[#1F1B18] transition group-hover:text-[#C8553D]">
                        {recipe.title}
                      </h2>
                      {!showCover && (
                        <span className="shrink-0 rounded-md border border-[#E5DDD2] bg-[#FAF7F2] px-2 py-0.5 font-mono text-xs font-semibold text-[#C8553D]">
                          v{recipe.current_version_number}
                        </span>
                      )}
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
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
