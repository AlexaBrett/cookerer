import type { IngredientItem, RecipeDiff, StepDiff } from '../types/recipe';

const MAX_INGREDIENT_BULLETS = 6;
const fmtQty = (ing: IngredientItem) => [ing.amount, ing.unit].filter(Boolean).join(' ').trim() || 'to taste';
const fmtIngLine = (ing: IngredientItem) => {
  const qty = [ing.amount, ing.unit].filter(Boolean).join(' ').trim();
  const base = qty ? `${qty} ${ing.item}` : ing.item;
  return ing.notes ? `${base} (${ing.notes})` : base;
};

function fmtCounts(added: number, modified: number, removed: number, reordered: boolean): string {
  const parts = [
    ...(modified > 0 ? [`${modified} updated`] : []),
    ...(added > 0 ? [`${added} added`] : []),
    ...(removed > 0 ? [`${removed} removed`] : []),
  ];
  if (parts.length === 0 && reordered) parts.push('reordered');
  return parts.join(', ');
}

function fmtStepBullet(label: string, stepDiff?: StepDiff): string | null {
  if (!stepDiff) return null;
  const { added, modified, removed, reordered } = stepDiff;
  if (added.length === 0 && modified.length === 0 && removed.length === 0 && !reordered) return null;
  if (added.length === 0 && removed.length === 0 && modified.length === 1) {
    return `- **${label}:** Step ${modified[0].after_index + 1} updated`;
  }
  const summary = fmtCounts(added.length, modified.length, removed.length, reordered);
  return summary ? `- **${label}:** ${summary}` : null;
}

function fmtMetadataBullet(m: RecipeDiff['metadata'][number]): string | null {
  if (m.field === 'title') return `- **Title:** ${String(m.after ?? '')}`;
  if (m.field === 'servings') return `- **Servings:** ${String(m.before || '—')} → ${String(m.after || '—')}`;
  if (m.field === 'prep_time_minutes' || m.field === 'cook_time_minutes') {
    const lbl = m.field === 'prep_time_minutes' ? 'Prep time' : 'Cook time';
    return `- **${lbl}:** ${m.before != null ? `${m.before} min` : '—'} → ${m.after != null ? `${m.after} min` : '—'}`;
  }
  if (m.field === 'description') return '- **Description** updated';
  return null;
}

function fmtTagsBullet(tags: RecipeDiff['tags']): string | null {
  if (tags.added.length === 0 && tags.removed.length === 0) return null;
  const parts = [
    ...(tags.added.length > 0 ? [tags.added.map((t) => `+${t}`).join(', ')] : []),
    ...(tags.removed.length > 0 ? [tags.removed.map((t) => `-${t}`).join(', ')] : []),
  ];
  return `- **Tags:** ${parts.join(' · ')}`;
}

function fmtIngredientBullets(ingredients: RecipeDiff['ingredients']): string[] {
  const rows = [
    ...ingredients.modified.map((mod) => {
      const [bQty, aQty] = [fmtQty(mod.before), fmtQty(mod.after)];
      if (bQty !== aQty) return `- **${mod.after.item}:** ${bQty} → ${aQty}`;
      if (mod.before.item !== mod.after.item) return `- **Ingredient:** ${mod.before.item} → ${mod.after.item}`;
      if (mod.before.notes !== mod.after.notes) return `- **${mod.after.item}:** ${mod.after.notes ? `updated note (${mod.after.notes})` : 'removed note'}`;
      return `- **${mod.after.item}** updated`;
    }),
    ...ingredients.added.map((ing) => `- **Added:** ${fmtIngLine(ing)}`),
    ...ingredients.removed.map((ing) => `- **Removed:** ${fmtIngLine(ing)}`),
  ];
  if (rows.length > MAX_INGREDIENT_BULLETS) {
    const extra = rows.length - MAX_INGREDIENT_BULLETS;
    return [...rows.slice(0, MAX_INGREDIENT_BULLETS), `- *+${extra} more ingredient ${extra === 1 ? 'change' : 'changes'}*`];
  }
  if (rows.length > 0) return rows;
  return ingredients.reordered ? ['- **Ingredients:** reordered'] : [];
}

export function formatDraftUpdateMessage(opts: {
  changeSummary: string;
  diff: RecipeDiff;
  baseVersionNumber: number;
  nextVersionNumber: number;
  isInitialDraft: boolean;
}): string {
  const { changeSummary, diff, baseVersionNumber, nextVersionNumber, isInitialDraft } = opts;
  const lines = [
    isInitialDraft ? `**Drafted v${nextVersionNumber} from v${baseVersionNumber}**` : '**Updated the draft**',
    ...(changeSummary.trim() ? [changeSummary.trim()] : []),
  ];
  if (!diff.has_changes) {
    lines.push('No recipe fields changed in this pass — let me know what you would like adjusted.');
    return lines.join('\n\n');
  }

  const bullets: string[] = [
    ...diff.metadata.map(fmtMetadataBullet).filter((b): b is string => b !== null),
    ...[fmtTagsBullet(diff.tags)].filter((b): b is string => b !== null),
    ...fmtIngredientBullets(diff.ingredients),
  ];

  const prepSummary = fmtCounts(diff.prep_tasks.added.length, diff.prep_tasks.modified.length, diff.prep_tasks.removed.length, diff.prep_tasks.reordered);
  if (prepSummary) bullets.push(`- **Prepare tasks:** ${prepSummary}`);
  const stepsBullet = fmtStepBullet('Steps', diff.steps);
  if (stepsBullet) bullets.push(stepsBullet);
  const cookbookBullet = fmtStepBullet('Cookbook method', diff.cookbook_steps);
  if (cookbookBullet) bullets.push(cookbookBullet);

  if (bullets.length > 0) lines.push(bullets.join('\n'));
  lines.push('Check the diff on the left, ask any questions, or ask me to update anything else.');
  return lines.join('\n\n');
}
