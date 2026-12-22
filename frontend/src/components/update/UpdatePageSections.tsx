import { ActionIcon, Badge, Button, Paper, SegmentedControl } from '@mantine/core';
import { ArrowLeft, Bot, GitBranch, Loader2, MessageSquareText, RefreshCw, RotateCcw, X } from 'lucide-react';
import type { ChatContextSummary, ChatMessageOut, NoteOut, RecipeDiff } from '../../types/recipe';
import { ChatPanel } from '../ChatPanel';
import { DiffViewer } from '../DiffViewer';
import { NotesPanel } from '../NotesPanel';

const UPDATE_STARTER_PROMPTS = [
  'Review this recipe — what is one thing worth improving?',
  'Update the recipe to scale servings and adjust timings if needed',
  'Suggest a flavor tweak I could test in this version',
];

export function UpdatePageHeader({
  title, baseVersionNumber, nextVersionNumber, hasUnsavedChanges, diffOpen, diffLoading, busy,
  onBack, onToggleDiff, onReset,
}: {
  title: string; baseVersionNumber: number; nextVersionNumber: number;
  hasUnsavedChanges: boolean; diffOpen: boolean; diffLoading: boolean; busy: boolean;
  onBack: () => void; onToggleDiff: () => void; onReset: () => void;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-1.5">
        <button type="button" onClick={onBack} className="inline-flex items-center gap-1 rounded-sm text-xs font-medium text-ink-muted hover:text-ink focus-ring">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Recipe
        </button>
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="font-display text-2xl font-semibold text-ink sm:text-3xl">Update: {title}</h1>
          <Badge variant="light" color="terracotta" size="md" className="font-mono">v{baseVersionNumber} → v{nextVersionNumber}</Badge>
          {hasUnsavedChanges && <Badge variant="light" color="yellow" size="sm">Unsaved draft</Badge>}
        </div>
        <p className="text-xs text-ink-muted">
          Discuss changes with AI on the right, tweak the recipe directly on the left, and commit as <strong>v{nextVersionNumber}</strong> when ready.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant={diffOpen ? 'light' : 'default'} color={diffOpen ? 'terracotta' : undefined} size="sm" aria-expanded={diffOpen} onClick={onToggleDiff} disabled={diffLoading} leftSection={<GitBranch className="h-4 w-4" />}>
          {diffLoading ? 'Checking...' : diffOpen ? 'Hide Diff' : 'Preview Diff'}
        </Button>
        {hasUnsavedChanges && (
          <Button variant="default" size="sm" disabled={busy} onClick={onReset} leftSection={<RotateCcw className="h-4 w-4" />}>
            Reset
          </Button>
        )}
      </div>
    </div>
  );
}

export function UpdateDiffPreviewCard({
  baseVersionNumber, nextVersionNumber, diffLoading, previewDiff, previewSummary, onRefresh, onClose,
}: {
  baseVersionNumber: number; nextVersionNumber: number; diffLoading: boolean;
  previewDiff: RecipeDiff | null; previewSummary: string; onRefresh: () => void; onClose: () => void;
}) {
  return (
    <Paper withBorder p="md" className="space-y-3 border-terracotta/30">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-warm pb-2.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-ink-muted">Diff Preview vs v{baseVersionNumber}</span>
        <div className="flex items-center gap-2">
          <Button variant="default" size="compact-xs" onClick={onRefresh} disabled={diffLoading} leftSection={<RefreshCw className={`h-3 w-3 ${diffLoading ? 'animate-spin' : ''}`} />}>
            Refresh
          </Button>
          <ActionIcon variant="subtle" color="ink" onClick={onClose} aria-label="Close diff preview">
            <X className="h-4 w-4" />
          </ActionIcon>
        </div>
      </div>
      {diffLoading && !previewDiff ? (
        <div className="h-20 animate-pulse rounded-xl bg-cream" />
      ) : previewDiff ? (
        <DiffViewer diff={previewDiff} fromLabel={`v${baseVersionNumber}`} toLabel={`Draft v${nextVersionNumber}`} changeSummary={previewSummary} compact />
      ) : null}
    </Paper>
  );
}

export function UpdateSidebar({
  rightTab, onTabChange, messages, contextSummary, streamingText, streamingStatus, isStreaming, chatError,
  notes, activeVersionId, activeVersionNumber, nextVersionNumber, hasUnsavedChanges, draftingAi, savingVersion,
  onSendChat, onStopChat, onClearChat, onApplySuggestion, onCancelDraft, onAddNote, onDeleteNote, onDraftFromNotes,
}: {
  rightTab: 'chat' | 'notes'; onTabChange: (t: 'chat' | 'notes') => void;
  messages: ChatMessageOut[]; contextSummary: ChatContextSummary | null; streamingText: string; streamingStatus?: string | null; isStreaming: boolean; chatError: string | null;
  notes: NoteOut[]; activeVersionId: string; activeVersionNumber: number; nextVersionNumber: number;
  hasUnsavedChanges: boolean; draftingAi: boolean; savingVersion: boolean;
  onSendChat: (msg: string) => Promise<boolean | void>; onStopChat?: () => void; onClearChat: () => Promise<void>;
  onApplySuggestion: (instruction?: string) => void; onCancelDraft: () => void;
  onAddNote: (payload: { version_id: string; content: string; rating: number | null; cooked_at: string | null }) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>; onDraftFromNotes: () => void;
}) {
  return (
    <aside className="min-w-0 lg:col-span-5">
      <Paper withBorder p="md" className="sticky top-20 flex flex-col border-border-warm lg:h-[calc(100vh-6rem)]">
        <SegmentedControl
          fullWidth
          size="xs"
          className="mb-3 shrink-0"
          aria-label="Update panels"
          value={rightTab}
          onChange={(v) => onTabChange(v as 'chat' | 'notes')}
          data={[
            { value: 'chat', label: <span className="inline-flex items-center gap-1.5"><Bot className="h-3.5 w-3.5" />Update Chat{messages.length > 0 && <span className="font-mono text-2xs opacity-70">({messages.length})</span>}</span> },
            { value: 'notes', label: <span className="inline-flex items-center gap-1.5"><MessageSquareText className="h-3.5 w-3.5" />Notes{notes.length > 0 && <span className="font-mono text-2xs opacity-70">({notes.length})</span>}</span> },
          ]}
        />
        {rightTab === 'chat' ? (
          <div className="flex h-[500px] min-h-0 flex-1 flex-col overflow-hidden lg:h-full">
            <ChatPanel
              messages={messages}
              contextSummary={contextSummary}
              streamingText={streamingText}
              streamingStatus={streamingStatus}
              isStreaming={isStreaming}
              error={chatError}
              onSend={onSendChat}
              onStop={onStopChat}
              onClear={onClearChat}
              onDraftFromChat={onApplySuggestion}
              showHeaderDraftButton={false}
              draftSuggestionTitle="Suggested edit for your draft"
              draftSuggestionActionLabel="Apply to Draft"
              drafting={draftingAi || savingVersion}
              inputDisabled={draftingAi || savingVersion}
              starterPrompts={UPDATE_STARTER_PROMPTS}
              emptyStateText="Dedicated update chat (separate from cooking chat). Discuss tweaks freely — the draft only changes when you explicitly ask me to update it."
              placeholder="Discuss changes, or ask AI to update the draft... (Enter to send)"
              clearConfirmText="Clear this update chat session? Your recipe & cooking chat stays untouched."
              contextStatusNote={hasUnsavedChanges ? 'Reads unsaved draft · Separate from cooking chat' : 'Separate from cooking chat'}
              statusBanner={draftingAi ? (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-terracotta/30 bg-terracotta-soft px-3 py-2 text-xs text-terracotta-dark">
                  <span className="inline-flex items-center gap-2 font-medium">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-terracotta" />
                    Updating recipe draft &amp; checking diff...
                  </span>
                  <Button variant="outline" color="red" size="compact-xs" onClick={onCancelDraft}>Cancel</Button>
                </div>
              ) : null}
              fillHeight
            />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <NotesPanel
              notes={notes}
              activeVersionId={activeVersionId}
              activeVersionNumber={activeVersionNumber}
              nextVersionNumber={nextVersionNumber}
              onAddNote={onAddNote}
              onDeleteNote={onDeleteNote}
              onDraftFromNotes={onDraftFromNotes}
              drafting={draftingAi || savingVersion || isStreaming}
            />
          </div>
        )}
      </Paper>
    </aside>
  );
}
