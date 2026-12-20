export interface ParsedChatMessage {
  displayText: string;
  draftSuggestion: string | null;
  applyDraftInstruction: string | null;
  pendingDraftTag: boolean;
  pendingDraftKind: 'draft' | 'apply' | null;
  hadDraftTag: boolean;
}

export const MAX_DRAFT_SUGGESTION_CHARS = 1000;

// Match balanced backtick-wrapped or bare [[DRAFT_VERSION: ...]] / [[APPLY_DRAFT: ...]] tags in linear O(N) time.
const COMPLETE_ACTION_TAG_RE =
  /(?:(?:^|(?<=\s))`\[\[\s*(DRAFT_VERSION|APPLY_DRAFT)\s*:([\s\S]*?)\]\](?!\])`|\[\[\s*(DRAFT_VERSION|APPLY_DRAFT)\s*:([\s\S]*?)\]\](?!\]))/gi;
const UNCLOSED_TRAILING_TAG_RE =
  /(?:(?:^|(?<=\s))`\[\[\s*(DRAFT_VERSION|APPLY_DRAFT)\s*:([\s\S]*)|\[\[\s*(DRAFT_VERSION|APPLY_DRAFT)\s*:([\s\S]*))$/i;
const STREAMING_PARTIAL_DOUBLE_BRACKET_RE =
  /(?:(?:^|(?<=\s))`\[\[|\[\[)\s*(?:(?:DRAFT_VERSION|APPLY_DRAFT)\s*:[\s\S]*|(?:DRAFT_VERSION|APPLY_DRAFT)\s*|D(?:R(?:A(?:F(?:T(?:_(?:V(?:E(?:R(?:S(?:I(?:O(?:N)?)?)?)?)?)?)?)?)?)?)?)?|A(?:P(?:P(?:L(?:Y(?:_(?:D(?:R(?:A(?:F(?:T)?)?)?)?)?)?)?)?)?)?)?$/i;
const STREAMING_TRAILING_SINGLE_BRACKET_RE = /(?:(?:^|(?<=\s))`\[|\[)$/;

function clampInstruction(rawInner: string): string | null {
  const cleaned = rawInner.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length <= MAX_DRAFT_SUGGESTION_CHARS ? cleaned : `${cleaned.slice(0, MAX_DRAFT_SUGGESTION_CHARS - 1).trimEnd()}…`;
}

export function parseChatMessage(raw: string, isStreaming = false): ParsedChatMessage {
  if (!raw) {
    return { displayText: '', draftSuggestion: null, applyDraftInstruction: null, pendingDraftTag: false, pendingDraftKind: null, hadDraftTag: false };
  }

  let draftSuggestion: string | null = null;
  let applyDraftInstruction: string | null = null;
  let hadDraftTag = false;

  let displayText = raw.replace(
    COMPLETE_ACTION_TAG_RE,
    (_m, btKind?: string, btInner?: string, bareKind?: string, bareInner?: string) => {
      hadDraftTag = true;
      const candidate = clampInstruction(btInner ?? bareInner ?? '');
      if (candidate) {
        if ((btKind ?? bareKind ?? '').toUpperCase() === 'APPLY_DRAFT') applyDraftInstruction = candidate;
        else draftSuggestion = candidate;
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
      (_m, btKind?: string, btInner?: string, bareKind?: string, bareInner?: string) => {
        hadDraftTag = true;
        let rawTail = (btInner ?? bareInner ?? '').trim();
        if (btKind && rawTail.endsWith('`')) rawTail = rawTail.slice(0, -1).trimEnd();
        if (rawTail.endsWith(']')) {
          const recovered = clampInstruction(rawTail.slice(0, -1));
          const isApply = (btKind ?? bareKind ?? '').toUpperCase() === 'APPLY_DRAFT';
          if (recovered && isApply && !applyDraftInstruction) applyDraftInstruction = recovered;
          else if (recovered && !isApply && !draftSuggestion) draftSuggestion = recovered;
        }
        return '';
      }
    );
  }

  return {
    displayText: displayText.replace(/\n{3,}/g, '\n\n').trim(),
    draftSuggestion, applyDraftInstruction, pendingDraftTag, pendingDraftKind, hadDraftTag,
  };
}

export function isChatDraftActionActive(
  msg: { version_id: string | null; created_at: string },
  activeVersionId?: string,
  latestVersionCreatedAt?: string | null
): boolean {
  if (activeVersionId && (!msg.version_id || msg.version_id !== activeVersionId)) {
    return false;
  }
  if (latestVersionCreatedAt) {
    const msgMs = Date.parse(msg.created_at);
    const verMs = Date.parse(latestVersionCreatedAt);
    if (Number.isFinite(msgMs) && Number.isFinite(verMs) && msgMs < verMs) {
      return false;
    }
  }
  return true;
}
