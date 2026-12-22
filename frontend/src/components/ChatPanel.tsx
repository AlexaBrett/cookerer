import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ActionIcon, Alert, Button, Textarea } from '@mantine/core';
import { Bot, Send, Sparkles, Square, Trash2, User } from 'lucide-react';
import type { ChatContextSummary, ChatMessageOut } from '../types/recipe';
import { isChatDraftActionActive, parseChatMessage, type ChatTimerAction } from '../utils/chatActions';
import { getSafeExternalUrl } from '../utils/recipeHelpers';
import { AssistantMessageActions } from './chat/ChatActionCards';
import { confirmAction } from './ui';

interface ChatPanelProps {
  messages: ChatMessageOut[];
  contextSummary: ChatContextSummary | null;
  streamingText: string;
  streamingStatus?: string | null;
  isStreaming: boolean;
  error: string | null;
  onSend: (message: string) => Promise<boolean | void>;
  onStop?: () => void;
  onClear: () => Promise<void>;
  onDraftFromChat?: (instruction?: string) => void;
  onStartTimer?: (seconds: number, label: string) => void;
  onSaveNote?: (content: string) => Promise<void>;
  savedNoteContents?: ReadonlySet<string>;
  activeVersionNumber?: number;
  showHeaderDraftButton?: boolean;
  draftSuggestionTitle?: string;
  draftSuggestionActionLabel?: string;
  activeVersionId?: string;
  latestVersionCreatedAt?: string | null;
  drafting?: boolean;
  inputDisabled?: boolean;
  starterPrompts?: string[];
  emptyStateText?: string;
  placeholder?: string;
  clearConfirmText?: string;
  contextStatusNote?: string;
  statusBanner?: ReactNode;
  fillHeight?: boolean;
}

const STARTER_PROMPTS = [
  'What can I substitute if I am missing an ingredient?',
  'How should I organize my prep ahead of time?',
  'Review my notes & version history — what should I tweak next?',
];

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

function ChatMessageBubble({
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
}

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

function StreamingBubble({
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

function ChatHeaderBar({
  contextSummary, contextStatusNote, hasMessages, canDraft, drafting, isStreaming,
  onDraftFromChat, clearDisabled, clearConfirmText, onClear,
}: {
  contextSummary: ChatContextSummary | null; contextStatusNote?: string;
  hasMessages: boolean; canDraft: boolean; drafting: boolean; isStreaming: boolean;
  onDraftFromChat?: (instruction?: string) => void;
  clearDisabled: boolean; clearConfirmText: string; onClear: () => Promise<void>;
}) {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const handleClear = async () => {
    if (clearDisabled) return;
    const ok = await confirmAction({ title: 'Clear chat history?', message: clearConfirmText, confirmLabel: 'Clear chat', tone: 'danger' });
    if (ok && mountedRef.current) await onClear();
  };
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-warm bg-cream px-3 py-2 text-xs">
      <div className="flex items-center gap-1.5 text-ink-muted">
        <Bot className="h-3.5 w-3.5 text-terracotta" />
        {contextSummary ? (
          <span>
            Reading <strong className="font-mono text-ink">v{contextSummary.active_version_number}</strong>
            {contextStatusNote ? (
              <> · <span className="font-medium text-sage-dark">{contextStatusNote}</span></>
            ) : (
              <> · {contextSummary.diffs_count} {contextSummary.diffs_count === 1 ? 'diff' : 'diffs'} · {contextSummary.notes_count} {contextSummary.notes_count === 1 ? 'note' : 'notes'}</>
            )}
          </span>
        ) : <span>AI Chef</span>}
      </div>
      {hasMessages && (
        <div className="flex items-center gap-1.5">
          {canDraft && onDraftFromChat && (
            <Button variant="light" color="terracotta" size="compact-xs" onClick={() => onDraftFromChat()} disabled={drafting || isStreaming} leftSection={<Sparkles className="h-3 w-3" />}>
              {drafting ? 'Drafting...' : 'Draft next version'}
            </Button>
          )}
          <ActionIcon
            variant="subtle" color="red" size="sm"
            onClick={() => void handleClear()}
            disabled={clearDisabled} title="Clear chat history" aria-label="Clear chat history"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </ActionIcon>
        </div>
      )}
    </div>
  );
}

export function ChatPanel({
  messages, contextSummary, streamingText, streamingStatus, isStreaming, error, onSend, onStop, onClear, onDraftFromChat,
  onStartTimer, onSaveNote, savedNoteContents, activeVersionNumber,
  showHeaderDraftButton = true,
  draftSuggestionTitle = 'Suggested recipe update', draftSuggestionActionLabel = 'Open Update Screen & Draft',
  activeVersionId, latestVersionCreatedAt,
  drafting = false, inputDisabled = false, starterPrompts = STARTER_PROMPTS,
  emptyStateText = 'Ask your AI chef about substitutions, timing, troubleshooting, or how to evolve this recipe based on your past versions & notes.',
  placeholder = 'Ask your chef... (Enter to send)',
  clearConfirmText = 'Clear all chat history for this recipe?',
  contextStatusNote, statusBanner, fillHeight = false,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const mountedRef = useRef(true);
  const effectiveInputDisabled = isStreaming || inputDisabled;
  const hasActiveDraftableChat = messages.some(
    (m) => !m.id.startsWith('temp-') && isChatDraftActionActive(m, activeVersionId, latestVersionCreatedAt)
  );
  const latestAssistantAnnouncement = (() => {
    const last = messages[messages.length - 1];
    if (!last || last.role !== 'assistant' || isStreaming) return '';
    return parseChatMessage(last.content, false).displayText;
  })();

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const handleScroll = () => {
    const el = listRef.current;
    if (el) pinnedToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  useEffect(() => {
    const el = listRef.current;
    if (el && pinnedToBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingText, streamingStatus, statusBanner]);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || effectiveInputDisabled) return;
    pinnedToBottomRef.current = true;
    setInput('');
    const completed = await onSend(trimmed);
    if (completed === false && mountedRef.current) {
      setInput((cur) => cur || trimmed);
    }
  };

  return (
    <div className={`flex flex-col ${fillHeight ? 'h-full min-h-0' : 'h-[500px] lg:h-[min(560px,calc(100vh-14rem))]'}`}>
      <ChatHeaderBar
        contextSummary={contextSummary} contextStatusNote={contextStatusNote}
        hasMessages={messages.length > 0} canDraft={Boolean(showHeaderDraftButton && hasActiveDraftableChat)}
        drafting={drafting} isStreaming={isStreaming}
        onDraftFromChat={onDraftFromChat} clearDisabled={effectiveInputDisabled}
        clearConfirmText={clearConfirmText} onClear={onClear}
      />
      <div className="sr-only" aria-live="polite" aria-atomic="true">{latestAssistantAnnouncement}</div>

      <div ref={listRef} onScroll={handleScroll} role="log" aria-live="off" aria-label="Chef chat messages" className="flex-1 space-y-3 overflow-y-auto pr-1">
        {messages.length === 0 && !isStreaming && !statusBanner ? (
          <div className="space-y-3 py-4">
            <p className="text-center text-xs text-ink-muted">{emptyStateText}</p>
            <div className="flex flex-col gap-2">
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt} type="button" disabled={effectiveInputDisabled}
                  onClick={() => { pinnedToBottomRef.current = true; void onSend(prompt); }}
                  className="rounded-xl border border-border-warm bg-white px-3.5 py-2.5 text-left text-xs font-medium text-ink transition hover:border-terracotta/50 hover:bg-terracotta-soft/40 focus-ring disabled:opacity-50"
                >
                  “{prompt}”
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {messages.map((msg) => (
              <ChatMessageBubble
                key={msg.id} msg={msg} activeVersionId={activeVersionId} activeVersionNumber={activeVersionNumber}
                savedNoteContents={savedNoteContents}
                latestVersionCreatedAt={latestVersionCreatedAt} onDraftFromChat={onDraftFromChat}
                onStartTimer={onStartTimer} onSaveNote={onSaveNote}
                draftSuggestionTitle={draftSuggestionTitle} draftSuggestionActionLabel={draftSuggestionActionLabel}
                drafting={drafting} isStreaming={isStreaming}
              />
            ))}
            {isStreaming && (
              <StreamingBubble
                streamingText={streamingText}
                streamingStatus={streamingStatus}
                enabled={{ draft: Boolean(onDraftFromChat), timer: Boolean(onStartTimer), note: Boolean(onSaveNote) }}
              />
            )}
          </>
        )}
        {statusBanner}
        {error && <Alert color="red" role="alert" p="sm" className="text-xs">{error}</Alert>}
      </div>

      <form onSubmit={handleSend} className="mt-3 flex items-end gap-2 border-t border-border-warm pt-3">
        <Textarea
          rows={2} aria-label="Message to Chef Chat" value={input} onChange={(e) => setInput(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void handleSend(); } }}
          placeholder={placeholder} disabled={effectiveInputDisabled}
          className="flex-1" classNames={{ input: 'resize-none bg-white' }}
        />
        {isStreaming && onStop ? (
          <ActionIcon
            variant="outline"
            color="red"
            size={40}
            className="shrink-0"
            onClick={onStop}
            title="Stop response"
            aria-label="Stop response"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
          </ActionIcon>
        ) : (
          <ActionIcon
            type="submit"
            variant="filled"
            color="terracotta"
            size={40}
            className="shrink-0"
            disabled={effectiveInputDisabled || !input.trim()}
            title="Send message"
            aria-label="Send message"
          >
            <Send className="h-4 w-4" />
          </ActionIcon>
        )}
      </form>
    </div>
  );
}
