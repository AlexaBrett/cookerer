export interface ParsedChatMessage {
  displayText: string;
  draftSuggestion: string | null;
  applyDraftInstruction: string | null;
  pendingDraftTag: boolean;
  pendingDraftKind: 'draft' | 'apply' | null;
  hadDraftTag: boolean;
}

export const MAX_DRAFT_SUGGESTION_CHARS = 1000;

// Match balanced backtick-wrapped (at start/after whitespace) or bare [[DRAFT_VERSION: ...]]
// and [[APPLY_DRAFT: ...]] tags in linear O(N) time while preserving inner `[...]` brackets.
const COMPLETE_ACTION_TAG_RE =
  /(?:(?:^|(?<=\s))`\[\[\s*(DRAFT_VERSION|APPLY_DRAFT)\s*:([\s\S]*?)\]\](?!\])`|\[\[\s*(DRAFT_VERSION|APPLY_DRAFT)\s*:([\s\S]*?)\]\](?!\]))/gi;

// Strip any malformed/unclosed trailing action tag so raw syntax never leaks.
const UNCLOSED_TRAILING_TAG_RE =
  /(?:(?:^|(?<=\s))`\[\[\s*(DRAFT_VERSION|APPLY_DRAFT)\s*:([\s\S]*)|\[\[\s*(DRAFT_VERSION|APPLY_DRAFT)\s*:([\s\S]*))$/i;

// While streaming, detect a partial `[[...` prefix of `[[DRAFT_VERSION:` or `[[APPLY_DRAFT:` (O(N)).
const STREAMING_PARTIAL_DOUBLE_BRACKET_RE =
  /(?:(?:^|(?<=\s))`\[\[|\[\[)\s*(?:(?:DRAFT_VERSION|APPLY_DRAFT)\s*:[\s\S]*|(?:DRAFT_VERSION|APPLY_DRAFT)\s*|D(?:R(?:A(?:F(?:T(?:_(?:V(?:E(?:R(?:S(?:I(?:O(?:N)?)?)?)?)?)?)?)?)?)?)?)?|A(?:P(?:P(?:L(?:Y(?:_(?:D(?:R(?:A(?:F(?:T)?)?)?)?)?)?)?)?)?)?)?$/i;

// While streaming, temporarily suppress a bare trailing `[` (or `` `[ ``) without
// triggering the pending badge (avoids flashing on `[optional]`).
const STREAMING_TRAILING_SINGLE_BRACKET_RE = /(?:(?:^|(?<=\s))`\[|\[)$/;

function clampInstruction(rawInner: string): string | null {
  const cleaned = rawInner.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  if (cleaned.length <= MAX_DRAFT_SUGGESTION_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_DRAFT_SUGGESTION_CHARS - 1).trimEnd()}…`;
}

export function parseChatMessage(raw: string, isStreaming = false): ParsedChatMessage {
  if (!raw) {
    return {
      displayText: '',
      draftSuggestion: null,
      applyDraftInstruction: null,
      pendingDraftTag: false,
      pendingDraftKind: null,
      hadDraftTag: false,
    };
  }

  let draftSuggestion: string | null = null;
  let applyDraftInstruction: string | null = null;
  let hadDraftTag = false;

  let displayText = raw.replace(
    COMPLETE_ACTION_TAG_RE,
    (
      _match,
      btKind: string | undefined,
      btInner: string | undefined,
      bareKind: string | undefined,
      bareInner: string | undefined
    ) => {
      hadDraftTag = true;
      const kind = (btKind ?? bareKind ?? '').toUpperCase();
      const candidate = clampInstruction(btInner ?? bareInner ?? '');
      if (candidate) {
        if (kind === 'APPLY_DRAFT') {
          applyDraftInstruction = candidate;
        } else {
          draftSuggestion = candidate;
        }
      }
      return '';
    }
  );

  let pendingDraftTag = false;
  let pendingDraftKind: 'draft' | 'apply' | null = null;

  if (isStreaming) {
    const partialMatch = displayText.match(STREAMING_PARTIAL_DOUBLE_BRACKET_RE);
    if (partialMatch) {
      displayText = displayText.slice(0, displayText.length - partialMatch[0].length);
      pendingDraftTag = true;
      pendingDraftKind = /\[\[\s*A/i.test(partialMatch[0]) ? 'apply' : 'draft';
    } else {
      displayText = displayText.replace(STREAMING_TRAILING_SINGLE_BRACKET_RE, '');
    }
  } else {
    displayText = displayText.replace(
      UNCLOSED_TRAILING_TAG_RE,
      (
        _match,
        btKind: string | undefined,
        btInner: string | undefined,
        bareKind: string | undefined,
        bareInner: string | undefined
      ) => {
        hadDraftTag = true;
        const kind = (btKind ?? bareKind ?? '').toUpperCase();
        // Recover if the model only dropped the second `]` (including `` `[[...]` ``).
        let rawTail = (btInner ?? bareInner ?? '').trim();
        if (btKind && rawTail.endsWith('`')) {
          rawTail = rawTail.slice(0, -1).trimEnd();
        }
        if (rawTail.endsWith(']')) {
          const recovered = clampInstruction(rawTail.slice(0, -1));
          if (recovered) {
            if (kind === 'APPLY_DRAFT' && !applyDraftInstruction) {
              applyDraftInstruction = recovered;
            } else if (kind !== 'APPLY_DRAFT' && !draftSuggestion) {
              draftSuggestion = recovered;
            }
          }
        }
        return '';
      }
    );
  }

  displayText = displayText.replace(/\n{3,}/g, '\n\n').trim();

  return {
    displayText,
    draftSuggestion,
    applyDraftInstruction,
    pendingDraftTag,
    pendingDraftKind,
    hadDraftTag,
  };
}
