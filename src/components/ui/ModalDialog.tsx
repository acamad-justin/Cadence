'use client';

import type { ReactNode } from 'react';
import { useDialogFocus } from './useDialogFocus';
import { CloseIcon } from './Icons';

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  maxWidthClass?: string;
  children: ReactNode;
}

export function ModalDialog({
  open,
  onClose,
  title,
  description,
  maxWidthClass = 'max-w-xl',
  children,
}: ModalDialogProps) {
  const dialogRef = useDialogFocus(open, onClose);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(17, 20, 23, 0.56)' }}
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`w-full ${maxWidthClass} max-h-[90vh] flex flex-col overflow-hidden`}
        style={{
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-strong)',
          borderRadius: '6px',
          boxShadow: 'var(--shadow-overlay)',
        }}
      >
        <div
          className="flex items-start justify-between gap-4 px-5 py-4"
          style={{ borderBottom: '1px solid var(--border-default)' }}
        >
          <div>
            <h2 tabIndex={-1} data-dialog-initial-focus className="text-base font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {title}
            </h2>
            {description ? (
              <p className="text-xs mt-1" style={{ color: 'var(--ink-secondary)' }}>
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded hover:bg-(--bg-hover) cadence-tap-target inline-flex items-center justify-center"
            style={{ color: 'var(--ink-secondary)' }}
            aria-label="Close dialog"
          >
            <CloseIcon />
          </button>
        </div>
        <div className="p-5 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
