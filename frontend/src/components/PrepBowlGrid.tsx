import { Check } from 'lucide-react';
import type { PrepTaskItem } from '../types/recipe';
import type { PrepBowlGroup } from '../utils/prepBowls';

interface PrepBowlGridProps {
  groups: PrepBowlGroup[];
  hasBowls: boolean;
  tasks: PrepTaskItem[];
  /** Pass checkedMap + onToggleTask to render interactive checklist mode (Cook Mode). */
  checkedMap?: Record<string, boolean>;
  onToggleTask?: (taskId: string) => void;
  onToggleBowl?: (taskIds: string[], checked: boolean) => void;
}

export function PrepBowlGrid({
  groups,
  hasBowls,
  tasks,
  checkedMap,
  onToggleTask,
  onToggleBowl,
}: PrepBowlGridProps) {
  const interactive = Boolean(checkedMap && onToggleTask);

  if (!hasBowls) {
    if (interactive) {
      return (
        <ul className="space-y-2">
          {tasks.map((task) => {
            const done = !!checkedMap![task.id];
            return (
              <li key={task.id}>
                <button
                  type="button"
                  aria-pressed={done}
                  onClick={() => onToggleTask!(task.id)}
                  className={`flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                    done
                      ? 'border-[#3D6B56]/30 bg-[#EFF5F2]/70 text-[#6B6056]'
                      : 'border-[#E5DDD2] bg-white text-[#1F1B18] hover:border-[#3D6B56]/50'
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                      done ? 'border-[#3D6B56] bg-[#3D6B56] text-white' : 'border-[#C8BEB0] bg-white'
                    }`}
                  >
                    {done && <Check className="h-3.5 w-3.5" />}
                  </span>
                  <span className={`text-base leading-snug ${done ? 'line-through' : ''}`}>
                    {task.text}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      );
    }

    return (
      <ol className="space-y-1.5 text-sm text-[#1F1B18]">
        {tasks.map((task, idx) => (
          <li key={task.id} className="flex items-start gap-2.5">
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white font-mono text-[11px] font-semibold text-[#3D6B56]">
              {idx + 1}
            </span>
            <span>{task.text}</span>
          </li>
        ))}
      </ol>
    );
  }

  return (
    <div className={interactive ? 'space-y-3' : 'grid gap-3 sm:grid-cols-2'}>
      {groups.map((grp) => {
        const doneInBowl = interactive
          ? grp.tasks.filter((t) => checkedMap![t.id]).length
          : 0;
        const allDone = interactive && doneInBowl === grp.tasks.length && grp.tasks.length > 0;

        return (
          <div
            key={grp.key}
            className={`overflow-hidden rounded-xl border bg-white ${grp.theme.cardBorder}`}
          >
            <div
              className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 ${grp.theme.headerBg}`}
            >
              <div className="flex min-w-0 items-center gap-2">
                {grp.bowlLetter != null ? (
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-bold text-white ${grp.theme.checkFill}`}
                  >
                    {grp.bowlLetter}
                  </span>
                ) : (
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${grp.theme.dot}`} />
                )}
                {interactive ? (
                  <h5 className={`truncate text-sm font-semibold ${grp.theme.headerText}`}>
                    {grp.name}
                  </h5>
                ) : (
                  <h3 className={`truncate text-xs font-semibold ${grp.theme.headerText}`}>
                    {grp.name}
                  </h3>
                )}
                {interactive && (
                  <span
                    className={`rounded-full bg-white/75 px-2 py-0.5 font-mono text-[11px] font-semibold ${grp.theme.headerText}`}
                  >
                    {doneInBowl}/{grp.tasks.length}
                  </span>
                )}
              </div>
              {interactive && onToggleBowl ? (
                <button
                  type="button"
                  aria-pressed={allDone}
                  aria-label={
                    allDone
                      ? `Uncheck all tasks in ${grp.name}`
                      : `Check all tasks in ${grp.name}`
                  }
                  onClick={() => onToggleBowl(grp.tasks.map((t) => t.id), !allDone)}
                  className={`rounded-md bg-white/80 px-2 py-0.5 text-[11px] font-semibold transition hover:bg-white ${grp.theme.headerText}`}
                >
                  {allDone ? 'Uncheck bowl' : 'Check bowl'}
                </button>
              ) : (
                <span
                  className={`rounded-full bg-white/75 px-2 py-0.5 font-mono text-[10px] font-semibold ${grp.theme.headerText}`}
                >
                  {grp.tasks.length}
                </span>
              )}
            </div>

            {interactive ? (
              <ul className="divide-y divide-[#F2ECE3]">
                {grp.tasks.map((task) => {
                  const done = !!checkedMap![task.id];
                  return (
                    <li key={task.id}>
                      <button
                        type="button"
                        aria-pressed={done}
                        onClick={() => onToggleTask!(task.id)}
                        className={`flex w-full items-start gap-3 px-3.5 py-3 text-left transition ${
                          done
                            ? 'bg-[#FAF7F2]/70 text-[#6B6056]'
                            : 'bg-white text-[#1F1B18] hover:bg-[#FAF7F2]/50'
                        }`}
                      >
                        <span
                          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                            done
                              ? `${grp.theme.checkFill} text-white`
                              : `${grp.theme.checkBorder} bg-white`
                          }`}
                        >
                          {done && <Check className="h-3.5 w-3.5" />}
                        </span>
                        <span className={`text-base leading-snug ${done ? 'line-through' : ''}`}>
                          {task.text}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <ul className="space-y-1.5 p-3 text-sm text-[#1F1B18]">
                {grp.tasks.map((task) => (
                  <li key={task.id} className="flex items-start gap-2">
                    <span className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${grp.theme.dot}`} />
                    <span className="leading-snug">{task.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
