import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Bot, Send, Sparkles, Trash2, User } from 'lucide-react';
import type { ChatContextSummary, ChatMessageOut } from '../types/recipe';
import { parseChatMessage } from '../utils/chatActions';

interface ChatPanelProps {
  messages: ChatMessageOut[];
  contextSummary: ChatContextSummary | null;
  streamingText: string;
  isStreaming: boolean;
  error: string | null;
  onSend: (message: string) => Promise<void>;
  onClear: () => Promise<void>;
  onDraftFromChat?: (instruction?: string) => void;
  draftButtonLabel?: string;
  draftSuggestionTitle?: string;
  draftSuggestionActionLabel?: string;
  drafting?: boolean;
  fillHeight?: boolean;
}

const STARTER_PROMPTS = [
  'What can I substitute if I am missing an ingredient?',
  'How should I organize my prep ahead of time?',
  'Review my notes & version history — what should I tweak next?',
];

type FormattedBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'p'; lines: string[] };

const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const UNORDERED_RE = /^\s*[-*•]\s+(.+)$/;
const ORDERED_RE = /^\s*\d+\.\s+(.+)$/;

function parseFormattedBlocks(text: string): FormattedBlock[] {
  const blocks: FormattedBlock[] = [];
  const rawLines = text.replace(/\r\n/g, '\n').split('\n');

  let currentParagraph: string[] = [];
  let currentUl: string[] = [];
  let currentOl: string[] = [];

  const flushAll = () => {
    if (currentParagraph.length > 0) {
      blocks.push({ type: 'p', lines: currentParagraph });
      currentParagraph = [];
    }
    if (currentUl.length > 0) {
      blocks.push({ type: 'ul', items: currentUl });
      currentUl = [];
    }
    if (currentOl.length > 0) {
      blocks.push({ type: 'ol', items: currentOl });
      currentOl = [];
    }
  };

  for (const line of rawLines) {
    if (!line.trim()) {
      flushAll();
      continue;
    }

    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      flushAll();
      blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingMatch[2].trim() });
      continue;
    }

    const ulMatch = line.match(UNORDERED_RE);
    if (ulMatch) {
      if (currentParagraph.length > 0) {
        blocks.push({ type: 'p', lines: currentParagraph });
        currentParagraph = [];
      }
      if (currentOl.length > 0) {
        blocks.push({ type: 'ol', items: currentOl });
        currentOl = [];
      }
      currentUl.push(ulMatch[1]);
      continue;
    }

    const olMatch = line.match(ORDERED_RE);
    if (olMatch) {
      if (currentParagraph.length > 0) {
        blocks.push({ type: 'p', lines: currentParagraph });
        currentParagraph = [];
      }
      if (currentUl.length > 0) {
        blocks.push({ type: 'ul', items: currentUl });
        currentUl = [];
      }
      currentOl.push(olMatch[1]);
      continue;
    }

    if (currentUl.length > 0) {
      blocks.push({ type: 'ul', items: currentUl });
      currentUl = [];
    }
    if (currentOl.length > 0) {
      blocks.push({ type: 'ol', items: currentOl });
      currentOl = [];
    }
    currentParagraph.push(line);
  }

  flushAll();
  return blocks;
}

function SimpleFormattedText({ text }: { text: string }) {
  const blocks = parseFormattedBlocks(text);
  return (
    <div className="space-y-2 text-sm leading-relaxed">
      {blocks.map((block, bIdx) => {
        if (block.type === 'heading') {
          return (
            <h4
              key={bIdx}
              className={`font-display font-semibold leading-snug ${
                block.level === 1 ? 'text-[15px]' : 'text-sm'
              }`}
            >
              {renderInline(block.text)}
            </h4>
          );
        }
        if (block.type === 'ul') {
          return (
            <ul key={bIdx} className="list-disc space-y-1 pl-4">
              {block.items.map((item, lIdx) => (
                <li key={lIdx}>{renderInline(item)}</li>
              ))}
            </ul>
          );
        }
        if (block.type === 'ol') {
          return (
            <ol key={bIdx} className="list-decimal space-y-1 pl-5">
              {block.items.map((item, lIdx) => (
                <li key={lIdx}>{renderInline(item)}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={bIdx} className="whitespace-pre-wrap">
            {renderInline(block.lines.join('\n'))}
          </p>
        );
      })}
    </div>
  );
}

function renderInline(line: string) {
  const parts = line.split(
    /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*(?:[^\s*\n][^*\n]*[^\s*\n]|[^\s*\n])\*)/g
  );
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
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={i} className="italic">
          {part.slice(1, -1)}
        </em>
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
  draftSuggestionTitle = 'Suggested recipe update',
  draftSuggestionActionLabel = 'Open Update Screen & Draft',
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
            {messages.map((msg) => {
              const parsed =
                msg.role === 'assistant'
                  ? parseChatMessage(msg.content, false)
                  : { displayText: msg.content, draftSuggestion: null, pendingDraftTag: false };
              const visibleText =
                parsed.displayText ||
                (parsed.draftSuggestion ? 'Ready to draft these changes:' : msg.content);
              return (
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
                    <SimpleFormattedText text={visibleText} />
                    {msg.role === 'assistant' && parsed.draftSuggestion && onDraftFromChat && (
                      <div className="mt-2.5 rounded-xl border border-[#C8553D]/25 bg-[#FDF1EE]/75 p-2.5">
                        <div className="flex items-start gap-1.5 text-[11px] font-semibold text-[#A9422D]">
                          <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#C8553D]" />
                          <span>{draftSuggestionTitle}</span>
                        </div>
                        <p className="mt-1 text-xs leading-snug text-[#4E453E]">
                          {parsed.draftSuggestion}
                        </p>
                        <button
                          type="button"
                          onClick={() => onDraftFromChat(parsed.draftSuggestion ?? undefined)}
                          disabled={drafting || isStreaming}
                          className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-[#C8553D] px-3 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-[#A9422D] disabled:opacity-50"
                        >
                          <Sparkles className="h-3 w-3" />
                          <span>{drafting ? 'Drafting...' : draftSuggestionActionLabel}</span>
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </div>
                  {msg.role === 'user' && (
                    <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#F2ECE3] text-[#1F1B18]">
                      <User className="h-3.5 w-3.5" />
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
                    <Bot className="h-3.5 w-3.5 animate-pulse" />
                  </span>
                  <div className="max-w-[85%] rounded-2xl border border-[#E5DDD2] bg-white px-3.5 py-2.5 text-[#1F1B18]">
                    {parsedStream.displayText ? (
                      <SimpleFormattedText text={parsedStream.displayText} />
                    ) : (
                      <span className="text-xs italic text-[#6B6056]">Thinking...</span>
                    )}
                    {(parsedStream.pendingDraftTag || parsedStream.draftSuggestion) &&
                      onDraftFromChat && (
                        <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[#C8553D]/25 bg-[#FDF1EE]/75 px-2.5 py-1 text-[11px] font-medium text-[#A9422D]">
                          <Sparkles className="h-3 w-3 animate-pulse text-[#C8553D]" />
                          <span>Preparing update shortcut...</span>
                        </div>
                      )}
                  </div>
                </div>
              );
            })()}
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
