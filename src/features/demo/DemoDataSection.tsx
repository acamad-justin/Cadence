'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { getDemoClearGuidance } from '@/domain/demo-clear-guidance';

import type { DemoClearResult, DemoDataStatus, DemoLoadResult } from '@/domain/types';
import { ApiClientError, apiRequest } from '@/lib/api-client';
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
  const [busy, setBusy] = useState<'load' | 'clear' | 'check' | null>(null);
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

  const handleRecheck = async () => {
    setBusy('check');
    setError(null);
    setNotice(null);
    try {
      const next = await apiRequest<DemoDataStatus>('/api/demo/status');
      setStatus(next);
      if (!next.clearConflicts.hasConflicts) setNotice('No conflicts were found. You can now review and confirm clearing sample data.');
    } catch (err) { setError(err instanceof Error ? err.message : 'Unable to recheck conflicts.'); }
    finally { setBusy(null); }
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
      if (err instanceof ApiClientError && err.code === 'DEMO_CLEAR_CONFLICT') {
        // Changes may have been made in another browser tab after the preview.
        // Keep the action blocked and fetch current guidance; never retry automatically.
        try { setStatus(await apiRequest<DemoDataStatus>('/api/demo/status')); }
        catch { setStatus(null); setConfirmOpen(false); }
        setError('Clear was blocked because another reference exists. No records were removed. Review the updated guidance.');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to clear sample data.');
        setConfirmOpen(false);
      }
    } finally {
      setBusy(null);
    }
  };

  const sample = status?.sampleCounts;
  const user = status?.userCounts;
  const conflicts = status?.clearConflicts;
  const hasSamples = Boolean(status?.hasSampleData);
  const hasConflicts = Boolean(conflicts?.hasConflicts);
  const conflictGroups = conflicts ? getDemoClearGuidance(conflicts) : [];
  const preserveWorkspace = conflictGroups.some(group => group.preserveHistory);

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
            className={hasConflicts ? 'cadence-btn-secondary text-xs' : 'cadence-btn-danger text-xs'}
          >
            {busy === 'clear' ? 'Clearing...' : hasConflicts ? 'Review clear conflicts' : 'Clear sample data'}
          </button>
        </div>
      </div>

      {status ? (
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs pt-2 tabular-nums" style={{ borderTop: '1px solid var(--border-default)', color: 'var(--ink-secondary)' }}>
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

      {hasConflicts && <p className="text-xs px-3 py-2 rounded" style={{ backgroundColor: 'var(--status-warn-bg)', border: '1px solid var(--status-warn-border)', color: 'var(--status-warn-text)' }}>Clearing is currently blocked to protect your work. Review the conflicts for suggested next steps.</p>}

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
          if (busy === null) setConfirmOpen(false);
        }}
        title={hasConflicts ? 'Cannot clear sample data yet' : 'Clear sample data?'}
        description={
          hasConflicts
            ? 'Your work still references sample records. Cadence will not delete or detach any of those records.'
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
              <p>Nothing has been changed. Counts below represent references and may overlap.</p>
              {conflictGroups.map(group => (
                <section key={group.id} className="p-3 rounded space-y-2" style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-default)', color: 'var(--ink-primary)' }}>
                  <h3 className="font-semibold">{group.title}</h3>
                  <ul className="list-disc pl-5 space-y-1">
                    {group.counts.map(row => <li key={row.label}>{row.count} · {row.label}</li>)}
                  </ul>
                  <p style={{ color: 'var(--ink-secondary)' }}>{group.guidance}</p>
                  {group.links.length > 0 && <div className="flex flex-wrap items-center gap-3">
                    {group.links.map(link => <Link key={link.href} href={link.href} onClick={() => setConfirmOpen(false)} className="text-xs underline" style={{ color: 'var(--accent-text)' }}>{link.label}</Link>)}
                  </div>}
                </section>
              ))}
              {(conflicts?.affectedTasks.length || conflicts?.affectedProjects.length || conflicts?.affectedCanvases.length) ? (
                <div className="p-3 rounded space-y-2" style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-default)', color: 'var(--ink-primary)' }}>
                  <h3 className="font-semibold">Affected records (examples)</h3>
                  <p style={{ color: 'var(--ink-muted)' }}>Open a record to inspect it. These links do not modify data.</p>
                  <ul className="space-y-1">
                    {conflicts?.affectedTasks.map(task => <li key={task.id}><Link href={`/projects/${encodeURIComponent(task.projectId)}?tab=tasks&task=${encodeURIComponent(task.id)}`} onClick={() => setConfirmOpen(false)} className="underline" style={{ color: 'var(--accent-text)' }}>Task {task.key}</Link></li>)}
                    {conflicts?.affectedProjects.map(project => <li key={project.id}><Link href={`/projects/${encodeURIComponent(project.id)}?tab=responsibilities`} onClick={() => setConfirmOpen(false)} className="underline" style={{ color: 'var(--accent-text)' }}>{project.key}: {project.name}</Link></li>)}
                    {conflicts?.affectedCanvases.map(canvas => <li key={canvas.id}><Link href={`/canvas/${encodeURIComponent(canvas.id)}`} onClick={() => setConfirmOpen(false)} className="underline" style={{ color: 'var(--accent-text)' }}>Canvas: {canvas.title}</Link></li>)}
                  </ul>
                </div>
              ) : null}
              {preserveWorkspace && (
                <details className="p-3 rounded space-y-2" style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-default)', color: 'var(--ink-primary)' }}>
                  <summary className="font-semibold cursor-pointer">Start a separate clean local test workspace</summary>
                  <p style={{ color: 'var(--ink-secondary)' }}>Keep this database and its history unchanged. For local developer testing only, stop the local server and configure a new, unused SQLite file path, for example <code className="wrap-break-word">CADENCE_SQLITE_PATH=.data/cadence-clean-test.sqlite</code>. Restart in local demo mode. The fresh file initially contains samples; clear it before creating test records. Never overwrite or delete the original database, and do not use this procedure on hosted workspaces.</p>
                </details>
              )}
              {conflicts && conflicts.examples.length > 0 && <details><summary className="cursor-pointer">Additional conflict examples</summary><ul className="list-disc pl-5 mt-2">{conflicts.examples.map(item => <li key={item}>{item}</li>)}</ul></details>}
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
              disabled={busy !== null}
              onClick={() => setConfirmOpen(false)}
              className="cadence-btn-secondary"
            >
              {hasConflicts ? 'Close' : 'Cancel'}
            </button>
            {hasConflicts ? (
              <button type="button" disabled={busy !== null} onClick={() => void handleRecheck()} className="cadence-btn-primary">{busy === 'check' ? 'Checking...' : 'Recheck conflicts'}</button>
            ) : (
              <button
                type="button"
                disabled={busy !== null || !status?.hasSampleData}
                onClick={() => void handleConfirmClear()}
                className="cadence-btn-danger"
              >
                {busy === 'clear' ? 'Clearing...' : 'Confirm Clear Sample Data'}
              </button>
            )}
          </div>
        </div>
      </ModalDialog>
    </section>
  );
}
