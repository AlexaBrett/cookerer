import type { IngredientItem, RecipeDiff, StepDiff } from '../types/recipe';

const MAX_INGREDIENT_BULLETS = 6;

function formatQty(ing: IngredientItem): string {
  const qty = [ing.amount, ing.unit].filter(Boolean).join(' ').trim();
  return qty || 'to taste';
}

function formatIngredientLine(ing: IngredientItem): string {
  const qty = [ing.amount, ing.unit].filter(Boolean).join(' ').trim();
  const base = qty ? `${qty} ${ing.item}` : ing.item;
  return ing.notes ? `${base} (${ing.notes})` : base;
}

function formatCountSummary(added: number, modified: number, removed: number, reordered: boolean): string {
  const parts: string[] = [];
  if (modified > 0) parts.push(`${modified} updated`);
  if (added > 0) parts.push(`${added} added`);
  if (removed > 0) parts.push(`${removed} removed`);
  if (parts.length === 0 && reordered) parts.push('reordered');
  return parts.join(', ');
}

function formatStepDiffBullet(label: string, stepDiff: StepDiff | undefined): string | null {
  if (!stepDiff) return null;
  const { added, modified, removed, reordered } = stepDiff;
  if (added.length === 0 && modified.length === 0 && removed.length === 0 && !reordered) {
    return null;
  }
  if (added.length === 0 && removed.length === 0 && modified.length === 1) {
    return `- **${label}:** Step ${modified[0].after_index + 1} updated`;
  }
  const summary = formatCountSummary(added.length, modified.length, removed.length, reordered);
  return summary ? `- **${label}:** ${summary}` : null;
}

export function formatDraftUpdateMessage(opts: {
  changeSummary: string;
  diff: RecipeDiff;
  baseVersionNumber: number;
  nextVersionNumber: number;
  isInitialDraft: boolean;
}): string {
  const { changeSummary, diff, baseVersionNumber, nextVersionNumber, isInitialDraft } = opts;

  const heading = isInitialDraft
    ? `**Drafted v${nextVersionNumber} from v${baseVersionNumber}**`
    : '**Updated the draft**';

  const lines: string[] = [heading];
  if (changeSummary.trim()) {
    lines.push(changeSummary.trim());
  }

  if (!diff.has_changes) {
    lines.push('No recipe fields changed in this pass — let me know what you would like adjusted.');
    return lines.join('\n\n');
  }

  const bullets: string[] = [];

  for (const m of diff.metadata) {
    if (m.field === 'title') {
      bullets.push(`- **Title:** ${String(m.after ?? '')}`);
    } else if (m.field === 'servings') {
      bullets.push(`- **Servings:** ${String(m.before || '—')} → ${String(m.after || '—')}`);
    } else if (m.field === 'prep_time_minutes') {
      const b = m.before != null ? `${m.before} min` : '—';
      const a = m.after != null ? `${m.after} min` : '—';
      bullets.push(`- **Prep time:** ${b} → ${a}`);
    } else if (m.field === 'cook_time_minutes') {
      const b = m.before != null ? `${m.before} min` : '—';
      const a = m.after != null ? `${m.after} min` : '—';
      bullets.push(`- **Cook time:** ${b} → ${a}`);
    } else if (m.field === 'description') {
      bullets.push('- **Description** updated');
    }
  }

  if (diff.tags.added.length > 0 || diff.tags.removed.length > 0) {
    const tagParts: string[] = [];
    if (diff.tags.added.length > 0) {
      tagParts.push(diff.tags.added.map((t) => `+${t}`).join(', '));
    }
    if (diff.tags.removed.length > 0) {
      tagParts.push(diff.tags.removed.map((t) => `-${t}`).join(', '));
    }
    bullets.push(`- **Tags:** ${tagParts.join(' · ')}`);
  }

  const ingBullets: string[] = [];
  for (const mod of diff.ingredients.modified) {
    const beforeQty = formatQty(mod.before);
    const afterQty = formatQty(mod.after);
    if (beforeQty !== afterQty) {
      ingBullets.push(`- **${mod.after.item}:** ${beforeQty} → ${afterQty}`);
    } else if (mod.before.item !== mod.after.item) {
      ingBullets.push(`- **Ingredient:** ${mod.before.item} → ${mod.after.item}`);
    } else if (mod.before.notes !== mod.after.notes) {
      ingBullets.push(
        `- **${mod.after.item}:** ${mod.after.notes ? `updated note (${mod.after.notes})` : 'removed note'}`
      );
    } else {
      ingBullets.push(`- **${mod.after.item}** updated`);
    }
  }
  for (const ing of diff.ingredients.added) {
    ingBullets.push(`- **Added:** ${formatIngredientLine(ing)}`);
  }
  for (const ing of diff.ingredients.removed) {
    ingBullets.push(`- **Removed:** ${formatIngredientLine(ing)}`);
  }

  if (ingBullets.length > MAX_INGREDIENT_BULLETS) {
    bullets.push(...ingBullets.slice(0, MAX_INGREDIENT_BULLETS));
    const extra = ingBullets.length - MAX_INGREDIENT_BULLETS;
    bullets.push(`- *+${extra} more ingredient ${extra === 1 ? 'change' : 'changes'}*`);
  } else if (ingBullets.length > 0) {
    bullets.push(...ingBullets);
  } else if (diff.ingredients.reordered) {
    bullets.push('- **Ingredients:** reordered');
  }

  const prepSummary = formatCountSummary(
    diff.prep_tasks.added.length,
    diff.prep_tasks.modified.length,
    diff.prep_tasks.removed.length,
    diff.prep_tasks.reordered
  );
  if (prepSummary) {
    bullets.push(`- **Prepare tasks:** ${prepSummary}`);
  }

  const stepsBullet = formatStepDiffBullet('Steps', diff.steps);
  if (stepsBullet) {
    bullets.push(stepsBullet);
  }

  const cookbookBullet = formatStepDiffBullet('Cookbook method', diff.cookbook_steps);
  if (cookbookBullet) {
    bullets.push(cookbookBullet);
  }

  if (bullets.length > 0) {
    lines.push(bullets.join('\n'));
  }

  lines.push('Check the diff on the left, ask any questions, or ask me to update anything else.');

  return lines.join('\n\n');
}
