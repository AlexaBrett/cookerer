import type { ComponentProps } from 'react';
import { Bot, History, MessageSquareText } from 'lucide-react';
import type { RecipeDetailOut, VersionDetailOut, VersionSummaryOut } from '../../types/recipe';
import { ChatPanel } from '../ChatPanel';
import { NotesPanel } from '../NotesPanel';
import { VersionTimeline } from '../VersionTimeline';
import { Card, SegmentedTabs } from '../ui';

export type RecipeSidebarTab = 'chat' | 'notes' | 'history';

interface RecipeSidebarProps {
  activeTab: RecipeSidebarTab;
  onTabChange: (tab: RecipeSidebarTab) => void;
  detail: RecipeDetailOut;
  activeVer: VersionDetailOut;
  nextVersionNumber: number;
  chatProps: ComponentProps<typeof ChatPanel>;
  deletingVersionId: string | null;
  onAddNote: (payload: { version_id: string; content: string; rating: number | null; cooked_at: string | null }) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
  onDraftFromNotes: () => void;
  onSelectVersion: (versionId: string) => void;
  onActivateVersion: (versionId: string) => void;
  onDeleteVersion: (ver: VersionSummaryOut) => void;
  onCompareVersions: (fromId: string, toId: string) => void;
}

export function RecipeSidebar({
  activeTab, onTabChange, detail, activeVer, nextVersionNumber, chatProps, deletingVersionId,
  onAddNote, onDeleteNote, onDraftFromNotes, onSelectVersion, onActivateVersion, onDeleteVersion, onCompareVersions,
}: RecipeSidebarProps) {
  return (
    <aside className="lg:col-span-5">
      <Card padding="sm" className="sticky top-20 flex flex-col lg:max-h-[calc(100vh-6rem)]">
        <SegmentedTabs
          className="mb-4 shrink-0"
          ariaLabel="Recipe panels"
          value={activeTab}
          onChange={onTabChange}
          items={[
            { id: 'chat', label: 'Chef Chat', icon: <Bot className="h-3.5 w-3.5" />, count: chatProps.messages.length },
            { id: 'notes', label: 'Notes', icon: <MessageSquareText className="h-3.5 w-3.5" />, count: detail.notes.length },
            { id: 'history', label: 'Versions', icon: <History className="h-3.5 w-3.5" />, count: detail.versions.length },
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
              onSelectVersion={onSelectVersion}
              onActivateVersion={onActivateVersion}
              onDeleteVersion={onDeleteVersion}
              onCompareVersions={onCompareVersions}
            />
          )}
        </div>
      </Card>
    </aside>
  );
}
