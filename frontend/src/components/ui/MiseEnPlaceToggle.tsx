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
      ? 'border-[#E5DDD2] bg-[#FAF7F2] text-[#6B6056] hover:bg-[#F2ECE3] hover:text-[#1F1B18]'
      : 'border-[#E5DDD2] bg-white text-[#6B6056] hover:bg-[#F2ECE3] hover:text-[#1F1B18]';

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
      className={`inline-flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition sm:px-3 ${
        enabled
          ? 'border-[#3D6B56]/30 bg-[#EFF5F2] text-[#2E5443] hover:bg-[#E1EDE7]'
          : offSurface
      } ${className}`}
    >
      <span className="whitespace-nowrap">Mise en Place</span>
      <span
        aria-hidden="true"
        className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition ${
          enabled ? 'bg-[#3D6B56]' : 'bg-[#C8BEB0]'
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
