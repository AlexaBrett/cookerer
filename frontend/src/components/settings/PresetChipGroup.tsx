interface PresetOption {
  label: string;
  url: string;
  model: string;
}

interface PresetChipGroupProps {
  heading: string;
  presets: readonly PresetOption[];
  currentUrl: string;
  disabled?: boolean;
  onSelect: (preset: PresetOption) => void;
}

export function PresetChipGroup({ heading, presets, currentUrl, disabled = false, onSelect }: PresetChipGroupProps) {
  const normCur = currentUrl.trim().replace(/\/+$/, '').toLowerCase();
  return (
    <div className="space-y-1.5">
      <span className="block text-xs font-semibold uppercase tracking-wider text-ink-muted">{heading}</span>
      <div className="flex flex-wrap gap-1.5">
        {presets.map((preset) => {
          const active = normCur === preset.url.toLowerCase();
          return (
            <button
              key={preset.label}
              type="button"
              aria-pressed={active}
              disabled={disabled}
              onClick={() => onSelect(preset)}
              className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-terracotta disabled:opacity-50 ${
                active
                  ? 'border-ink bg-ink text-white'
                  : 'border-border-warm bg-cream text-ink-muted hover:border-terracotta/40 hover:text-ink'
              }`}
            >
              {preset.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
