import { Link } from 'react-router-dom';
import { ArrowLeft, ChefHat, GitBranch, GitCompare, Plus, Trash2 } from 'lucide-react';
import type { RecipeDetailOut, VersionDetailOut } from '../../types/recipe';
import { Button } from '../ui';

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
        <Link to="/" className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted hover:text-ink">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Cookbook
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-display text-3xl font-semibold text-ink">{title}</h1>
          <select
            aria-label="Select recipe version"
            value={activeVer.id}
            onChange={(e) => onSelectVersion(e.target.value)}
            className="max-w-full rounded-xl border border-border-warm bg-white px-3 py-1.5 font-mono text-xs font-semibold text-terracotta shadow-2xs focus:border-terracotta focus:outline-none"
          >
            {detail.versions.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.version_number}{v.label ? ` — ${v.label}` : ''}{v.id === detail.current_version_id ? ' (Active)' : ''}
              </option>
            ))}
          </select>
        </div>
        {description && <p className="max-w-2xl text-sm text-ink-muted">{description}</p>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="sage" onClick={onOpenCookMode} icon={<ChefHat className="h-4 w-4" />}>
          {cookLabel}
        </Button>
        <Button variant="primary" onClick={onOpenUpdatePage} icon={<Plus className="h-4 w-4" />}>
          New Version
        </Button>
        {activeVer.diff_from_parent && (
          <Button
            variant={showInlineDiff ? 'softTerracotta' : 'secondary'}
            aria-expanded={showInlineDiff}
            onClick={onToggleInlineDiff}
            icon={<GitBranch className="h-4 w-4" />}
          >
            {showInlineDiff ? 'Hide Changes' : 'Show Changes'}
          </Button>
        )}
        {detail.versions.length >= 2 && (
          <Button
            variant="secondary"
            onClick={() => onOpenCompare(detail.versions[0].id, detail.versions[detail.versions.length - 1].id)}
            icon={<GitCompare className="h-4 w-4" />}
          >
            Compare
          </Button>
        )}
        <Button
          variant="danger"
          size="icon"
          onClick={onDeleteRecipe}
          disabled={deletingRecipe}
          title="Delete recipe"
          aria-label="Delete recipe"
          icon={<Trash2 className="h-4 w-4" />}
        />
      </div>
    </div>
  );
}
