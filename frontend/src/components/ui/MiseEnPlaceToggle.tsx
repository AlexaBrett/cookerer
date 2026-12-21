interface MiseEnPlaceToggleProps {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  surface?: 'white' | 'cream';
  className?: string;
}

export function MiseEnPlaceToggle({
  enabled,
  onChange,
  surface = 'white',
  className = '',
}: MiseEnPlaceToggleProps) {
  const offSurface =
    surface === 'cream'
      ? 'border-border-warm bg-cream text-ink-muted hover:bg-sand hover:text-ink'
      : 'border-border-warm bg-white text-ink-muted hover:bg-sand hover:text-ink';

  return (
    <button
      type="button"
      role="switch"
      aria-label="Mise en Place mode"
      aria-checked={enabled}
      onClick={() => onChange(!enabled)}
      title={
        enabled
          ? 'Mise en Place On — prep bowls first & (Bowl A) tags in steps. Click to switch to Cookbook mode.'
          : 'Cookbook mode — flowing cookbook-style steps without bowl tags. Click to enable Mise en Place.'
      }
      className={`inline-flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-terracotta sm:px-3 ${
        enabled
          ? 'border-sage/30 bg-sage-soft text-sage-dark hover:bg-sage-tint'
          : offSurface
      } ${className}`}
    >
      <span className="whitespace-nowrap">Mise en Place</span>
      <span
        aria-hidden="true"
        className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition ${
          enabled ? 'bg-sage' : 'bg-border-strong'
        }`}
      >
        <span
          className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-2xs transition ${
            enabled ? 'translate-x-3.5' : 'translate-x-0.5'
          }`}
        />
      </span>
    </button>
  );
}
