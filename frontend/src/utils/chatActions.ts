export interface ChatTimerAction {
  seconds: number;
  label: string;
}

export type PendingActionKind = 'draft' | 'apply' | 'timer' | 'note' | 'unknown';

export interface ParsedChatMessage {
  displayText: string;
  draftSuggestion: string | null;
  applyDraftInstruction: string | null;
  timerActions: ChatTimerAction[];
  noteAction: string | null;
  pendingActionKind: PendingActionKind | null;
  hadActionTag: boolean;
}

export const MAX_DRAFT_SUGGESTION_CHARS = 1000;
const MAX_TIMER_ACTIONS = 3;
const MIN_TIMER_MINUTES = 0.25;
const MAX_TIMER_MINUTES = 480;

const ACTION_TAGS = ['DRAFT_VERSION', 'APPLY_DRAFT', 'START_TIMER', 'SAVE_NOTE'] as const;
const TAG_NAMES = ACTION_TAGS.join('|');
const KIND_BY_TAG: Record<(typeof ACTION_TAGS)[number], Exclude<PendingActionKind, 'unknown'>> = {
  DRAFT_VERSION: 'draft',
  APPLY_DRAFT: 'apply',
  START_TIMER: 'timer',
  SAVE_NOTE: 'note',
};

// Match balanced backtick-wrapped or bare [[TAG: ...]] tags in linear O(N) time.
const ACTION_TAG_BODY = `(?:(?!\\]\\](?!\\])|\\[\\[\\s*(?:${TAG_NAMES})\\s*:)[\\s\\S])*?`;
const COMPLETE_ACTION_TAG_RE = new RegExp(
  `(?:(?:^|(?<=\\s))\`\\[\\[\\s*(${TAG_NAMES})\\s*:(${ACTION_TAG_BODY})\\]\\](?!\\])\`|\\[\\[\\s*(${TAG_NAMES})\\s*:(${ACTION_TAG_BODY})\\]\\](?!\\]))`,
  'gi'
);
const UNCLOSED_TRAILING_TAG_RE = new RegExp(
  `(?:(?:^|(?<=\\s))\`\\[\\[\\s*(${TAG_NAMES})\\s*:([\\s\\S]*)|\\[\\[\\s*(${TAG_NAMES})\\s*:([\\s\\S]*))$`,
  'i'
);
const STREAMING_TRAILING_SINGLE_BRACKET_RE = /(?:(?:^|(?<=\s))`\[|\[)$/;

function clampText(rawInner: string, maxLen = MAX_DRAFT_SUGGESTION_CHARS): string | null {
  const cleaned = rawInner.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function parseTimerPayload(rawInner: string): ChatTimerAction | null {
  const cleaned = rawInner.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  const pipeIdx = cleaned.indexOf('|');
  const rawDur = (pipeIdx >= 0 ? cleaned.slice(0, pipeIdx) : cleaned).trim();
  const rawLabel = pipeIdx >= 0 ? cleaned.slice(pipeIdx + 1).trim() : '';
  const numMatch = rawDur.match(/^(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)?$/i);
  if (!numMatch) return null;
  const minutes = Number(numMatch[1]);
  if (!Number.isFinite(minutes) || minutes < MIN_TIMER_MINUTES || minutes > MAX_TIMER_MINUTES) return null;
  const seconds = Math.max(15, Math.round(minutes * 60));
  const label = clampText(rawLabel || 'Kitchen timer', 80) ?? 'Kitchen timer';
  return { seconds, label };
}

interface ActionCollector {
  draftSuggestion: string | null;
  applyDraftInstruction: string | null;
  timerActions: ChatTimerAction[];
  seenTimers: Set<string>;
  noteAction: string | null;
  hadActionTag: boolean;
}

function collectAction(collector: ActionCollector, rawKind: string, rawInner: string, onlyIfUnset = false) {
  collector.hadActionTag = true;
  const kind = rawKind.toUpperCase();
  if (kind === 'START_TIMER') {
    if (collector.timerActions.length >= MAX_TIMER_ACTIONS) return;
    const timer = parseTimerPayload(rawInner);
    if (!timer) return;
    const key = `${timer.seconds}:${timer.label.toLowerCase()}`;
    if (collector.seenTimers.has(key)) return;
    collector.seenTimers.add(key);
    collector.timerActions.push(timer);
    return;
  }
  const text = clampText(rawInner);
  if (!text) return;
  if (kind === 'SAVE_NOTE') {
    if (!onlyIfUnset || !collector.noteAction) collector.noteAction = text;
  } else if (kind === 'APPLY_DRAFT') {
    if (!onlyIfUnset || !collector.applyDraftInstruction) collector.applyDraftInstruction = text;
  } else if (!onlyIfUnset || !collector.draftSuggestion) {
    collector.draftSuggestion = text;
  }
}

function stripStreamingPartialTag(text: string): { displayText: string; pendingActionKind: PendingActionKind | null } {
  const openIdx = text.lastIndexOf('[[');
  if (openIdx >= 0) {
    const tail = text.slice(openIdx + 2);
    const trimmed = tail.trimStart();
    const colonIdx = trimmed.indexOf(':');
    const tagCandidate = (colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed).trim().toUpperCase();
    const matching = colonIdx >= 0
      ? ACTION_TAGS.filter((t) => t === tagCandidate)
      : trimmed === ''
        ? [...ACTION_TAGS]
        : ACTION_TAGS.filter((t) => t.startsWith(tagCandidate));
    if (matching.length > 0 && (colonIdx >= 0 || /^[A-Z_]*$/.test(tagCandidate))) {
      const hasLeadingBacktick = openIdx > 0 && text[openIdx - 1] === '`' && (openIdx === 1 || /\s/.test(text[openIdx - 2]));
      const cutAt = hasLeadingBacktick ? openIdx - 1 : openIdx;
      const pendingActionKind: PendingActionKind = matching.length === 1 ? KIND_BY_TAG[matching[0]] : 'unknown';
      return { displayText: text.slice(0, cutAt), pendingActionKind };
    }
  }
  return { displayText: text.replace(STREAMING_TRAILING_SINGLE_BRACKET_RE, ''), pendingActionKind: null };
}

export function formatTimerDurationLabel(seconds: number): string {
  const clamped = Math.max(1, Math.round(seconds));
  if (clamped < 60) return `${clamped}s`;
  const mins = Math.floor(clamped / 60);
  const rem = clamped % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins} min`;
}

export function parseChatMessage(raw: string, isStreaming = false): ParsedChatMessage {
  if (!raw) {
    return {
      displayText: '', draftSuggestion: null, applyDraftInstruction: null,
      timerActions: [], noteAction: null, pendingActionKind: null, hadActionTag: false,
    };
  }

  const collector: ActionCollector = {
    draftSuggestion: null, applyDraftInstruction: null,
    timerActions: [], seenTimers: new Set(), noteAction: null, hadActionTag: false,
  };

  let displayText = raw.replace(
    COMPLETE_ACTION_TAG_RE,
    (_m, btKind?: string, btInner?: string, bareKind?: string, bareInner?: string) => {
      collectAction(collector, btKind ?? bareKind ?? '', btInner ?? bareInner ?? '');
      return '';
    }
  );

  let pendingActionKind: PendingActionKind | null = null;
  if (isStreaming) {
    const stripped = stripStreamingPartialTag(displayText);
    displayText = stripped.displayText;
    pendingActionKind = stripped.pendingActionKind;
  } else {
    displayText = displayText.replace(
      UNCLOSED_TRAILING_TAG_RE,
      (_m, btKind?: string, btInner?: string, bareKind?: string, bareInner?: string) => {
        collector.hadActionTag = true;
        let rawTail = (btInner ?? bareInner ?? '').trim();
        if (btKind && rawTail.endsWith('`')) rawTail = rawTail.slice(0, -1).trimEnd();
        if (rawTail.endsWith(']')) {
          collectAction(collector, btKind ?? bareKind ?? '', rawTail.slice(0, -1), true);
        }
        return '';
      }
    );
  }

  return {
    displayText: displayText.replace(/\n{3,}/g, '\n\n').trim(),
    draftSuggestion: collector.draftSuggestion,
    applyDraftInstruction: collector.applyDraftInstruction,
    timerActions: collector.timerActions,
    noteAction: collector.noteAction,
    pendingActionKind,
    hadActionTag: collector.hadActionTag,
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
