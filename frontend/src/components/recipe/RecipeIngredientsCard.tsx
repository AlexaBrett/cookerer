import { useState } from 'react';
import { ArrowLeftRight, ArrowUpDown, Clock, ExternalLink, RotateCcw, Users } from 'lucide-react';
import type { IngredientItem, RecipeData } from '../../types/recipe';
import type { IngredientBowlBadge } from '../../utils/prepBowls';
import { formatScaleFactor, isScaled } from '../../utils/recipeScaler';
import { KitchenToolsPanel } from '../cook/KitchenToolsPanel';
import { Badge, BowlPill, Button, Card } from '../ui';
import { RecipeScaleControls } from './RecipeScaleControls';

interface RecipeMetadataBarProps {
  data: RecipeData;
  baseServingsText?: string;
  scaleFactor: number;
  onResetScale: () => void;
  safeSourceUrl: string | null;
}

export function RecipeMetadataBar({
  data, baseServingsText, scaleFactor, onResetScale, safeSourceUrl,
}: RecipeMetadataBarProps) {
  const scaled = isScaled(scaleFactor);
  const hasMetadata = Boolean(data.servings || scaled || data.prep_time_minutes != null || data.cook_time_minutes != null || safeSourceUrl);
  if (!hasMetadata) return null;

  return (
    <Card padding="none" className="flex flex-wrap items-center gap-4 px-5 py-3.5 text-sm">
      {data.servings && (
        <span className="inline-flex items-center gap-1.5 text-ink">
          <Users className="h-4 w-4 text-terracotta" />
          <strong className={scaled ? 'text-terracotta-dark' : undefined}>{data.servings}</strong>
          {scaled && baseServingsText && baseServingsText !== data.servings && (
            <span className="text-xs text-ink-muted">(base: {baseServingsText})</span>
          )}
        </span>
      )}
      {scaled && (
        <span className="inline-flex items-center gap-1.5">
          <Badge tone="terracotta" mono>{formatScaleFactor(scaleFactor)} scaled</Badge>
          <button
            type="button"
            onClick={onResetScale}
            className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted hover:text-ink"
            title="Reset to original 1× recipe"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" /> Reset
          </button>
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
  ingredients: IngredientItem[];
  baseServings?: string;
  scaleFactor: number;
  onScaleChange: (factor: number) => void;
  totalCount: number;
  groupedIngredients: [string, IngredientItem[]][];
  ingredientBowls: Map<string, IngredientBowlBadge[]>;
  miseEnPlaceEnabled: boolean;
  onDraftScaled?: (instruction: string) => void;
}

type IngredientToolPanel = 'scale' | 'convert' | null;

function resolveScaleButtonVariant(open: boolean, scaled: boolean) {
  if (open) return 'softSage' as const;
  return scaled ? 'softTerracotta' as const : 'secondary' as const;
}

export function RecipeIngredientsCard({
  ingredients, baseServings, scaleFactor, onScaleChange, totalCount,
  groupedIngredients, ingredientBowls, miseEnPlaceEnabled, onDraftScaled,
}: RecipeIngredientsCardProps) {
  const [openTool, setOpenTool] = useState<IngredientToolPanel>(null);
  const scaled = isScaled(scaleFactor);
  const toggleTool = (tool: Exclude<IngredientToolPanel, null>) => setOpenTool((cur) => (cur === tool ? null : tool));

  return (
    <Card as="section" padding="lg" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2.5">
          <h2 className="font-display text-xl font-semibold text-ink">Ingredients</h2>
          <span className="font-mono text-xs text-ink-muted">{totalCount} items</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant={resolveScaleButtonVariant(openTool === 'scale', scaled)}
            size="xs"
            aria-expanded={openTool === 'scale'}
            onClick={() => toggleTool('scale')}
            icon={<ArrowUpDown className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            {scaled ? `Scale · ${formatScaleFactor(scaleFactor)}` : 'Scale'}
          </Button>
          <Button
            variant={openTool === 'convert' ? 'softSage' : 'secondary'}
            size="xs"
            aria-expanded={openTool === 'convert'}
            onClick={() => toggleTool('convert')}
            icon={<ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Unit Converter
          </Button>
        </div>
      </div>

      {openTool === 'scale' && (
        <RecipeScaleControls
          servings={baseServings}
          scaleFactor={scaleFactor}
          onScaleChange={onScaleChange}
          onDraftScaled={onDraftScaled}
        />
      )}

      {openTool === 'convert' && (
        <KitchenToolsPanel
          ingredients={ingredients}
          servings={baseServings}
          hideScaleTab
          onClose={() => setOpenTool(null)}
        />
      )}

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
                      {qty && <strong className={`font-semibold ${scaled ? 'text-terracotta-dark' : 'text-ink'}`}>{qty} </strong>}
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
