'use client';

import { useEffect, type ReactNode } from 'react';
import { CloseIcon } from './Icons';

interface SlideOverDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  headerBadge?: ReactNode;
  children: ReactNode;
}

export function SlideOverDrawer({ open, onClose, title, subtitle, headerBadge, children }: SlideOverDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      style={{ backgroundColor: 'rgba(17, 20, 23, 0.5)' }}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-2xl h-full flex flex-col overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderLeft: '1px solid var(--border-strong)',
          boxShadow: 'var(--shadow-overlay)',
        }}
      >
        <div
          className="flex items-start justify-between gap-3 px-5 py-4 shrink-0"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {headerBadge}
              {subtitle ? (
                <span className="text-xs font-mono-tabular" style={{ color: 'var(--ink-secondary)' }}>
                  {subtitle}
                </span>
              ) : null}
            </div>
            <h2 className="text-base font-semibold mt-1 wrap-break-word" style={{ color: 'var(--ink-primary)' }}>
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded hover:bg-(--bg-hover) cadence-tap-target inline-flex items-center justify-center shrink-0"
            style={{ color: 'var(--ink-secondary)' }}
            aria-label="Close panel"
          >
            <CloseIcon />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}
