import type { ReactNode } from 'react';
import { Clock } from 'lucide-react';
import type { PrepTaskItem } from '../types/recipe';
import { formatPrepMinutes, isAdvancePrepTask, type IngredientBowlBadge, type InlinePrepGroup } from '../utils/prepBowls';
import { Badge, BowlPill, CheckRow } from './ui';

export function WhileRunningPrepCard({
  totalMinutes, timerMinutes, countLabel, children,
}: {
  totalMinutes: number; timerMinutes: number; countLabel?: string; children: ReactNode;
}) {
  return (
    <div className="space-y-1.5 rounded-xl border border-[#3D6B56]/30 bg-[#EFF5F2]/75 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#2E5443]">
          <Clock className="h-3.5 w-3.5" /> While this runs — prep next
        </span>
        <div className="flex items-center gap-1.5">
          <Badge tone="sage" mono>~{formatPrepMinutes(totalMinutes)} prep / {formatPrepMinutes(timerMinutes)} gap</Badge>
          {countLabel && <Badge tone="sage" mono>{countLabel}</Badge>}
        </div>
      </div>
      {children}
    </div>
  );
}

/** Read-only grouped inline prep cards (used on RecipeDetailPage in legacy Prep-as-You-Go view). */
export function InlinePrepGroups({ groups, compact = false }: { groups: InlinePrepGroup[]; compact?: boolean }) {
  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
      {groups.map((grp) => {
        const dur = formatPrepMinutes(grp.totalMinutes);
        return (
          <div key={grp.key} className={`rounded-lg border border-white bg-white text-[#1F1B18] ${compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-2 text-sm'}`}>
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
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${compact ? 'mt-1.5' : 'mt-2'} ${grp.bowl!.theme.dot}`} />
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
  tasks, checkedMap, bowlBadgeByTaskId, onToggle, showAdvanceBadge = false,
}: {
  tasks: PrepTaskItem[]; checkedMap: Record<string, boolean>;
  bowlBadgeByTaskId: Map<string, IngredientBowlBadge>; onToggle: (taskId: string) => void; showAdvanceBadge?: boolean;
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
            <CheckRow variant="white" size="sm" checked={done} onToggle={() => onToggle(task.id)}>
              <span className={`block leading-snug ${done ? 'line-through' : ''}`}>{task.text}</span>
              {(bowlBadge || isAdvance || dur) && (
                <span className="mt-1 flex flex-wrap items-center gap-1.5">
                  {bowlBadge && <BowlPill name={bowlBadge.name} theme={bowlBadge.theme} compact />}
                  {isAdvance && <Badge tone="amber">Ahead</Badge>}
                  {dur && <Badge mono>~{dur}</Badge>}
                </span>
              )}
            </CheckRow>
          </li>
        );
      })}
    </ul>
  );
}
