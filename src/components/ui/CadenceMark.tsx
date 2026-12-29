export function CadenceWordmark({ className = '' }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <svg
        width="18"
        height="16"
        viewBox="0 0 18 16"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect x="0" y="9" width="3.5" height="7" rx="0.5" fill="var(--accent-fill)" fillOpacity="0.45" />
        <rect x="6.5" y="5" width="3.5" height="11" rx="0.5" fill="var(--accent-fill)" fillOpacity="0.72" />
        <rect x="13" y="1" width="3.5" height="15" rx="0.5" fill="var(--accent-fill)" />
      </svg>
      <span
        className="font-editorial text-[1.25rem] font-medium leading-none"
        style={{ color: 'var(--ink-primary)' }}
      >
        Cadence
      </span>
    </span>
  );
}

interface CadenceProgressRailProps {
  done: number;
  total: number;
  blocked?: number;
  label?: string;
  compact?: boolean;
}

export function CadenceProgressRail({
  done,
  total,
  blocked = 0,
  label,
  compact = false,
}: CadenceProgressRailProps) {
  if (total === 0) {
    return (
      <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
        {label ?? 'No tasks yet'}
      </span>
    );
  }

  const donePct = Math.min(100, Math.round((done / total) * 100));
  const blockedPct = blocked > 0 ? Math.min(100 - donePct, Math.round((blocked / total) * 100)) : 0;

  return (
    <div className={`flex items-center gap-2.5 ${compact ? 'min-w-24' : 'min-w-32'}`}>
      <div
        className="flex-1 h-1.5 flex overflow-hidden rounded-[1px]"
        style={{ backgroundColor: 'var(--bg-subtle)' }}
        role="progressbar"
        aria-valuenow={done}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-label={label ?? `${done} of ${total} tasks completed`}
      >
        {donePct > 0 ? (
          <div style={{ width: `${donePct}%`, backgroundColor: 'var(--accent-fill)' }} />
        ) : null}
        {blockedPct > 0 ? (
          <div style={{ width: `${blockedPct}%`, backgroundColor: 'var(--status-danger-text)' }} />
        ) : null}
      </div>
      <span className="font-mono-tabular text-xs shrink-0" style={{ color: 'var(--ink-secondary)' }}>
        {done}/{total}
      </span>
    </div>
  );
}
