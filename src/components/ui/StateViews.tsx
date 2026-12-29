import type { ReactNode } from 'react';

export function LoadingState({ label = 'Loading operational data...' }: { label?: string }) {
  return (
    <div
      className="cadence-surface p-8 text-center"
      role="status"
      aria-live="polite"
      style={{ color: 'var(--ink-secondary)' }}
    >
      <p className="text-sm font-medium">{label}</p>
      <p className="text-xs mt-1" style={{ color: 'var(--ink-muted)' }}>
        Fetching live state from the Cadence API.
      </p>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div
      className="cadence-surface p-7 text-center"
      style={{ borderStyle: 'dashed', borderColor: 'var(--border-strong)' }}
    >
      <p className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
        {title}
      </p>
      <p className="text-xs mt-1.5 max-w-md mx-auto" style={{ color: 'var(--ink-secondary)' }}>
        {description}
      </p>
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

export function ErrorState({
  title = 'Unable to load data',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      className="p-5 rounded-md"
      role="alert"
      style={{
        backgroundColor: 'var(--status-danger-bg)',
        border: '1px solid var(--status-danger-border)',
        color: 'var(--status-danger-text)',
      }}
    >
      <p className="text-sm font-semibold">{title}</p>
      <p className="text-xs mt-1">{message}</p>
      {onRetry ? (
        <button type="button" onClick={onRetry} className="cadence-btn-secondary mt-3 text-xs">
          Retry request
        </button>
      ) : null}
    </div>
  );
}
