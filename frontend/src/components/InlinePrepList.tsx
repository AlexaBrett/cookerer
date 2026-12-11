import { Check } from 'lucide-react';
import type { PrepTaskItem } from '../types/recipe';
import {
  formatPrepMinutes,
  isAdvancePrepTask,
  type IngredientBowlBadge,
  type InlinePrepGroup,
} from '../utils/prepBowls';
import { Badge, BowlPill } from './ui';

/** Read-only grouped inline prep cards (used on RecipeDetailPage in legacy Prep-as-You-Go view). */
export function InlinePrepGroups({
  groups,
  compact = false,
}: {
  groups: InlinePrepGroup[];
  compact?: boolean;
}) {
  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
      {groups.map((grp) => {
        const dur = formatPrepMinutes(grp.totalMinutes);
        return (
          <div
            key={grp.key}
            className={`rounded-lg border border-white bg-white text-[#1F1B18] ${
              compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-2 text-sm'
            }`}
          >
            {grp.bowl ? (
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <BowlPill name={grp.bowl.name} theme={grp.bowl.theme} compact={compact} />
                  {!compact && grp.isAdvance && <Badge tone="amber">Ahead</Badge>}
                  {dur && <Badge mono>~{dur}</Badge>}
                </div>
                <ul className="space-y-0.5 pl-1">
                  {grp.tasks.map((task) => (
                    <li key={task.id} className="flex items-start gap-1.5 leading-snug">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          compact ? 'mt-1.5' : 'mt-2'
                        } ${grp.bowl!.theme.dot}`}
                      />
                      <span>{task.text}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="leading-snug">{grp.tasks[0].text}</span>
                {((!compact && grp.isAdvance) || dur) && (
                  <span className="flex items-center gap-1.5">
                    {!compact && grp.isAdvance && <Badge tone="amber">Ahead</Badge>}
                    {dur && <Badge mono>~{dur}</Badge>}
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Checkable inline prep task list (used in CookModeView for Before You Start & during-step prep). */
export function CheckablePrepTaskList({
  tasks,
  checkedMap,
  bowlBadgeByTaskId,
  onToggle,
  showAdvanceBadge = false,
}: {
  tasks: PrepTaskItem[];
  checkedMap: Record<string, boolean>;
  bowlBadgeByTaskId: Map<string, IngredientBowlBadge>;
  onToggle: (taskId: string) => void;
  showAdvanceBadge?: boolean;
}) {
  return (
    <ul className="space-y-1.5">
      {tasks.map((task) => {
        const done = !!checkedMap[task.id];
        const bowlBadge = bowlBadgeByTaskId.get(task.id);
        const isAdvance = showAdvanceBadge && isAdvancePrepTask(task);
        const dur = formatPrepMinutes(task.estimated_minutes);

        return (
          <li key={task.id}>
            <button
              type="button"
              aria-pressed={done}
              onClick={() => onToggle(task.id)}
              className={`flex w-full items-start gap-2.5 rounded-xl border px-3 py-2 text-left text-sm transition ${
                done
                  ? 'border-[#3D6B56]/25 bg-white/60 text-[#6B6056]'
                  : 'border-white bg-white text-[#1F1B18] hover:border-[#3D6B56]/40'
              }`}
            >
              <span
                className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                  done ? 'border-[#3D6B56] bg-[#3D6B56] text-white' : 'border-[#C8BEB0] bg-white'
                }`}
              >
                {done && <Check className="h-3 w-3" />}
              </span>
              <span className="min-w-0 flex-1 space-y-1">
                <span className={`block leading-snug ${done ? 'line-through' : ''}`}>
                  {task.text}
                </span>
                {(bowlBadge || isAdvance || dur) && (
                  <span className="flex flex-wrap items-center gap-1.5">
                    {bowlBadge && <BowlPill name={bowlBadge.name} theme={bowlBadge.theme} compact />}
                    {isAdvance && <Badge tone="amber">Ahead</Badge>}
                    {dur && <Badge mono>~{dur}</Badge>}
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
