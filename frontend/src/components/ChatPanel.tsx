import { useEffect, useRef, useState } from 'react';
import { Bot, Send, Sparkles, Trash2, User } from 'lucide-react';
import type { ChatContextSummary, ChatMessageOut } from '../types/recipe';

interface ChatPanelProps {
  messages: ChatMessageOut[];
  contextSummary: ChatContextSummary | null;
  streamingText: string;
  isStreaming: boolean;
  error: string | null;
  onSend: (message: string) => Promise<void>;
  onClear: () => Promise<void>;
  onDraftFromChat?: () => void;
  draftButtonLabel?: string;
  drafting?: boolean;
  fillHeight?: boolean;
}

const STARTER_PROMPTS = [
  'What can I substitute if I am missing an ingredient?',
  'How should I organize my prep ahead of time?',
  'Review my notes & version history — what should I tweak next?',
];

function SimpleFormattedText({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/);
  return (
    <div className="space-y-2 text-sm leading-relaxed">
      {blocks.map((block, bIdx) => {
        const lines = block.split('\n');
        const isUnordered = lines.every((l) => /^\s*[-*•]\s+/.test(l));
        const isOrdered = lines.every((l) => /^\s*\d+\.\s+/.test(l));
        if (isUnordered) {
          return (
            <ul key={bIdx} className="list-disc space-y-1 pl-4">
              {lines.map((line, lIdx) => (
                <li key={lIdx}>{renderInline(line.replace(/^\s*[-*•]\s+/, ''))}</li>
              ))}
            </ul>
          );
        }
        if (isOrdered) {
          return (
            <ol key={bIdx} className="list-decimal space-y-1 pl-5">
              {lines.map((line, lIdx) => (
                <li key={lIdx}>{renderInline(line.replace(/^\s*\d+\.\s+/, ''))}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={bIdx} className="whitespace-pre-wrap">
            {renderInline(block)}
          </p>
        );
      })}
    </div>
  );
}

function renderInline(line: string) {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={i} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={i} className="rounded bg-black/5 px-1 py-0.5 font-mono text-xs">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={i}>{part}</span>;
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
  draftButtonLabel = 'Draft next version',
  drafting = false,
  fillHeight = false,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);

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
  }, [messages.length, streamingText]);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;
    pinnedToBottomRef.current = true;
    setInput('');
    await onSend(trimmed);
  };

  const handleClearClick = async () => {
    if (!window.confirm('Clear all chat history for this recipe?')) return;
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
              {' · '}
              {contextSummary.diffs_count} {contextSummary.diffs_count === 1 ? 'diff' : 'diffs'}
              {' · '}
              {contextSummary.notes_count} {contextSummary.notes_count === 1 ? 'note' : 'notes'}
            </span>
          ) : (
            <span>AI Chef</span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {messages.length > 0 && (
            <>
              {onDraftFromChat && (
                <button
                  type="button"
                  onClick={onDraftFromChat}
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
                disabled={isStreaming}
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
        {messages.length === 0 && !isStreaming ? (
          <div className="space-y-3 py-4">
            <p className="text-center text-xs text-[#6B6056]">
              Ask your AI chef about substitutions, timing, troubleshooting, or how to evolve this
              recipe based on your past versions &amp; notes.
            </p>
            <div className="flex flex-col gap-2">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => {
                    pinnedToBottomRef.current = true;
                    onSend(prompt);
                  }}
                  className="rounded-xl border border-[#E5DDD2] bg-white px-3.5 py-2.5 text-left text-xs font-medium text-[#1F1B18] transition hover:border-[#C8553D]/50 hover:bg-[#FDF1EE]/40"
                >
                  “{prompt}”
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex gap-2.5 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                {msg.role === 'assistant' && (
                  <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#FDF1EE] text-[#C8553D]">
                    <Bot className="h-3.5 w-3.5" />
                  </span>
                )}
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 ${
                    msg.role === 'user'
                      ? 'bg-[#1F1B18] text-white'
                      : 'border border-[#E5DDD2] bg-white text-[#1F1B18]'
                  }`}
                >
                  <SimpleFormattedText text={msg.content} />
                </div>
                {msg.role === 'user' && (
                  <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#F2ECE3] text-[#1F1B18]">
                    <User className="h-3.5 w-3.5" />
                  </span>
                )}
              </div>
            ))}

            {isStreaming && (
              <div className="flex gap-2.5">
                <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#FDF1EE] text-[#C8553D]">
                  <Bot className="h-3.5 w-3.5 animate-pulse" />
                </span>
                <div className="max-w-[85%] rounded-2xl border border-[#E5DDD2] bg-white px-3.5 py-2.5 text-[#1F1B18]">
                  {streamingText ? (
                    <SimpleFormattedText text={streamingText} />
                  ) : (
                    <span className="text-xs italic text-[#6B6056]">Thinking...</span>
                  )}
                </div>
              </div>
            )}
          </>
        )}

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
          placeholder="Ask your chef... (Enter to send)"
          disabled={isStreaming}
          className="flex-1 resize-none rounded-xl border border-[#E5DDD2] bg-white px-3 py-2 text-sm focus:border-[#C8553D] focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={isStreaming || !input.trim()}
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
