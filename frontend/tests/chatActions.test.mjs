import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatTimerDurationLabel,
  isChatDraftActionActive,
  MAX_DRAFT_SUGGESTION_CHARS,
  parseChatMessage,
} from '../src/utils/chatActions.ts';
import { formatDraftUpdateMessage } from '../src/utils/formatDraftSummary.ts';

const baseParsed = (overrides = {}) => ({
  displayText: '',
  draftSuggestion: null,
  applyDraftInstruction: null,
  timerActions: [],
  noteAction: null,
  pendingActionKind: null,
  hadActionTag: false,
  ...overrides,
});

test('parseChatMessage extracts complete bare and backtick-wrapped draft tags', () => {
  assert.deepEqual(
    parseChatMessage('Key changes:\n* Sugar: 2 tbsp\n\n[[DRAFT_VERSION: Increase sugar to 2 tbsp]]'),
    baseParsed({
      displayText: 'Key changes:\n* Sugar: 2 tbsp',
      draftSuggestion: 'Increase sugar to 2 tbsp',
      hadActionTag: true,
    })
  );

  assert.deepEqual(
    parseChatMessage('Try this:\n`[[draft_version: Add 45 g ground almonds]]`'),
    baseParsed({
      displayText: 'Try this:',
      draftSuggestion: 'Add 45 g ground almonds',
      hadActionTag: true,
    })
  );
});

test('parseChatMessage extracts APPLY_DRAFT tags separately from DRAFT_VERSION suggestions', () => {
  assert.deepEqual(
    parseChatMessage('Updating now.\n[[APPLY_DRAFT: Bump sugar to 3 tbsp and simmer 10 min]]'),
    baseParsed({
      displayText: 'Updating now.',
      applyDraftInstruction: 'Bump sugar to 3 tbsp and simmer 10 min',
      hadActionTag: true,
    })
  );

  assert.deepEqual(
    parseChatMessage('Updating\n[[APPLY_D', true),
    baseParsed({ displayText: 'Updating', pendingActionKind: 'apply' })
  );

  assert.deepEqual(
    parseChatMessage('Done\n`[[APPLY_DRAFT: Use 35 g butter]`'),
    baseParsed({
      displayText: 'Done',
      applyDraftInstruction: 'Use 35 g butter',
      hadActionTag: true,
    })
  );
});

test('parseChatMessage extracts START_TIMER and SAVE_NOTE tags with validation, caps, recovery, and streaming prefixes', () => {
  assert.deepEqual(
    parseChatMessage(
      'Simmer gently for 12 minutes.\n[[START_TIMER: 12 min | Simmer sauce]]\n[[START_TIMER: 12 | simmer sauce]]\n[[START_TIMER: 0.25 | Toast spices]]\n[[START_TIMER: 5]]\n[[START_TIMER: 480 | Ignored 4th over cap]]\n`[[SAVE_NOTE: 200ml cream made the sauce silkier]]`'
    ),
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

  // 80-char label clamp + invalid/out-of-range timers stripped cleanly
  const longLbl = 'x'.repeat(100);
  const clamped = parseChatMessage(`Ok\n[[START_TIMER: 480 | ${longLbl}]]\n[[START_TIMER: 0 | Too short]]\n[[START_TIMER: 9999 | Too long]]\n[[START_TIMER: abc]]`);
  assert.equal(clamped.displayText, 'Ok');
  assert.equal(clamped.timerActions.length, 1);
  assert.equal(clamped.timerActions[0].seconds, 480 * 60);
  assert.equal(clamped.timerActions[0].label.length, 80);

  // Unclosed trailing recovery for START_TIMER & SAVE_NOTE
  assert.equal(parseChatMessage('Rest\n[[START_TIMER: 5 | Rest meat]').timerActions[0]?.seconds, 300);
  assert.equal(parseChatMessage('Noted\n[[SAVE_NOTE: Add lemon at end]').noteAction, 'Add lemon at end');

  // Ambiguous streaming prefixes return 'unknown' (no draft flash), unambiguous prefixes return exact kind
  assert.deepEqual(parseChatMessage('Wait\n[[', true), baseParsed({ displayText: 'Wait', pendingActionKind: 'unknown' }));
  assert.deepEqual(parseChatMessage('Wait\n[[S', true), baseParsed({ displayText: 'Wait', pendingActionKind: 'unknown' }));
  assert.deepEqual(parseChatMessage('Start now\n[[START_TI', true), baseParsed({ displayText: 'Start now', pendingActionKind: 'timer' }));
  assert.deepEqual(parseChatMessage('Noted\n[[SAVE_NO', true), baseParsed({ displayText: 'Noted', pendingActionKind: 'note' }));

  assert.equal(formatTimerDurationLabel(30), '30s');
  assert.equal(formatTimerDurationLabel(90), '1m 30s');
  assert.equal(formatTimerDurationLabel(720), '12 min');
});

test('parseChatMessage preserves adjacent inline code backticks and nested single brackets', () => {
  assert.deepEqual(
    parseChatMessage('Bake at `180°C`[[DRAFT_VERSION: Increase sugar [2 tbsp]]]'),
    baseParsed({
      displayText: 'Bake at `180°C`',
      draftSuggestion: 'Increase sugar [2 tbsp]',
      hadActionTag: true,
    })
  );

  assert.deepEqual(
    parseChatMessage('Use `180°C`[[DRAFT_VERSION: First]] then `[[APPLY_DRAFT: Second]]`'),
    baseParsed({
      displayText: 'Use `180°C` then',
      draftSuggestion: 'First',
      applyDraftInstruction: 'Second',
      hadActionTag: true,
    })
  );

  assert.deepEqual(parseChatMessage('Bake at `180°C`[', true), baseParsed({ displayText: 'Bake at `180°C`' }));
});

test('parseChatMessage handles multiple tags, empty tags, and unclosed/truncated tags', () => {
  assert.deepEqual(
    parseChatMessage('Part 1 [[DRAFT_VERSION: First edit]]\nPart 2 [[DRAFT_VERSION: Second edit]]'),
    baseParsed({
      displayText: 'Part 1 \nPart 2',
      draftSuggestion: 'Second edit',
      hadActionTag: true,
    })
  );

  assert.deepEqual(parseChatMessage('[[DRAFT_VERSION:   ]]'), baseParsed({ hadActionTag: true }));

  assert.deepEqual(
    parseChatMessage('Tweak sauce\n[[DRAFT_VERSION: Cut passata to 350 g]'),
    baseParsed({
      displayText: 'Tweak sauce',
      draftSuggestion: 'Cut passata to 350 g',
      hadActionTag: true,
    })
  );

  assert.deepEqual(
    parseChatMessage('Tweak sauce\n[[DRAFT_VERSION: Cut passata to 350 g'),
    baseParsed({ displayText: 'Tweak sauce', hadActionTag: true })
  );
});

test('parseChatMessage streaming hides partial prefixes without false-positive badge on lone [', () => {
  assert.deepEqual(parseChatMessage('Add garnish [', true), baseParsed({ displayText: 'Add garnish' }));
  assert.deepEqual(parseChatMessage('Add garnish [optional]', true), baseParsed({ displayText: 'Add garnish [optional]' }));
  assert.deepEqual(parseChatMessage('Key changes\n[[DRAFT_VER', true), baseParsed({ displayText: 'Key changes', pendingActionKind: 'draft' }));
  assert.deepEqual(parseChatMessage('Key changes\n[[DRAFT_VERSION: Reduce passata', true), baseParsed({ displayText: 'Key changes', pendingActionKind: 'draft' }));
  assert.deepEqual(parseChatMessage('Note [[foo', true), baseParsed({ displayText: 'Note [[foo' }));
});

test('parseChatMessage clamps oversized suggestions and stays linear on pathological whitespace', () => {
  const huge = 'a'.repeat(MAX_DRAFT_SUGGESTION_CHARS + 200);
  const res = parseChatMessage(`Done\n[[DRAFT_VERSION: ${huge}]]`);
  assert.equal(res.draftSuggestion?.length, MAX_DRAFT_SUGGESTION_CHARS);
  assert.ok(res.draftSuggestion?.endsWith('…'));

  const start = performance.now();
  const pathological = `[[${' '.repeat(20000)}x`;
  parseChatMessage(pathological, true);
  parseChatMessage(`[[DRAFT_VERSION:${' '.repeat(20000)}x`, false);
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 200, `Expected linear runtime, got ${elapsedMs}ms`);
});

test('formatDraftUpdateMessage renders concise bulleted explanations for initial and incremental updates', () => {
  const emptyDiff = {
    has_changes: false,
    metadata: [],
    tags: { added: [], removed: [] },
    ingredients: { added: [], removed: [], modified: [], reordered: false },
    prep_tasks: { added: [], removed: [], modified: [], reordered: false },
    steps: { added: [], removed: [], modified: [], reordered: false },
    stats: {},
  };

  const noChangeText = formatDraftUpdateMessage({
    changeSummary: 'Checked recipe.',
    diff: emptyDiff,
    baseVersionNumber: 2,
    nextVersionNumber: 3,
    isInitialDraft: false,
  });
  assert.match(noChangeText, /\*\*Updated the draft\*\*/);
  assert.match(noChangeText, /No recipe fields changed/);

  const reorderedOnly = formatDraftUpdateMessage({
    changeSummary: 'Reordered ingredients by use.',
    diff: {
      ...emptyDiff,
      has_changes: true,
      ingredients: { ...emptyDiff.ingredients, reordered: true },
    },
    baseVersionNumber: 2,
    nextVersionNumber: 3,
    isInitialDraft: false,
  });
  assert.match(reorderedOnly, /- \*\*Ingredients:\*\* reordered/);

  const richDiff = {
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
  assert.match(summary, /\*\*Drafted v3 from v2\*\*/);
  assert.match(summary, /- \*\*Cook time:\*\* 30 min → 45 min/);
  assert.match(summary, /- \*\*passata:\*\* 500 g → 350 g/);
  assert.match(summary, /- \*\*Added:\*\* 45 g ground almonds/);
  assert.match(summary, /- \*\*Steps:\*\* Step 1 updated/);
  assert.ok(!/mise en place/i.test(summary));
});

test('isChatDraftActionActive hides draft CTAs from prior versions or messages superseded by newer versions', () => {
  const v1Created = '2026-12-19T10:00:00+00:00';
  const v1Msg = { version_id: 'ver_1', created_at: '2026-12-19T10:05:00+00:00' };
  const v2Created = '2026-12-19T10:06:00+00:00';
  const v2Msg = { version_id: 'ver_2', created_at: '2026-12-19T10:08:00+00:00' };
  const newV1Msg = { version_id: 'ver_1', created_at: '2026-12-19T10:10:00+00:00' };
  const orphanMsg = { version_id: null, created_at: '2026-12-19T10:09:00+00:00' };

  assert.equal(isChatDraftActionActive(v1Msg, 'ver_1', v1Created), true);
  assert.equal(isChatDraftActionActive(v1Msg, 'ver_2', v2Created), false);
  assert.equal(isChatDraftActionActive(v1Msg, 'ver_1', v2Created), false);
  assert.equal(isChatDraftActionActive(v2Msg, 'ver_2', v2Created), true);
  assert.equal(isChatDraftActionActive(newV1Msg, 'ver_1', v2Created), true);
  assert.equal(isChatDraftActionActive(newV1Msg, 'ver_2', v2Created), false);
  assert.equal(isChatDraftActionActive(orphanMsg, 'ver_2', v2Created), false);
  assert.equal(isChatDraftActionActive(v1Msg), true);
  assert.equal(isChatDraftActionActive({ version_id: 'ver_1', created_at: v1Created }, 'ver_1', v1Created), true);
  assert.equal(isChatDraftActionActive({ version_id: 'ver_1', created_at: 'not-a-date' }, 'ver_1', v2Created), true);
  assert.equal(isChatDraftActionActive(v1Msg, 'ver_1', v1Created), true);
});
