import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Bot, Send, Sparkles, Trash2, User } from 'lucide-react';
import type { ChatContextSummary, ChatMessageOut } from '../types/recipe';
import { parseChatMessage } from '../utils/chatActions';
import { parseFormattedBlocks, parseInlineTokens } from '../utils/chatFormatting';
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

function renderInline(line: string, isUser = false) {
  return parseInlineTokens(line).map((tok, i) => {
    switch (tok.type) {
      case 'bold_italic':
        return <strong key={i} className="font-semibold italic">{tok.value}</strong>;
      case 'bold':
        return <strong key={i} className="font-semibold">{tok.value}</strong>;
      case 'italic':
        return <em key={i} className="italic">{tok.value}</em>;
      case 'code':
        return (
          <code key={i} className={`rounded px-1 py-0.5 font-mono text-xs ${isUser ? 'bg-white/15 text-white' : 'bg-black/5'}`}>
            {tok.value}
          </code>
        );
      default:
        return <span key={i}>{tok.value}</span>;
    }
  });
}

function SimpleFormattedText({ text, isUser = false }: { text: string; isUser?: boolean }) {
  return (
    <div className="space-y-2 text-sm leading-relaxed">
      {parseFormattedBlocks(text).map((block, bIdx) => {
        if (block.type === 'heading') {
          return (
            <p key={bIdx} className={`font-display font-semibold leading-snug ${block.level === 1 ? 'text-[15px]' : 'text-sm'}`}>
              {renderInline(block.text, isUser)}
            </p>
          );
        }
        if (block.type === 'ul') {
          return (
            <ul key={bIdx} className="list-disc space-y-1 pl-4">
              {block.items.map((item, lIdx) => <li key={lIdx}>{renderInline(item, isUser)}</li>)}
            </ul>
          );
        }
        if (block.type === 'ol') {
          return (
            <ol key={bIdx} className="list-decimal space-y-1 pl-5">
              {block.items.map((item, lIdx) => <li key={lIdx}>{renderInline(item, isUser)}</li>)}
            </ol>
          );
        }
        return <p key={bIdx} className="whitespace-pre-wrap">{renderInline(block.lines.join('\n'), isUser)}</p>;
      })}
    </div>
  );
}

export function ChatPanel({
  messages,
  contextSummary,
  streamingText,
  isStreaming,
  error,
  onSend,
  onClear,
  onDraftFromChat,
  showHeaderDraftButton = true,
  draftButtonLabel = 'Draft next version',
  draftSuggestionTitle = 'Suggested recipe update',
  draftSuggestionActionLabel = 'Open Update Screen & Draft',
  drafting = false,
  inputDisabled = false,
  starterPrompts = STARTER_PROMPTS,
  emptyStateText = 'Ask your AI chef about substitutions, timing, troubleshooting, or how to evolve this recipe based on your past versions & notes.',
  placeholder = 'Ask your chef... (Enter to send)',
  clearConfirmText = 'Clear all chat history for this recipe?',
  contextStatusNote,
  statusBanner,
  fillHeight = false,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const effectiveInputDisabled = isStreaming || inputDisabled;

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
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3 py-2 text-xs">
        <div className="flex items-center gap-1.5 text-[#6B6056]">
          <Bot className="h-3.5 w-3.5 text-[#C8553D]" />
          {contextSummary ? (
            <span>
              Reading <strong className="font-mono text-[#1F1B18]">v{contextSummary.active_version_number}</strong>
              {contextStatusNote ? (
                <>
                  {' · '}
                  <span className="font-medium text-[#2E5443]">{contextStatusNote}</span>
                </>
              ) : (
                <>
                  {' · '}
                  {contextSummary.diffs_count} {contextSummary.diffs_count === 1 ? 'diff' : 'diffs'}
                  {' · '}
                  {contextSummary.notes_count} {contextSummary.notes_count === 1 ? 'note' : 'notes'}
                </>
              )}
            </span>
          ) : (
            <span>AI Chef</span>
          )}
        </div>
        {messages.length > 0 && (
          <div className="flex items-center gap-1.5">
            {onDraftFromChat && showHeaderDraftButton && (
              <Button variant="softTerracotta" size="xs" onClick={() => onDraftFromChat()} disabled={drafting || isStreaming} icon={<Sparkles className="h-3 w-3" />}>
                {drafting ? 'Drafting...' : draftButtonLabel}
              </Button>
            )}
            <Button
              variant="ghost"
              size="xs"
              className="p-1 hover:bg-rose-50 hover:text-rose-700"
              onClick={() => window.confirm(clearConfirmText) && void onClear()}
              disabled={effectiveInputDisabled}
              title="Clear chat history"
              aria-label="Clear chat history"
              icon={<Trash2 className="h-3.5 w-3.5" />}
            />
          </div>
        )}
      </div>

      <div ref={listRef} onScroll={handleScroll} role="log" aria-live="polite" aria-label="Chef chat messages" className="flex-1 space-y-3 overflow-y-auto pr-1">
        {messages.length === 0 && !isStreaming && !statusBanner ? (
          <div className="space-y-3 py-4">
            <p className="text-center text-xs text-[#6B6056]">{emptyStateText}</p>
            <div className="flex flex-col gap-2">
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={effectiveInputDisabled}
                  onClick={() => {
                    pinnedToBottomRef.current = true;
                    void onSend(prompt);
                  }}
                  className="rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2.5 text-left text-xs font-medium text-[#1F1B18] transition hover:border-[#C8553D]/50 hover:bg-[#FDF1EE]/40 disabled:opacity-50"
                >
                  “{prompt}”
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {messages.map((msg) => {
              const isUserMsg = msg.role === 'user';
              const parsed = isUserMsg
                ? { displayText: msg.content, draftSuggestion: null, applyDraftInstruction: null, pendingDraftTag: false, pendingDraftKind: null, hadDraftTag: false }
                : parseChatMessage(msg.content, false);
              const showDraftCard = !isUserMsg && Boolean(parsed.draftSuggestion && onDraftFromChat);
              const visibleText =
                parsed.displayText ||
                (showDraftCard
                  ? 'Ready to draft these changes:'
                  : parsed.applyDraftInstruction
                  ? 'Updating the draft...'
                  : parsed.draftSuggestion ?? (parsed.hadDraftTag ? '' : msg.content));
              if (!visibleText && !showDraftCard) return null;

              return (
                <div key={msg.id} className={`flex gap-2.5 ${isUserMsg ? 'justify-end' : 'justify-start'}`}>
                  {!isUserMsg && (
                    <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#FDF1EE] text-[#C8553D]">
                      <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  )}
                  <div className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 ${isUserMsg ? 'bg-[#1F1B18] text-white' : 'border border-[#E5DDD2] bg-white text-[#1F1B18]'}`}>
                    {visibleText && <SimpleFormattedText text={visibleText} isUser={isUserMsg} />}
                    {showDraftCard && parsed.draftSuggestion && onDraftFromChat && (
                      <div className="mt-2.5 rounded-xl border border-[#C8553D]/25 bg-[#FDF1EE]/75 p-2.5">
                        <div className="flex items-start gap-1.5 text-[11px] font-semibold text-[#A9422D]">
                          <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#C8553D]" aria-hidden="true" />
                          <span>{draftSuggestionTitle}</span>
                        </div>
                        <p title={parsed.draftSuggestion} className="mt-1 line-clamp-3 text-xs leading-snug text-[#4E453E]">
                          {parsed.draftSuggestion}
                        </p>
                        <Button
                          variant="primary"
                          size="xs"
                          className="mt-2 px-3 py-1.5"
                          onClick={() => onDraftFromChat(parsed.draftSuggestion ?? undefined)}
                          disabled={drafting || isStreaming}
                          icon={<Sparkles className="h-3 w-3" aria-hidden="true" />}
                        >
                          <span>{drafting ? 'Drafting...' : draftSuggestionActionLabel}</span>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </Button>
                      </div>
                    )}
                  </div>
                  {isUserMsg && (
                    <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#F2ECE3] text-[#1F1B18]">
                      <User className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  )}
                </div>
              );
            })}

            {isStreaming && (() => {
              const parsedStream = parseChatMessage(streamingText, true);
              return (
                <div className="flex gap-2.5">
                  <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#FDF1EE] text-[#C8553D]">
                    <Bot className="h-3.5 w-3.5 animate-pulse" aria-hidden="true" />
                  </span>
                  <div className="max-w-[85%] rounded-2xl border border-[#E5DDD2] bg-white px-3.5 py-2.5 text-[#1F1B18]">
                    {parsedStream.displayText ? (
                      <SimpleFormattedText text={parsedStream.displayText} />
                    ) : (
                      <span className="text-xs italic text-[#6B6056]">Thinking...</span>
                    )}
                    {(parsedStream.pendingDraftTag || parsedStream.draftSuggestion || parsedStream.applyDraftInstruction) &&
                      onDraftFromChat && (
                        <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[#C8553D]/25 bg-[#FDF1EE]/75 px-2.5 py-1 text-[11px] font-medium text-[#A9422D]">
                          <Sparkles className="h-3 w-3 animate-pulse text-[#C8553D]" aria-hidden="true" />
                          <span>
                            {parsedStream.applyDraftInstruction || parsedStream.pendingDraftKind === 'apply'
                              ? 'Preparing draft update...'
                              : 'Preparing update shortcut...'}
                          </span>
                        </div>
                      )}
                  </div>
                </div>
              );
            })()}
          </>
        )}

        {statusBanner}
        {error && <Alert tone="error" className="px-3 py-2 text-xs">{error}</Alert>}
      </div>

      <form onSubmit={handleSend} className="mt-3 flex items-end gap-2 border-t border-[#E5DDD2] pt-3">
        <textarea
          rows={2}
          aria-label="Message to Chef Chat"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleSend();
            }
          }}
          placeholder={placeholder}
          disabled={effectiveInputDisabled}
          className="flex-1 resize-none rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none disabled:opacity-50"
        />
        <Button
          type="submit"
          variant="primary"
          size="icon"
          className="h-10 w-10 shrink-0"
          disabled={effectiveInputDisabled || !input.trim()}
          title="Send message"
          aria-label="Send message"
          icon={<Send className="h-4 w-4" />}
        />
      </form>
    </div>
  );
}
