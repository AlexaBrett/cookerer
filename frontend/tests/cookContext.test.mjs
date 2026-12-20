import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCookChatStatusNote,
  buildLiveCookContext,
  collectActiveTimerContexts,
  getTimerStatus,
} from '../src/utils/cookContext.ts';

test('getTimerStatus and collectActiveTimerContexts handle all timer states and cross-mode timers', () => {
  const pausedLong = { remainingSec: 36 * 3600, endsAt: null, finished: false, ringing: false };
  // Must compare against unclamped 48h total before clamping payload to 86400s
  assert.equal(getTimerStatus(pausedLong, 48 * 3600), 'paused');
  assert.equal(getTimerStatus({ remainingSec: 600, endsAt: null, finished: false, ringing: false }, 600), null);
  assert.equal(getTimerStatus({ remainingSec: 0, endsAt: null, finished: true, ringing: true }, 600), 'ringing');
  assert.equal(getTimerStatus({ remainingSec: 0, endsAt: null, finished: true, ringing: false }, 600), 'finished');

  const activeSteps = [
    { id: 's0', text: 'Preheat oven', timer_minutes: null },
    { id: 's1', text: 'Brine overnight', timer_minutes: 48 * 60 },
  ];
  const otherSteps = [
    { id: 'cb0', text: 'Prep aromatics', timer_minutes: null },
    { id: 'cb_idle', text: 'Idle simmer', timer_minutes: 10 },
    { id: 'cb1', text: 'Cookbook simmer', timer_minutes: 15 },
  ];
  const customTimers = [{ id: 'custom-timer-1', label: 'Rest steak', totalSec: 300 }];
  const timers = {
    s1: pausedLong,
    cb_idle: { remainingSec: 600, endsAt: null, finished: false, ringing: false },
    cb1: { remainingSec: 300, endsAt: Date.now() + 300_000, finished: false, ringing: false },
    'custom-timer-1': { remainingSec: 180, endsAt: Date.now() + 180_000, finished: false, ringing: false },
  };

  const collected = collectActiveTimerContexts(activeSteps, [...activeSteps, ...otherSteps], timers, customTimers);
  assert.equal(collected.length, 3);
  assert.deepEqual(collected[0], { label: 'Step 2', remaining_seconds: 86400, total_seconds: 86400, status: 'paused' });
  // Leading untimed/idle steps must NOT inflate the background timer counter
  assert.deepEqual(collected[1], { label: 'Other view timer 1', remaining_seconds: 300, total_seconds: 900, status: 'running' });
  assert.deepEqual(collected[2], { label: 'Rest steak', remaining_seconds: 180, total_seconds: 300, status: 'running' });
});

test('buildLiveCookContext matches prep counts per mode and omits current step during Prepare stage', () => {
  const steps = [{ id: 's1', text: 'Heat oil', timer_minutes: null }, { id: 's2', text: 'Simmer', timer_minutes: 10 }];

  // Prepare stage omits current step
  const prep = buildLiveCookContext({
    stage: 'prep', miseEnPlaceEnabled: true, useCookbookProse: false,
    donePrepChecklist: 3, totalPrepChecklist: 10, donePrepTasks: 2, totalPrepTasks: 4,
    activeSteps: steps, allTimerSteps: steps, checkedSteps: {}, timers: {},
  });
  assert.equal(prep.mode, 'prepare_first');
  assert.equal(prep.done_prep_count, 3);
  assert.equal(prep.total_prep_count, 10);
  assert.equal(prep.current_step_number, null);
  assert.equal(prep.current_step_text, null);

  // Cookbook prose reports 0/0 prep and coerces transient stage='prep' to 'cook'
  const prose = buildLiveCookContext({
    stage: 'prep', miseEnPlaceEnabled: false, useCookbookProse: true,
    donePrepChecklist: 0, totalPrepChecklist: 14, donePrepTasks: 0, totalPrepTasks: 4,
    activeSteps: steps, allTimerSteps: steps, checkedSteps: { s1: true }, timers: {},
  });
  assert.equal(prose.stage, 'cook');
  assert.equal(prose.mode, 'cookbook_prose');
  assert.equal(prose.done_prep_count, 0);
  assert.equal(prose.total_prep_count, 0);
  assert.equal(prose.current_step_number, 2);

  // Prep as You Go reports checkable prep tasks only (not read-only ingredients)
  const payg = buildLiveCookContext({
    stage: 'cook', miseEnPlaceEnabled: false, useCookbookProse: false,
    donePrepChecklist: 3, totalPrepChecklist: 12, donePrepTasks: 3, totalPrepTasks: 4,
    activeSteps: steps, allTimerSteps: steps, checkedSteps: {}, timers: {},
  });
  assert.equal(payg.mode, 'prep_as_you_go');
  assert.equal(payg.done_prep_count, 3);
  assert.equal(payg.total_prep_count, 4);
});

test('buildCookChatStatusNote surfaces ringing, finished, and running timers', () => {
  const baseCook = {
    stage: 'cook', mode: 'prepare_first', done_prep_count: 4, total_prep_count: 4,
    done_steps_count: 1, total_steps_count: 5, current_step_number: 2, current_step_text: 'Simmer', active_timers: [],
  };
  assert.equal(
    buildCookChatStatusNote(baseCook, { runningTimerCount: 0, finishedTimerCount: 1, ringingTimerCount: 1 }),
    'Step 2/5 · 1 timer ringing!'
  );
  assert.equal(
    buildCookChatStatusNote({ ...baseCook, done_steps_count: 5, current_step_number: null, current_step_text: null }, {
      runningTimerCount: 0, finishedTimerCount: 1, ringingTimerCount: 0,
    }),
    'All steps done · 1 timer done'
  );
  assert.equal(
    buildCookChatStatusNote({ ...baseCook, stage: 'prep', done_prep_count: 2, total_prep_count: 6, current_step_number: null, current_step_text: null }, {
      runningTimerCount: 2, finishedTimerCount: 0, ringingTimerCount: 0,
    }),
    'Prepare 2/6 · 2 timers running'
  );
});
