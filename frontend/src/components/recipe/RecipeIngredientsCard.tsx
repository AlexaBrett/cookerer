import { Clock, ExternalLink, Users } from 'lucide-react';
import type { IngredientItem, RecipeData } from '../../types/recipe';
import type { IngredientBowlBadge } from '../../utils/prepBowls';
import { BowlPill, Card } from '../ui';

export function RecipeMetadataBar({ data, safeSourceUrl }: { data: RecipeData; safeSourceUrl: string | null }) {
  const hasMetadata = Boolean(data.servings || data.prep_time_minutes != null || data.cook_time_minutes != null || safeSourceUrl);
  if (!hasMetadata) return null;

  return (
    <Card padding="none" className="flex flex-wrap items-center gap-4 px-5 py-3.5 text-sm">
      {data.servings && (
        <span className="inline-flex items-center gap-1.5 text-ink">
          <Users className="h-4 w-4 text-terracotta" />
          <strong>{data.servings}</strong>
        </span>
      )}
      {data.prep_time_minutes != null && (
        <span className="inline-flex items-center gap-1.5 text-ink">
          <Clock className="h-4 w-4 text-sage" />
          Prep: <strong>{data.prep_time_minutes}m</strong>
        </span>
      )}
      {data.cook_time_minutes != null && (
        <span className="inline-flex items-center gap-1.5 text-ink">
          <Clock className="h-4 w-4 text-terracotta" />
          Cook: <strong>{data.cook_time_minutes}m</strong>
        </span>
      )}
      {safeSourceUrl && (
        <a
          href={safeSourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-terracotta hover:underline"
        >
          Source <ExternalLink className="h-3 w-3" />
        </a>
      )}
    </Card>
  );
}

interface RecipeIngredientsCardProps {
  totalCount: number;
  groupedIngredients: [string, IngredientItem[]][];
  ingredientBowls: Map<string, IngredientBowlBadge[]>;
  miseEnPlaceEnabled: boolean;
}

export function RecipeIngredientsCard({
  totalCount, groupedIngredients, ingredientBowls, miseEnPlaceEnabled,
}: RecipeIngredientsCardProps) {
  return (
    <Card as="section" padding="lg" className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-xl font-semibold text-ink">Ingredients</h2>
        <span className="font-mono text-xs text-ink-muted">{totalCount} items</span>
      </div>
      {groupedIngredients.map(([group, items]) => (
        <div key={group} className="space-y-2">
          {groupedIngredients.length > 1 && (
            <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">{group}</h3>
          )}
          <ul className="divide-y divide-sand">
            {items.map((ing) => {
              const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
              const bowls = ingredientBowls.get(ing.id) ?? [];
              return (
                <li key={ing.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span>
                      {qty && <strong className="font-semibold text-ink">{qty} </strong>}
                      <span className="text-ink">{ing.item}</span>
                    </span>
                    {miseEnPlaceEnabled && bowls.map((b) => (
                      <BowlPill key={b.key} name={b.name} bowlLetter={b.bowlLetter} theme={b.theme} />
                    ))}
                  </span>
                  {ing.notes && <span className="text-right text-xs italic text-ink-muted">{ing.notes}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </Card>
  );
}
