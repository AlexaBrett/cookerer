import { CheckCircle2, GitCompare, MessageSquareText, Trash2 } from 'lucide-react';
import type { VersionSummaryOut } from '../types/recipe';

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
        const ingChanges =
          (stats.ingredients_added ?? 0) +
          (stats.ingredients_removed ?? 0) +
          (stats.ingredients_modified ?? 0) +
          (stats.ingredients_reordered ?? 0);
        const prepChanges =
          (stats.prep_added ?? 0) +
          (stats.prep_removed ?? 0) +
          (stats.prep_modified ?? 0) +
          (stats.prep_reordered ?? 0);
        const stepChanges =
          (stats.steps_added ?? 0) +
          (stats.steps_removed ?? 0) +
          (stats.steps_modified ?? 0) +
          (stats.steps_reordered ?? 0) +
          (stats.cookbook_steps_added ?? 0) +
          (stats.cookbook_steps_removed ?? 0) +
          (stats.cookbook_steps_modified ?? 0) +
          (stats.cookbook_steps_reordered ?? 0);

        return (
          <div
            key={ver.id}
            className={`rounded-xl border p-3.5 transition ${
              isViewed
                ? 'border-[#C8553D] bg-[#FDF1EE]/50'
                : 'border-[#E5DDD2] bg-white hover:border-[#C8BEB0]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onSelectVersion(ver.id)}
                className="flex items-center gap-2 text-left"
              >
                <span className="rounded-md bg-[#1F1B18] px-2 py-0.5 font-mono text-xs font-semibold text-white">
                  v{ver.version_number}
                </span>
                <span className="text-sm font-semibold text-[#1F1B18]">
                  {ver.label || `Version ${ver.version_number}`}
                </span>
                {isCurrent && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#EFF5F2] px-2 py-0.5 text-[11px] font-medium text-[#2E5443]">
                    <CheckCircle2 className="h-3 w-3" /> Active
                  </span>
                )}
              </button>

              <span className="text-[11px] text-[#6B6056]">
                {new Date(ver.created_at).toLocaleDateString()}
              </span>
            </div>

            {ver.change_summary && (
              <p className="mt-1.5 text-xs text-[#6B6056]">{ver.change_summary}</p>
            )}

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                {ingChanges > 0 && (
                  <span className="rounded border border-[#E5DDD2] bg-[#FAF7F2] px-1.5 py-0.5 text-[#6B6056]">
                    {ingChanges} ing Δ
                  </span>
                )}
                {prepChanges > 0 && (
                  <span className="rounded border border-[#3D6B56]/30 bg-[#EFF5F2] px-1.5 py-0.5 text-[#2E5443]">
                    {prepChanges} prep Δ
                  </span>
                )}
                {stepChanges > 0 && (
                  <span className="rounded border border-[#E5DDD2] bg-[#FAF7F2] px-1.5 py-0.5 text-[#6B6056]">
                    {stepChanges} step Δ
                  </span>
                )}
                {ver.notes_count > 0 && (
                  <span className="inline-flex items-center gap-1 rounded border border-[#E5DDD2] bg-[#FAF7F2] px-1.5 py-0.5 text-[#6B6056]">
                    <MessageSquareText className="h-3 w-3" />
                    {ver.notes_count}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 text-xs">
                {!isViewed && (
                  <button
                    type="button"
                    onClick={() => onSelectVersion(ver.id)}
                    className="rounded-lg border border-[#E5DDD2] bg-white px-2 py-1 font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
                  >
                    View
                  </button>
                )}
                {!isCurrent && (
                  <button
                    type="button"
                    onClick={() => onActivateVersion(ver.id)}
                    className="rounded-lg border border-[#3D6B56]/30 bg-[#EFF5F2] px-2 py-1 font-medium text-[#2E5443] hover:bg-[#E1EDE7]"
                  >
                    Set Active
                  </button>
                )}
                {ver.id !== viewedVersionId && (
                  <button
                    type="button"
                    onClick={() => onCompareVersions(ver.id, viewedVersionId)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E5DDD2] bg-white px-2 py-1 font-medium text-[#1F1B18] hover:bg-[#F2ECE3]"
                    title="Compare with currently viewed version"
                  >
                    <GitCompare className="h-3 w-3" /> Diff
                  </button>
                )}
                {canDelete && onDeleteVersion && (
                  <button
                    type="button"
                    disabled={deletingVersionId !== null}
                    onClick={() => onDeleteVersion(ver)}
                    aria-label={`Delete v${ver.version_number}`}
                    title={`Delete v${ver.version_number}`}
                    className="inline-flex items-center rounded-lg border border-[#E5DDD2] bg-white p-1.5 text-[#6B6056] transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
