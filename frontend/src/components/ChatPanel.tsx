import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActionIcon, Alert, Button, Textarea } from '@mantine/core';
import { Bot, Send, Sparkles, Square, Trash2 } from 'lucide-react';
import { useMountedRef } from '../hooks/useMountedRef';
import type { ChatContextSummary, ChatMessageOut } from '../types/recipe';
import { isChatDraftActionActive, parseChatMessage } from '../utils/chatActions';
import { ChatMessageBubble, StreamingBubble } from './chat/ChatMessageBubble';
import { confirmAction } from './ui';

export interface ChatPanelProps {
  messages: ChatMessageOut[];
  contextSummary: ChatContextSummary | null;
  streamingText: string;
  streamingThought?: string;
  streamingStatus?: string | null;
  thoughtsByMessageId?: Readonly<Record<string, string>>;
  isStreaming: boolean;
  error: string | null;
  onSend: (message: string) => Promise<boolean | void>;
  onStop?: () => void;
  onClear: () => void | Promise<void>;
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

function ChatHeaderBar({
  contextSummary, contextStatusNote, hasMessages, canDraft, drafting, isStreaming,
  onDraftFromChat, clearDisabled, clearConfirmText, onClear,
}: {
  contextSummary: ChatContextSummary | null; contextStatusNote?: string;
  hasMessages: boolean; canDraft: boolean; drafting: boolean; isStreaming: boolean;
  onDraftFromChat?: (instruction?: string) => void;
  clearDisabled: boolean; clearConfirmText: string; onClear: () => void | Promise<void>;
}) {
  const mountedRef = useMountedRef();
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
            <Button variant="light" color="terracotta" size="compact-xs" onClick={() => onDraftFromChat()} disabled={drafting || isStreaming} aria-busy={drafting || undefined} leftSection={<Sparkles className="h-3 w-3" />}>
              {drafting ? 'Drafting...' : 'Draft next version'}
            </Button>
          )}
          <ActionIcon
            variant="subtle" color="red"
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
  messages, contextSummary, streamingText, streamingThought, streamingStatus, thoughtsByMessageId, isStreaming, error, onSend, onStop, onClear, onDraftFromChat,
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
  const [announcement, setAnnouncement] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const lastAnnouncedIdRef = useRef<string | null>(messages[messages.length - 1]?.id ?? null);
  const wasStreamingRef = useRef(isStreaming);
  const effectiveInputDisabled = isStreaming || inputDisabled;
  const hasActiveDraftableChat = messages.some(
    (m) => !m.id.startsWith('temp-') && isChatDraftActionActive(m, activeVersionId, latestVersionCreatedAt)
  );

  useEffect(() => {
    const last = messages[messages.length - 1];
    if (!last) {
      lastAnnouncedIdRef.current = null;
      setAnnouncement('');
    } else if (
      last.role === 'assistant' &&
      last.id !== lastAnnouncedIdRef.current &&
      (!isStreaming || last.id.startsWith('update-summary-'))
    ) {
      lastAnnouncedIdRef.current = last.id;
      if (wasStreamingRef.current || last.id.startsWith('update-summary-')) {
        setAnnouncement(parseChatMessage(last.content, false).displayText);
      }
    }
    wasStreamingRef.current = isStreaming;
  }, [messages, isStreaming]);

  const handleScroll = () => {
    const el = listRef.current;
    if (el) pinnedToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  useEffect(() => {
    const el = listRef.current;
    if (el && pinnedToBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingText, streamingThought, streamingStatus, statusBanner]);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || effectiveInputDisabled) return;
    pinnedToBottomRef.current = true;
    setInput('');
    const completed = await onSend(trimmed);
    if (completed === false) setInput((cur) => cur || trimmed);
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
      <div className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</div>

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
                key={msg.id} msg={msg} thoughtSummary={thoughtsByMessageId?.[msg.id]} activeVersionId={activeVersionId} activeVersionNumber={activeVersionNumber}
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
                streamingThought={streamingThought}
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
          className="flex-1" classNames={{ input: 'resize-none' }}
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
