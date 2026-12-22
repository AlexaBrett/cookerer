import { ActionIcon, Badge, Button } from '@mantine/core';
import { CheckCircle2, GitCompare, MessageSquareText, Trash2 } from 'lucide-react';
import type { VersionSummaryOut } from '../types/recipe';
import { sumDiffStats } from '../utils/recipeHelpers';

interface VersionTimelineProps {
  versions: VersionSummaryOut[];
  viewedVersionId: string;
  currentVersionId: string | null;
  deletingVersionId?: string | null;
  activatingVersion?: boolean;
  onSelectVersion: (versionId: string) => void;
  onActivateVersion: (versionId: string) => void;
  onCompareVersions: (fromId: string, toId: string) => void;
  onDeleteVersion?: (version: VersionSummaryOut) => void;
}

export function VersionTimeline({
  versions, viewedVersionId, currentVersionId, deletingVersionId = null, activatingVersion = false,
  onSelectVersion, onActivateVersion, onCompareVersions, onDeleteVersion,
}: VersionTimelineProps) {
  const newestFirst = [...versions].sort((a, b) => b.version_number - a.version_number);
  const canDelete = versions.length > 1 && Boolean(onDeleteVersion);

  return (
    <div className="space-y-3">
      {newestFirst.map((ver) => {
        const isViewed = ver.id === viewedVersionId;
        const isCurrent = ver.id === currentVersionId;
        const stats = ver.diff_stats || {};
        const ingChanges = sumDiffStats(stats, ['ingredients']);
        const prepChanges = sumDiffStats(stats, ['prep']);
        const stepChanges = sumDiffStats(stats, ['steps', 'cookbook_steps']);

        return (
          <div key={ver.id} className={`rounded-xl border p-3.5 transition ${isViewed ? 'border-terracotta bg-terracotta-soft/50' : 'border-border-warm bg-white hover:border-border-strong'}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" onClick={() => onSelectVersion(ver.id)} className="flex items-center gap-2 rounded-md text-left focus-ring">
                <span className="rounded-md bg-ink px-2 py-0.5 font-mono text-xs font-semibold text-white">v{ver.version_number}</span>
                <span className="text-sm font-semibold text-ink">{ver.label || `Version ${ver.version_number}`}</span>
                {isCurrent && <Badge variant="light" color="sage" size="sm" leftSection={<CheckCircle2 className="h-3 w-3" />}>Active</Badge>}
              </button>
              <span className="text-2xs text-ink-muted">{new Date(ver.created_at).toLocaleDateString()}</span>
            </div>

            {ver.change_summary && <p className="mt-1.5 text-xs text-ink-muted">{ver.change_summary}</p>}

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {ingChanges > 0 && <Badge variant="light" color="ink" size="sm" className="font-mono">{ingChanges} ing Δ</Badge>}
                {prepChanges > 0 && <Badge variant="light" color="sage" size="sm" className="font-mono">{prepChanges} prep Δ</Badge>}
                {stepChanges > 0 && <Badge variant="light" color="ink" size="sm" className="font-mono">{stepChanges} step Δ</Badge>}
                {ver.notes_count > 0 && <Badge variant="light" color="ink" size="sm" leftSection={<MessageSquareText className="h-3 w-3" />} className="font-mono">{ver.notes_count}</Badge>}
              </div>
              <div className="flex items-center gap-1.5">
                {!isViewed && <Button variant="default" size="compact-xs" onClick={() => onSelectVersion(ver.id)}>View</Button>}
                {!isCurrent && <Button variant="light" color="sage" size="compact-xs" disabled={activatingVersion} onClick={() => onActivateVersion(ver.id)}>Set Active</Button>}
                {ver.id !== viewedVersionId && (
                  <Button variant="default" size="compact-xs" onClick={() => onCompareVersions(ver.id, viewedVersionId)} title="Compare with currently viewed version" leftSection={<GitCompare className="h-3 w-3" />}>
                    Diff
                  </Button>
                )}
                {canDelete && onDeleteVersion && (
                  <ActionIcon variant="default" color="red" size="sm" disabled={deletingVersionId !== null} onClick={() => onDeleteVersion(ver)} aria-label={`Delete v${ver.version_number}`} title={`Delete v${ver.version_number}`}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </ActionIcon>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
