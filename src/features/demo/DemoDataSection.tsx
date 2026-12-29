'use client';

import { useEffect, useState } from 'react';

import type { DemoClearResult, DemoDataStatus, DemoLoadResult } from '@/domain/types';
import { apiRequest } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { DemoTag } from '@/components/ui/Badges';
import { ModalDialog } from '@/components/ui/ModalDialog';

export function DemoDataSection() {
  const { session, dataVersion, refreshSession, notifyDataChanged } = useSession();

  const isAuthorizedDemoAdmin =
    session?.mode === 'demo' &&
    (session.actor?.workspaceRole === 'admin' || session.actor?.workspaceRole === 'lead');

  const [status, setStatus] = useState<DemoDataStatus | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState<'load' | 'clear' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!isAuthorizedDemoAdmin) return;
    let active = true;
    apiRequest<DemoDataStatus>('/api/demo/status')
      .then((payload) => {
        if (!active) return;
        setStatus(payload);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to check demo data status.');
      });
    return () => {
      active = false;
    };
  }, [isAuthorizedDemoAdmin, dataVersion]);

  if (!isAuthorizedDemoAdmin) {
    return null;
  }

  const handleLoad = async () => {
    setBusy('load');
    setError(null);
    setNotice(null);
    try {
      const result = await apiRequest<DemoLoadResult>('/api/demo/load', { method: 'POST' });
      setStatus(result.status);
      if (result.alreadyLoaded) {
        setNotice('Sample data is already loaded. No duplicate records were created.');
      } else {
        setNotice(
          `Loaded sample data: ${result.inserted.projects} project(s), ${result.inserted.members} sample member(s), ${result.inserted.tasks} task(s), ${result.inserted.milestones} milestone(s), and ${result.inserted.activity} activity event(s).`
        );
      }
      await refreshSession();
      notifyDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sample data.');
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmClear = async () => {
    setBusy('clear');
    setError(null);
    setNotice(null);
    try {
      const result = await apiRequest<DemoClearResult>('/api/demo/clear', { method: 'POST' });
      setStatus(result.status);
      setConfirmOpen(false);
      const preservedNote =
        result.status.userCounts.projects > 0 ||
        result.status.userCounts.members > 0 ||
        result.status.userCounts.tasks > 0 ||
        result.status.userCounts.activity > 0
          ? ' User-created records and author attribution were preserved.'
          : ' Workspace is clean and will not auto-reseed on refresh.';
      setNotice(
        `Cleared ${result.removed.projects} sample project(s), ${result.removed.members} sample member(s), ${result.removed.tasks} sample task(s), ${result.removed.links} link(s), and ${result.removed.activity} activity event(s).${preservedNote}`
      );
      await refreshSession();
      notifyDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear sample data.');
      setConfirmOpen(false);
    } finally {
      setBusy(null);
    }
  };

  const sample = status?.sampleCounts;
  const user = status?.userCounts;
  const conflicts = status?.clearConflicts;
  const hasSamples = Boolean(status?.hasSampleData);
  const hasConflicts = Boolean(conflicts?.hasConflicts);

  return (
    <section
      className="cadence-surface p-4 space-y-3"
      aria-labelledby="demo-data-section-heading"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 id="demo-data-section-heading" className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
              Demo Data
            </h2>
            <DemoTag />
          </div>
          <p className="text-xs max-w-2xl" style={{ color: 'var(--ink-secondary)' }}>
            Available only in local synthetic demo mode to authorized Admin and Lead personas. Unavailable when connected to Supabase.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            key={hasSamples ? 'load-secondary' : 'load-primary'}
            type="button"
            disabled={busy !== null}
            onClick={() => void handleLoad()}
            className={hasSamples ? 'cadence-btn-secondary text-xs' : 'cadence-btn-primary text-xs'}
          >
            {busy === 'load' ? 'Loading...' : 'Load sample data'}
          </button>
          <button
            type="button"
            disabled={busy !== null || !hasSamples}
            onClick={() => setConfirmOpen(true)}
            className="cadence-btn-danger text-xs"
          >
            {busy === 'clear' ? 'Clearing...' : 'Clear sample data'}
          </button>
        </div>
      </div>

      {status ? (
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs pt-2 font-mono-tabular" style={{ borderTop: '1px solid var(--border-default)', color: 'var(--ink-secondary)' }}>
          <span>
            Sample records:{' '}
            <strong style={{ color: 'var(--ink-primary)' }}>
              {hasSamples
                ? `${sample!.projects} projects · ${sample!.members} members · ${sample!.tasks} tasks · ${sample!.activity} events`
                : 'none loaded'}
            </strong>
          </span>
          <span>
            User-created:{' '}
            <strong style={{ color: 'var(--ink-primary)' }}>
              {user!.projects} projects · {user!.members} members · {user!.tasks} tasks · {user!.activity} events
            </strong>
          </span>
          <span>
            Preserved base account:{' '}
            <strong style={{ color: 'var(--ink-primary)' }}>{status.preservedBaseAccount.displayName}</strong>
          </span>
        </div>
      ) : null}

      {error ? (
        <p
          className="p-2.5 rounded text-xs"
          role="alert"
          style={{
            backgroundColor: 'var(--status-danger-bg)',
            color: 'var(--status-danger-text)',
            border: '1px solid var(--status-danger-border)',
          }}
        >
          {error}
        </p>
      ) : null}

      {notice ? (
        <p
          className="p-2.5 rounded text-xs"
          role="status"
          style={{
            backgroundColor: 'var(--status-ok-bg)',
            color: 'var(--status-ok-text)',
            border: '1px solid var(--status-ok-border)',
          }}
        >
          {notice}
        </p>
      ) : null}

      <ModalDialog
        open={confirmOpen}
        onClose={() => {
          if (busy !== 'clear') setConfirmOpen(false);
        }}
        title={hasConflicts ? 'Cannot clear sample data yet' : 'Clear sample data?'}
        description={
          hasConflicts
            ? 'User-created records currently reference sample projects, tasks, or members.'
            : 'This removes only seeded sample records and preserves all user-created data.'
        }
      >
        <div className="space-y-4 text-xs" style={{ color: 'var(--ink-primary)' }}>
          {hasConflicts ? (
            <div
              className="p-3 rounded space-y-2"
              role="alert"
              style={{
                backgroundColor: 'var(--status-warn-bg)',
                border: '1px solid var(--status-warn-border)',
                color: 'var(--status-warn-text)',
              }}
            >
              <p className="font-semibold">
                Clear is blocked to prevent losing user-created data or rewriting author attribution.
              </p>
              <ul className="list-disc pl-5 space-y-0.5">
                {conflicts?.examples.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              <p>
                Move or remove these user-created references first, then try clearing sample data again.
              </p>
            </div>
          ) : (
            <div
              className="p-3 rounded space-y-1.5"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                border: '1px solid var(--status-danger-border)',
                color: 'var(--status-danger-text)',
              }}
            >
              <p className="font-semibold">Records that will be permanently removed:</p>
              <ul className="list-disc pl-5 space-y-0.5">
                <li>{sample?.projects ?? 0} sample project(s) and {sample?.milestones ?? 0} milestone(s)</li>
                <li>{sample?.members ?? 0} sample team member record(s) and {sample?.projectMembers ?? 0} sample assignment(s)</li>
                <li>{sample?.tasks ?? 0} sample task(s), {sample?.dependencies ?? 0} dependency edge(s), and {sample?.checkins ?? 0} progress update(s)</li>
                <li>{sample?.links ?? 0} evidence link(s), {sample?.activity ?? 0} activity event(s), and {sample?.invitations ?? 0} sample invitation(s)</li>
              </ul>
            </div>
          )}

          <div
            className="p-3 rounded space-y-1.5"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              border: '1px solid var(--border-default)',
              color: 'var(--ink-secondary)',
            }}
          >
            <p className="font-semibold" style={{ color: 'var(--ink-primary)' }}>Records that will be preserved:</p>
            <ul className="list-disc pl-5 space-y-0.5">
              <li>
                All user-created projects ({user?.projects ?? 0}), milestones ({user?.milestones ?? 0}), members ({user?.members ?? 0}), tasks ({user?.tasks ?? 0}), links ({user?.links ?? 0}), check-ins ({user?.checkins ?? 0}), invitations ({user?.invitations ?? 0}), and activity ({user?.activity ?? 0})
              </li>
              <li>The demo workspace shell and base Admin account ({status?.preservedBaseAccount.displayName} / {status?.preservedBaseAccount.email})</li>
              <li>Sample data will not re-seed automatically when you refresh the page. You can click &quot;Load sample data&quot; anytime to restore it.</li>
            </ul>
          </div>

          <div className="flex justify-end gap-2 pt-2" style={{ borderTop: '1px solid var(--border-default)' }}>
            <button
              type="button"
              disabled={busy === 'clear'}
              onClick={() => setConfirmOpen(false)}
              className="cadence-btn-secondary"
            >
              {hasConflicts ? 'Close' : 'Cancel'}
            </button>
            {!hasConflicts ? (
              <button
                type="button"
                disabled={busy === 'clear'}
                onClick={() => void handleConfirmClear()}
                className="cadence-btn-danger"
              >
                {busy === 'clear' ? 'Clearing...' : 'Confirm Clear Sample Data'}
              </button>
            ) : null}
          </div>
        </div>
      </ModalDialog>
    </section>
  );
}
