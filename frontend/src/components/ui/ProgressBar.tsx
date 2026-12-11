interface ProgressBarProps {
  label: string;
  percent: number;
  height?: 'sm' | 'md';
  className?: string;
}

export function ProgressBar({ label, percent, height = 'md', className = '' }: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      className={`w-full overflow-hidden rounded-full bg-white/80 ${height === 'sm' ? 'h-1.5' : 'h-2.5'} ${className}`}
    >
      <div className="h-full rounded-full bg-[#3D6B56] transition-all duration-300" style={{ width: `${clamped}%` }} />
    </div>
  );
}
