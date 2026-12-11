export interface ParsedChatMessage {
  displayText: string;
  draftSuggestion: string | null;
  pendingDraftTag: boolean;
  hadDraftTag: boolean;
}

export const MAX_DRAFT_SUGGESTION_CHARS = 1000;

// Match balanced backtick-wrapped or bare [[DRAFT_VERSION: ...]] tags without nested
// quantifiers (O(N)) and preserving inner single brackets like `[2 tbsp]` via `(?!\])`.
const COMPLETE_DRAFT_TAG_RE =
  /(?:`\[\[\s*DRAFT_VERSION\s*:([\s\S]*?)\]\](?!\])`|\[\[\s*DRAFT_VERSION\s*:([\s\S]*?)\]\](?!\]))/gi;

// Strip any malformed/unclosed trailing `[[DRAFT_VERSION:...` tag so raw syntax never leaks.
// Only consumes a leading backtick when preceded by start-of-string or whitespace so
// adjacent inline code (e.g. `` `180°C`[[DRAFT_VERSION:... ``) keeps its closing backtick.
const UNCLOSED_TRAILING_TAG_RE =
  /(?:(?:^|(?<=\s))`\[\[\s*DRAFT_VERSION\s*:([\s\S]*)|\[\[\s*DRAFT_VERSION\s*:([\s\S]*))$/i;

// While streaming, detect a partial `[[...` prefix of `[[DRAFT_VERSION:` (linear time).
const STREAMING_PARTIAL_DOUBLE_BRACKET_RE =
  /(?:(?:^|(?<=\s))`\[\[|\[\[)\s*(?:DRAFT_VERSION\s*:[\s\S]*|DRAFT_VERSION\s*|D(?:R(?:A(?:F(?:T(?:_(?:V(?:E(?:R(?:S(?:I(?:O(?:N)?)?)?)?)?)?)?)?)?)?)?)?)?$/i;

// While streaming, temporarily suppress a bare trailing `[` (or `` `[ ``) without
// triggering the "Preparing update shortcut..." badge (avoids flashing on `[optional]`).
const STREAMING_TRAILING_SINGLE_BRACKET_RE = /(?:(?:^|(?<=\s))`\[|\[)$/;

function clampSuggestion(rawInner: string): string | null {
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
      pendingDraftTag: false,
      hadDraftTag: false,
    };
  }

  let draftSuggestion: string | null = null;
  let hadDraftTag = false;

  let displayText = raw.replace(
    COMPLETE_DRAFT_TAG_RE,
    (_match, backtickInner: string | undefined, bareInner: string | undefined) => {
      hadDraftTag = true;
      const candidate = clampSuggestion(backtickInner ?? bareInner ?? '');
      if (candidate) {
        draftSuggestion = candidate;
      }
      return '';
    }
  );

  let pendingDraftTag = false;

  if (isStreaming) {
    const trimmedDouble = displayText.replace(STREAMING_PARTIAL_DOUBLE_BRACKET_RE, '');
    if (trimmedDouble.length !== displayText.length) {
      displayText = trimmedDouble;
      pendingDraftTag = true;
    } else {
      displayText = displayText.replace(STREAMING_TRAILING_SINGLE_BRACKET_RE, '');
    }
  } else {
    displayText = displayText.replace(
      UNCLOSED_TRAILING_TAG_RE,
      (_match, backtickInner: string | undefined, bareInner: string | undefined) => {
        hadDraftTag = true;
        // If the model dropped only the second closing `]` (e.g. `[[DRAFT_VERSION: ...]` ),
        // recover the suggestion cleanly instead of leaking raw tag syntax.
        const rawTail = (backtickInner ?? bareInner ?? '').trim();
        if (rawTail.endsWith(']')) {
          const recovered = clampSuggestion(rawTail.slice(0, -1));
          if (recovered && !draftSuggestion) {
            draftSuggestion = recovered;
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
    pendingDraftTag,
    hadDraftTag,
  };
}
