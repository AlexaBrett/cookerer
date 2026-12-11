import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_DRAFT_SUGGESTION_CHARS, parseChatMessage } from '../src/utils/chatActions.ts';
import { parseFormattedBlocks, parseInlineTokens } from '../src/utils/chatFormatting.ts';

test('parseChatMessage extracts complete bare and backtick-wrapped draft tags', () => {
  assert.deepEqual(
    parseChatMessage('Key changes:\n* Sugar: 2 tbsp\n\n[[DRAFT_VERSION: Increase sugar to 2 tbsp]]'),
    {
      displayText: 'Key changes:\n* Sugar: 2 tbsp',
      draftSuggestion: 'Increase sugar to 2 tbsp',
      pendingDraftTag: false,
      hadDraftTag: true,
    }
  );

  assert.deepEqual(parseChatMessage('Try this:\n`[[draft_version: Add 45 g ground almonds]]`'), {
    displayText: 'Try this:',
    draftSuggestion: 'Add 45 g ground almonds',
    pendingDraftTag: false,
    hadDraftTag: true,
  });
});

test('parseChatMessage preserves adjacent inline code backticks and nested single brackets', () => {
  assert.deepEqual(
    parseChatMessage('Bake at `180°C`[[DRAFT_VERSION: Increase sugar [2 tbsp]]]'),
    {
      displayText: 'Bake at `180°C`',
      draftSuggestion: 'Increase sugar [2 tbsp]',
      pendingDraftTag: false,
      hadDraftTag: true,
    }
  );

  assert.deepEqual(parseChatMessage('Bake at `180°C`[', true), {
    displayText: 'Bake at `180°C`',
    draftSuggestion: null,
    pendingDraftTag: false,
    hadDraftTag: false,
  });
});

test('parseChatMessage handles multiple tags, empty tags, and unclosed/truncated tags', () => {
  assert.deepEqual(
    parseChatMessage('Part 1 [[DRAFT_VERSION: First edit]]\nPart 2 [[DRAFT_VERSION: Second edit]]'),
    {
      displayText: 'Part 1 \nPart 2',
      draftSuggestion: 'Second edit',
      pendingDraftTag: false,
      hadDraftTag: true,
    }
  );

  // Empty tag sets hadDraftTag so UI does not fall back to raw tag text
  assert.deepEqual(parseChatMessage('[[DRAFT_VERSION:   ]]'), {
    displayText: '',
    draftSuggestion: null,
    pendingDraftTag: false,
    hadDraftTag: true,
  });

  // Single missing closing bracket recovers suggestion without leaking raw syntax
  assert.deepEqual(parseChatMessage('Tweak sauce\n[[DRAFT_VERSION: Cut passata to 350 g]'), {
    displayText: 'Tweak sauce',
    draftSuggestion: 'Cut passata to 350 g',
    pendingDraftTag: false,
    hadDraftTag: true,
  });

  // Fully truncated trailing tag is stripped cleanly
  assert.deepEqual(parseChatMessage('Tweak sauce\n[[DRAFT_VERSION: Cut passata to 350 g'), {
    displayText: 'Tweak sauce',
    draftSuggestion: null,
    pendingDraftTag: false,
    hadDraftTag: true,
  });
});

test('parseChatMessage streaming hides partial prefixes without false-positive badge on lone [', () => {
  // Lone trailing `[` is suppressed without flashing pendingDraftTag
  assert.deepEqual(parseChatMessage('Add garnish [', true), {
    displayText: 'Add garnish',
    draftSuggestion: null,
    pendingDraftTag: false,
    hadDraftTag: false,
  });

  // Normal bracketed text is untouched
  assert.deepEqual(parseChatMessage('Add garnish [optional]', true), {
    displayText: 'Add garnish [optional]',
    draftSuggestion: null,
    pendingDraftTag: false,
    hadDraftTag: false,
  });

  // Double bracket prefix triggers pendingDraftTag
  assert.deepEqual(parseChatMessage('Key changes\n[[', true), {
    displayText: 'Key changes',
    draftSuggestion: null,
    pendingDraftTag: true,
    hadDraftTag: false,
  });

  assert.deepEqual(parseChatMessage('Key changes\n[[DRAFT_VER', true), {
    displayText: 'Key changes',
    draftSuggestion: null,
    pendingDraftTag: true,
    hadDraftTag: false,
  });

  assert.deepEqual(parseChatMessage('Key changes\n[[DRAFT_VERSION: Reduce passata', true), {
    displayText: 'Key changes',
    draftSuggestion: null,
    pendingDraftTag: true,
    hadDraftTag: false,
  });

  // Non-tag `[[foo` is not stripped
  assert.deepEqual(parseChatMessage('Note [[foo', true), {
    displayText: 'Note [[foo',
    draftSuggestion: null,
    pendingDraftTag: false,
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

test('parseFormattedBlocks handles headings, single-newline lists, and ordered lists', () => {
  const blocks = parseFormattedBlocks(
    '# Recipe v3\n#### Subheading\nKey changes:\n* Passata: 350 g\n* Sugar: 2 tbsp\n1. Simmer\n2. Serve'
  );
  assert.deepEqual(blocks, [
    { type: 'heading', level: 1, text: 'Recipe v3' },
    { type: 'heading', level: 4, text: 'Subheading' },
    { type: 'p', lines: ['Key changes:'] },
    { type: 'ul', items: ['Passata: 350 g', 'Sugar: 2 tbsp'] },
    { type: 'ol', items: ['Simmer', 'Serve'] },
  ]);
});

test('parseInlineTokens never swallows lone delimiters or formats across unmatched multi-line chunks', () => {
  assert.deepEqual(parseInlineTokens('Lone ` and ** and *** and 2 * 3'), [
    { type: 'text', value: 'Lone ` and ** and *** and 2 * 3' },
  ]);

  assert.deepEqual(parseInlineTokens('**unclosed on line 1\nline 2 ends with **'), [
    { type: 'text', value: '**unclosed on line 1\nline 2 ends with **' },
  ]);

  assert.deepEqual(parseInlineTokens('Use ***high*** heat, **350 g** passata, *sweet*, `180°C`'), [
    { type: 'text', value: 'Use ' },
    { type: 'bold_italic', value: 'high' },
    { type: 'text', value: ' heat, ' },
    { type: 'bold', value: '350 g' },
    { type: 'text', value: ' passata, ' },
    { type: 'italic', value: 'sweet' },
    { type: 'text', value: ', ' },
    { type: 'code', value: '180°C' },
  ]);
});
