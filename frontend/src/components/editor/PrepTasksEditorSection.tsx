import { useId, useMemo } from 'react';
import { useFieldArray, type Control, type UseFormGetValues, type UseFormRegister, type UseFormSetValue } from 'react-hook-form';
import { Plus, Trash2 } from 'lucide-react';
import type { PrepBowlColor, PrepTaskItem } from '../../types/recipe';
import { BOWL_COLOR_ORDER, BOWL_THEMES, SUGGESTED_BOWL_NAMES, getBowlTheme, normBowlKey } from '../../utils/prepBowls';
import { Button } from '../ui';
import type { RecipeEditorFormValues } from './recipeEditorHelpers';

export function PrepTasksEditorSection({
  control, register, getValues, setValue, prepTasks,
}: {
  control: Control<RecipeEditorFormValues>;
  register: UseFormRegister<RecipeEditorFormValues>;
  getValues: UseFormGetValues<RecipeEditorFormValues>;
  setValue: UseFormSetValue<RecipeEditorFormValues>;
  prepTasks: PrepTaskItem[];
}) {
  const bowlSuggestionsId = useId();
  const { fields, append, remove } = useFieldArray({ control, name: 'prepTasks', keyName: '_key' });

  const bowlNameSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const raw of [...prepTasks.map((p) => p.bowl?.trim() ?? ''), ...SUGGESTED_BOWL_NAMES]) {
      if (raw && !seen.has(raw.toLowerCase())) { seen.add(raw.toLowerCase()); list.push(raw); }
    }
    return list;
  }, [prepTasks]);

  const syncBowlOnNameChange = (idx: number, rawBowl: string) => {
    const key = normBowlKey(rawBowl);
    if (!key) { setValue(`prepTasks.${idx}.bowl_color`, ''); return; }
    const match = getValues('prepTasks').find((o, i) => i !== idx && normBowlKey(o.bowl) === key && o.bowl_color);
    if (match?.bowl_color) setValue(`prepTasks.${idx}.bowl_color`, match.bowl_color);
  };

  const syncBowlColor = (idx: number, nextColor: PrepBowlColor) => {
    const all = getValues('prepTasks');
    const bowlKey = normBowlKey(all[idx]?.bowl);
    setValue(`prepTasks.${idx}.bowl_color`, nextColor);
    if (!bowlKey) return;
    all.forEach((p, i) => {
      if (i !== idx && normBowlKey(p.bowl) === bowlKey) setValue(`prepTasks.${i}.bowl_color`, nextColor);
    });
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="font-display text-lg font-semibold text-ink">Prepare First (Prep Bowls)</h3>
          <p className="text-xs text-ink-muted">Chopping, measuring, marinating, and preheating steps to finish before cooking.</p>
        </div>
        <Button variant="softSage" size="xs" onClick={() => append({ id: '', text: '', ingredient_ids: [], bowl: '', bowl_color: '' })} icon={<Plus className="h-3.5 w-3.5" />}>
          Add Prep Task
        </Button>
      </div>
      <datalist id={bowlSuggestionsId}>{bowlNameSuggestions.map((b) => <option key={b} value={b} />)}</datalist>

      {fields.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border-warm bg-white px-4 py-3 text-xs text-ink-muted">
          No explicit prep tasks yet — you can add them here or generate color-coded prep bowls with AI inside the recipe.
        </p>
      ) : (
        <div className="space-y-2.5">
          {fields.map((field, idx) => {
            const task = prepTasks[idx];
            const hasBowl = Boolean(task?.bowl?.trim());
            const activeTheme = hasBowl && task?.bowl_color ? getBowlTheme(task.bowl_color) : null;
            return (
              <div key={field._key} className={`space-y-2 rounded-xl border bg-white p-3 ${activeTheme ? activeTheme.cardBorder : 'border-border-warm'}`}>
                <div className="flex items-center gap-2">
                  <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-xs ${activeTheme ? `${activeTheme.headerBg} ${activeTheme.headerText}` : 'bg-sage-soft text-sage'}`}>{idx + 1}</span>
                  <input
                    type="text" aria-label={`Prep task ${idx + 1}`}
                    placeholder="e.g. Finely mince 4 cloves of garlic and measure spices"
                    className="min-w-0 flex-1 rounded-lg border border-border-warm px-3 py-1.5 text-sm focus:border-terracotta focus:outline-none"
                    {...register(`prepTasks.${idx}.text`)}
                  />
                  <Button
                    variant="ghostDanger"
                    size="iconSm"
                    onClick={() => remove(idx)}
                    title="Remove prep task"
                    aria-label={`Remove prep task ${idx + 1}`}
                    icon={<Trash2 className="h-4 w-4" />}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2 pl-8">
                  <input
                    type="text" list={bowlSuggestionsId} maxLength={60} aria-label={`Prep bowl for task ${idx + 1}`}
                    placeholder="Prep bowl (e.g. Onion & Carrot, Whole Spices...)"
                    className="min-w-[160px] flex-1 rounded-lg border border-border-warm bg-cream px-2.5 py-1 text-xs focus:border-terracotta focus:bg-white focus:outline-none sm:max-w-xs"
                    {...register(`prepTasks.${idx}.bowl`, { onChange: (e) => syncBowlOnNameChange(idx, e.target.value) })}
                  />
                  <div role="group" aria-label={`Bowl color for prep task ${idx + 1}`} className="flex items-center gap-1">
                    {BOWL_COLOR_ORDER.map((colorId) => {
                      const swatchTheme = BOWL_THEMES[colorId];
                      const selected = hasBowl && task?.bowl_color === colorId;
                      return (
                        <button
                          key={colorId} type="button" disabled={!hasBowl} aria-label={`${swatchTheme.label} bowl color`} aria-pressed={selected}
                          title={hasBowl ? swatchTheme.label : 'Enter a bowl name to pick a color'}
                          onClick={() => syncBowlColor(idx, (selected ? '' : colorId) as PrepBowlColor)}
                          className={`flex h-5 w-5 items-center justify-center rounded-full transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-terracotta ${selected ? 'ring-2 ring-ink ring-offset-1' : hasBowl ? 'opacity-70 hover:opacity-100' : 'cursor-not-allowed opacity-30'}`}
                        >
                          <span className={`h-3.5 w-3.5 rounded-full ${swatchTheme.swatch}`} />
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
