import type { RefObject } from 'react';
import { GitCompare, X } from 'lucide-react';
import type { CompareVersionsOut, VersionSummaryOut } from '../../types/recipe';
import { DiffViewer } from '../DiffViewer';
import { Button, Card } from '../ui';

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
    { label: 'From version', value: fromId, onChange: (v: string) => onChangePair(v, toId) },
    { label: 'To version', value: toId, onChange: (v: string) => onChangePair(fromId, v) },
  ];

  return (
    <Card ref={containerRef} shadow="md" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-warm pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <GitCompare className="h-4 w-4 text-terracotta" />
          <span className="font-display text-lg font-semibold">Compare Versions</span>
          {selectors.map((sel, i) => (
            <span key={sel.label} className="inline-flex items-center gap-2">
              {i === 1 && <span className="text-xs text-ink-muted">to</span>}
              <select
                aria-label={sel.label}
                value={sel.value}
                onChange={(e) => sel.onChange(e.target.value)}
                className="rounded-lg border border-border-warm bg-cream px-2.5 py-1 font-mono text-xs"
              >
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.version_number} {v.label ? `(${v.label})` : ''}
                  </option>
                ))}
              </select>
            </span>
          ))}
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close comparison" icon={<X className="h-4 w-4" />} />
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
    </Card>
  );
}
