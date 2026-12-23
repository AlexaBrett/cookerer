import { describe, expect, it } from 'vitest';
import type { RecipeDiff } from '../src/types/recipe';
import {
  formatTimerDurationLabel,
  isChatDraftActionActive,
  MAX_DRAFT_SUGGESTION_CHARS,
  parseChatMessage,
} from '../src/utils/chatActions';
import { formatDraftUpdateMessage } from '../src/utils/formatDraftSummary';

const baseParsed = (overrides: Record<string, unknown> = {}) => ({
  displayText: '',
  draftSuggestion: null,
  applyDraftInstruction: null,
  timerActions: [],
  noteAction: null,
  pendingActionKind: null,
  hadActionTag: false,
  ...overrides,
});

describe('chatActions & formatDraftSummary', () => {
  it('parseChatMessage extracts complete bare and backtick-wrapped draft tags', () => {
    expect(parseChatMessage('Key changes:\n* Sugar: 2 tbsp\n\n[[DRAFT_VERSION: Increase sugar to 2 tbsp]]')).toEqual(
      baseParsed({
        displayText: 'Key changes:\n* Sugar: 2 tbsp',
        draftSuggestion: 'Increase sugar to 2 tbsp',
        hadActionTag: true,
      })
    );

    expect(parseChatMessage('Try this:\n`[[draft_version: Add 45 g ground almonds]]`')).toEqual(
      baseParsed({
        displayText: 'Try this:',
        draftSuggestion: 'Add 45 g ground almonds',
        hadActionTag: true,
      })
    );
  });

  it('parseChatMessage extracts APPLY_DRAFT tags separately from DRAFT_VERSION suggestions', () => {
    expect(parseChatMessage('Updating now.\n[[APPLY_DRAFT: Bump sugar to 3 tbsp and simmer 10 min]]')).toEqual(
      baseParsed({
        displayText: 'Updating now.',
        applyDraftInstruction: 'Bump sugar to 3 tbsp and simmer 10 min',
        hadActionTag: true,
      })
    );

    expect(parseChatMessage('Updating\n[[APPLY_D', true)).toEqual(
      baseParsed({ displayText: 'Updating', pendingActionKind: 'apply' })
    );

    expect(parseChatMessage('Done\n`[[APPLY_DRAFT: Use 35 g butter]`')).toEqual(
      baseParsed({
        displayText: 'Done',
        applyDraftInstruction: 'Use 35 g butter',
        hadActionTag: true,
      })
    );
  });

  it('parseChatMessage extracts START_TIMER and SAVE_NOTE tags with validation, caps, recovery, and streaming prefixes', () => {
    expect(
      parseChatMessage(
        'Simmer gently for 12 minutes.\n[[START_TIMER: 12 min | Simmer sauce]]\n[[START_TIMER: 12 | simmer sauce]]\n[[START_TIMER: 0.25 | Toast spices]]\n[[START_TIMER: 5]]\n[[START_TIMER: 480 | Ignored 4th over cap]]\n`[[SAVE_NOTE: 200ml cream made the sauce silkier]]`'
      )
    ).toEqual(
      baseParsed({
        displayText: 'Simmer gently for 12 minutes.',
        timerActions: [
          { seconds: 720, label: 'Simmer sauce' },
          { seconds: 15, label: 'Toast spices' },
          { seconds: 300, label: 'Kitchen timer' },
        ],
        noteAction: '200ml cream made the sauce silkier',
        hadActionTag: true,
      })
    );

    const longLbl = 'x'.repeat(100);
    const clamped = parseChatMessage(`Ok\n[[START_TIMER: 480 | ${longLbl}]]\n[[START_TIMER: 0 | Too short]]\n[[START_TIMER: 9999 | Too long]]\n[[START_TIMER: abc]]`);
    expect(clamped.displayText).toBe('Ok');
    expect(clamped.timerActions).toHaveLength(1);
    expect(clamped.timerActions[0].seconds).toBe(480 * 60);
    expect(clamped.timerActions[0].label).toHaveLength(80);

    expect(parseChatMessage('Rest\n[[START_TIMER: 5 | Rest meat]').timerActions[0]?.seconds).toBe(300);
    expect(parseChatMessage('Noted\n[[SAVE_NOTE: Add lemon at end]').noteAction).toBe('Add lemon at end');

    expect(parseChatMessage('Wait\n[[', true)).toEqual(baseParsed({ displayText: 'Wait', pendingActionKind: 'unknown' }));
    expect(parseChatMessage('Wait\n[[S', true)).toEqual(baseParsed({ displayText: 'Wait', pendingActionKind: 'unknown' }));
    expect(parseChatMessage('Start now\n[[START_TI', true)).toEqual(baseParsed({ displayText: 'Start now', pendingActionKind: 'timer' }));
    expect(parseChatMessage('Noted\n[[SAVE_NO', true)).toEqual(baseParsed({ displayText: 'Noted', pendingActionKind: 'note' }));

    expect(formatTimerDurationLabel(30)).toBe('30s');
    expect(formatTimerDurationLabel(90)).toBe('1m 30s');
    expect(formatTimerDurationLabel(720)).toBe('12 min');
  });

  it('parseChatMessage preserves adjacent inline code backticks and nested single brackets', () => {
    expect(parseChatMessage('Bake at `180°C`[[DRAFT_VERSION: Increase sugar [2 tbsp]]]')).toEqual(
      baseParsed({
        displayText: 'Bake at `180°C`',
        draftSuggestion: 'Increase sugar [2 tbsp]',
        hadActionTag: true,
      })
    );

    expect(parseChatMessage('Use `180°C`[[DRAFT_VERSION: First]] then `[[APPLY_DRAFT: Second]]`')).toEqual(
      baseParsed({
        displayText: 'Use `180°C` then',
        draftSuggestion: 'First',
        applyDraftInstruction: 'Second',
        hadActionTag: true,
      })
    );

    expect(parseChatMessage('Bake at `180°C`[', true)).toEqual(baseParsed({ displayText: 'Bake at `180°C`' }));
  });

  it('parseChatMessage handles multiple tags, empty tags, and unclosed/truncated tags', () => {
    expect(parseChatMessage('Part 1 [[DRAFT_VERSION: First edit]]\nPart 2 [[DRAFT_VERSION: Second edit]]')).toEqual(
      baseParsed({
        displayText: 'Part 1 \nPart 2',
        draftSuggestion: 'Second edit',
        hadActionTag: true,
      })
    );

    expect(parseChatMessage('[[DRAFT_VERSION:   ]]')).toEqual(baseParsed({ hadActionTag: true }));

    expect(parseChatMessage('Tweak sauce\n[[DRAFT_VERSION: Cut passata to 350 g]')).toEqual(
      baseParsed({
        displayText: 'Tweak sauce',
        draftSuggestion: 'Cut passata to 350 g',
        hadActionTag: true,
      })
    );

    expect(parseChatMessage('Tweak sauce\n[[DRAFT_VERSION: Cut passata to 350 g')).toEqual(
      baseParsed({ displayText: 'Tweak sauce', hadActionTag: true })
    );
  });

  it('parseChatMessage streaming hides partial prefixes without false-positive badge on lone [', () => {
    expect(parseChatMessage('Add garnish [', true)).toEqual(baseParsed({ displayText: 'Add garnish' }));
    expect(parseChatMessage('Add garnish [optional]', true)).toEqual(baseParsed({ displayText: 'Add garnish [optional]' }));
    expect(parseChatMessage('Key changes\n[[DRAFT_VER', true)).toEqual(baseParsed({ displayText: 'Key changes', pendingActionKind: 'draft' }));
    expect(parseChatMessage('Key changes\n[[DRAFT_VERSION: Reduce passata', true)).toEqual(baseParsed({ displayText: 'Key changes', pendingActionKind: 'draft' }));
    expect(parseChatMessage('Note [[foo', true)).toEqual(baseParsed({ displayText: 'Note [[foo' }));
  });

  it('parseChatMessage clamps oversized suggestions and stays linear on pathological input', () => {
    const huge = 'a'.repeat(MAX_DRAFT_SUGGESTION_CHARS + 200);
    const res = parseChatMessage(`Done\n[[DRAFT_VERSION: ${huge}]]`);
    expect(res.draftSuggestion).toHaveLength(MAX_DRAFT_SUGGESTION_CHARS);
    expect(res.draftSuggestion?.endsWith('…')).toBe(true);

    const start = performance.now();
    parseChatMessage(`[[${' '.repeat(20000)}x`, true);
    parseChatMessage(`[[DRAFT_VERSION:${' '.repeat(20000)}x`, false);
    parseChatMessage('[[DRAFT_VERSION: '.repeat(1200), false);
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it('formatDraftUpdateMessage renders concise bulleted explanations for initial and incremental updates', () => {
    const emptyDiff: RecipeDiff = {
      has_changes: false,
      metadata: [],
      tags: { added: [], removed: [] },
      ingredients: { added: [], removed: [], modified: [], reordered: false },
      prep_tasks: { added: [], removed: [], modified: [], reordered: false },
      steps: { added: [], removed: [], modified: [], reordered: false },
      stats: { ingredients_added: 0, ingredients_removed: 0, ingredients_modified: 0, prep_added: 0, prep_removed: 0, prep_modified: 0, steps_added: 0, steps_removed: 0, steps_modified: 0 },
    };

    const noChangeText = formatDraftUpdateMessage({
      changeSummary: 'Checked recipe.',
      diff: emptyDiff,
      baseVersionNumber: 2,
      nextVersionNumber: 3,
      isInitialDraft: false,
    });
    expect(noChangeText).toMatch(/\*\*Updated the draft\*\*/);
    expect(noChangeText).toMatch(/No recipe fields changed/);

    const reorderedOnly = formatDraftUpdateMessage({
      changeSummary: 'Reordered ingredients by use.',
      diff: { ...emptyDiff, has_changes: true, ingredients: { ...emptyDiff.ingredients, reordered: true } },
      baseVersionNumber: 2,
      nextVersionNumber: 3,
      isInitialDraft: false,
    });
    expect(reorderedOnly).toMatch(/- \*\*Ingredients:\*\* reordered/);

    const richDiff: RecipeDiff = {
      ...emptyDiff,
      has_changes: true,
      metadata: [{ field: 'cook_time_minutes', before: 30, after: 45 }],
      ingredients: {
        added: [{ id: 'ing_9', amount: '45', unit: 'g', item: 'ground almonds', notes: '', group: '' }],
        removed: [],
        modified: [
          {
            id: 'ing_1',
            before: { id: 'ing_1', amount: '500', unit: 'g', item: 'passata', notes: '', group: '' },
            after: { id: 'ing_1', amount: '350', unit: 'g', item: 'passata', notes: '', group: '' },
            changes: { amount: { before: '500', after: '350' } },
          },
        ],
        reordered: false,
      },
      steps: {
        added: [],
        removed: [],
        modified: [
          {
            id: 'step_1',
            before_index: 0,
            after_index: 0,
            before: { id: 'step_1', text: 'Cook', timer_minutes: null },
            after: { id: 'step_1', text: 'Cook on middle shelf', timer_minutes: null },
            tokens: [],
            timer_changed: null,
          },
        ],
        reordered: false,
      },
    };

    const summary = formatDraftUpdateMessage({
      changeSummary: 'Rebalanced sauce and extended simmer.',
      diff: richDiff,
      baseVersionNumber: 2,
      nextVersionNumber: 3,
      isInitialDraft: true,
    });
    expect(summary).toMatch(/\*\*Drafted v3 from v2\*\*/);
    expect(summary).toMatch(/- \*\*Cook time:\*\* 30 min → 45 min/);
    expect(summary).toMatch(/- \*\*passata:\*\* 500 g → 350 g/);
    expect(summary).toMatch(/- \*\*Added:\*\* 45 g ground almonds/);
    expect(summary).toMatch(/- \*\*Steps:\*\* Step 1 updated/);
    expect(summary).not.toMatch(/mise en place/i);
  });

  it('isChatDraftActionActive hides draft CTAs from prior versions or messages superseded by newer versions', () => {
    const v1Created = '2026-12-19T10:00:00+00:00';
    const v1Msg = { version_id: 'ver_1', created_at: '2026-12-19T10:05:00+00:00' };
    const v2Created = '2026-12-19T10:06:00+00:00';
    const v2Msg = { version_id: 'ver_2', created_at: '2026-12-19T10:08:00+00:00' };
    const newV1Msg = { version_id: 'ver_1', created_at: '2026-12-19T10:10:00+00:00' };
    const orphanMsg = { version_id: null, created_at: '2026-12-19T10:09:00+00:00' };

    expect(isChatDraftActionActive(v1Msg, 'ver_1', v1Created)).toBe(true);
    expect(isChatDraftActionActive(v1Msg, 'ver_2', v2Created)).toBe(false);
    expect(isChatDraftActionActive(v1Msg, 'ver_1', v2Created)).toBe(false);
    expect(isChatDraftActionActive(v2Msg, 'ver_2', v2Created)).toBe(true);
    expect(isChatDraftActionActive(newV1Msg, 'ver_1', v2Created)).toBe(true);
    expect(isChatDraftActionActive(newV1Msg, 'ver_2', v2Created)).toBe(false);
    expect(isChatDraftActionActive(orphanMsg, 'ver_2', v2Created)).toBe(false);
    expect(isChatDraftActionActive(v1Msg)).toBe(true);
    expect(isChatDraftActionActive({ version_id: 'ver_1', created_at: v1Created }, 'ver_1', v1Created)).toBe(true);
    expect(isChatDraftActionActive({ version_id: 'ver_1', created_at: 'not-a-date' }, 'ver_1', v2Created)).toBe(true);
  });
});
