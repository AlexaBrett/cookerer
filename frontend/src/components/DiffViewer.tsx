import { ArrowRight, Clock, Minus, Plus, RefreshCw } from 'lucide-react';
import type { IngredientItem, RecipeDiff, TextDiffToken } from '../types/recipe';
import { getBowlTheme, hashBowlName } from '../utils/prepBowls';

interface DiffViewerProps {
  diff: RecipeDiff;
  fromLabel?: string;
  toLabel?: string;
  changeSummary?: string;
  compact?: boolean;
}

function fmtIngredient(ing: IngredientItem): string {
  const qty = [ing.amount, ing.unit].filter(Boolean).join(' ');
  const main = [qty, ing.item].filter(Boolean).join(' ');
  return ing.notes ? `${main} (${ing.notes})` : main;
}

function TokenLine({ tokens }: { tokens: TextDiffToken[] }) {
  return (
    <span className="leading-relaxed">
      {tokens.map((tok, i) => {
        if (tok.op === 'delete') {
          return (
            <del
              key={i}
              className="rounded bg-rose-100 px-0.5 text-rose-900 line-through decoration-rose-400"
            >
              {tok.text}
            </del>
          );
        }
        if (tok.op === 'insert') {
          return (
            <ins
              key={i}
              className="rounded bg-emerald-100 px-0.5 font-medium text-emerald-900 no-underline"
            >
              {tok.text}
            </ins>
          );
        }
        return <span key={i}>{tok.text}</span>;
      })}
    </span>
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

  const prepDelta =
    (diff.stats.prep_added ?? 0) +
    (diff.stats.prep_removed ?? 0) +
    (diff.stats.prep_modified ?? 0) +
    (diff.stats.prep_reordered ?? 0);
  const stepDelta =
    (diff.stats.steps_added ?? 0) +
    (diff.stats.steps_removed ?? 0) +
    (diff.stats.steps_modified ?? 0) +
    (diff.stats.steps_reordered ?? 0) +
    (diff.stats.cookbook_steps_added ?? 0) +
    (diff.stats.cookbook_steps_removed ?? 0) +
    (diff.stats.cookbook_steps_modified ?? 0) +
    (diff.stats.cookbook_steps_reordered ?? 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5DDD2] pb-3">
        <div className="flex items-center gap-2 text-sm font-medium text-[#1F1B18]">
          <span className="rounded-md bg-[#F2ECE3] px-2 py-0.5 font-mono text-xs">{fromLabel}</span>
          <ArrowRight className="h-3.5 w-3.5 text-[#6B6056]" />
          <span className="rounded-md bg-[#FDF1EE] px-2 py-0.5 font-mono text-xs text-[#C8553D]">
            {toLabel}
          </span>
          {changeSummary && (
            <span className="font-normal italic text-[#6B6056]">— {changeSummary}</span>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
          {(diff.stats.ingredients_added ?? 0) > 0 && (
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-800">
              +{diff.stats.ingredients_added} ing
            </span>
          )}
          {(diff.stats.ingredients_removed ?? 0) > 0 && (
            <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-rose-800">
              -{diff.stats.ingredients_removed} ing
            </span>
          )}
          {(diff.stats.ingredients_modified ?? 0) > 0 && (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-900">
              ~{diff.stats.ingredients_modified} ing
            </span>
          )}
          {prepDelta > 0 && (
            <span className="rounded-full border border-[#3D6B56]/30 bg-[#EFF5F2] px-2 py-0.5 text-[#2E5443]">
              {prepDelta} prep Δ
            </span>
          )}
          {stepDelta > 0 && (
            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-900">
              {stepDelta} step Δ
            </span>
          )}
        </div>
      </div>

      {/* Metadata & Tags */}
      {(diff.metadata.length > 0 || diff.tags.added.length > 0 || diff.tags.removed.length > 0) && (
        <div className="space-y-1.5">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
            Details &amp; Tags
          </h4>
          <div className="flex flex-wrap gap-2 text-xs">
            {diff.metadata.map((m) => (
              <div
                key={m.field}
                className="flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1 text-amber-950"
              >
                <span className="font-medium capitalize">{m.field.replace(/_/g, ' ')}:</span>
                <span className="text-rose-700 line-through">
                  {m.before == null || m.before === '' ? '∅' : String(m.before)}
                </span>
                <ArrowRight className="h-3 w-3 text-[#6B6056]" />
                <span className="font-semibold text-emerald-800">
                  {m.after == null || m.after === '' ? '∅' : String(m.after)}
                </span>
              </div>
            ))}
            {diff.tags.added.map((t) => (
              <span
                key={`add-${t}`}
                className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-emerald-800"
              >
                + #{t}
              </span>
            ))}
            {diff.tags.removed.map((t) => (
              <span
                key={`rem-${t}`}
                className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-rose-800 line-through"
              >
                - #{t}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Ingredients */}
      {(diff.ingredients.added.length > 0 ||
        diff.ingredients.removed.length > 0 ||
        diff.ingredients.modified.length > 0 ||
        diff.ingredients.reordered) && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
              Ingredients
            </h4>
            {diff.ingredients.reordered && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                Order changed
              </span>
            )}
          </div>
          <ul className="space-y-1.5 text-sm">
            {diff.ingredients.modified.map((mod) => (
              <li
                key={mod.id}
                className="flex flex-wrap items-baseline gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2"
              >
                <RefreshCw className="h-3.5 w-3.5 shrink-0 self-center text-amber-700" />
                <span className="font-medium text-[#1F1B18]">{mod.after.item}</span>
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {Object.entries(mod.changes).map(([field, delta]) => (
                    <span
                      key={field}
                      className="inline-flex items-center gap-1 rounded border border-amber-200/80 bg-white/80 px-1.5 py-0.5"
                    >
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
              <li
                key={ing.id || ing.item}
                className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-emerald-950"
              >
                <Plus className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
                <span>{fmtIngredient(ing)}</span>
              </li>
            ))}
            {diff.ingredients.removed.map((ing) => (
              <li
                key={ing.id || ing.item}
                className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-1.5 text-rose-900 line-through"
              >
                <Minus className="h-3.5 w-3.5 shrink-0 text-rose-700" />
                <span>{fmtIngredient(ing)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Mise en Place */}
      {(diff.prep_tasks.added.length > 0 ||
        diff.prep_tasks.removed.length > 0 ||
        diff.prep_tasks.modified.length > 0 ||
        diff.prep_tasks.reordered) && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
              Prepare
            </h4>
            {diff.prep_tasks.reordered && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                Order changed
              </span>
            )}
          </div>
          <ul className="space-y-1.5 text-sm">
            {diff.prep_tasks.modified.map((mod) => {
              const bowlName = mod.after.bowl?.trim();
              const bowlTheme = bowlName
                ? getBowlTheme(mod.after.bowl_color, hashBowlName(bowlName))
                : null;
              return (
                <li
                  key={mod.id}
                  className="rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2 text-[#1F1B18]"
                >
                  {bowlName && bowlTheme && (
                    <div className="mb-1 flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${bowlTheme.pill}`}
                      >
                        <span className={`h-2 w-2 rounded-full ${bowlTheme.dot}`} />
                        {bowlName}
                      </span>
                    </div>
                  )}
                  <TokenLine tokens={mod.tokens} />
                  {mod.bowl_changed && (
                    <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-amber-900">
                      <span>Bowl:</span>
                      <span className="text-rose-700 line-through">
                        {mod.bowl_changed.before || 'Unassigned'}
                      </span>
                      <ArrowRight className="h-2.5 w-2.5 text-[#6B6056]" />
                      <span className="font-semibold text-emerald-800">
                        {mod.bowl_changed.after || 'Unassigned'}
                      </span>
                    </div>
                  )}
                  {mod.bowl_color_changed && (
                    <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-amber-900">
                      <span>Bowl color:</span>
                      <span className="capitalize text-rose-700 line-through">
                        {mod.bowl_color_changed.before || 'Auto'}
                      </span>
                      <ArrowRight className="h-2.5 w-2.5 text-[#6B6056]" />
                      <span className="capitalize font-semibold text-emerald-800">
                        {mod.bowl_color_changed.after || 'Auto'}
                      </span>
                    </div>
                  )}
                  {mod.schedule_changed && (
                    <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-amber-900">
                      <span>Prep timing:</span>
                      <span className="text-rose-700 line-through">
                        {mod.schedule_changed.before || 'Unscheduled'}
                      </span>
                      <ArrowRight className="h-2.5 w-2.5 text-[#6B6056]" />
                      <span className="font-semibold text-emerald-800">
                        {mod.schedule_changed.after || 'Unscheduled'}
                      </span>
                    </div>
                  )}
                  {mod.ingredient_ids_changed && (
                    <div className="mt-1 text-[11px] text-amber-900">
                      Linked ingredients updated
                      {mod.ingredient_ids_changed.added.length > 0
                        ? ` (+${mod.ingredient_ids_changed.added.length})`
                        : ''}
                      {mod.ingredient_ids_changed.removed.length > 0
                        ? ` (-${mod.ingredient_ids_changed.removed.length})`
                        : ''}
                    </div>
                  )}
                </li>
              );
            })}
            {diff.prep_tasks.added.map((p) => {
              const bowlName = p.bowl?.trim();
              const bowlTheme = bowlName
                ? getBowlTheme(p.bowl_color, hashBowlName(bowlName))
                : null;
              return (
                <li
                  key={p.id || p.text}
                  className="flex flex-wrap items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-emerald-950"
                >
                  <Plus className="mt-1 h-3.5 w-3.5 shrink-0 text-emerald-700" />
                  <div className="min-w-0 flex-1 space-y-1">
                    {bowlName && bowlTheme && (
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${bowlTheme.pill}`}
                      >
                        <span className={`h-2 w-2 rounded-full ${bowlTheme.dot}`} />
                        {bowlName}
                      </span>
                    )}
                    <div>{p.text}</div>
                  </div>
                </li>
              );
            })}
            {diff.prep_tasks.removed.map((p) => {
              const bowlName = p.bowl?.trim();
              const bowlTheme = bowlName
                ? getBowlTheme(p.bowl_color, hashBowlName(bowlName))
                : null;
              return (
                <li
                  key={p.id || p.text}
                  className="flex flex-wrap items-start gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-1.5 text-rose-900"
                >
                  <Minus className="mt-1 h-3.5 w-3.5 shrink-0 text-rose-700" />
                  <div className="min-w-0 flex-1 space-y-1">
                    {bowlName && bowlTheme && (
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${bowlTheme.pill}`}
                      >
                        <span className={`h-2 w-2 rounded-full ${bowlTheme.dot}`} />
                        {bowlName}
                      </span>
                    )}
                    <div className="line-through">{p.text}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Steps */}
      {(diff.steps.added.length > 0 ||
        diff.steps.removed.length > 0 ||
        diff.steps.modified.length > 0 ||
        diff.steps.reordered) && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">Steps</h4>
            {diff.steps.reordered && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                Order changed
              </span>
            )}
          </div>
          <ul className={`space-y-2 ${compact ? 'text-xs' : 'text-sm'}`}>
            {diff.steps.modified.map((mod) => (
              <li
                key={mod.id}
                className="rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2 text-[#1F1B18]"
              >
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
            {diff.steps.added.map((s) => (
              <li
                key={s.id || s.text}
                className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-emerald-950"
              >
                <Plus className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                <span>{s.text}</span>
              </li>
            ))}
            {diff.steps.removed.map((s) => (
              <li
                key={s.id || s.text}
                className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-rose-900 line-through"
              >
                <Minus className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" />
                <span>{s.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Cookbook Prose Steps */}
      {diff.cookbook_steps &&
        (diff.cookbook_steps.added.length > 0 ||
          diff.cookbook_steps.removed.length > 0 ||
          diff.cookbook_steps.modified.length > 0 ||
          diff.cookbook_steps.reordered) && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[#6B6056]">
                Cookbook Method
              </h4>
              {diff.cookbook_steps.reordered && (
                <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                  Order changed
                </span>
              )}
            </div>
            <ul className={`space-y-2 ${compact ? 'text-xs' : 'text-sm'}`}>
              {diff.cookbook_steps.modified.map((mod) => (
                <li
                  key={mod.id}
                  className="rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2 text-[#1F1B18]"
                >
                  <div className="mb-1 flex items-center gap-2 text-xs font-medium text-amber-900">
                    <span>Step {mod.after_index + 1}</span>
                    {mod.timer_changed && (
                      <span className="inline-flex items-center gap-1 rounded border border-amber-200 bg-white px-1.5 py-0.5 font-mono">
                        <Clock className="h-3 w-3" />
                        {mod.timer_changed.before != null ? `${mod.timer_changed.before}m` : 'none'}{' '}
                        → {mod.timer_changed.after != null ? `${mod.timer_changed.after}m` : 'none'}
                      </span>
                    )}
                  </div>
                  <TokenLine tokens={mod.tokens} />
                </li>
              ))}
              {diff.cookbook_steps.added.map((s) => (
                <li
                  key={s.id || s.text}
                  className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-emerald-950"
                >
                  <Plus className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                  <span>{s.text}</span>
                </li>
              ))}
              {diff.cookbook_steps.removed.map((s) => (
                <li
                  key={s.id || s.text}
                  className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-rose-900 line-through"
                >
                  <Minus className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" />
                  <span>{s.text}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
    </div>
  );
}
