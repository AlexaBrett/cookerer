export interface ChatTimerAction {
  minutes: number;
  seconds: number;
  label: string;
}

export interface ParsedChatMessage {
  displayText: string;
  draftSuggestion: string | null;
  applyDraftInstruction: string | null;
  timerActions: ChatTimerAction[];
  noteAction: string | null;
  pendingDraftTag: boolean;
  pendingDraftKind: 'draft' | 'apply' | null;
  pendingActionKind: 'draft' | 'apply' | 'timer' | 'note' | null;
  hadDraftTag: boolean;
}

export const MAX_DRAFT_SUGGESTION_CHARS = 1000;
const MAX_TIMER_ACTIONS = 3;
const MIN_TIMER_MINUTES = 0.25;
const MAX_TIMER_MINUTES = 480;

const TAG_NAMES = 'DRAFT_VERSION|APPLY_DRAFT|START_TIMER|SAVE_NOTE';

// Match balanced backtick-wrapped or bare [[TAG: ...]] tags in linear O(N) time.
const COMPLETE_ACTION_TAG_RE = new RegExp(
  `(?:(?:^|(?<=\\s))\`\\[\\[\\s*(${TAG_NAMES})\\s*:([\\s\\S]*?)\\]\\](?!\\])\`|\\[\\[\\s*(${TAG_NAMES})\\s*:([\\s\\S]*?)\\]\\](?!\\]))`,
  'gi'
);
const UNCLOSED_TRAILING_TAG_RE = new RegExp(
  `(?:(?:^|(?<=\\s))\`\\[\\[\\s*(${TAG_NAMES})\\s*:([\\s\\S]*)|\\[\\[\\s*(${TAG_NAMES})\\s*:([\\s\\S]*))$`,
  'i'
);
const STREAMING_PARTIAL_DOUBLE_BRACKET_RE =
  /(?:(?:^|(?<=\s))`\[\[|\[\[)\s*(?:(?:DRAFT_VERSION|APPLY_DRAFT|START_TIMER|SAVE_NOTE)\s*:[\s\S]*|(?:DRAFT_VERSION|APPLY_DRAFT|START_TIMER|SAVE_NOTE)\s*|D(?:R(?:A(?:F(?:T(?:_(?:V(?:E(?:R(?:S(?:I(?:O(?:N)?)?)?)?)?)?)?)?)?)?)?)?|A(?:P(?:P(?:L(?:Y(?:_(?:D(?:R(?:A(?:F(?:T)?)?)?)?)?)?)?)?)?)?|S(?:T(?:A(?:R(?:T(?:_(?:T(?:I(?:M(?:E(?:R)?)?)?)?)?)?)?)?)?|A(?:V(?:E(?:_(?:N(?:O(?:T(?:E)?)?)?)?)?)?)?)?)?$/i;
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
  return { minutes: Number((seconds / 60).toFixed(2)), seconds, label };
}

interface ActionCollector {
  draftSuggestion: string | null;
  applyDraftInstruction: string | null;
  timerActions: ChatTimerAction[];
  seenTimers: Set<string>;
  noteAction: string | null;
  hadDraftTag: boolean;
}

function collectAction(collector: ActionCollector, rawKind: string, rawInner: string, onlyIfUnset = false) {
  collector.hadDraftTag = true;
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

function classifyPartialKind(partial: string): 'draft' | 'apply' | 'timer' | 'note' {
  if (/\[\[\s*A/i.test(partial)) return 'apply';
  if (/\[\[\s*ST/i.test(partial)) return 'timer';
  if (/\[\[\s*SA/i.test(partial)) return 'note';
  return 'draft';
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
      timerActions: [], noteAction: null,
      pendingDraftTag: false, pendingDraftKind: null, pendingActionKind: null, hadDraftTag: false,
    };
  }

  const collector: ActionCollector = {
    draftSuggestion: null, applyDraftInstruction: null,
    timerActions: [], seenTimers: new Set(), noteAction: null, hadDraftTag: false,
  };

  let displayText = raw.replace(
    COMPLETE_ACTION_TAG_RE,
    (_m, btKind?: string, btInner?: string, bareKind?: string, bareInner?: string) => {
      collectAction(collector, btKind ?? bareKind ?? '', btInner ?? bareInner ?? '');
      return '';
    }
  );

  let pendingDraftTag = false;
  let pendingDraftKind: 'draft' | 'apply' | null = null;
  let pendingActionKind: 'draft' | 'apply' | 'timer' | 'note' | null = null;

  if (isStreaming) {
    const partialMatch = displayText.match(STREAMING_PARTIAL_DOUBLE_BRACKET_RE);
    if (partialMatch) {
      displayText = displayText.slice(0, displayText.length - partialMatch[0].length);
      pendingDraftTag = true;
      pendingActionKind = classifyPartialKind(partialMatch[0]);
      pendingDraftKind = pendingActionKind === 'apply' ? 'apply' : pendingActionKind === 'draft' ? 'draft' : null;
    } else {
      displayText = displayText.replace(STREAMING_TRAILING_SINGLE_BRACKET_RE, '');
    }
  } else {
    displayText = displayText.replace(
      UNCLOSED_TRAILING_TAG_RE,
      (_m, btKind?: string, btInner?: string, bareKind?: string, bareInner?: string) => {
        collector.hadDraftTag = true;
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
    pendingDraftTag,
    pendingDraftKind,
    pendingActionKind,
    hadDraftTag: collector.hadDraftTag,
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
