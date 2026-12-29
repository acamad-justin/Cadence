import {
  LOAD_BAND_LABELS,
  PROJECT_HEALTH_LABELS,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  type LoadBand,
  type ProjectHealth,
  type TaskPriority,
  type TaskStatus,
} from '@/domain/types';

function badgeStyle(tone: 'ok' | 'warn' | 'danger' | 'info' | 'neutral') {
  return {
    backgroundColor: `var(--status-${tone}-bg)`,
    color: `var(--status-${tone}-text)`,
    border: `1px solid var(--status-${tone}-border)`,
    borderRadius: '3px',
  };
}

export function HealthBadge({ health }: { health: ProjectHealth }) {
  const tone =
    health === 'on_track'
      ? 'ok'
      : health === 'at_risk'
        ? 'warn'
        : health === 'blocked'
          ? 'danger'
          : health === 'not_started'
            ? 'neutral'
            : 'info';
  const glyph =
    health === 'on_track'
      ? '●'
      : health === 'at_risk'
        ? '▲'
        : health === 'blocked'
          ? '■'
          : health === 'not_started'
            ? '○'
            : '✓';

  return (
    <span
      className="inline-flex items-center gap-1.5 px-2 py-0.5 text-xs font-medium whitespace-nowrap"
      style={badgeStyle(tone)}
    >
      <span aria-hidden="true" className="text-[10px] leading-none">
        {glyph}
      </span>
      {PROJECT_HEALTH_LABELS[health]}
    </span>
  );
}

export function StatusBadge({ status }: { status: TaskStatus }) {
  const tone =
    status === 'done'
      ? 'ok'
      : status === 'qa' || status === 'review'
        ? 'info'
        : status === 'in_progress'
          ? 'warn'
          : 'neutral';
  const glyph =
    status === 'done'
      ? '✓'
      : status === 'qa'
        ? '◆'
        : status === 'review'
          ? '◈'
          : status === 'in_progress'
            ? '▸'
            : status === 'ready'
              ? '○'
              : '·';

  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium whitespace-nowrap"
      style={badgeStyle(tone)}
    >
      <span aria-hidden="true" className="text-[10px] leading-none">
        {glyph}
      </span>
      {TASK_STATUS_LABELS[status]}
    </span>
  );
}

export function PriorityBadge({ priority }: { priority: TaskPriority }) {
  const tone =
    priority === 'urgent'
      ? 'danger'
      : priority === 'high'
        ? 'warn'
        : priority === 'medium'
          ? 'info'
          : 'neutral';
  const marker = priority === 'urgent' ? '!!' : priority === 'high' ? '!' : priority === 'medium' ? '=' : '-';

  return (
    <span
      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap font-mono-tabular"
      style={badgeStyle(tone)}
    >
      <span aria-hidden="true">{marker}</span>
      {TASK_PRIORITY_LABELS[priority]}
    </span>
  );
}

export function BlockedBadge({ label = 'Blocked' }: { label?: string }) {
  return (
    <span
      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap"
      style={badgeStyle('danger')}
    >
      <span aria-hidden="true" className="text-[9px]">
        ■
      </span>
      {label}
    </span>
  );
}

export function LoadBandBadge({ band }: { band: LoadBand }) {
  const tone =
    band === 'overloaded'
      ? 'danger'
      : band === 'full'
        ? 'warn'
        : band === 'balanced'
          ? 'ok'
          : band === 'has_bandwidth'
            ? 'info'
            : 'neutral';

  return (
    <span
      className="inline-flex items-center px-2 py-0.5 text-xs font-medium whitespace-nowrap"
      style={badgeStyle(tone)}
    >
      {LOAD_BAND_LABELS[band]}
    </span>
  );
}

export function DemoTag() {
  return (
    <span
      className="inline-flex items-center px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap"
      style={{
        backgroundColor: 'var(--bg-banner)',
        color: 'var(--ink-banner)',
        border: '1px solid var(--bg-banner-border)',
        borderRadius: '3px',
      }}
    >
      Demo Data
    </span>
  );
}
