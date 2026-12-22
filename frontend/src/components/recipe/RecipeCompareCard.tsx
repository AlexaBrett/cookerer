import type { RefObject } from 'react';
import { ActionIcon, NativeSelect, Paper } from '@mantine/core';
import { GitCompare, X } from 'lucide-react';
import type { CompareVersionsOut, VersionSummaryOut } from '../../types/recipe';
import { DiffViewer } from '../DiffViewer';

interface RecipeCompareCardProps {
  containerRef: RefObject<HTMLDivElement | null>;
  versions: VersionSummaryOut[];
  fromId: string;
  toId: string;
  isFetching: boolean;
  data: CompareVersionsOut | undefined;
  onChangePair: (fromId: string, toId: string) => void;
  onClose: () => void;
}

export function RecipeCompareCard({
  containerRef, versions, fromId, toId, isFetching, data, onChangePair, onClose,
}: RecipeCompareCardProps) {
  const selectors = [
    { label: 'From version', value: fromId, otherId: toId, onChange: (v: string) => onChangePair(v, toId) },
    { label: 'To version', value: toId, otherId: fromId, onChange: (v: string) => onChangePair(fromId, v) },
  ];

  return (
    <Paper ref={containerRef} withBorder p="md" shadow="md" className="space-y-4 border-border-warm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-warm pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <GitCompare className="h-4 w-4 text-terracotta" aria-hidden="true" />
          <span className="font-display text-lg font-semibold">Compare Versions</span>
          {selectors.map((sel, i) => (
            <span key={sel.label} className="inline-flex items-center gap-2">
              {i === 1 && <span className="text-xs text-ink-muted">to</span>}
              <NativeSelect
                size="xs"
                aria-label={sel.label}
                value={sel.value}
                onChange={(e) => sel.onChange(e.currentTarget.value)}
                data={versions.map((v) => ({
                  value: v.id,
                  label: `v${v.version_number}${v.label ? ` (${v.label})` : ''}`,
                  disabled: versions.length > 1 && v.id === sel.otherId,
                }))}
                classNames={{ input: 'font-mono' }}
              />
            </span>
          ))}
        </div>
        <ActionIcon variant="subtle" color="ink" onClick={onClose} aria-label="Close comparison">
          <X className="h-4 w-4" />
        </ActionIcon>
      </div>
      {isFetching && !data ? (
        <div className="h-24 animate-pulse rounded-xl bg-cream" />
      ) : data ? (
        <DiffViewer
          diff={data.diff}
          fromLabel={`v${data.from_version.version_number}`}
          toLabel={`v${data.to_version.version_number}`}
        />
      ) : null}
    </Paper>
  );
}
