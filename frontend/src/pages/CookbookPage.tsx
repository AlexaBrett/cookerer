import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Clock, GitBranch, MessageSquareText, Plus, Search, Star, UtensilsCrossed, X } from 'lucide-react';
import { api } from '../api/client';
import { queryKeys } from '../api/queryClient';
import { Alert, Badge, Button, buttonClasses, Card } from '../components/ui';
import { errMsg } from '../utils/recipeHelpers';

export function CookbookPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const selectedTag = searchParams.get('tag') ?? '';

  const setSelectedTag = (next: string) => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (next) params.set('tag', next);
      else params.delete('tag');
      return params;
    }, { replace: true });
  };

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), query ? 150 : 0);
    return () => window.clearTimeout(timer);
  }, [query]);

  const trimmedQuery = debouncedQuery.trim();
  const { data: recipes = [], isPending, isFetching, error } = useQuery({
    queryKey: queryKeys.recipes(trimmedQuery, selectedTag),
    queryFn: ({ signal }) => api.listRecipes(trimmedQuery, selectedTag, signal),
    placeholderData: keepPreviousData,
  });

  const errorText = error ? errMsg(error, 'Failed to load recipes') : null;
  const hasFilters = Boolean(trimmedQuery || selectedTag);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-ink">Your Cookbook</h1>
          <p className="mt-1 text-sm text-ink-muted">Save recipes from anywhere, track versions with diffs, and cook with confidence.</p>
        </div>
        <Link to="/import" className={buttonClasses({ variant: 'primary', size: 'cta' })}>
          <Plus className="h-4 w-4" aria-hidden="true" /> Add Recipe
        </Link>
      </div>

      <div className="space-y-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden="true" />
          <input
            type="search" aria-label="Search recipes" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by recipe title, ingredient, or tag..."
            className="w-full rounded-2xl border border-border-warm bg-white py-3 pl-10 pr-4 text-sm shadow-2xs focus:border-terracotta focus:outline-none"
          />
        </div>
        {selectedTag && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-ink-muted">Filtered by tag:</span>
            <button
              type="button"
              onClick={() => setSelectedTag('')}
              className="inline-flex items-center gap-1 rounded-full border border-terracotta/30 bg-terracotta-soft px-2.5 py-0.5 font-medium text-terracotta-dark hover:bg-terracotta-tint focus-ring"
              aria-label={`Remove tag filter ${selectedTag}`}
            >
              #{selectedTag} <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {errorText && <Alert tone="error">{errorText}</Alert>}

      {isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((n) => <div key={n} className="h-44 animate-pulse rounded-2xl border border-border-warm bg-white/70 p-5" />)}
        </div>
      ) : recipes.length === 0 && !errorText ? (
        <Card tone="dashed" padding="lg" className="rounded-3xl py-16 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-terracotta-soft text-terracotta"><UtensilsCrossed className="h-6 w-6" aria-hidden="true" /></div>
          <h2 className="font-display text-xl font-semibold text-ink">{hasFilters ? 'No matching recipes' : 'Your recipe notebook is empty'}</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-ink-muted">
            {hasFilters ? 'No recipes match your current filter.' : 'Paste an Instagram caption, food blog URL, or rough cooking notes — your AI provider will turn it into v1 with ingredients, steps, and prep bowls.'}
          </p>
          {hasFilters ? (
            <Button variant="secondary" onClick={() => { setQuery(''); setSelectedTag(''); }} className="mt-5">Clear filters</Button>
          ) : (
            <Link to="/import" className={buttonClasses({ variant: 'primary', size: 'cta', className: 'mt-5' })}>
              <Plus className="h-4 w-4" aria-hidden="true" /> Import Your First Recipe
            </Link>
          )}
        </Card>
      ) : (
        <div className={`grid gap-4 transition-opacity sm:grid-cols-2 lg:grid-cols-3 ${isFetching ? 'opacity-60' : 'opacity-100'}`}>
          {recipes.map((recipe) => {
            const totalTime = (recipe.prep_time_minutes ?? 0) + (recipe.cook_time_minutes ?? 0);
            const showCover = Boolean(recipe.image_url && !failedImages[recipe.image_url]);
            return (
              <article key={recipe.id} className="group relative flex flex-col justify-between overflow-hidden rounded-2xl border border-border-warm bg-white shadow-2xs transition hover:-translate-y-0.5 hover:border-terracotta/45 hover:shadow-md">
                {showCover && recipe.image_url && (
                  <div className="relative h-40 w-full overflow-hidden bg-sand">
                    <img src={recipe.image_url} alt="" loading="lazy" onError={() => setFailedImages((prev) => (recipe.image_url ? { ...prev, [recipe.image_url]: true } : prev))} className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]" />
                    <Badge tone="terracotta" mono className="absolute right-3 top-3 border-white/60 bg-cream/90 shadow-xs backdrop-blur-xs">v{recipe.current_version_number}</Badge>
                  </div>
                )}
                <div className="flex flex-1 flex-col justify-between p-5">
                  <div>
                    <div className="mb-2 flex items-start justify-between gap-2">
                      <h2 className="font-display text-lg font-semibold leading-snug text-ink transition group-hover:text-terracotta">
                        <Link to={`/recipes/${recipe.id}`} className="rounded-sm focus-ring after:absolute after:inset-0">
                          {recipe.title}
                        </Link>
                      </h2>
                      {!showCover && <Badge tone="terracotta" mono className="shrink-0">v{recipe.current_version_number}</Badge>}
                    </div>
                    {recipe.description && <p className="line-clamp-2 text-sm text-ink-muted">{recipe.description}</p>}
                    {recipe.tags.length > 0 && (
                      <div className="relative z-10 mt-3 flex flex-wrap gap-1.5">
                        {recipe.tags.slice(0, 4).map((t) => (
                          <button
                            key={t}
                            type="button"
                            aria-pressed={selectedTag === t}
                            aria-label={`Filter by tag ${t}`}
                            onClick={() => setSelectedTag(selectedTag === t ? '' : t)}
                            className={`rounded-full px-2.5 py-0.5 text-2xs font-medium transition focus-ring ${
                              selectedTag === t
                                ? 'bg-terracotta text-white'
                                : 'bg-cream text-ink-muted hover:bg-terracotta-soft hover:text-terracotta-dark'
                            }`}
                          >
                            #{t}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-sand pt-3 text-xs text-ink-muted">
                    <div className="flex items-center gap-3">
                      {totalTime > 0 && <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" aria-hidden="true" /> {totalTime}m</span>}
                      <span className="inline-flex items-center gap-1"><GitBranch className="h-3.5 w-3.5" aria-hidden="true" /> {recipe.versions_count} {recipe.versions_count === 1 ? 'ver' : 'vers'}</span>
                      <span className="inline-flex items-center gap-1"><MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" /> {recipe.notes_count}</span>
                    </div>
                    {recipe.latest_rating != null && (
                      <span className="inline-flex items-center gap-0.5 font-semibold text-amber-600"><Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" aria-hidden="true" /> {recipe.latest_rating}/5</span>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
