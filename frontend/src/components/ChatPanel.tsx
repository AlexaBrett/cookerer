import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowRight, Bot, Send, Sparkles, Trash2, User } from 'lucide-react';
import type { ChatContextSummary, ChatMessageOut } from '../types/recipe';
import { isChatDraftActionActive, parseChatMessage } from '../utils/chatActions';
import { getSafeExternalUrl } from '../utils/recipeHelpers';
import { Alert, Button } from './ui';

interface ChatPanelProps {
  messages: ChatMessageOut[];
  contextSummary: ChatContextSummary | null;
  streamingText: string;
  isStreaming: boolean;
  error: string | null;
  onSend: (message: string) => Promise<void>;
  onClear: () => Promise<void>;
  onDraftFromChat?: (instruction?: string) => void;
  showHeaderDraftButton?: boolean;
  draftButtonLabel?: string;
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
    return safe ? <a href={safe} target="_blank" rel="noopener noreferrer" className="underline">{children}</a> : <span>{children}</span>;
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
  showDraftCard: boolean
): string {
  if (parsed.displayText) return parsed.displayText;
  if (showDraftCard) return 'Ready to draft these changes:';
  if (parsed.applyDraftInstruction) return 'Updating the draft...';
  if (parsed.draftSuggestion) return parsed.draftSuggestion;
  return parsed.hadDraftTag ? '' : rawContent;
}

function DraftSuggestionCard({
  title, actionLabel, suggestion, drafting, isStreaming, onDraft,
}: {
  title: string; actionLabel: string; suggestion: string; drafting: boolean; isStreaming: boolean; onDraft: (s: string) => void;
}) {
  return (
    <div className="mt-2.5 rounded-xl border border-terracotta/25 bg-terracotta-soft/75 p-2.5">
      <div className="flex items-start gap-1.5 text-[11px] font-semibold text-terracotta-dark">
        <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-terracotta" aria-hidden="true" />
        <span>{title}</span>
      </div>
      <p title={suggestion} className="mt-1 line-clamp-3 text-xs leading-snug text-ink-soft">{suggestion}</p>
      <Button
        variant="primary" size="sm" className="mt-2"
        onClick={() => onDraft(suggestion)}
        disabled={drafting || isStreaming}
        icon={<Sparkles className="h-3 w-3" aria-hidden="true" />}
      >
        <span>{drafting ? 'Drafting...' : actionLabel}</span>
        <ArrowRight className="h-3 w-3" aria-hidden="true" />
      </Button>
    </div>
  );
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

function ChatMessageBubble({
  msg, activeVersionId, latestVersionCreatedAt, onDraftFromChat,
  draftSuggestionTitle, draftSuggestionActionLabel, drafting, isStreaming,
}: {
  msg: ChatMessageOut;
  activeVersionId?: string;
  latestVersionCreatedAt?: string | null;
  onDraftFromChat?: (instruction?: string) => void;
  draftSuggestionTitle: string;
  draftSuggestionActionLabel: string;
  drafting: boolean;
  isStreaming: boolean;
}) {
  const isUserMsg = msg.role === 'user';
  const parsed = isUserMsg ? null : parseChatMessage(msg.content, false);
  const activeSuggestion =
    parsed?.draftSuggestion && onDraftFromChat && isChatDraftActionActive(msg, activeVersionId, latestVersionCreatedAt)
      ? parsed.draftSuggestion
      : null;
  const visibleText = isUserMsg ? msg.content : resolveVisibleAssistantText(msg.content, parsed!, Boolean(activeSuggestion));

  if (!visibleText && !activeSuggestion) return null;

  return (
    <div className={`flex gap-2.5 ${isUserMsg ? 'justify-end' : 'justify-start'}`}>
      {!isUserMsg && <ChatAvatar role="assistant" />}
      <div className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 ${isUserMsg ? 'bg-ink text-white' : 'border border-border-warm bg-white text-ink'}`}>
        {visibleText && <ChatMarkdown text={visibleText} isUser={isUserMsg} />}
        {activeSuggestion && (
          <DraftSuggestionCard
            title={draftSuggestionTitle}
            actionLabel={draftSuggestionActionLabel}
            suggestion={activeSuggestion}
            drafting={drafting}
            isStreaming={isStreaming}
            onDraft={onDraftFromChat!}
          />
        )}
      </div>
      {isUserMsg && <ChatAvatar role="user" />}
    </div>
  );
}

function StreamingBubble({ streamingText, hasDraftAction }: { streamingText: string; hasDraftAction: boolean }) {
  const parsed = parseChatMessage(streamingText, true);
  const showPending = hasDraftAction && Boolean(parsed.pendingDraftTag || parsed.draftSuggestion || parsed.applyDraftInstruction);
  const pendingLabel =
    parsed.applyDraftInstruction || parsed.pendingDraftKind === 'apply'
      ? 'Preparing draft update...'
      : 'Preparing update shortcut...';

  return (
    <div className="flex gap-2.5">
      <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-terracotta-soft text-terracotta">
        <Bot className="h-3.5 w-3.5 animate-pulse" aria-hidden="true" />
      </span>
      <div className="max-w-[85%] rounded-2xl border border-border-warm bg-white px-3.5 py-2.5 text-ink">
        {parsed.displayText ? <ChatMarkdown text={parsed.displayText} /> : <span className="text-xs italic text-ink-muted">Thinking...</span>}
        {showPending && (
          <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-terracotta/25 bg-terracotta-soft/75 px-2.5 py-1 text-[11px] font-medium text-terracotta-dark">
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
  draftButtonLabel, onDraftFromChat, clearDisabled, clearConfirmText, onClear,
}: {
  contextSummary: ChatContextSummary | null; contextStatusNote?: string;
  hasMessages: boolean; canDraft: boolean; drafting: boolean; isStreaming: boolean;
  draftButtonLabel: string; onDraftFromChat?: (instruction?: string) => void;
  clearDisabled: boolean; clearConfirmText: string; onClear: () => Promise<void>;
}) {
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
            <Button variant="softTerracotta" size="xs" onClick={() => onDraftFromChat()} disabled={drafting || isStreaming} icon={<Sparkles className="h-3 w-3" />}>
              {drafting ? 'Drafting...' : draftButtonLabel}
            </Button>
          )}
          <Button
            variant="ghostDanger" size="iconXs"
            onClick={() => window.confirm(clearConfirmText) && void onClear()}
            disabled={clearDisabled} title="Clear chat history" aria-label="Clear chat history"
            icon={<Trash2 className="h-3.5 w-3.5" />}
          />
        </div>
      )}
    </div>
  );
}

export function ChatPanel({
  messages, contextSummary, streamingText, isStreaming, error, onSend, onClear, onDraftFromChat,
  showHeaderDraftButton = true, draftButtonLabel = 'Draft next version',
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
  const effectiveInputDisabled = isStreaming || inputDisabled;
  const hasActiveDraftableChat = messages.some(
    (m) => !m.id.startsWith('temp-') && isChatDraftActionActive(m, activeVersionId, latestVersionCreatedAt)
  );

  const handleScroll = () => {
    const el = listRef.current;
    if (el) pinnedToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  useEffect(() => {
    const el = listRef.current;
    if (el && pinnedToBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingText, statusBanner]);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || effectiveInputDisabled) return;
    pinnedToBottomRef.current = true;
    setInput('');
    await onSend(trimmed);
  };

  return (
    <div className={`flex flex-col ${fillHeight ? 'h-full min-h-0' : 'h-[500px] lg:h-[min(560px,calc(100vh-14rem))]'}`}>
      <ChatHeaderBar
        contextSummary={contextSummary} contextStatusNote={contextStatusNote}
        hasMessages={messages.length > 0} canDraft={Boolean(showHeaderDraftButton && hasActiveDraftableChat)}
        drafting={drafting} isStreaming={isStreaming} draftButtonLabel={draftButtonLabel}
        onDraftFromChat={onDraftFromChat} clearDisabled={effectiveInputDisabled}
        clearConfirmText={clearConfirmText} onClear={onClear}
      />

      <div ref={listRef} onScroll={handleScroll} role="log" aria-live="polite" aria-label="Chef chat messages" className="flex-1 space-y-3 overflow-y-auto pr-1">
        {messages.length === 0 && !isStreaming && !statusBanner ? (
          <div className="space-y-3 py-4">
            <p className="text-center text-xs text-ink-muted">{emptyStateText}</p>
            <div className="flex flex-col gap-2">
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt} type="button" disabled={effectiveInputDisabled}
                  onClick={() => { pinnedToBottomRef.current = true; void onSend(prompt); }}
                  className="rounded-xl border border-border-warm bg-white px-3.5 py-2.5 text-left text-xs font-medium text-ink transition hover:border-terracotta/50 hover:bg-terracotta-soft/40 disabled:opacity-50"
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
                key={msg.id} msg={msg} activeVersionId={activeVersionId}
                latestVersionCreatedAt={latestVersionCreatedAt} onDraftFromChat={onDraftFromChat}
                draftSuggestionTitle={draftSuggestionTitle} draftSuggestionActionLabel={draftSuggestionActionLabel}
                drafting={drafting} isStreaming={isStreaming}
              />
            ))}
            {isStreaming && <StreamingBubble streamingText={streamingText} hasDraftAction={Boolean(onDraftFromChat)} />}
          </>
        )}
        {statusBanner}
        {error && <Alert tone="error" size="sm">{error}</Alert>}
      </div>

      <form onSubmit={handleSend} className="mt-3 flex items-end gap-2 border-t border-border-warm pt-3">
        <textarea
          rows={2} aria-label="Message to Chef Chat" value={input} onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void handleSend(); } }}
          placeholder={placeholder} disabled={effectiveInputDisabled}
          className="flex-1 resize-none rounded-xl border border-border-warm bg-white px-3 py-2 text-sm focus:border-terracotta focus:outline-none disabled:opacity-50"
        />
        <Button type="submit" variant="primary" size="iconLg" className="shrink-0" disabled={effectiveInputDisabled || !input.trim()} title="Send message" aria-label="Send message" icon={<Send className="h-4 w-4" />} />
      </form>
    </div>
  );
}
