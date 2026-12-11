import { CheckCircle2, GitCompare, MessageSquareText, Trash2 } from 'lucide-react';
import type { VersionSummaryOut } from '../types/recipe';
import { Badge, Button } from './ui';

interface VersionTimelineProps {
  versions: VersionSummaryOut[];
  viewedVersionId: string;
  currentVersionId: string | null;
  deletingVersionId?: string | null;
  onSelectVersion: (versionId: string) => void;
  onActivateVersion: (versionId: string) => void;
  onCompareVersions: (fromId: string, toId: string) => void;
  onDeleteVersion?: (version: VersionSummaryOut) => void;
}

const sumStats = (stats: Record<string, number>, prefixes: string[]) =>
  prefixes.reduce(
    (acc, p) => acc + (stats[`${p}_added`] ?? 0) + (stats[`${p}_removed`] ?? 0) + (stats[`${p}_modified`] ?? 0) + (stats[`${p}_reordered`] ?? 0),
    0
  );

export function VersionTimeline({
  versions,
  viewedVersionId,
  currentVersionId,
  deletingVersionId = null,
  onSelectVersion,
  onActivateVersion,
  onCompareVersions,
  onDeleteVersion,
}: VersionTimelineProps) {
  const newestFirst = [...versions].sort((a, b) => b.version_number - a.version_number);
  const canDelete = versions.length > 1 && Boolean(onDeleteVersion);

  return (
    <div className="space-y-3">
      {newestFirst.map((ver) => {
        const isViewed = ver.id === viewedVersionId;
        const isCurrent = ver.id === currentVersionId;
        const stats = ver.diff_stats || {};
        const ingChanges = sumStats(stats, ['ingredients']);
        const prepChanges = sumStats(stats, ['prep']);
        const stepChanges = sumStats(stats, ['steps', 'cookbook_steps']);

        return (
          <div
            key={ver.id}
            className={`rounded-xl border p-3.5 transition ${
              isViewed ? 'border-[#C8553D] bg-[#FDF1EE]/50' : 'border-[#E5DDD2] bg-white hover:border-[#C8BEB0]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" onClick={() => onSelectVersion(ver.id)} className="flex items-center gap-2 text-left">
                <span className="rounded-md bg-[#1F1B18] px-2 py-0.5 font-mono text-xs font-semibold text-white">
                  v{ver.version_number}
                </span>
                <span className="text-sm font-semibold text-[#1F1B18]">
                  {ver.label || `Version ${ver.version_number}`}
                </span>
                {isCurrent && (
                  <Badge tone="sage">
                    <CheckCircle2 className="h-3 w-3" /> Active
                  </Badge>
                )}
              </button>
              <span className="text-[11px] text-[#6B6056]">{new Date(ver.created_at).toLocaleDateString()}</span>
            </div>

            {ver.change_summary && <p className="mt-1.5 text-xs text-[#6B6056]">{ver.change_summary}</p>}

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {ingChanges > 0 && <Badge mono>{ingChanges} ing Δ</Badge>}
                {prepChanges > 0 && <Badge tone="sage" mono>{prepChanges} prep Δ</Badge>}
                {stepChanges > 0 && <Badge mono>{stepChanges} step Δ</Badge>}
                {ver.notes_count > 0 && (
                  <Badge mono>
                    <MessageSquareText className="h-3 w-3" /> {ver.notes_count}
                  </Badge>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {!isViewed && (
                  <Button variant="secondary" size="xs" onClick={() => onSelectVersion(ver.id)}>
                    View
                  </Button>
                )}
                {!isCurrent && (
                  <Button variant="softSage" size="xs" onClick={() => onActivateVersion(ver.id)}>
                    Set Active
                  </Button>
                )}
                {ver.id !== viewedVersionId && (
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => onCompareVersions(ver.id, viewedVersionId)}
                    title="Compare with currently viewed version"
                    icon={<GitCompare className="h-3 w-3" />}
                  >
                    Diff
                  </Button>
                )}
                {canDelete && onDeleteVersion && (
                  <Button
                    variant="danger"
                    size="xs"
                    className="p-1.5"
                    disabled={deletingVersionId !== null}
                    onClick={() => onDeleteVersion(ver)}
                    aria-label={`Delete v${ver.version_number}`}
                    title={`Delete v${ver.version_number}`}
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                  />
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
