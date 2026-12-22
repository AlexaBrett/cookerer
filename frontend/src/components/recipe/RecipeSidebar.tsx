import type { ComponentProps } from 'react';
import { Paper, SegmentedControl } from '@mantine/core';
import { Bot, History, MessageSquareText } from 'lucide-react';
import type { RecipeDetailOut, VersionDetailOut, VersionSummaryOut } from '../../types/recipe';
import { ChatPanel } from '../ChatPanel';
import { NotesPanel } from '../NotesPanel';
import { VersionTimeline } from '../VersionTimeline';

export type RecipeSidebarTab = 'chat' | 'notes' | 'history';

interface RecipeSidebarProps {
  activeTab: RecipeSidebarTab;
  onTabChange: (tab: RecipeSidebarTab) => void;
  detail: RecipeDetailOut;
  activeVer: VersionDetailOut;
  nextVersionNumber: number;
  chatProps: ComponentProps<typeof ChatPanel>;
  deletingVersionId: string | null;
  activatingVersion?: boolean;
  onAddNote: (payload: { version_id: string; content: string; rating: number | null; cooked_at: string | null }) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
  onDraftFromNotes: () => void;
  onSelectVersion: (versionId: string) => void;
  onActivateVersion: (versionId: string) => void;
  onDeleteVersion: (ver: VersionSummaryOut) => void;
  onCompareVersions: (fromId: string, toId: string) => void;
}

export function RecipeSidebar({
  activeTab, onTabChange, detail, activeVer, nextVersionNumber, chatProps, deletingVersionId, activatingVersion = false,
  onAddNote, onDeleteNote, onDraftFromNotes, onSelectVersion, onActivateVersion, onDeleteVersion, onCompareVersions,
}: RecipeSidebarProps) {
  return (
    <aside className="lg:col-span-5">
      <Paper withBorder p="md" className="sticky top-20 flex flex-col lg:max-h-[calc(100vh-6rem)]">
        <SegmentedControl
          fullWidth
          size="xs"
          className="mb-4 shrink-0"
          aria-label="Recipe panels"
          value={activeTab}
          onChange={(v) => onTabChange(v as RecipeSidebarTab)}
          data={[
            { value: 'chat', label: <span className="inline-flex items-center gap-1"><Bot className="h-3.5 w-3.5" />Chef Chat{chatProps.messages.length > 0 && <span className="font-mono text-2xs opacity-70">({chatProps.messages.length})</span>}</span> },
            { value: 'notes', label: <span className="inline-flex items-center gap-1"><MessageSquareText className="h-3.5 w-3.5" />Notes{detail.notes.length > 0 && <span className="font-mono text-2xs opacity-70">({detail.notes.length})</span>}</span> },
            { value: 'history', label: <span className="inline-flex items-center gap-1"><History className="h-3.5 w-3.5" />Versions{detail.versions.length > 0 && <span className="font-mono text-2xs opacity-70">({detail.versions.length})</span>}</span> },
          ]}
        />
        <div className="min-h-0 flex-1 overflow-y-auto">
          {activeTab === 'chat' && <ChatPanel {...chatProps} />}
          {activeTab === 'notes' && (
            <NotesPanel
              notes={detail.notes}
              activeVersionId={activeVer.id}
              activeVersionNumber={activeVer.version_number}
              nextVersionNumber={nextVersionNumber}
              onAddNote={onAddNote}
              onDeleteNote={onDeleteNote}
              onDraftFromNotes={onDraftFromNotes}
            />
          )}
          {activeTab === 'history' && (
            <VersionTimeline
              versions={detail.versions}
              viewedVersionId={activeVer.id}
              currentVersionId={detail.current_version_id}
              deletingVersionId={deletingVersionId}
              activatingVersion={activatingVersion}
              onSelectVersion={onSelectVersion}
              onActivateVersion={onActivateVersion}
              onDeleteVersion={onDeleteVersion}
              onCompareVersions={onCompareVersions}
            />
          )}
        </div>
      </Paper>
    </aside>
  );
}
