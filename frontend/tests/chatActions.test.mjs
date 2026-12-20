import assert from 'node:assert/strict';
import test from 'node:test';
import { isChatDraftActionActive, MAX_DRAFT_SUGGESTION_CHARS, parseChatMessage } from '../src/utils/chatActions.ts';
import { formatDraftUpdateMessage } from '../src/utils/formatDraftSummary.ts';

test('parseChatMessage extracts complete bare and backtick-wrapped draft tags', () => {
  assert.deepEqual(
    parseChatMessage('Key changes:\n* Sugar: 2 tbsp\n\n[[DRAFT_VERSION: Increase sugar to 2 tbsp]]'),
    {
      displayText: 'Key changes:\n* Sugar: 2 tbsp',
      draftSuggestion: 'Increase sugar to 2 tbsp',
      applyDraftInstruction: null,
      pendingDraftTag: false,
      pendingDraftKind: null,
      hadDraftTag: true,
    }
  );

  assert.deepEqual(parseChatMessage('Try this:\n`[[draft_version: Add 45 g ground almonds]]`'), {
    displayText: 'Try this:',
    draftSuggestion: 'Add 45 g ground almonds',
    applyDraftInstruction: null,
    pendingDraftTag: false,
    pendingDraftKind: null,
    hadDraftTag: true,
  });
});

test('parseChatMessage extracts APPLY_DRAFT tags separately from DRAFT_VERSION suggestions', () => {
  assert.deepEqual(
    parseChatMessage('Updating now.\n[[APPLY_DRAFT: Bump sugar to 3 tbsp and simmer 10 min]]'),
    {
      displayText: 'Updating now.',
      draftSuggestion: null,
      applyDraftInstruction: 'Bump sugar to 3 tbsp and simmer 10 min',
      pendingDraftTag: false,
      pendingDraftKind: null,
      hadDraftTag: true,
    }
  );

  assert.deepEqual(parseChatMessage('Updating\n[[APPLY_D', true), {
    displayText: 'Updating',
    draftSuggestion: null,
    applyDraftInstruction: null,
    pendingDraftTag: true,
    pendingDraftKind: 'apply',
    hadDraftTag: false,
  });

  // Backtick-wrapped tag missing second `]` recovers cleanly
  assert.deepEqual(parseChatMessage('Done\n`[[APPLY_DRAFT: Use 35 g butter]`'), {
    displayText: 'Done',
    draftSuggestion: null,
    applyDraftInstruction: 'Use 35 g butter',
    pendingDraftTag: false,
    pendingDraftKind: null,
    hadDraftTag: true,
  });
});

test('parseChatMessage preserves adjacent inline code backticks and nested single brackets', () => {
  assert.deepEqual(
    parseChatMessage('Bake at `180°C`[[DRAFT_VERSION: Increase sugar [2 tbsp]]]'),
    {
      displayText: 'Bake at `180°C`',
      draftSuggestion: 'Increase sugar [2 tbsp]',
      applyDraftInstruction: null,
      pendingDraftTag: false,
      pendingDraftKind: null,
      hadDraftTag: true,
    }
  );

  assert.deepEqual(
    parseChatMessage('Use `180°C`[[DRAFT_VERSION: First]] then `[[APPLY_DRAFT: Second]]`'),
    {
      displayText: 'Use `180°C` then',
      draftSuggestion: 'First',
      applyDraftInstruction: 'Second',
      pendingDraftTag: false,
      pendingDraftKind: null,
      hadDraftTag: true,
    }
  );

  assert.deepEqual(parseChatMessage('Bake at `180°C`[', true), {
    displayText: 'Bake at `180°C`',
    draftSuggestion: null,
    applyDraftInstruction: null,
    pendingDraftTag: false,
    pendingDraftKind: null,
    hadDraftTag: false,
  });
});

test('parseChatMessage handles multiple tags, empty tags, and unclosed/truncated tags', () => {
  assert.deepEqual(
    parseChatMessage('Part 1 [[DRAFT_VERSION: First edit]]\nPart 2 [[DRAFT_VERSION: Second edit]]'),
    {
      displayText: 'Part 1 \nPart 2',
      draftSuggestion: 'Second edit',
      applyDraftInstruction: null,
      pendingDraftTag: false,
      pendingDraftKind: null,
      hadDraftTag: true,
    }
  );

  assert.deepEqual(parseChatMessage('[[DRAFT_VERSION:   ]]'), {
    displayText: '',
    draftSuggestion: null,
    applyDraftInstruction: null,
    pendingDraftTag: false,
    pendingDraftKind: null,
    hadDraftTag: true,
  });

  assert.deepEqual(parseChatMessage('Tweak sauce\n[[DRAFT_VERSION: Cut passata to 350 g]'), {
    displayText: 'Tweak sauce',
    draftSuggestion: 'Cut passata to 350 g',
    applyDraftInstruction: null,
    pendingDraftTag: false,
    pendingDraftKind: null,
    hadDraftTag: true,
  });

  assert.deepEqual(parseChatMessage('Tweak sauce\n[[DRAFT_VERSION: Cut passata to 350 g'), {
    displayText: 'Tweak sauce',
    draftSuggestion: null,
    applyDraftInstruction: null,
    pendingDraftTag: false,
    pendingDraftKind: null,
    hadDraftTag: true,
  });
});

test('parseChatMessage streaming hides partial prefixes without false-positive badge on lone [', () => {
  assert.deepEqual(parseChatMessage('Add garnish [', true), {
    displayText: 'Add garnish',
    draftSuggestion: null,
    applyDraftInstruction: null,
    pendingDraftTag: false,
    pendingDraftKind: null,
    hadDraftTag: false,
  });

  assert.deepEqual(parseChatMessage('Add garnish [optional]', true), {
    displayText: 'Add garnish [optional]',
    draftSuggestion: null,
    applyDraftInstruction: null,
    pendingDraftTag: false,
    pendingDraftKind: null,
    hadDraftTag: false,
  });

  assert.deepEqual(parseChatMessage('Key changes\n[[', true), {
    displayText: 'Key changes',
    draftSuggestion: null,
    applyDraftInstruction: null,
    pendingDraftTag: true,
    pendingDraftKind: 'draft',
    hadDraftTag: false,
  });

  assert.deepEqual(parseChatMessage('Key changes\n[[DRAFT_VER', true), {
    displayText: 'Key changes',
    draftSuggestion: null,
    applyDraftInstruction: null,
    pendingDraftTag: true,
    pendingDraftKind: 'draft',
    hadDraftTag: false,
  });

  assert.deepEqual(parseChatMessage('Key changes\n[[DRAFT_VERSION: Reduce passata', true), {
    displayText: 'Key changes',
    draftSuggestion: null,
    applyDraftInstruction: null,
    pendingDraftTag: true,
    pendingDraftKind: 'draft',
    hadDraftTag: false,
  });

  assert.deepEqual(parseChatMessage('Note [[foo', true), {
    displayText: 'Note [[foo',
    draftSuggestion: null,
    applyDraftInstruction: null,
    pendingDraftTag: false,
    pendingDraftKind: null,
    hadDraftTag: false,
  });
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

  // Active on v1 before v2 exists
  assert.equal(isChatDraftActionActive(v1Msg, 'ver_1', v1Created), true);

  // Superseded once v2 is created and user returns to v2
  assert.equal(isChatDraftActionActive(v1Msg, 'ver_2', v2Created), false);

  // Also superseded when user switches back to inspect v1 after v2 was created
  assert.equal(isChatDraftActionActive(v1Msg, 'ver_1', v2Created), false);

  // New chat message on v2 after v2 was created is active
  assert.equal(isChatDraftActionActive(v2Msg, 'ver_2', v2Created), true);

  // Brand-new chat message sent while viewing v1 AFTER v2 was created is active on v1, not on v2
  assert.equal(isChatDraftActionActive(newV1Msg, 'ver_1', v2Created), true);
  assert.equal(isChatDraftActionActive(newV1Msg, 'ver_2', v2Created), false);

  // Orphaned message (deleted version) is never active when scoped to a version
  assert.equal(isChatDraftActionActive(orphanMsg, 'ver_2', v2Created), false);

  // Unscoped (e.g. isolated Update Chat) stays active
  assert.equal(isChatDraftActionActive(v1Msg), true);

  // Equal timestamp, unparseable timestamp, and post-delete reactivation
  assert.equal(isChatDraftActionActive({ version_id: 'ver_1', created_at: v1Created }, 'ver_1', v1Created), true);
  assert.equal(isChatDraftActionActive({ version_id: 'ver_1', created_at: 'not-a-date' }, 'ver_1', v2Created), true);
  assert.equal(isChatDraftActionActive(v1Msg, 'ver_1', v1Created), true);
});
