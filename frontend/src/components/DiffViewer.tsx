import { Badge } from '@mantine/core';
import { ArrowRight, Clock, Minus, Plus, RefreshCw } from 'lucide-react';
import type { PrepTaskDiff, RecipeDiff, StepDiff, TextDiffToken } from '../types/recipe';
import { getBowlTheme, hashBowlName } from '../utils/prepBowls';
import { fmtIngredient, sumDiffStats } from '../utils/recipeHelpers';
import { BowlPill } from './ui';

interface DiffViewerProps {
  diff: RecipeDiff;
  fromLabel?: string;
  toLabel?: string;
  changeSummary?: string;
  compact?: boolean;
}

function TokenLine({ tokens }: { tokens: TextDiffToken[] }) {
  return (
    <span className="leading-relaxed">
      {tokens.map((tok, i) =>
        tok.op === 'delete' ? <del key={i} className="rounded bg-rose-100 px-0.5 text-rose-900 line-through decoration-rose-400">{tok.text}</del>
          : tok.op === 'insert' ? <ins key={i} className="rounded bg-emerald-100 px-0.5 font-medium text-emerald-900 no-underline">{tok.text}</ins>
          : <span key={i}>{tok.text}</span>
      )}
    </span>
  );
}

function SectionHeading({ title, reordered }: { title: string; reordered?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <h4 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">{title}</h4>
      {reordered && <Badge variant="light" color="yellow" size="sm">Order changed</Badge>}
    </div>
  );
}

function DeltaMeta({ label, before, after, empty = '∅', capitalize = false }: {
  label: string; before: string; after: string; empty?: string; capitalize?: boolean;
}) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1 text-2xs text-amber-900">
      <span>{label}:</span>
      <span className={`${capitalize ? 'capitalize ' : ''}text-rose-700 line-through`}>{before || empty}</span>
      <ArrowRight className="h-2.5 w-2.5 text-ink-muted" />
      <span className={`${capitalize ? 'capitalize ' : ''}font-semibold text-emerald-800`}>{after || empty}</span>
    </div>
  );
}

function MetadataDiffSection({ diff }: { diff: RecipeDiff }) {
  if (diff.metadata.length === 0 && diff.tags.added.length === 0 && diff.tags.removed.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <SectionHeading title="Details & Tags" />
      <div className="flex flex-wrap gap-2 text-xs">
        {diff.metadata.map((m) => (
          <div key={m.field} className="flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1 text-amber-950">
            <span className="font-medium capitalize">{m.field.replace(/_/g, ' ')}:</span>
            <span className="text-rose-700 line-through">{m.before == null || m.before === '' ? '∅' : String(m.before)}</span>
            <ArrowRight className="h-3 w-3 text-ink-muted" />
            <span className="font-semibold text-emerald-800">{m.after == null || m.after === '' ? '∅' : String(m.after)}</span>
          </div>
        ))}
        {diff.tags.added.map((t) => <Badge key={`add-${t}`} variant="light" color="teal" size="sm">+ #{t}</Badge>)}
        {diff.tags.removed.map((t) => <Badge key={`rem-${t}`} variant="light" color="red" size="sm" className="line-through">- #{t}</Badge>)}
      </div>
    </div>
  );
}

function IngredientDiffSection({ ingredients }: { ingredients: RecipeDiff['ingredients'] }) {
  if (ingredients.added.length === 0 && ingredients.removed.length === 0 && ingredients.modified.length === 0 && !ingredients.reordered) {
    return null;
  }
  return (
    <div className="space-y-1.5">
      <SectionHeading title="Ingredients" reordered={ingredients.reordered} />
      <ul className="space-y-1.5 text-sm">
        {ingredients.modified.map((mod) => (
          <li key={mod.id} className="flex flex-wrap items-baseline gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2">
            <RefreshCw className="h-3.5 w-3.5 shrink-0 self-center text-amber-700" />
            <span className="font-medium text-ink">{mod.after.item}</span>
            <div className="flex flex-wrap gap-1.5 text-xs">
              {Object.entries(mod.changes).map(([field, delta]) => (
                <span key={field} className="inline-flex items-center gap-1 rounded border border-amber-200/80 bg-white/80 px-1.5 py-0.5">
                  <span className="text-ink-muted">{field}:</span>
                  <span className="text-rose-700 line-through">{delta.before || '∅'}</span>
                  <ArrowRight className="h-2.5 w-2.5 text-ink-muted" />
                  <span className="font-semibold text-emerald-800">{delta.after || '∅'}</span>
                </span>
              ))}
            </div>
          </li>
        ))}
        {ingredients.added.map((ing, idx) => (
          <li key={`add-${idx}-${ing.id || ing.item}`} className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-emerald-950">
            <Plus className="h-3.5 w-3.5 shrink-0 text-emerald-700" /><span>{fmtIngredient(ing)}</span>
          </li>
        ))}
        {ingredients.removed.map((ing, idx) => (
          <li key={`rem-${idx}-${ing.id || ing.item}`} className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-1.5 text-rose-900 line-through">
            <Minus className="h-3.5 w-3.5 shrink-0 text-rose-700" /><span>{fmtIngredient(ing)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PrepTaskDiffSection({ prepTasks }: { prepTasks: PrepTaskDiff }) {
  if (prepTasks.added.length === 0 && prepTasks.removed.length === 0 && prepTasks.modified.length === 0 && !prepTasks.reordered) {
    return null;
  }
  return (
    <div className="space-y-1.5">
      <SectionHeading title="Prepare" reordered={prepTasks.reordered} />
      <ul className="space-y-1.5 text-sm">
        {prepTasks.modified.map((mod) => {
          const bowlName = mod.after.bowl?.trim();
          const theme = bowlName ? getBowlTheme(mod.after.bowl_color, hashBowlName(bowlName)) : null;
          return (
            <li key={mod.id} className="rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2 text-ink">
              {bowlName && theme && <div className="mb-1"><BowlPill name={bowlName} theme={theme} /></div>}
              <TokenLine tokens={mod.tokens} />
              {mod.bowl_changed && <DeltaMeta label="Bowl" before={mod.bowl_changed.before} after={mod.bowl_changed.after} empty="Unassigned" />}
              {mod.bowl_color_changed && <DeltaMeta label="Bowl color" before={mod.bowl_color_changed.before} after={mod.bowl_color_changed.after} empty="Auto" capitalize />}
              {mod.schedule_changed && <DeltaMeta label="Prep timing" before={mod.schedule_changed.before} after={mod.schedule_changed.after} empty="Unscheduled" />}
              {mod.ingredient_ids_changed && (
                <div className="mt-1 text-2xs text-amber-900">
                  Linked ingredients updated
                  {mod.ingredient_ids_changed.added.length > 0 ? ` (+${mod.ingredient_ids_changed.added.length})` : ''}
                  {mod.ingredient_ids_changed.removed.length > 0 ? ` (-${mod.ingredient_ids_changed.removed.length})` : ''}
                </div>
              )}
            </li>
          );
        })}
        {([{ items: prepTasks.added, added: true }, { items: prepTasks.removed, added: false }] as const).flatMap(({ items, added }) =>
          items.map((p, idx) => {
            const bowlName = p.bowl?.trim();
            const theme = bowlName ? getBowlTheme(p.bowl_color, hashBowlName(bowlName)) : null;
            return (
              <li key={`${added ? 'add' : 'rem'}-${idx}-${p.id || p.text}`} className={`flex flex-wrap items-start gap-2 rounded-lg border px-3 py-1.5 ${added ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950' : 'border-rose-200 bg-rose-50/70 text-rose-900'}`}>
                {added ? <Plus className="mt-1 h-3.5 w-3.5 shrink-0 text-emerald-700" /> : <Minus className="mt-1 h-3.5 w-3.5 shrink-0 text-rose-700" />}
                <div className="min-w-0 flex-1 space-y-1">
                  {bowlName && theme && <BowlPill name={bowlName} theme={theme} />}
                  <div className={added ? '' : 'line-through'}>{p.text}</div>
                </div>
              </li>
            );
          })
        )}
      </ul>
    </div>
  );
}

function StepDiffSection({ title, stepDiff, compact }: { title: string; stepDiff?: StepDiff; compact: boolean }) {
  if (!stepDiff || (stepDiff.added.length === 0 && stepDiff.removed.length === 0 && stepDiff.modified.length === 0 && !stepDiff.reordered)) {
    return null;
  }
  return (
    <div className="space-y-1.5">
      <SectionHeading title={title} reordered={stepDiff.reordered} />
      <ul className={`space-y-2 ${compact ? 'text-xs' : 'text-sm'}`}>
        {stepDiff.modified.map((mod) => (
          <li key={mod.id} className="rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2 text-ink">
            <div className="mb-1 flex items-center gap-2 text-xs font-medium text-amber-900">
              <span>Step {mod.after_index + 1}</span>
              {mod.timer_changed && (
                <span className="inline-flex items-center gap-1 rounded border border-amber-200 bg-white px-1.5 py-0.5 font-mono">
                  <Clock className="h-3 w-3" />
                  {mod.timer_changed.before != null ? `${mod.timer_changed.before}m` : 'none'} → {mod.timer_changed.after != null ? `${mod.timer_changed.after}m` : 'none'}
                </span>
              )}
            </div>
            <TokenLine tokens={mod.tokens} />
          </li>
        ))}
        {stepDiff.added.map((s, idx) => (
          <li key={`add-${idx}-${s.id || s.text}`} className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-emerald-950">
            <Plus className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" /><span>{s.text}</span>
          </li>
        ))}
        {stepDiff.removed.map((s, idx) => (
          <li key={`rem-${idx}-${s.id || s.text}`} className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-rose-900 line-through">
            <Minus className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" /><span>{s.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DiffViewer({ diff, fromLabel = 'Previous', toLabel = 'Current', changeSummary, compact = false }: DiffViewerProps) {
  if (!diff.has_changes) {
    return (
      <div className="rounded-xl border border-border-warm bg-cream px-4 py-3 text-sm text-ink-muted">
        No structural changes between <span className="font-mono font-medium">{fromLabel}</span> and <span className="font-mono font-medium">{toLabel}</span>.
      </div>
    );
  }

  const s = diff.stats;
  const prepDelta = sumDiffStats(s, ['prep']);
  const stepDelta = sumDiffStats(s, ['steps', 'cookbook_steps']);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-warm pb-3">
        <div className="flex items-center gap-2 text-sm font-medium text-ink">
          <span className="rounded-md bg-sand px-2 py-0.5 font-mono text-xs">{fromLabel}</span>
          <ArrowRight className="h-3.5 w-3.5 text-ink-muted" />
          <span className="rounded-md bg-terracotta-soft px-2 py-0.5 font-mono text-xs text-terracotta-dark">{toLabel}</span>
          {changeSummary && <span className="font-normal italic text-ink-muted">— {changeSummary}</span>}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(s.ingredients_added ?? 0) > 0 && <Badge variant="light" color="teal" size="sm" className="font-mono">+{s.ingredients_added} ing</Badge>}
          {(s.ingredients_removed ?? 0) > 0 && <Badge variant="light" color="red" size="sm" className="font-mono">-{s.ingredients_removed} ing</Badge>}
          {(s.ingredients_modified ?? 0) > 0 && <Badge variant="light" color="yellow" size="sm" className="font-mono">~{s.ingredients_modified} ing</Badge>}
          {prepDelta > 0 && <Badge variant="light" color="sage" size="sm" className="font-mono">{prepDelta} prep Δ</Badge>}
          {stepDelta > 0 && <Badge variant="light" color="yellow" size="sm" className="font-mono">{stepDelta} step Δ</Badge>}
        </div>
      </div>

      <MetadataDiffSection diff={diff} />
      <IngredientDiffSection ingredients={diff.ingredients} />
      <PrepTaskDiffSection prepTasks={diff.prep_tasks} />
      <StepDiffSection title="Steps" stepDiff={diff.steps} compact={compact} />
      <StepDiffSection title="Cookbook Method" stepDiff={diff.cookbook_steps} compact={compact} />
    </div>
  );
}
