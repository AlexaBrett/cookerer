import { useFieldArray, type Control, type UseFormRegister } from 'react-hook-form';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '../ui';
import { parseOptionalStepTimer, type RecipeEditorFormValues } from './recipeEditorHelpers';

export function StepListEditor({
  heading, itemLabelPrefix, placeholder, name, control, register,
}: {
  heading: string; itemLabelPrefix: string; placeholder: string;
  name: 'steps' | 'cookbookSteps';
  control: Control<RecipeEditorFormValues>;
  register: UseFormRegister<RecipeEditorFormValues>;
}) {
  const { fields, append, remove } = useFieldArray({ control, name, keyName: '_key' });
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <h3 className="font-display text-lg font-semibold text-ink">{heading}</h3>
        <Button variant="secondary" size="xs" onClick={() => append({ id: '', text: '', timer_minutes: null })} icon={<Plus className="h-3.5 w-3.5" />}>
          Add Step
        </Button>
      </div>
      <div className="space-y-2">
        {fields.map((field, idx) => (
          <div key={field._key} className="flex items-start gap-2.5 rounded-xl border border-border-warm bg-white p-3">
            <span className="mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-sand font-mono text-xs font-semibold text-ink">{idx + 1}</span>
            <div className="flex-1 space-y-2">
              <textarea
                rows={2} aria-label={`${itemLabelPrefix} ${idx + 1}`} placeholder={placeholder}
                className="w-full rounded-lg border border-border-warm px-3 py-1.5 text-sm focus:border-terracotta focus:outline-none"
                {...register(`${name}.${idx}.text`)}
              />
              <div className="flex items-center gap-2 text-xs text-ink-muted">
                <span>Timer (optional min):</span>
                <input
                  type="number" min={0} step="any" aria-label={`${itemLabelPrefix} ${idx + 1} timer in minutes`} placeholder="—"
                  className="w-20 rounded-md border border-border-warm bg-cream px-2 py-1 text-xs focus:border-terracotta focus:outline-none"
                  {...register(`${name}.${idx}.timer_minutes`, {
                    setValueAs: parseOptionalStepTimer,
                  })}
                />
              </div>
            </div>
            <Button
              variant="ghostDanger"
              size="iconSm"
              className="mt-1"
              onClick={() => remove(idx)}
              title="Remove step"
              aria-label={`Remove ${itemLabelPrefix.toLowerCase()} ${idx + 1}`}
              icon={<Trash2 className="h-4 w-4" />}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
