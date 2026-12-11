import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowRight, Bot, Send, Sparkles, Trash2, User } from 'lucide-react';
import type { ChatContextSummary, ChatMessageOut } from '../types/recipe';
import { parseChatMessage } from '../utils/chatActions';
import { parseFormattedBlocks, parseInlineTokens } from '../utils/chatFormatting';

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

function SimpleFormattedText({ text, isUser = false }: { text: string; isUser?: boolean }) {
  const blocks = parseFormattedBlocks(text);
  return (
    <div className="space-y-2 text-sm leading-relaxed">
      {blocks.map((block, bIdx) => {
        if (block.type === 'heading') {
          return (
            <p
              key={bIdx}
              className={`font-display font-semibold leading-snug ${
                block.level === 1 ? 'text-[15px]' : 'text-sm'
              }`}
            >
              {renderInline(block.text, isUser)}
            </p>
          );
        }
        if (block.type === 'ul') {
          return (
            <ul key={bIdx} className="list-disc space-y-1 pl-4">
              {block.items.map((item, lIdx) => (
                <li key={lIdx}>{renderInline(item, isUser)}</li>
              ))}
            </ul>
          );
        }
        if (block.type === 'ol') {
          return (
            <ol key={bIdx} className="list-decimal space-y-1 pl-5">
              {block.items.map((item, lIdx) => (
                <li key={lIdx}>{renderInline(item, isUser)}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={bIdx} className="whitespace-pre-wrap">
            {renderInline(block.lines.join('\n'), isUser)}
          </p>
        );
      })}
    </div>
  );
}

function renderInline(line: string, isUser = false) {
  const tokens = parseInlineTokens(line);
  return tokens.map((token, i) => {
    switch (token.type) {
      case 'bold_italic':
        return (
          <strong key={i} className="font-semibold italic">
            {token.value}
          </strong>
        );
      case 'bold':
        return (
          <strong key={i} className="font-semibold">
            {token.value}
          </strong>
        );
      case 'italic':
        return (
          <em key={i} className="italic">
            {token.value}
          </em>
        );
      case 'code':
        return (
          <code
            key={i}
            className={`rounded px-1 py-0.5 font-mono text-xs ${
              isUser ? 'bg-white/15 text-white' : 'bg-black/5'
            }`}
          >
            {token.value}
          </code>
        );
      default:
        return <span key={i}>{token.value}</span>;
    }
  });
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
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedToBottomRef.current = distanceFromBottom < 80;
  };

  useEffect(() => {
    const el = listRef.current;
    if (!el || !pinnedToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingText, statusBanner]);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || effectiveInputDisabled) return;
    pinnedToBottomRef.current = true;
    setInput('');
    await onSend(trimmed);
  };

  const handleClearClick = async () => {
    if (!window.confirm(clearConfirmText)) return;
    await onClear();
  };

  return (
    <div
      className={`flex flex-col ${
        fillHeight ? 'h-full min-h-0' : 'h-[500px] lg:h-[min(560px,calc(100vh-14rem))]'
      }`}
    >
      {/* Context Indicator & Actions */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5DDD2] bg-[#FAF7F2] px-3 py-2 text-xs">
        <div className="flex items-center gap-1.5 text-[#6B6056]">
          <Bot className="h-3.5 w-3.5 text-[#C8553D]" />
          {contextSummary ? (
            <span>
              Reading{' '}
              <strong className="font-mono text-[#1F1B18]">
                v{contextSummary.active_version_number}
              </strong>
              {contextStatusNote ? (
                <>
                  {' · '}
                  <span className="font-medium text-[#2E5443]">{contextStatusNote}</span>
                </>
              ) : (
                <>
                  {' · '}
                  {contextSummary.diffs_count}{' '}
                  {contextSummary.diffs_count === 1 ? 'diff' : 'diffs'}
                  {' · '}
                  {contextSummary.notes_count}{' '}
                  {contextSummary.notes_count === 1 ? 'note' : 'notes'}
                </>
              )}
            </span>
          ) : (
            <span>AI Chef</span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {messages.length > 0 && (
            <>
              {onDraftFromChat && showHeaderDraftButton && (
                <button
                  type="button"
                  onClick={() => onDraftFromChat()}
                  disabled={drafting || isStreaming}
                  className="inline-flex items-center gap-1 rounded-md border border-[#C8553D]/30 bg-[#FDF1EE] px-2 py-1 font-semibold text-[#C8553D] hover:bg-[#F9E3DD] disabled:opacity-50"
                >
                  <Sparkles className="h-3 w-3" />
                  {drafting ? 'Drafting...' : draftButtonLabel}
                </button>
              )}
              <button
                type="button"
                onClick={handleClearClick}
                disabled={effectiveInputDisabled}
                className="rounded-md p-1 text-[#6B6056] hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40"
                title="Clear chat history"
                aria-label="Clear chat history"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Messages */}
      <div
        ref={listRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-label="Chef chat messages"
        className="flex-1 space-y-3 overflow-y-auto pr-1"
      >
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
                    onSend(prompt);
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
              const parsed = !isUserMsg
                ? parseChatMessage(msg.content, false)
                : {
                    displayText: msg.content,
                    draftSuggestion: null,
                    applyDraftInstruction: null,
                    pendingDraftTag: false,
                    pendingDraftKind: null,
                    hadDraftTag: false,
                  };
              const showDraftCard = !isUserMsg && Boolean(parsed.draftSuggestion && onDraftFromChat);
              const visibleText =
                parsed.displayText ||
                (showDraftCard
                  ? 'Ready to draft these changes:'
                  : parsed.applyDraftInstruction
                  ? 'Updating the draft...'
                  : parsed.draftSuggestion
                  ? parsed.draftSuggestion
                  : parsed.hadDraftTag
                  ? ''
                  : msg.content);
              if (!visibleText && !showDraftCard) {
                return null;
              }
              return (
                <div
                  key={msg.id}
                  className={`flex gap-2.5 ${isUserMsg ? 'justify-end' : 'justify-start'}`}
                >
                  {!isUserMsg && (
                    <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#FDF1EE] text-[#C8553D]">
                      <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  )}
                  <div
                    className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 ${
                      isUserMsg
                        ? 'bg-[#1F1B18] text-white'
                        : 'border border-[#E5DDD2] bg-white text-[#1F1B18]'
                    }`}
                  >
                    {visibleText && <SimpleFormattedText text={visibleText} isUser={isUserMsg} />}
                    {showDraftCard && parsed.draftSuggestion && onDraftFromChat && (
                      <div className="mt-2.5 rounded-xl border border-[#C8553D]/25 bg-[#FDF1EE]/75 p-2.5">
                        <div className="flex items-start gap-1.5 text-[11px] font-semibold text-[#A9422D]">
                          <Sparkles
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#C8553D]"
                            aria-hidden="true"
                          />
                          <span>{draftSuggestionTitle}</span>
                        </div>
                        <p
                          title={parsed.draftSuggestion}
                          className="mt-1 line-clamp-3 text-xs leading-snug text-[#4E453E]"
                        >
                          {parsed.draftSuggestion}
                        </p>
                        <button
                          type="button"
                          onClick={() => onDraftFromChat(parsed.draftSuggestion ?? undefined)}
                          disabled={drafting || isStreaming}
                          className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-[#C8553D] px-3 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-[#A9422D] disabled:opacity-50"
                        >
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                          <span>{drafting ? 'Drafting...' : draftSuggestionActionLabel}</span>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </button>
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
                    {(parsedStream.pendingDraftTag ||
                      parsedStream.draftSuggestion ||
                      parsedStream.applyDraftInstruction) &&
                      onDraftFromChat && (
                        <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[#C8553D]/25 bg-[#FDF1EE]/75 px-2.5 py-1 text-[11px] font-medium text-[#A9422D]">
                          <Sparkles
                            className="h-3 w-3 animate-pulse text-[#C8553D]"
                            aria-hidden="true"
                          />
                          <span>
                            {parsedStream.applyDraftInstruction ||
                            parsedStream.pendingDraftKind === 'apply'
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

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {error}
          </div>
        )}
      </div>

      {/* Input */}
      <form onSubmit={handleSend} className="mt-3 flex items-end gap-2 border-t border-[#E5DDD2] pt-3">
        <textarea
          rows={2}
          aria-label="Message to Chef Chat"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder={placeholder}
          disabled={effectiveInputDisabled}
          className="flex-1 resize-none rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={effectiveInputDisabled || !input.trim()}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#C8553D] text-white shadow-xs hover:bg-[#A9422D] disabled:opacity-40"
          title="Send message"
          aria-label="Send message"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
