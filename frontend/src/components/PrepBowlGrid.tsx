import type { PrepTaskItem } from '../types/recipe';
import type { PrepBowlGroup } from '../utils/prepBowls';
import { CheckRow } from './ui';

interface PrepBowlGridProps {
  groups: PrepBowlGroup[];
  hasBowls: boolean;
  tasks: PrepTaskItem[];
  /** Pass checkedMap + onToggleTask to render interactive checklist mode (Cook Mode). */
  checkedMap?: Record<string, boolean>;
  onToggleTask?: (taskId: string) => void;
  onToggleBowl?: (taskIds: string[], checked: boolean) => void;
}

export function PrepBowlGrid({ groups, hasBowls, tasks, checkedMap, onToggleTask, onToggleBowl }: PrepBowlGridProps) {
  const interactive = Boolean(checkedMap && onToggleTask);

  if (!hasBowls) {
    if (interactive) {
      return (
        <ul className="space-y-2">
          {tasks.map((task) => {
            const done = !!checkedMap![task.id];
            return (
              <li key={task.id}>
                <CheckRow checked={done} onToggle={() => onToggleTask!(task.id)}>
                  <span className={`text-base leading-snug ${done ? 'line-through' : ''}`}>{task.text}</span>
                </CheckRow>
              </li>
            );
          })}
        </ul>
      );
    }
    return (
      <ol className="space-y-1.5 text-sm text-ink">
        {tasks.map((task, idx) => (
          <li key={task.id} className="flex items-start gap-2.5">
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white font-mono text-2xs font-semibold text-sage">{idx + 1}</span>
            <span>{task.text}</span>
          </li>
        ))}
      </ol>
    );
  }

  return (
    <div className={interactive ? 'space-y-3' : 'grid gap-3 sm:grid-cols-2'}>
      {groups.map((grp) => {
        const doneInBowl = interactive ? grp.tasks.filter((t) => checkedMap![t.id]).length : 0;
        const allDone = interactive && doneInBowl === grp.tasks.length && grp.tasks.length > 0;
        const HeadingTag = interactive ? 'h5' : 'h3';

        return (
          <div key={grp.key} className={`overflow-hidden rounded-xl border bg-white ${grp.theme.cardBorder}`}>
            <div className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 ${grp.theme.headerBg}`}>
              <div className="flex min-w-0 items-center gap-2">
                {grp.bowlLetter != null ? (
                  <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-2xs font-bold text-white ${grp.theme.checkFill}`}>{grp.bowlLetter}</span>
                ) : (
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${grp.theme.dot}`} />
                )}
                <HeadingTag className={`truncate font-semibold ${interactive ? 'text-sm' : 'text-xs'} ${grp.theme.headerText}`}>{grp.name}</HeadingTag>
                {interactive && (
                  <span className={`rounded-full bg-white/75 px-2 py-0.5 font-mono text-2xs font-semibold ${grp.theme.headerText}`}>
                    {doneInBowl}/{grp.tasks.length}
                  </span>
                )}
              </div>
              {interactive && onToggleBowl ? (
                <button
                  type="button" aria-pressed={allDone}
                  aria-label={allDone ? `Uncheck all tasks in ${grp.name}` : `Check all tasks in ${grp.name}`}
                  onClick={() => onToggleBowl(grp.tasks.map((t) => t.id), !allDone)}
                  className={`inline-flex min-h-6 items-center rounded-md bg-white/80 px-2 py-1 text-2xs font-semibold transition hover:bg-white focus-ring ${grp.theme.headerText}`}
                >
                  {allDone ? 'Uncheck bowl' : 'Check bowl'}
                </button>
              ) : (
                <span className={`rounded-full bg-white/75 px-2 py-0.5 font-mono text-2xs font-semibold ${grp.theme.headerText}`}>{grp.tasks.length}</span>
              )}
            </div>

            {interactive ? (
              <ul className="divide-y divide-sand">
                {grp.tasks.map((task) => {
                  const done = !!checkedMap![task.id];
                  return (
                    <li key={task.id}>
                      <CheckRow
                        variant="list"
                        checked={done}
                        onToggle={() => onToggleTask!(task.id)}
                        checkedBoxClassName={`${grp.theme.checkFill} text-white`}
                        uncheckedBoxClassName={`${grp.theme.checkBorder} bg-white`}
                      >
                        <span className={`text-base leading-snug ${done ? 'line-through' : ''}`}>{task.text}</span>
                      </CheckRow>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <ul className="space-y-1.5 p-3 text-sm text-ink">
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
