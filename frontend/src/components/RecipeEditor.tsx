import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { IngredientItem, PrepTaskItem, RecipeData, StepItem } from '../types/recipe';

interface RecipeEditorProps {
  initialData: RecipeData;
  submitLabel: string;
  submitting?: boolean;
  showVersionFields?: boolean;
  initialLabel?: string;
  initialChangeSummary?: string;
  onSubmit: (payload: {
    data: RecipeData;
    label: string;
    changeSummary: string;
  }) => Promise<void> | void;
  onCancel?: () => void;
}

export function RecipeEditor({
  initialData,
  submitLabel,
  submitting = false,
  showVersionFields = false,
  initialLabel = '',
  initialChangeSummary = '',
  onSubmit,
  onCancel,
}: RecipeEditorProps) {
  const [title, setTitle] = useState(initialData.title);
  const [description, setDescription] = useState(initialData.description);
  const [servings, setServings] = useState(initialData.servings);
  const [prepTime, setPrepTime] = useState(
    initialData.prep_time_minutes != null ? String(initialData.prep_time_minutes) : ''
  );
  const [cookTime, setCookTime] = useState(
    initialData.cook_time_minutes != null ? String(initialData.cook_time_minutes) : ''
  );
  const [tagsText, setTagsText] = useState(initialData.tags.join(', '));
  const [ingredients, setIngredients] = useState<IngredientItem[]>(
    initialData.ingredients.length > 0
      ? initialData.ingredients
      : [{ id: '', item: '', amount: '', unit: '', notes: '', group: '' }]
  );
  const [prepTasks, setPrepTasks] = useState<PrepTaskItem[]>(initialData.prep_tasks);
  const [steps, setSteps] = useState<StepItem[]>(
    initialData.steps.length > 0 ? initialData.steps : [{ id: '', text: '', timer_minutes: null }]
  );

  const [label, setLabel] = useState(initialLabel);
  const [changeSummary, setChangeSummary] = useState(initialChangeSummary);
  const [error, setError] = useState<string | null>(null);

  const updateIngredient = (idx: number, patch: Partial<IngredientItem>) => {
    setIngredients((prev) => prev.map((ing, i) => (i === idx ? { ...ing, ...patch } : ing)));
  };

  const updatePrepTask = (idx: number, text: string) => {
    setPrepTasks((prev) => prev.map((p, i) => (i === idx ? { ...p, text } : p)));
  };

  const updateStep = (idx: number, patch: Partial<StepItem>) => {
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!title.trim()) {
      setError('Recipe title is required.');
      return;
    }

    const cleanIngredients = ingredients.filter((i) => i.item.trim().length > 0);
    const cleanPrep = prepTasks.filter((p) => p.text.trim().length > 0);
    const cleanSteps = steps.filter((s) => s.text.trim().length > 0);

    const data: RecipeData = {
      title: title.trim(),
      description: description.trim(),
      servings: servings.trim(),
      prep_time_minutes: prepTime.trim() ? Math.max(0, parseInt(prepTime, 10) || 0) : null,
      cook_time_minutes: cookTime.trim() ? Math.max(0, parseInt(cookTime, 10) || 0) : null,
      tags: tagsText
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
      ingredients: cleanIngredients,
      prep_tasks: cleanPrep,
      steps: cleanSteps,
    };

    try {
      await onSubmit({ data, label: label.trim(), changeSummary: changeSummary.trim() });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save recipe.');
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {showVersionFields && (
        <div className="grid gap-4 rounded-2xl border border-[#C8553D]/25 bg-[#FDF1EE]/60 p-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
              Version Label (optional)
            </label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. More garlic & chili oil"
              className="mt-1 w-full rounded-lg border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
              What changed & why?
            </label>
            <input
              type="text"
              value={changeSummary}
              onChange={(e) => setChangeSummary(e.target.value)}
              placeholder="e.g. Doubled garlic based on v1 note, simmered 10m longer"
              className="mt-1 w-full rounded-lg border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
            />
          </div>
        </div>
      )}

      {/* Metadata */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
            Title
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Spicy Chili Garlic Noodles"
            className="mt-1 w-full rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2.5 text-base font-medium focus:border-[#C8553D] focus:outline-none"
            required
          />
        </div>

        <div className="sm:col-span-2">
          <label className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
            Short Description
          </label>
          <textarea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Quick weeknight noodles with aromatic chili oil..."
            className="mt-1 w-full rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-3 gap-3 sm:col-span-2">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
              Servings
            </label>
            <input
              type="text"
              value={servings}
              onChange={(e) => setServings(e.target.value)}
              placeholder="2-4"
              className="mt-1 w-full rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
              Prep (min)
            </label>
            <input
              type="number"
              min={0}
              value={prepTime}
              onChange={(e) => setPrepTime(e.target.value)}
              placeholder="15"
              className="mt-1 w-full rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
              Cook (min)
            </label>
            <input
              type="number"
              min={0}
              value={cookTime}
              onChange={(e) => setCookTime(e.target.value)}
              placeholder="20"
              className="mt-1 w-full rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
            />
          </div>
        </div>

        <div className="sm:col-span-2">
          <label className="block text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
            Tags (comma separated)
          </label>
          <input
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="noodles, spicy, weeknight"
            className="mt-1 w-full rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2 text-sm focus:border-[#C8553D] focus:outline-none"
          />
        </div>
      </div>

      {/* Ingredients */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-lg font-semibold text-[#1F1B18]">Ingredients</h3>
          <button
            type="button"
            onClick={() =>
              setIngredients((prev) => [
                ...prev,
                { id: '', item: '', amount: '', unit: '', notes: '', group: '' },
              ])
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1 text-xs font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
          >
            <Plus className="h-3.5 w-3.5" /> Add Ingredient
          </button>
        </div>

        <div className="space-y-2">
          {ingredients.map((ing, idx) => (
            <div
              key={ing.id || `new-ing-${idx}`}
              className="grid grid-cols-12 gap-2 rounded-xl border border-[#E5DDD2] bg-white p-2.5"
            >
              <input
                type="text"
                value={ing.amount}
                onChange={(e) => updateIngredient(idx, { amount: e.target.value })}
                placeholder="Amt"
                className="col-span-3 sm:col-span-2 rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none"
              />
              <input
                type="text"
                value={ing.unit}
                onChange={(e) => updateIngredient(idx, { unit: e.target.value })}
                placeholder="Unit"
                className="col-span-3 sm:col-span-2 rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none"
              />
              <input
                type="text"
                value={ing.item}
                onChange={(e) => updateIngredient(idx, { item: e.target.value })}
                placeholder="Ingredient name"
                className="col-span-6 sm:col-span-3 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1.5 text-sm font-medium focus:border-[#C8553D] focus:outline-none"
              />
              <input
                type="text"
                value={ing.notes}
                onChange={(e) => updateIngredient(idx, { notes: e.target.value })}
                placeholder="Prep note (minced...)"
                className="col-span-6 sm:col-span-2 rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none"
              />
              <input
                type="text"
                value={ing.group}
                onChange={(e) => updateIngredient(idx, { group: e.target.value })}
                placeholder="Group"
                className="col-span-4 sm:col-span-2 rounded-lg border border-[#E5DDD2] bg-[#FAF7F2] px-2.5 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setIngredients((prev) => prev.filter((_, i) => i !== idx))}
                className="col-span-2 sm:col-span-1 flex items-center justify-center rounded-lg text-[#6B6056] hover:bg-rose-50 hover:text-rose-700"
                title="Remove ingredient"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Mise en Place */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-display text-lg font-semibold text-[#1F1B18]">
              Mise en Place (Prep Tasks)
            </h3>
            <p className="text-xs text-[#6B6056]">
              Chopping, measuring, marinating, and preheating steps to finish before cooking.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              setPrepTasks((prev) => [...prev, { id: '', text: '', ingredient_ids: [] }])
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[#3D6B56]/30 bg-[#EFF5F2] px-2.5 py-1 text-xs font-medium text-[#2E5443] hover:bg-[#E2EDE8]"
          >
            <Plus className="h-3.5 w-3.5" /> Add Prep Task
          </button>
        </div>

        {prepTasks.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[#E5DDD2] px-4 py-3 text-xs text-[#6B6056]">
            No explicit prep tasks yet — you can add them here or generate them with AI inside the
            recipe.
          </p>
        ) : (
          <div className="space-y-2">
            {prepTasks.map((task, idx) => (
              <div
                key={task.id || `new-prep-${idx}`}
                className="flex items-center gap-2 rounded-xl border border-[#E5DDD2] bg-white p-2.5"
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#EFF5F2] font-mono text-xs text-[#3D6B56]">
                  {idx + 1}
                </span>
                <input
                  type="text"
                  value={task.text}
                  onChange={(e) => updatePrepTask(idx, e.target.value)}
                  placeholder="e.g. Finely mince 4 cloves of garlic and whisk sauce in a small bowl"
                  className="flex-1 rounded-lg border border-[#E5DDD2] px-3 py-1.5 text-sm focus:border-[#3D6B56] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setPrepTasks((prev) => prev.filter((_, i) => i !== idx))}
                  className="rounded-lg p-1.5 text-[#6B6056] hover:bg-rose-50 hover:text-rose-700"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Steps */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-lg font-semibold text-[#1F1B18]">Steps</h3>
          <button
            type="button"
            onClick={() => setSteps((prev) => [...prev, { id: '', text: '', timer_minutes: null }])}
            className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2.5 py-1 text-xs font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
          >
            <Plus className="h-3.5 w-3.5" /> Add Step
          </button>
        </div>

        <div className="space-y-2">
          {steps.map((step, idx) => (
            <div
              key={step.id || `new-step-${idx}`}
              className="flex items-start gap-2.5 rounded-xl border border-[#E5DDD2] bg-white p-3"
            >
              <span className="mt-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#F2ECE3] font-mono text-xs font-semibold text-[#1F1B18]">
                {idx + 1}
              </span>
              <div className="flex-1 space-y-2">
                <textarea
                  rows={2}
                  value={step.text}
                  onChange={(e) => updateStep(idx, { text: e.target.value })}
                  placeholder="Describe this cooking step..."
                  className="w-full rounded-lg border border-[#E5DDD2] px-3 py-1.5 text-sm focus:border-[#C8553D] focus:outline-none"
                />
                <div className="flex items-center gap-2 text-xs text-[#6B6056]">
                  <span>Timer (optional min):</span>
                  <input
                    type="number"
                    min={0}
                    value={step.timer_minutes ?? ''}
                    onChange={(e) =>
                      updateStep(idx, {
                        timer_minutes: e.target.value ? Math.max(0, parseInt(e.target.value, 10) || 0) : null,
                      })
                    }
                    placeholder="—"
                    className="w-20 rounded-md border border-[#E5DDD2] bg-[#FAF7F2] px-2 py-1 text-xs focus:border-[#C8553D] focus:outline-none"
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSteps((prev) => prev.filter((_, i) => i !== idx))}
                className="mt-1 rounded-lg p-1.5 text-[#6B6056] hover:bg-rose-50 hover:text-rose-700"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center justify-end gap-3 border-t border-[#E5DDD2] pt-4">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-[#E5DDD2] bg-white px-4 py-2 text-sm font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
          >
            Cancel
          </button>
        )}
        <button
          type="submit"
          disabled={submitting}
          className="rounded-xl bg-[#C8553D] px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#A9422D] disabled:opacity-50"
        >
          {submitting ? 'Saving...' : submitLabel}
        </button>
      </div>
    </form>
  );
}
