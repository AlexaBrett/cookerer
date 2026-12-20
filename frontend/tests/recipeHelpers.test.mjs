import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPrepVersionPayload,
  buildSyncVersionPayload,
  errMsg,
  getSafeExternalUrl,
  groupIngredients,
  isAbortError,
  toChatTurns,
} from '../src/utils/recipeHelpers.ts';

test('getSafeExternalUrl accepts http/https and rejects unsafe or invalid URLs', () => {
  assert.equal(getSafeExternalUrl('https://example.com/recipe?a=1'), 'https://example.com/recipe?a=1');
  assert.equal(getSafeExternalUrl('http://192.168.1.10:8000/test'), 'http://192.168.1.10:8000/test');
  assert.equal(getSafeExternalUrl('javascript:alert(1)'), null);
  assert.equal(getSafeExternalUrl('data:text/html,hi'), null);
  assert.equal(getSafeExternalUrl('not a url'), null);
  assert.equal(getSafeExternalUrl(null), null);
  assert.equal(getSafeExternalUrl(''), null);
});

test('groupIngredients groups items by label in insertion order with Ingredients fallback', () => {
  const grouped = groupIngredients([
    { id: '1', item: 'chicken', amount: '500', unit: 'g', notes: '', group: 'Marinade' },
    { id: '2', item: 'salt', amount: '1', unit: 'tsp', notes: '', group: '' },
    { id: '3', item: 'yoghurt', amount: '2', unit: 'tbsp', notes: '', group: 'Marinade' },
    { id: '4', item: 'oil', amount: '1', unit: 'tbsp', notes: '', group: '   ' },
  ]);
  assert.deepEqual(
    grouped.map(([name, items]) => [name, items.map((i) => i.item)]),
    [
      ['Marinade', ['chicken', 'yoghurt']],
      ['Ingredients', ['salt', 'oil']],
    ]
  );
  assert.deepEqual(groupIngredients([]), []);
});

test('toChatTurns trims, filters blanks, truncates long text, and caps to last 20 messages', () => {
  const msgs = Array.from({ length: 25 }, (_, i) => ({
    id: `m${i}`,
    recipe_id: 'r1',
    version_id: 'v1',
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: i === 23 ? '   ' : i === 24 ? 'x'.repeat(9000) : `  msg ${i}  `,
    model_used: 'test',
    created_at: '2026-01-01T00:00:00Z',
  }));
  const turns = toChatTurns(msgs);
  assert.equal(turns.length, 19); // last 20 minus the blank message #23
  assert.equal(turns[0].content, 'msg 5');
  assert.equal(turns[turns.length - 1].content.length, 8000);
});

test('buildPrepVersionPayload and buildSyncVersionPayload produce clear version metadata', () => {
  const baseData = {
    title: 'Curry',
    description: '',
    servings: '4',
    prep_time_minutes: 15,
    cook_time_minutes: 30,
    tags: [],
    ingredients: [],
    prep_tasks: [{ id: 'p0', text: 'Old prep', ingredient_ids: [] }],
    steps: [{ id: 's1', text: 'Old step', timer_minutes: null }],
    cookbook_steps: [],
    mode_sync_stale: 'mise_en_place',
  };

  const withCookbook = buildPrepVersionPayload('v1', baseData, {
    prep_tasks: [{ id: 'p1', text: 'Dice onion', ingredient_ids: [] }],
    steps: [{ id: 's1', text: 'Fry onion (Bowl A)', timer_minutes: 5 }],
    cookbook_steps: [{ id: 'c1', text: 'Dice and fry onion.', timer_minutes: 5 }],
  });
  assert.equal(withCookbook.label, 'Prep Bowls & Cookbook');
  assert.equal(withCookbook.data.mode_sync_stale, '');
  assert.equal(withCookbook.data.cookbook_steps.length, 1);

  const prepOnly = buildPrepVersionPayload('v1', baseData, {
    prep_tasks: [{ id: 'p1', text: 'Dice onion', ingredient_ids: [] }],
  });
  assert.equal(prepOnly.label, 'Prep Bowls');
  assert.equal(prepOnly.data.steps[0].text, 'Old step');

  const synced = buildSyncVersionPayload('v2', 'cookbook', { ...baseData, mode_sync_stale: '' });
  assert.equal(synced.label, 'Synced Prep Bowls');
  assert.match(synced.change_summary, /Cookbook prose/);
});

test('errMsg and isAbortError classify errors safely', () => {
  assert.equal(errMsg(new Error('boom'), 'fallback'), 'boom');
  assert.equal(errMsg('plain string', 'fallback'), 'fallback');
  assert.equal(isAbortError(new DOMException('aborted', 'AbortError')), true);
  assert.equal(isAbortError(new Error('other')), false);
});
