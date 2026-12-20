import test from 'node:test';
import assert from 'node:assert/strict';

import {
  bowlIndexToLetter,
  buildPrepAsYouGoPlan,
  formatPrepMinutes,
  parseStepBowlTokens,
  safeDuringStepBudgetMinutes,
  stripStepBowlRefs,
} from '../src/utils/prepBowls.ts';

test('bowlIndexToLetter generates spreadsheet-style letters', () => {
  assert.equal(bowlIndexToLetter(0), 'A');
  assert.equal(bowlIndexToLetter(25), 'Z');
  assert.equal(bowlIndexToLetter(26), 'AA');
  assert.equal(bowlIndexToLetter(-1), '');
});

test('parseStepBowlTokens and stripStepBowlRefs handle bowl references cleanly', () => {
  const tokens = parseStepBowlTokens('Add spices (Bowl B) and fry with [bowl a].');
  assert.deepEqual(tokens, [
    { type: 'text', value: 'Add spices ' },
    { type: 'bowl', letter: 'B', raw: '(Bowl B)' },
    { type: 'text', value: ' and fry with ' },
    { type: 'bowl', letter: 'A', raw: '[bowl a]' },
    { type: 'text', value: '.' },
  ]);
  assert.equal(stripStepBowlRefs('Add spices (Bowl B), then stir [bowl a].'), 'Add spices, then stir.');
});

test('formatPrepMinutes and safeDuringStepBudgetMinutes compute sensible kitchen timings', () => {
  assert.equal(formatPrepMinutes(0), '');
  assert.equal(formatPrepMinutes(null), '');
  assert.equal(formatPrepMinutes(12), '12m');
  assert.equal(formatPrepMinutes(60), '1h');
  assert.equal(formatPrepMinutes(95), '1h 35m');

  assert.equal(safeDuringStepBudgetMinutes(null), 0);
  assert.equal(safeDuringStepBudgetMinutes(4), 0);
  assert.equal(safeDuringStepBudgetMinutes(5), 3);
  assert.equal(safeDuringStepBudgetMinutes(20), 15);
});

test('buildPrepAsYouGoPlan keeps advance prep upfront and respects passive step time budgets and ordering', () => {
  const steps = [
    { id: 's1', text: 'Simmer broth for 15 minutes.', timer_minutes: 15 },
    { id: 's2', text: 'Add garnish (Bowl B) and serve.', timer_minutes: 2 },
  ];
  const tasks = [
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
      jit_step_id: 's1', // s1 budget is 11m; 4 + 10 > 11 -> overflows back to upfront
    },
  ];

  const plan = buildPrepAsYouGoPlan(tasks, steps);
  assert.equal(plan.hasSchedule, true);
  assert.equal(plan.hasPassiveGaps, true);
  assert.deepEqual(
    plan.upfrontTasks.map((t) => t.id),
    ['p1', 'p3']
  );
  assert.deepEqual(
    plan.duringStepTasks.get('s1')?.tasks.map((t) => t.id),
    ['p2']
  );
  assert.equal(plan.duringStepTasks.get('s1')?.totalMinutes, 4);
});
