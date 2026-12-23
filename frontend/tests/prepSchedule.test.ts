import { describe, expect, it } from 'vitest';
import type { PrepTaskItem } from '../src/types/recipe';
import {
  bowlIndexToLetter,
  buildPrepAsYouGoPlan,
  formatPrepMinutes,
  parseStepBowlTokens,
  safeDuringStepBudgetMinutes,
  stripStepBowlRefs,
} from '../src/utils/prepBowls';

describe('prepSchedule', () => {
  it('bowlIndexToLetter generates spreadsheet-style letters', () => {
    expect(bowlIndexToLetter(0)).toBe('A');
    expect(bowlIndexToLetter(25)).toBe('Z');
    expect(bowlIndexToLetter(26)).toBe('AA');
    expect(bowlIndexToLetter(-1)).toBe('');
  });

  it('parseStepBowlTokens and stripStepBowlRefs handle bowl references cleanly', () => {
    expect(parseStepBowlTokens('Add spices (Bowl B) and fry with [bowl a].')).toEqual([
      { type: 'text', value: 'Add spices ' },
      { type: 'bowl', letter: 'B', raw: '(Bowl B)' },
      { type: 'text', value: ' and fry with ' },
      { type: 'bowl', letter: 'A', raw: '[bowl a]' },
      { type: 'text', value: '.' },
    ]);
    expect(stripStepBowlRefs('Add spices (Bowl B), then stir [bowl a].')).toBe('Add spices, then stir.');
  });

  it('formatPrepMinutes and safeDuringStepBudgetMinutes compute sensible kitchen timings', () => {
    expect(formatPrepMinutes(0)).toBe('');
    expect(formatPrepMinutes(null)).toBe('');
    expect(formatPrepMinutes(12)).toBe('12m');
    expect(formatPrepMinutes(60)).toBe('1h');
    expect(formatPrepMinutes(95)).toBe('1h 35m');

    expect(safeDuringStepBudgetMinutes(null)).toBe(0);
    expect(safeDuringStepBudgetMinutes(4)).toBe(0);
    expect(safeDuringStepBudgetMinutes(5)).toBe(3);
    expect(safeDuringStepBudgetMinutes(20)).toBe(15);
  });

  it('buildPrepAsYouGoPlan keeps advance prep upfront and respects passive step time budgets and ordering', () => {
    const steps = [
      { id: 's1', text: 'Simmer broth for 15 minutes.', timer_minutes: 15 },
      { id: 's2', text: 'Add garnish (Bowl B) and serve.', timer_minutes: 2 },
    ];
    const tasks: PrepTaskItem[] = [
      {
        id: 'p1',
        text: 'Marinate chicken for 30 minutes',
        ingredient_ids: [],
        bowl: 'Chicken',
        estimated_minutes: 5,
        jit_placement: 'during_step',
        jit_step_id: 's1',
      },
      {
        id: 'p2',
        text: 'Chop fresh coriander',
        ingredient_ids: [],
        bowl: 'Garnish',
        estimated_minutes: 4,
        jit_placement: 'during_step',
        jit_step_id: 's1',
      },
      {
        id: 'p3',
        text: 'Grate huge pile of carrots',
        ingredient_ids: [],
        bowl: 'Carrots',
        estimated_minutes: 10,
        jit_placement: 'during_step',
        jit_step_id: 's1',
      },
    ];

    const plan = buildPrepAsYouGoPlan(tasks, steps);
    expect(plan.hasSchedule).toBe(true);
    expect(plan.hasPassiveGaps).toBe(true);
    expect(plan.upfrontTasks.map((t) => t.id)).toEqual(['p1', 'p3']);
    expect(plan.duringStepTasks.get('s1')?.tasks.map((t) => t.id)).toEqual(['p2']);
    expect(plan.duringStepTasks.get('s1')?.totalMinutes).toBe(4);
  });
});
