import { ArrowRight, Clock, Minus, Plus, RefreshCw } from 'lucide-react';
import type { IngredientItem, RecipeDiff, StepDiff, TextDiffToken } from '../types/recipe';
import { getBowlTheme, hashBowlName } from '../utils/prepBowls';
import { Badge, BowlPill } from './ui';

interface DiffViewerProps {
  diff: RecipeDiff;
  fromLabel?: string;
  toLabel?: string;
  changeSummary?: string;
  compact?: boolean;
}

function fmtIngredient(ing: IngredientItem): string {
  const main = [[ing.amount, ing.unit].filter(Boolean).join(' '), ing.item].filter(Boolean).join(' ');
  return ing.notes ? `${main} (${ing.notes})` : main;
}

function TokenLine({ tokens }: { tokens: TextDiffToken[] }) {
  return (
    <span className="leading-relaxed">
      {tokens.map((tok, i) =>
        tok.op === 'delete' ? (
          <del key={i} className="rounded bg-rose-100 px-0.5 text-rose-900 line-through decoration-rose-400">
            {tok.text}
          </del>
        ) : tok.op === 'insert' ? (
          <ins key={i} className="rounded bg-emerald-100 px-0.5 font-medium text-emerald-900 no-underline">
            {tok.text}
          </ins>
        ) : (
          <span key={i}>{tok.text}</span>
        )
      )}
    </span>
  );
}

function SectionHeading({ title, reordered }: { title: string; reordered?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <h4 className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">{title}</h4>
      {reordered && <Badge tone="amber">Order changed</Badge>}
    </div>
  );
}

function DeltaMeta({
  label,
  before,
  after,
  empty = '∅',
  capitalize = false,
}: {
  label: string;
  before: string;
  after: string;
  empty?: string;
  capitalize?: boolean;
}) {
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-amber-900">
      <span>{label}:</span>
      <span className={`${capitalize ? 'capitalize ' : ''}text-rose-700 line-through`}>{before || empty}</span>
      <ArrowRight className="h-2.5 w-2.5 text-[#6B6056]" />
      <span className={`${capitalize ? 'capitalize ' : ''}font-semibold text-emerald-800`}>{after || empty}</span>
    </div>
  );
}

function StepDiffSection({
  title,
  stepDiff,
  compact,
}: {
  title: string;
  stepDiff?: StepDiff;
  compact: boolean;
}) {
  if (
    !stepDiff ||
    (stepDiff.added.length === 0 &&
      stepDiff.removed.length === 0 &&
      stepDiff.modified.length === 0 &&
      !stepDiff.reordered)
  ) {
    return null;
  }
  return (
    <div className="space-y-1.5">
      <SectionHeading title={title} reordered={stepDiff.reordered} />
      <ul className={`space-y-2 ${compact ? 'text-xs' : 'text-sm'}`}>
        {stepDiff.modified.map((mod) => (
          <li key={mod.id} className="rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2 text-[#1F1B18]">
            <div className="mb-1 flex items-center gap-2 text-xs font-medium text-amber-900">
              <span>Step {mod.after_index + 1}</span>
              {mod.timer_changed && (
                <span className="inline-flex items-center gap-1 rounded border border-amber-200 bg-white px-1.5 py-0.5 font-mono">
                  <Clock className="h-3 w-3" />
                  {mod.timer_changed.before != null ? `${mod.timer_changed.before}m` : 'none'} →{' '}
                  {mod.timer_changed.after != null ? `${mod.timer_changed.after}m` : 'none'}
                </span>
              )}
            </div>
            <TokenLine tokens={mod.tokens} />
          </li>
        ))}
        {stepDiff.added.map((s) => (
          <li key={s.id || s.text} className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-emerald-950">
            <Plus className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
            <span>{s.text}</span>
          </li>
        ))}
        {stepDiff.removed.map((s) => (
          <li key={s.id || s.text} className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-rose-900 line-through">
            <Minus className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" />
            <span>{s.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DiffViewer({
  diff,
  fromLabel = 'Previous',
  toLabel = 'Current',
  changeSummary,
  compact = false,
}: DiffViewerProps) {
  if (!diff.has_changes) {
    return (
      <div className="rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-4 py-3 text-sm text-[#6B6056]">
        No structural changes between <span className="font-mono font-medium">{fromLabel}</span> and{' '}
        <span className="font-mono font-medium">{toLabel}</span>.
      </div>
    );
  }

  const s = diff.stats;
  const prepDelta = (s.prep_added ?? 0) + (s.prep_removed ?? 0) + (s.prep_modified ?? 0) + (s.prep_reordered ?? 0);
  const stepDelta =
    (s.steps_added ?? 0) + (s.steps_removed ?? 0) + (s.steps_modified ?? 0) + (s.steps_reordered ?? 0) +
    (s.cookbook_steps_added ?? 0) + (s.cookbook_steps_removed ?? 0) + (s.cookbook_steps_modified ?? 0) + (s.cookbook_steps_reordered ?? 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5DDD2] pb-3">
        <div className="flex items-center gap-2 text-sm font-medium text-[#1F1B18]">
          <span className="rounded-md bg-[#F2ECE3] px-2 py-0.5 font-mono text-xs">{fromLabel}</span>
          <ArrowRight className="h-3.5 w-3.5 text-[#6B6056]" />
          <span className="rounded-md bg-[#FDF1EE] px-2 py-0.5 font-mono text-xs text-[#C8553D]">{toLabel}</span>
          {changeSummary && <span className="font-normal italic text-[#6B6056]">— {changeSummary}</span>}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(s.ingredients_added ?? 0) > 0 && <Badge tone="emerald" mono>+{s.ingredients_added} ing</Badge>}
          {(s.ingredients_removed ?? 0) > 0 && <Badge tone="rose" mono>-{s.ingredients_removed} ing</Badge>}
          {(s.ingredients_modified ?? 0) > 0 && <Badge tone="amber" mono>~{s.ingredients_modified} ing</Badge>}
          {prepDelta > 0 && <Badge tone="sage" mono>{prepDelta} prep Δ</Badge>}
          {stepDelta > 0 && <Badge tone="amber" mono>{stepDelta} step Δ</Badge>}
        </div>
      </div>

      {(diff.metadata.length > 0 || diff.tags.added.length > 0 || diff.tags.removed.length > 0) && (
        <div className="space-y-1.5">
          <SectionHeading title="Details & Tags" />
          <div className="flex flex-wrap gap-2 text-xs">
            {diff.metadata.map((m) => (
              <div key={m.field} className="flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1 text-amber-950">
                <span className="font-medium capitalize">{m.field.replace(/_/g, ' ')}:</span>
                <span className="text-rose-700 line-through">{m.before == null || m.before === '' ? '∅' : String(m.before)}</span>
                <ArrowRight className="h-3 w-3 text-[#6B6056]" />
                <span className="font-semibold text-emerald-800">{m.after == null || m.after === '' ? '∅' : String(m.after)}</span>
              </div>
            ))}
            {diff.tags.added.map((t) => (
              <Badge key={`add-${t}`} tone="emerald">+ #{t}</Badge>
            ))}
            {diff.tags.removed.map((t) => (
              <Badge key={`rem-${t}`} tone="rose" className="line-through">- #{t}</Badge>
            ))}
          </div>
        </div>
      )}

      {(diff.ingredients.added.length > 0 ||
        diff.ingredients.removed.length > 0 ||
        diff.ingredients.modified.length > 0 ||
        diff.ingredients.reordered) && (
        <div className="space-y-1.5">
          <SectionHeading title="Ingredients" reordered={diff.ingredients.reordered} />
          <ul className="space-y-1.5 text-sm">
            {diff.ingredients.modified.map((mod) => (
              <li key={mod.id} className="flex flex-wrap items-baseline gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2">
                <RefreshCw className="h-3.5 w-3.5 shrink-0 self-center text-amber-700" />
                <span className="font-medium text-[#1F1B18]">{mod.after.item}</span>
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {Object.entries(mod.changes).map(([field, delta]) => (
                    <span key={field} className="inline-flex items-center gap-1 rounded border border-amber-200/80 bg-white/80 px-1.5 py-0.5">
                      <span className="text-[#6B6056]">{field}:</span>
                      <span className="text-rose-700 line-through">{delta.before || '∅'}</span>
                      <ArrowRight className="h-2.5 w-2.5 text-[#6B6056]" />
                      <span className="font-semibold text-emerald-800">{delta.after || '∅'}</span>
                    </span>
                  ))}
                </div>
              </li>
            ))}
            {diff.ingredients.added.map((ing) => (
              <li key={ing.id || ing.item} className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-emerald-950">
                <Plus className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
                <span>{fmtIngredient(ing)}</span>
              </li>
            ))}
            {diff.ingredients.removed.map((ing) => (
              <li key={ing.id || ing.item} className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-1.5 text-rose-900 line-through">
                <Minus className="h-3.5 w-3.5 shrink-0 text-rose-700" />
                <span>{fmtIngredient(ing)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {(diff.prep_tasks.added.length > 0 ||
        diff.prep_tasks.removed.length > 0 ||
        diff.prep_tasks.modified.length > 0 ||
        diff.prep_tasks.reordered) && (
        <div className="space-y-1.5">
          <SectionHeading title="Prepare" reordered={diff.prep_tasks.reordered} />
          <ul className="space-y-1.5 text-sm">
            {diff.prep_tasks.modified.map((mod) => {
              const bowlName = mod.after.bowl?.trim();
              const theme = bowlName ? getBowlTheme(mod.after.bowl_color, hashBowlName(bowlName)) : null;
              return (
                <li key={mod.id} className="rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2 text-[#1F1B18]">
                  {bowlName && theme && (
                    <div className="mb-1">
                      <BowlPill name={bowlName} theme={theme} />
                    </div>
                  )}
                  <TokenLine tokens={mod.tokens} />
                  {mod.bowl_changed && <DeltaMeta label="Bowl" before={mod.bowl_changed.before} after={mod.bowl_changed.after} empty="Unassigned" />}
                  {mod.bowl_color_changed && <DeltaMeta label="Bowl color" before={mod.bowl_color_changed.before} after={mod.bowl_color_changed.after} empty="Auto" capitalize />}
                  {mod.schedule_changed && <DeltaMeta label="Prep timing" before={mod.schedule_changed.before} after={mod.schedule_changed.after} empty="Unscheduled" />}
                  {mod.ingredient_ids_changed && (
                    <div className="mt-1 text-[11px] text-amber-900">
                      Linked ingredients updated
                      {mod.ingredient_ids_changed.added.length > 0 ? ` (+${mod.ingredient_ids_changed.added.length})` : ''}
                      {mod.ingredient_ids_changed.removed.length > 0 ? ` (-${mod.ingredient_ids_changed.removed.length})` : ''}
                    </div>
                  )}
                </li>
              );
            })}
            {(
              [
                { items: diff.prep_tasks.added, added: true },
                { items: diff.prep_tasks.removed, added: false },
              ] as const
            ).flatMap(({ items, added }) =>
              items.map((p) => {
                const bowlName = p.bowl?.trim();
                const theme = bowlName ? getBowlTheme(p.bowl_color, hashBowlName(bowlName)) : null;
                return (
                  <li
                    key={`${added ? 'add' : 'rem'}-${p.id || p.text}`}
                    className={`flex flex-wrap items-start gap-2 rounded-lg border px-3 py-1.5 ${
                      added ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950' : 'border-rose-200 bg-rose-50/70 text-rose-900'
                    }`}
                  >
                    {added ? (
                      <Plus className="mt-1 h-3.5 w-3.5 shrink-0 text-emerald-700" />
                    ) : (
                      <Minus className="mt-1 h-3.5 w-3.5 shrink-0 text-rose-700" />
                    )}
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
      )}

      <StepDiffSection title="Steps" stepDiff={diff.steps} compact={compact} />
      <StepDiffSection title="Cookbook Method" stepDiff={diff.cookbook_steps} compact={compact} />
    </div>
  );
}
