import { Drawer } from '@mantine/core';
import { Bot } from 'lucide-react';
import type { ChatContextSummary, ChatMessageOut, CookModeContext } from '../../types/recipe';
import { ChatPanel } from '../ChatPanel';

export interface CookModeChatProps {
  messages: ChatMessageOut[];
  contextSummary: ChatContextSummary | null;
  streamingText: string;
  streamingStatus?: string | null;
  isStreaming: boolean;
  inputDisabled?: boolean;
  error: string | null;
  onSend: (message: string, cookContext?: CookModeContext) => Promise<boolean | void>;
  onStop?: () => void;
  onClear: () => void | Promise<void>;
  onDraftFromChat?: (instruction?: string) => void;
  onSaveNote?: (content: string) => Promise<void>;
  savedNoteContents?: ReadonlySet<string>;
  activeVersionNumber?: number;
  draftSuggestionTitle?: string;
  draftSuggestionActionLabel?: string;
  activeVersionId?: string;
  latestVersionCreatedAt?: string | null;
}

export function CookChatDrawer({
  chat, opened, modalOpen, contextStatusNote, onSend, onStartTimer, onClose, onDraftFromChat,
}: {
  chat: CookModeChatProps; opened: boolean; modalOpen: boolean; contextStatusNote: string;
  onSend: (message: string) => Promise<boolean | void>;
  onStartTimer: (seconds: number, label: string) => void;
  onClose: () => void;
  onDraftFromChat?: (instruction?: string) => void;
}) {
  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position="right"
      size="md"
      zIndex={170}
      trapFocus={!modalOpen}
      closeOnEscape={!modalOpen}
      closeButtonProps={{ 'aria-label': 'Close Chef Chat' }}
      title={
        <span className="inline-flex items-center gap-2 font-display text-base font-semibold text-ink">
          <Bot className="h-4 w-4 text-terracotta" /> Chef Chat
        </span>
      }
      classNames={{
        content: 'flex flex-col border-l border-border-warm',
        header: 'border-b border-border-warm px-4 py-3',
        body: 'flex min-h-0 flex-1 flex-col p-4',
      }}
    >
      <ChatPanel
        {...chat}
        onSend={onSend}
        onStartTimer={onStartTimer}
        onDraftFromChat={onDraftFromChat}
        contextStatusNote={contextStatusNote}
        fillHeight
      />
    </Drawer>
  );
}
