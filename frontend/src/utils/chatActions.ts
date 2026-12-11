export interface ParsedChatMessage {
  displayText: string;
  draftSuggestion: string | null;
  pendingDraftTag: boolean;
}

const COMPLETE_DRAFT_TAG_RE = /`?\[\[\s*DRAFT_VERSION\s*:\s*([\s\S]*?)\s*\]\]`?/gi;

// Matches an incomplete trailing `[[DRAFT_VERSION:...` tag while streaming so users
// never see raw bracket syntax flicker before the closing `]]` arrives.
const PARTIAL_TRAILING_TAG_RE =
  /`?(?:\[\[\s*(?:DRAFT_VERSION\s*:[\s\S]*|D(?:R(?:A(?:F(?:T(?:_(?:V(?:E(?:R(?:S(?:I(?:O(?:N)?)?)?)?)?)?)?)?)?)?)?)?)?|\[)\s*$/i;

export function parseChatMessage(raw: string, isStreaming = false): ParsedChatMessage {
  if (!raw) {
    return { displayText: '', draftSuggestion: null, pendingDraftTag: false };
  }

  let draftSuggestion: string | null = null;
  const withoutComplete = raw.replace(COMPLETE_DRAFT_TAG_RE, (_match, inner: string) => {
    const cleaned = inner.replace(/\s+/g, ' ').trim();
    if (cleaned) {
      draftSuggestion = cleaned;
    }
    return '';
  });

  let displayText = withoutComplete;
  let pendingDraftTag = false;

  if (isStreaming) {
    const trimmedPartial = displayText.replace(PARTIAL_TRAILING_TAG_RE, '');
    if (trimmedPartial.length !== displayText.length) {
      displayText = trimmedPartial;
      pendingDraftTag = true;
    }
  }

  displayText = displayText.replace(/\n{3,}/g, '\n\n').trim();

  return {
    displayText,
    draftSuggestion,
    pendingDraftTag,
  };
}
