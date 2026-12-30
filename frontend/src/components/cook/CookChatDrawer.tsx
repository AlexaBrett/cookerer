import { Drawer } from '@mantine/core';
import { Bot } from 'lucide-react';
import type { CookModeContext } from '../../types/recipe';
import { ChatPanel, type ChatPanelProps } from '../ChatPanel';

export type CookModeChatProps = Pick<
  ChatPanelProps,
  | 'messages'
  | 'contextSummary'
  | 'streamingText'
  | 'streamingThought'
  | 'streamingStatus'
  | 'thoughtsByMessageId'
  | 'isStreaming'
  | 'inputDisabled'
  | 'error'
  | 'onStop'
  | 'onClear'
  | 'onDraftFromChat'
  | 'onSaveNote'
  | 'savedNoteContents'
  | 'activeVersionNumber'
  | 'draftSuggestionTitle'
  | 'draftSuggestionActionLabel'
  | 'activeVersionId'
  | 'latestVersionCreatedAt'
> & {
  onSend: (message: string, cookContext?: CookModeContext) => Promise<boolean | void>;
};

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
