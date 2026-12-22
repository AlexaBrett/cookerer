import { useFieldArray, type Control, type UseFormRegister } from 'react-hook-form';
import { ActionIcon, Button } from '@mantine/core';
import { Plus, Trash2 } from 'lucide-react';
import type { IngredientItem } from '../../types/recipe';
import type { RecipeEditorFormValues } from './recipeEditorHelpers';

const ING_COLS = [
  { field: 'amount', label: 'Amount', placeholder: 'Amt', cls: 'col-span-3 sm:col-span-2 bg-cream' },
  { field: 'unit', label: 'Unit', placeholder: 'Unit', cls: 'col-span-3 sm:col-span-2 bg-cream' },
  { field: 'item', label: 'Ingredient name', placeholder: 'Ingredient name', cls: 'col-span-6 sm:col-span-3 bg-white font-medium' },
  { field: 'notes', label: 'Prep notes', placeholder: 'Prep note (minced...)', cls: 'col-span-6 sm:col-span-2 bg-cream' },
  { field: 'group', label: 'Ingredient group', placeholder: 'Group', cls: 'col-span-4 sm:col-span-2 bg-cream' },
] as const;

export function IngredientsEditorSection({
  control, register, ingredients,
}: {
  control: Control<RecipeEditorFormValues>;
  register: UseFormRegister<RecipeEditorFormValues>;
  ingredients: IngredientItem[];
}) {
  const { fields, append, remove } = useFieldArray({ control, name: 'ingredients', keyName: '_key' });
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <h3 className="font-display text-lg font-semibold text-ink">Ingredients</h3>
        <Button variant="default" size="compact-xs" onClick={() => append({ id: '', item: '', amount: '', unit: '', notes: '', group: '' })} leftSection={<Plus className="h-3.5 w-3.5" />}>
          Add Ingredient
        </Button>
      </div>
      <div className="space-y-2">
        {fields.map((field, idx) => (
          <div key={field._key} className="grid grid-cols-12 gap-2 rounded-xl border border-border-warm bg-white p-2.5">
            {ING_COLS.map((col) => (
              <input
                key={col.field} type="text" aria-label={col.label} placeholder={col.placeholder}
                className={`${col.cls} rounded-lg border border-border-warm px-2.5 py-1.5 text-sm focus:border-terracotta focus:outline-none`}
                {...register(`ingredients.${idx}.${col.field}`)}
              />
            ))}
            <ActionIcon
              variant="subtle"
              color="red"
              size="sm"
              className="col-span-2 self-center justify-self-center sm:col-span-1"
              onClick={() => remove(idx)}
              title="Remove ingredient"
              aria-label={`Remove ${ingredients[idx]?.item || 'ingredient'}`}
            >
              <Trash2 className="h-4 w-4" />
            </ActionIcon>
          </div>
        ))}
      </div>
    </div>
  );
}
