import { Link } from 'react-router-dom';
import { ActionIcon, Button, NativeSelect } from '@mantine/core';
import { ArrowLeft, ChefHat, GitBranch, GitCompare, Plus, Trash2 } from 'lucide-react';
import type { RecipeDetailOut, VersionDetailOut } from '../../types/recipe';

interface RecipeHeaderProps {
  detail: RecipeDetailOut;
  activeVer: VersionDetailOut;
  miseEnPlaceEnabled: boolean;
  hasCookbookSteps: boolean;
  showInlineDiff: boolean;
  deletingRecipe: boolean;
  onSelectVersion: (versionId: string) => void;
  onOpenCookMode: () => void;
  onOpenUpdatePage: () => void;
  onToggleInlineDiff: () => void;
  onOpenCompare: (fromId: string, toId: string) => void;
  onDeleteRecipe: () => void;
}

export function RecipeHeader({
  detail, activeVer, miseEnPlaceEnabled, hasCookbookSteps, showInlineDiff, deletingRecipe,
  onSelectVersion, onOpenCookMode, onOpenUpdatePage, onToggleInlineDiff, onOpenCompare, onDeleteRecipe,
}: RecipeHeaderProps) {
  const { title, description } = activeVer.data;
  const cookLabel = miseEnPlaceEnabled
    ? 'Prepare & Cook'
    : hasCookbookSteps ? 'Start Cooking' : 'Start Cooking (Prep as You Go)';

  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-1.5">
        <Link to="/" className="inline-flex items-center gap-1 rounded-sm text-xs font-medium text-ink-muted hover:text-ink focus-ring">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Cookbook
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-display text-3xl font-semibold text-ink">{title}</h1>
          <NativeSelect
            aria-label="Select recipe version"
            size="xs"
            value={activeVer.id}
            onChange={(e) => onSelectVersion(e.currentTarget.value)}
            data={detail.versions.map((v) => ({
              value: v.id,
              label: `v${v.version_number}${v.label ? ` — ${v.label}` : ''}${v.id === detail.current_version_id ? ' (Active)' : ''}`,
            }))}
            classNames={{ input: 'bg-white font-mono font-semibold text-terracotta shadow-2xs' }}
          />
        </div>
        {description && <p className="max-w-2xl text-sm text-ink-muted">{description}</p>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button color="sage" size="sm" onClick={onOpenCookMode} leftSection={<ChefHat className="h-4 w-4" />}>
          {cookLabel}
        </Button>
        <Button size="sm" onClick={onOpenUpdatePage} leftSection={<Plus className="h-4 w-4" />}>
          New Version
        </Button>
        {activeVer.diff_from_parent && (
          <Button
            variant={showInlineDiff ? 'light' : 'default'}
            color={showInlineDiff ? 'terracotta' : undefined}
            size="sm"
            aria-expanded={showInlineDiff}
            onClick={onToggleInlineDiff}
            leftSection={<GitBranch className="h-4 w-4" />}
          >
            {showInlineDiff ? 'Hide Changes' : 'Show Changes'}
          </Button>
        )}
        {detail.versions.length >= 2 && (
          <Button
            variant="default"
            size="sm"
            onClick={() => onOpenCompare(detail.versions[0].id, detail.versions[detail.versions.length - 1].id)}
            leftSection={<GitCompare className="h-4 w-4" />}
          >
            Compare
          </Button>
        )}
        <ActionIcon
          variant="default"
          color="red"
          size="lg"
          onClick={onDeleteRecipe}
          disabled={deletingRecipe}
          title="Delete recipe"
          aria-label="Delete recipe"
        >
          <Trash2 className="h-4 w-4" />
        </ActionIcon>
      </div>
    </div>
  );
}
