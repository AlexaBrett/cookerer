import { memo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Bot, Sparkles, User } from 'lucide-react';
import type { ChatMessageOut } from '../../types/recipe';
import { isChatDraftActionActive, parseChatMessage, type ChatTimerAction } from '../../utils/chatActions';
import { getSafeExternalUrl } from '../../utils/recipeHelpers';
import { AssistantMessageActions } from './ChatActionCards';

const REMARK_PLUGINS = [remarkGfm];

const MD_BASE_CLS =
  'space-y-2 text-sm leading-relaxed [&_p]:whitespace-pre-wrap [&_strong]:font-semibold [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:space-y-1 [&_ol]:pl-5 [&_h1]:font-display [&_h1]:text-[15px] [&_h1]:font-semibold [&_h2]:font-display [&_h2]:font-semibold [&_h3]:font-display [&_h3]:font-semibold [&_h4]:font-display [&_h4]:font-semibold [&_h5]:font-display [&_h5]:font-semibold [&_h6]:font-display [&_h6]:font-semibold [&_blockquote]:border-l-2 [&_blockquote]:pl-2.5 [&_blockquote]:italic [&_code]:rounded [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:p-2.5 [&_pre]:font-mono [&_pre]:text-xs [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:w-full [&_table]:border-collapse [&_table]:text-xs [&_th]:border-b [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold [&_td]:border-b [&_td]:px-2 [&_td]:py-1';

const MD_COMPONENTS: Components = {
  img: ({ alt }) => (alt ? <span>{alt}</span> : null),
  table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
  a: ({ href, children }) => {
    const safe = getSafeExternalUrl(href);
    return safe ? <a href={safe} target="_blank" rel="noopener noreferrer" className="wrap-anywhere underline">{children}</a> : <span className="wrap-anywhere">{children}</span>;
  },
};

const ChatMarkdown = memo(function ChatMarkdown({ text, isUser = false }: { text: string; isUser?: boolean }) {
  const toneCls = isUser
    ? '[&_blockquote]:border-white/40 [&_blockquote]:text-white/90 [&_code]:bg-white/15 [&_code]:text-white [&_pre]:bg-white/15 [&_pre]:text-white [&_a]:text-white [&_th]:border-white/25 [&_td]:border-white/15'
    : '[&_blockquote]:border-border-muted [&_blockquote]:text-ink-muted [&_code]:bg-black/5 [&_pre]:bg-cream [&_a]:text-terracotta [&_a]:hover:text-terracotta-dark [&_th]:border-border-warm [&_td]:border-sand';
  return (
    <div className={`${MD_BASE_CLS} ${toneCls}`}>
      <Markdown remarkPlugins={REMARK_PLUGINS} components={MD_COMPONENTS}>{text}</Markdown>
    </div>
  );
});

function resolveVisibleAssistantText(
  rawContent: string,
  parsed: ReturnType<typeof parseChatMessage>,
  showDraftCard: boolean,
  hasVisibleKitchenAction: boolean
): string {
  if (parsed.displayText) return parsed.displayText;
  if (showDraftCard) return 'Ready to draft these changes:';
  if (parsed.applyDraftInstruction) return 'Updating the draft...';
  if (hasVisibleKitchenAction) return '';
  if (parsed.draftSuggestion) return parsed.draftSuggestion;
  return parsed.hadActionTag ? '' : rawContent;
}

function ChatAvatar({ role }: { role: 'user' | 'assistant' }) {
  if (role === 'user') {
    return (
      <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-sand text-ink">
        <User className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-terracotta-soft text-terracotta">
      <Bot className="h-3.5 w-3.5" aria-hidden="true" />
    </span>
  );
}

function resolveBubbleContent(
  msg: ChatMessageOut,
  opts: {
    activeVersionId?: string;
    latestVersionCreatedAt?: string | null;
    hasDraftHandler: boolean;
    hasTimerHandler: boolean;
    hasNoteHandler: boolean;
  }
) {
  if (msg.role === 'user') {
    return { isUserMsg: true, visibleText: msg.content, activeSuggestion: null, timerActions: [] as ChatTimerAction[], noteAction: null };
  }
  const parsed = parseChatMessage(msg.content, false);
  const canDraft = Boolean(parsed.draftSuggestion && opts.hasDraftHandler && isChatDraftActionActive(msg, opts.activeVersionId, opts.latestVersionCreatedAt));
  const versionMatches = !opts.activeVersionId || msg.version_id === opts.activeVersionId;
  const timerActions = opts.hasTimerHandler ? parsed.timerActions : [];
  const noteAction = opts.hasNoteHandler && versionMatches ? parsed.noteAction : null;
  const hasVisibleKitchenAction = timerActions.length > 0 || Boolean(noteAction);
  return {
    isUserMsg: false,
    visibleText: resolveVisibleAssistantText(msg.content, parsed, canDraft, hasVisibleKitchenAction),
    activeSuggestion: canDraft ? parsed.draftSuggestion : null,
    timerActions,
    noteAction,
  };
}

export const ChatMessageBubble = memo(function ChatMessageBubble({
  msg, activeVersionId, activeVersionNumber, savedNoteContents, latestVersionCreatedAt, onDraftFromChat, onStartTimer, onSaveNote,
  draftSuggestionTitle, draftSuggestionActionLabel, drafting, isStreaming,
}: {
  msg: ChatMessageOut;
  activeVersionId?: string;
  activeVersionNumber?: number;
  savedNoteContents?: ReadonlySet<string>;
  latestVersionCreatedAt?: string | null;
  onDraftFromChat?: (instruction?: string) => void;
  onStartTimer?: (seconds: number, label: string) => void;
  onSaveNote?: (content: string) => Promise<void>;
  draftSuggestionTitle: string;
  draftSuggestionActionLabel: string;
  drafting: boolean;
  isStreaming: boolean;
}) {
  const { isUserMsg, visibleText, activeSuggestion, timerActions, noteAction } = resolveBubbleContent(msg, {
    activeVersionId, latestVersionCreatedAt,
    hasDraftHandler: Boolean(onDraftFromChat),
    hasTimerHandler: Boolean(onStartTimer),
    hasNoteHandler: Boolean(onSaveNote),
  });

  if (!visibleText && !activeSuggestion && timerActions.length === 0 && !noteAction) return null;

  return (
    <div className={`flex gap-2.5 ${isUserMsg ? 'justify-end' : 'justify-start'}`}>
      {!isUserMsg && <ChatAvatar role="assistant" />}
      <div className={`min-w-0 max-w-[85%] break-words rounded-2xl px-3.5 py-2.5 ${isUserMsg ? 'bg-ink text-white' : 'border border-border-warm bg-white text-ink'}`}>
        {visibleText && <ChatMarkdown text={visibleText} isUser={isUserMsg} />}
        {!isUserMsg && (
          <AssistantMessageActions
            messageId={msg.id} activeVersionId={activeVersionId} savedNoteContents={savedNoteContents}
            timerActions={timerActions} noteAction={noteAction} activeSuggestion={activeSuggestion}
            activeVersionNumber={activeVersionNumber} draftSuggestionTitle={draftSuggestionTitle}
            draftSuggestionActionLabel={draftSuggestionActionLabel} drafting={drafting} isStreaming={isStreaming}
            onStartTimer={onStartTimer} onSaveNote={onSaveNote} onDraftFromChat={onDraftFromChat}
          />
        )}
      </div>
      {isUserMsg && <ChatAvatar role="user" />}
    </div>
  );
});

const PENDING_STREAM_LABELS: Record<'apply' | 'timer' | 'note' | 'draft' | 'unknown', string> = {
  apply: 'Preparing draft update...',
  timer: 'Preparing timer shortcut...',
  note: 'Preparing cook note shortcut...',
  draft: 'Preparing update shortcut...',
  unknown: 'Preparing shortcut...',
};

function resolvePendingStreamLabel(
  parsed: ReturnType<typeof parseChatMessage>,
  enabled: { draft: boolean; timer: boolean; note: boolean }
): string | null {
  const candidates: Array<[boolean, keyof typeof PENDING_STREAM_LABELS]> = [
    [enabled.draft && Boolean(parsed.applyDraftInstruction), 'apply'],
    [enabled.timer && parsed.timerActions.length > 0, 'timer'],
    [enabled.note && Boolean(parsed.noteAction), 'note'],
    [enabled.draft && Boolean(parsed.draftSuggestion), 'draft'],
  ];
  const matched = candidates.find(([active]) => active)?.[1];
  if (matched) return PENDING_STREAM_LABELS[matched];
  const pending = parsed.pendingActionKind;
  if (!pending) return null;
  const allowMap: Record<keyof typeof PENDING_STREAM_LABELS, boolean> = {
    apply: enabled.draft,
    draft: enabled.draft,
    timer: enabled.timer,
    note: enabled.note,
    unknown: enabled.draft || enabled.timer || enabled.note,
  };
  return allowMap[pending] ? PENDING_STREAM_LABELS[pending] : null;
}

export function StreamingBubble({
  streamingText, streamingStatus, enabled,
}: {
  streamingText: string; streamingStatus?: string | null; enabled: { draft: boolean; timer: boolean; note: boolean };
}) {
  const parsed = parseChatMessage(streamingText, true);
  const pendingLabel = resolvePendingStreamLabel(parsed, enabled);

  return (
    <div className="flex gap-2.5">
      <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-terracotta-soft text-terracotta">
        <Bot className="h-3.5 w-3.5 animate-pulse" aria-hidden="true" />
      </span>
      <div className="min-w-0 max-w-[85%] break-words rounded-2xl border border-border-warm bg-white px-3.5 py-2.5 text-ink">
        {parsed.displayText ? <ChatMarkdown text={parsed.displayText} /> : <span className="text-xs italic text-ink-muted">{streamingStatus || 'Thinking...'}</span>}
        {pendingLabel && (
          <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-terracotta/25 bg-terracotta-soft/75 px-2.5 py-1 text-2xs font-medium text-terracotta-dark">
            <Sparkles className="h-3 w-3 animate-pulse text-terracotta" aria-hidden="true" />
            <span>{pendingLabel}</span>
          </div>
        )}
      </div>
    </div>
  );
}
