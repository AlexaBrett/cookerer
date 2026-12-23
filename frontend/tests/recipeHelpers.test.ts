import { describe, expect, it } from 'vitest';
import type { ChatMessageOut, RecipeData } from '../src/types/recipe';
import {
  buildPrepVersionPayload,
  buildSyncVersionPayload,
  errMsg,
  getSafeExternalUrl,
  groupIngredients,
  isAbortError,
  toChatTurns,
} from '../src/utils/recipeHelpers';

describe('recipeHelpers', () => {
  it('getSafeExternalUrl accepts http/https and rejects unsafe or invalid URLs', () => {
    expect(getSafeExternalUrl('https://example.com/recipe?a=1')).toBe('https://example.com/recipe?a=1');
    expect(getSafeExternalUrl('http://192.168.1.10:8000/test')).toBe('http://192.168.1.10:8000/test');
    expect(getSafeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(getSafeExternalUrl('data:text/html,hi')).toBeNull();
    expect(getSafeExternalUrl('not a url')).toBeNull();
    expect(getSafeExternalUrl(null)).toBeNull();
    expect(getSafeExternalUrl('')).toBeNull();
  });

  it('groupIngredients groups items by label in insertion order with Ingredients fallback', () => {
    const grouped = groupIngredients([
      { id: '1', item: 'chicken', amount: '500', unit: 'g', notes: '', group: 'Marinade' },
      { id: '2', item: 'salt', amount: '1', unit: 'tsp', notes: '', group: '' },
      { id: '3', item: 'yoghurt', amount: '2', unit: 'tbsp', notes: '', group: 'Marinade' },
      { id: '4', item: 'oil', amount: '1', unit: 'tbsp', notes: '', group: '   ' },
    ]);
    expect(grouped.map(([name, items]) => [name, items.map((i) => i.item)])).toEqual([
      ['Marinade', ['chicken', 'yoghurt']],
      ['Ingredients', ['salt', 'oil']],
    ]);
    expect(groupIngredients([])).toEqual([]);
  });

  it('toChatTurns trims, filters blanks, truncates long text, and caps to last 20 messages', () => {
    const msgs: ChatMessageOut[] = Array.from({ length: 25 }, (_, i) => ({
      id: `m${i}`,
      recipe_id: 'r1',
      version_id: 'v1',
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: i === 23 ? '   ' : i === 24 ? 'x'.repeat(9000) : `  msg ${i}  `,
      model_used: 'test',
      created_at: '2026-01-01T00:00:00Z',
    }));
    const turns = toChatTurns(msgs);
    expect(turns).toHaveLength(19);
    expect(turns[0].content).toBe('msg 5');
    expect(turns[turns.length - 1].content).toHaveLength(8000);
  });

  it('buildPrepVersionPayload and buildSyncVersionPayload produce clear version metadata', () => {
    const baseData: RecipeData = {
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
    expect(withCookbook.label).toBe('Prep Bowls & Cookbook');
    expect(withCookbook.data.mode_sync_stale).toBe('');
    expect(withCookbook.data.cookbook_steps).toHaveLength(1);

    const prepOnly = buildPrepVersionPayload('v1', baseData, {
      prep_tasks: [{ id: 'p1', text: 'Dice onion', ingredient_ids: [] }],
    });
    expect(prepOnly.label).toBe('Prep Bowls');
    expect(prepOnly.data.steps[0].text).toBe('Old step');

    const synced = buildSyncVersionPayload('v2', 'cookbook', { ...baseData, mode_sync_stale: '' });
    expect(synced.label).toBe('Synced Prep Bowls');
    expect(synced.change_summary).toMatch(/Cookbook prose/);
  });

  it('errMsg and isAbortError classify errors safely across realms', () => {
    expect(errMsg(new Error('boom'), 'fallback')).toBe('boom');
    expect(errMsg('plain string', 'fallback')).toBe('fallback');
    expect(isAbortError(new DOMException('aborted', 'AbortError'))).toBe(true);
    expect(isAbortError({ name: 'AbortError' })).toBe(true);
    expect(isAbortError(new Error('other'))).toBe(false);
  });
});
