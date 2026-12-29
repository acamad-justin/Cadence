'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';

import { formatEstimate } from '@/domain/phases';
import {
  AVAILABILITY_LABELS,
  type AvailabilityStatus,
  type MyWorkData,
  type TaskListItem,
} from '@/domain/types';
import { apiRequest, formatRelativeTime, formatShortDate } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { BlockedBadge, LoadBandBadge, PriorityBadge, StatusBadge } from '@/components/ui/Badges';
import { ChevronDownIcon } from '@/components/ui/Icons';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';

const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3 } as const;

function isOverdueDate(dueDate: string | null): boolean {
  if (!dueDate) return false;
  return new Date(`${dueDate}T23:59:59Z`).getTime() < Date.now();
}

function waitingReason(task: TaskListItem, memberId: string): string {
  if (task.status === 'review') {
    return task.reviewer
      ? `Waiting for review by ${task.reviewer.displayName}`
      : 'Waiting for reviewer assignment';
  }
  if (task.status === 'qa') {
    return task.qaOwner
      ? `Waiting for QA by ${task.qaOwner.displayName}`
      : 'Waiting for QA assignment';
  }
  if (task.isBlocked && task.blockerOwnerId !== memberId) {
    return task.blockerOwner
      ? `Blocked on ${task.blockerOwner.displayName}: ${task.blockerNextAction ?? task.blockerReason ?? 'Pending unblock'}`
      : `Blocked: ${task.blockerNextAction ?? task.blockerReason ?? 'Pending unblock'}`;
  }
  if (task.unresolvedDependencyCount > 0) {
    return `Waiting on ${task.unresolvedDependencyCount} prerequisite task${task.unresolvedDependencyCount === 1 ? '' : 's'}`;
  }
  return 'Waiting';
}

export function MyWorkView() {
  const { dataVersion, notifyDataChanged, openTask } = useSession();
  const [data, setData] = useState<MyWorkData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editAvailOpen, setEditAvailOpen] = useState(false);
  const [capacityOpen, setCapacityOpen] = useState(false);
  const [availabilityStatus, setAvailabilityStatus] = useState<AvailabilityStatus>('available');
  const [weeklyHours, setWeeklyHours] = useState('32');
  const [availabilityNote, setAvailabilityNote] = useState('');
  const [availSaving, setAvailSaving] = useState(false);
  const [availMsg, setAvailMsg] = useState<string | null>(null);
  const [availErr, setAvailErr] = useState<string | null>(null);

  const [selectedTask, setSelectedTask] = useState<TaskListItem | null>(null);
  const [summary, setSummary] = useState('');
  const [nextAction, setNextAction] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');
  const [flagBlocker, setFlagBlocker] = useState(false);
  const [blockerReason, setBlockerReason] = useState('');
  const [blockerNext, setBlockerNext] = useState('');
  const [checkinBusy, setCheckinBusy] = useState(false);
  const [checkinMsg, setCheckinMsg] = useState<string | null>(null);
  const [checkinErr, setCheckinErr] = useState<string | null>(null);

  const [updatesOpen, setUpdatesOpen] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const payload = await apiRequest<MyWorkData>('/api/my-work');
      setData(payload);
      setAvailabilityStatus(payload.member.availabilityStatus);
      setWeeklyHours(String(payload.member.weeklyCapacityHours));
      setAvailabilityNote(payload.member.availabilityNote);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load My Work.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiRequest<MyWorkData>('/api/my-work')
      .then((payload) => {
        if (!active) return;
        setError(null);
        setData(payload);
        setAvailabilityStatus(payload.member.availabilityStatus);
        setWeeklyHours(String(payload.member.weeklyCapacityHours));
        setAvailabilityNote(payload.member.availabilityNote);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load My Work.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [dataVersion]);

  const waitingIds = useMemo(() => new Set(data?.waitingFor.map((t) => t.id) ?? []), [data]);
  const pendingExtensionIdSet = useMemo(() => new Set(data?.myPendingExtensionTaskIds ?? []), [data]);

  const inProgressTasks = useMemo(() => {
    if (!data) return [];
    return data.myTasks
      .filter((t) => t.status === 'in_progress' && !t.isBlocked && !waitingIds.has(t.id))
      .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
  }, [data, waitingIds]);

  const doNextTasks = useMemo(() => {
    if (!data) return [];
    return data.myTasks
      .filter((t) => (t.status === 'ready' || t.status === 'backlog') && !t.isBlocked && !waitingIds.has(t.id))
      .sort((a, b) => {
        const s = (v: TaskListItem['status']) => (v === 'ready' ? 0 : 1);
        return s(a.status) - s(b.status) || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      });
  }, [data, waitingIds]);

  const approvalsQueue = useMemo(() => {
    if (!data) return [];
    const items = [
      ...data.reviewQueue.map((task) => ({ task, kind: 'review' as const })),
      ...data.qaQueue.map((task) => ({ task, kind: 'qa' as const })),
    ];
    return items.sort((a, b) => {
      const aOver = isOverdueDate(a.task.dueDate) ? 0 : 1;
      const bOver = isOverdueDate(b.task.dueDate) ? 0 : 1;
      if (aOver !== bOver) return aOver - bOver;
      if (PRIORITY_RANK[a.task.priority] !== PRIORITY_RANK[b.task.priority]) {
        return PRIORITY_RANK[a.task.priority] - PRIORITY_RANK[b.task.priority];
      }
      return b.task.ageDays - a.task.ageDays;
    });
  }, [data]);

  const blockedAttentionTasks = useMemo(() => {
    if (!data) return [];
    // Deduplicate: only show blockers this actor owns (blockers owned by someone else stay in Waiting on Others)
    return data.blockersOwned;
  }, [data]);

  const handleSaveAvailability = async (e: FormEvent) => {
    e.preventDefault();
    if (!data) return;
    setAvailSaving(true);
    setAvailErr(null);
    setAvailMsg(null);
    try {
      await apiRequest(`/api/members/${data.member.id}/availability`, {
        method: 'PATCH',
        body: JSON.stringify({
          availabilityStatus,
          weeklyCapacityHours: Number(weeklyHours),
          availabilityNote,
        }),
      });
      setAvailMsg('Availability updated.');
      setEditAvailOpen(false);
      notifyDataChanged();
      await load();
    } catch (err) {
      setAvailErr(err instanceof Error ? err.message : 'Failed to update availability.');
    } finally {
      setAvailSaving(false);
    }
  };

  const handleCheckinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedTask || !data) return;
    setCheckinBusy(true);
    setCheckinErr(null);
    setCheckinMsg(null);
    try {
      await apiRequest(`/api/tasks/${selectedTask.id}/checkins`, {
        method: 'POST',
        body: JSON.stringify({
          summary,
          nextAction,
          evidenceUrl: evidenceUrl.trim() || null,
          blocker: flagBlocker
            ? {
                reason: blockerReason,
                ownerId: data.member.id,
                nextAction: blockerNext || nextAction,
              }
            : null,
        }),
      });
      setCheckinMsg(`Posted update on ${selectedTask.key}.`);
      setSummary('');
      setNextAction('');
      setEvidenceUrl('');
      setFlagBlocker(false);
      setBlockerReason('');
      setBlockerNext('');
      setSelectedTask(null);
      notifyDataChanged();
      await load();
    } catch (err) {
      setCheckinErr(err instanceof Error ? err.message : 'Failed to post update.');
    } finally {
      setCheckinBusy(false);
    }
  };

  if (loading) return <LoadingState label="Loading your work..." />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <EmptyState title="No personal data" description="Sign in with an invited member account." />;

  const { member, capacity } = data;
  if (member.workspaceRole === 'viewer') {
    return (
      <div className="max-w-2xl mx-auto py-8">
        <EmptyState
          title="Read-only Viewer account"
          description="Viewers follow project health, risks, and progress rather than owning personal tasks or approvals."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Link href="/" className="cadence-btn-primary">Go to Overview</Link>
              <Link href="/projects" className="cadence-btn-secondary">Browse Projects</Link>
            </div>
          }
        />
      </div>
    );
  }

  const pct =
    capacity.effectiveCapacityHours > 0
      ? Math.min(100, Math.round((capacity.committedHours / capacity.effectiveCapacityHours) * 100))
      : 0;

  return (
    <div className="space-y-7">
      {/* Editorial Header + Inline Availability */}
      <header className="space-y-3">
        <div>
          <h1 className="font-editorial text-3xl font-medium leading-tight" style={{ color: 'var(--ink-primary)' }}>
            My Work
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--ink-secondary)' }}>
            Your next actions, active work, assigned reviews or QA, and anything waiting on someone else.
          </p>
        </div>

        <div
          className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
          style={{ borderTop: '1px solid var(--border-default)', borderBottom: '1px solid var(--border-default)' }}
          aria-label="Personal availability and workload"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <span style={{ color: 'var(--ink-muted)' }}>Availability</span>
            <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {AVAILABILITY_LABELS[member.availabilityStatus]}
            </span>
            <span style={{ color: 'var(--ink-muted)' }}>·</span>
            <span className="font-mono-tabular" style={{ color: 'var(--ink-secondary)' }}>
              {capacity.committedHours}h / {capacity.effectiveCapacityHours}h est.
            </span>
            <span
              className="font-mono-tabular"
              style={{ color: capacity.remainingCapacityHours < 0 ? 'var(--status-danger-text)' : 'var(--ink-secondary)' }}
            >
              ({capacity.remainingCapacityHours >= 0
                ? `~${capacity.remainingCapacityHours}h free`
                : `${Math.abs(capacity.remainingCapacityHours)}h over`})
            </span>
            <LoadBandBadge band={capacity.loadBand} />
            {capacity.upcomingDeadlineCount > 0 ? (
              <span style={{ color: 'var(--ink-muted)' }}>
                {capacity.upcomingDeadlineCount} due soon
              </span>
            ) : null}
            {capacity.unestimatedActiveCount > 0 ? (
              <span style={{ color: 'var(--ink-muted)' }}>
                +{capacity.unestimatedActiveCount} unestimated
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setEditAvailOpen((v) => !v)}
              className="font-medium underline cadence-tap-target"
              style={{ color: 'var(--accent-text)' }}
              aria-expanded={editAvailOpen}
            >
              Update availability
            </button>
            <button
              type="button"
              onClick={() => setCapacityOpen((v) => !v)}
              className="inline-flex items-center gap-1 cadence-tap-target"
              style={{ color: 'var(--ink-secondary)' }}
              aria-expanded={capacityOpen}
            >
              <span>Capacity details</span>
              <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform ${capacityOpen ? 'rotate-180' : ''}`} />
            </button>
          </div>
        </div>

        {availMsg ? <p className="text-xs" role="status" style={{ color: 'var(--status-ok-text)' }}>{availMsg}</p> : null}
        {availErr ? <p className="text-xs" role="alert" style={{ color: 'var(--status-danger-text)' }}>{availErr}</p> : null}

        {editAvailOpen ? (
          <form onSubmit={(e) => void handleSaveAvailability(e)} className="cadence-surface p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="mw-avail" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>Status</label>
                <select
                  id="mw-avail"
                  disabled={availSaving}
                  value={availabilityStatus}
                  onChange={(e) => setAvailabilityStatus(e.target.value as AvailabilityStatus)}
                  className="cadence-input w-full text-xs"
                >
                  {(['available', 'focused', 'limited', 'out_of_office'] as const).map((st) => (
                    <option key={st} value={st}>{AVAILABILITY_LABELS[st]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="mw-hours" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>Weekly hours</label>
                <input
                  id="mw-hours"
                  type="number"
                  min={0}
                  max={60}
                  step={1}
                  disabled={availSaving}
                  value={weeklyHours}
                  onChange={(e) => setWeeklyHours(e.target.value)}
                  className="cadence-input w-full text-xs tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="mw-note" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>Note (optional)</label>
                <input
                  id="mw-note"
                  type="text"
                  disabled={availSaving}
                  value={availabilityNote}
                  onChange={(e) => setAvailabilityNote(e.target.value)}
                  placeholder="Exams, leave, on-call..."
                  className="cadence-input w-full text-xs"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditAvailOpen(false)} className="cadence-btn-secondary text-xs">Cancel</button>
              <button type="submit" disabled={availSaving} className="cadence-btn-primary text-xs">
                {availSaving ? 'Saving...' : 'Save Availability'}
              </button>
            </div>
          </form>
        ) : null}

        {capacityOpen ? (
          <div className="p-4 rounded space-y-2.5 text-xs" style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }}>
            <p style={{ color: 'var(--ink-muted)' }}>
              Estimate only: capacity preserves a 50% rework reserve for tasks waiting in review or QA. It does not guarantee real-time availability.
            </p>
            <div className="h-1.5 rounded-[1px] overflow-hidden" style={{ backgroundColor: 'var(--bg-surface)' }}>
              <div
                className="h-full"
                style={{
                  width: `${pct}%`,
                  backgroundColor: capacity.loadBand === 'overloaded' ? 'var(--status-danger-text)' : 'var(--accent-fill)',
                }}
              />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <p style={{ color: 'var(--ink-muted)' }}>In progress</p>
                <p className="font-mono-tabular font-medium">{capacity.activeInProgressHours}h</p>
              </div>
              <div>
                <p style={{ color: 'var(--ink-muted)' }}>Waiting for review/QA (50% reserve)</p>
                <p className="font-mono-tabular font-medium">{capacity.waitingReviewQaReserveHours}h</p>
              </div>
              <div>
                <p style={{ color: 'var(--ink-muted)' }}>Review & QA queue (+2h each)</p>
                <p className="font-mono-tabular font-medium">{capacity.reviewQaQueueHours}h</p>
              </div>
              <div>
                <p style={{ color: 'var(--ink-muted)' }}>Planned near-term</p>
                <p className="font-mono-tabular font-medium">{capacity.plannedNearTermHours}h</p>
              </div>
            </div>
          </div>
        ) : null}
      </header>

      {/* Quick Progress Check-in */}
      {selectedTask ? (
        <form onSubmit={(e) => void handleCheckinSubmit(e)} className="cadence-surface p-4 space-y-3" style={{ borderColor: 'var(--accent-fill)' }}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">
              Update for <span className="font-mono-tabular" style={{ color: 'var(--accent-text)' }}>{selectedTask.key}</span>: {selectedTask.title}
            </h2>
            <button type="button" onClick={() => setSelectedTask(null)} className="cadence-btn-secondary text-xs py-1 min-h-8.5">Cancel</button>
          </div>
          {checkinErr ? <p className="text-xs" role="alert" style={{ color: 'var(--status-danger-text)' }}>{checkinErr}</p> : null}
          <textarea
            required
            minLength={4}
            rows={2}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Brief progress update"
            className="cadence-input w-full text-xs"
            aria-label="Check-in summary"
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              required
              minLength={3}
              value={nextAction}
              onChange={(e) => setNextAction(e.target.value)}
              placeholder="Next concrete action"
              className="cadence-input w-full text-xs"
              aria-label="Check-in next action"
            />
            <input
              type="url"
              value={evidenceUrl}
              onChange={(e) => setEvidenceUrl(e.target.value)}
              placeholder="Optional evidence URL (https://...)"
              className="cadence-input w-full text-xs"
              aria-label="Check-in evidence URL"
            />
          </div>
          <label className="inline-flex items-center gap-2 text-xs">
            <input type="checkbox" checked={flagBlocker} onChange={(e) => setFlagBlocker(e.target.checked)} />
            <span>Flag a blocker with this update</span>
          </label>
          {flagBlocker ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                required
                minLength={4}
                value={blockerReason}
                onChange={(e) => setBlockerReason(e.target.value)}
                placeholder="Blocker reason"
                className="cadence-input w-full text-xs"
                aria-label="Blocker reason"
              />
              <input
                value={blockerNext}
                onChange={(e) => setBlockerNext(e.target.value)}
                placeholder="Unblock next action"
                className="cadence-input w-full text-xs"
                aria-label="Blocker next action"
              />
            </div>
          ) : null}
          <button type="submit" disabled={checkinBusy} className="cadence-btn-primary text-xs">
            {checkinBusy ? 'Posting...' : 'Post Update'}
          </button>
        </form>
      ) : null}

      {checkinMsg ? (
        <div className="p-3 rounded text-xs" role="status" style={{ backgroundColor: 'var(--status-ok-bg)', color: 'var(--status-ok-text)', border: '1px solid var(--status-ok-border)' }}>
          {checkinMsg}
        </div>
      ) : null}

      {/* Needs My Action: Pending Extension Decisions */}
      {data.pendingExtensionDecisions.length > 0 ? (
        <section className="space-y-2">
          <h2 className="font-editorial text-xl font-medium pb-2" style={{ color: 'var(--status-warn-text)', borderBottom: '1px solid var(--status-warn-border)' }}>
            Pending Extension Decisions ({data.pendingExtensionDecisions.length})
          </h2>
          <ul className="divide-y divide-(--border-default)">
            {data.pendingExtensionDecisions.map((ext) => (
              <li key={ext.taskId} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pl-3" style={{ borderLeft: '2px solid var(--status-warn-border)' }}>
                <div className="space-y-0.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => openTask(ext.taskId, { focusSection: 'extensions' })}
                    className="text-left text-sm font-medium hover:underline"
                  >
                    <span className="font-mono-tabular text-xs mr-1.5" style={{ color: 'var(--accent-text)' }}>{ext.taskKey}</span>
                    {ext.taskTitle}
                  </button>
                  <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                    {ext.requesterName} requested {formatShortDate(ext.originalDueDate)} → {formatShortDate(ext.proposedDueDate)}: {ext.reason}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openTask(ext.taskId, { focusSection: 'extensions' })}
                  className="cadence-btn-primary text-xs shrink-0"
                >
                  Review request
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* 1. Blocked (only blockers owned by this member) */}
      {blockedAttentionTasks.length > 0 ? (
        <section className="space-y-2">
          <h2 className="font-editorial text-xl font-medium pb-2" style={{ color: 'var(--status-danger-text)', borderBottom: '1px solid var(--status-danger-border)' }}>
            Blocked & Needs My Attention ({blockedAttentionTasks.length})
          </h2>
          <ul className="divide-y divide-(--border-default)">
            {blockedAttentionTasks.map((t) => (
              <li key={t.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pl-3" style={{ borderLeft: '2px solid var(--status-danger-border)' }}>
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => openTask(t.id)} className="text-left text-sm font-medium hover:underline">
                      <span className="font-mono-tabular text-xs mr-1.5" style={{ color: 'var(--accent-text)' }}>{t.key}</span>
                      {t.title}
                    </button>
                    <BlockedBadge />
                  </div>
                  <p className="text-xs" style={{ color: 'var(--status-danger-text)' }}>{t.blockerReason}</p>
                  <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                    Next: {t.blockerNextAction ?? 'Review blocker'} · Owner: {t.blockerOwner?.displayName ?? 'Unassigned'}
                  </p>
                </div>
                <button type="button" onClick={() => openTask(t.id)} className="cadence-btn-danger text-xs shrink-0">
                  Resolve Blocker
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* 2. Do Next (Ready / Backlog) */}
      <section className="space-y-2">
        <h2 className="font-editorial text-xl font-medium pb-2" style={{ color: 'var(--ink-primary)', borderBottom: '1px solid var(--border-strong)' }}>
          Do Next
          <span className="font-mono-tabular text-sm font-normal ml-2" style={{ color: 'var(--ink-muted)' }}>
            {doNextTasks.length}
          </span>
        </h2>
        {doNextTasks.length === 0 ? (
          <p className="text-sm py-2" style={{ color: 'var(--ink-muted)' }}>
            No queued tasks waiting to be started.
          </p>
        ) : (
          <ul className="divide-y divide-(--border-default)">
            {doNextTasks.map((t) => (
              <li key={t.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => openTask(t.id)} className="text-left text-sm font-medium hover:underline">
                      <span className="font-mono-tabular text-xs mr-1.5" style={{ color: 'var(--accent-text)' }}>{t.key}</span>
                      {t.title}
                    </button>
                    <PriorityBadge priority={t.priority} />
                  </div>
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    {t.projectName}
                    {t.dueDate ? ` · Due ${formatShortDate(t.dueDate)}` : ''}
                    {t.estimatedHours !== null ? ` · ${formatEstimate(t.estimatedHours, t.estimateUnit)}` : ''}
                  </p>
                </div>
                <button type="button" onClick={() => openTask(t.id)} className="cadence-btn-primary text-xs shrink-0">
                  Open to Start
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 3. In Progress */}
      <section className="space-y-2">
        <h2 className="font-editorial text-xl font-medium pb-2" style={{ color: 'var(--ink-primary)', borderBottom: '1px solid var(--border-strong)' }}>
          In Progress
          <span className="font-mono-tabular text-sm font-normal ml-2" style={{ color: 'var(--ink-muted)' }}>
            {inProgressTasks.length}
          </span>
        </h2>
        {inProgressTasks.length === 0 ? (
          <p className="text-sm py-2" style={{ color: 'var(--ink-muted)' }}>
            Nothing currently in progress.
          </p>
        ) : (
          <ul className="divide-y divide-(--border-default)">
            {inProgressTasks.map((t) => (
              <li key={t.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => openTask(t.id)} className="text-left text-sm font-medium hover:underline">
                      <span className="font-mono-tabular text-xs mr-1.5" style={{ color: 'var(--accent-text)' }}>{t.key}</span>
                      {t.title}
                    </button>
                    <PriorityBadge priority={t.priority} />
                  </div>
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    {t.projectName}
                    {t.dueDate ? ` · Due ${formatShortDate(t.dueDate)}` : ''}
                    {t.estimatedHours !== null ? ` · ${formatEstimate(t.estimatedHours, t.estimateUnit)}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button type="button" onClick={() => setSelectedTask(t)} className="cadence-btn-secondary text-xs py-1 min-h-8.5">
                    Post Update
                  </button>
                  <button type="button" onClick={() => openTask(t.id)} className="cadence-btn-primary text-xs py-1 min-h-8.5">
                    Open Task
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 4. Needs My Review or QA */}
      {approvalsQueue.length > 0 ? (
        <section className="space-y-2">
          <h2 className="font-editorial text-xl font-medium pb-2" style={{ color: 'var(--ink-primary)', borderBottom: '1px solid var(--border-strong)' }}>
            Needs My Review or QA
            <span className="font-mono-tabular text-sm font-normal ml-2" style={{ color: 'var(--ink-muted)' }}>
              {approvalsQueue.length}
            </span>
          </h2>
          <ul className="divide-y divide-(--border-default)">
            {approvalsQueue.map(({ task, kind }) => (
              <li key={`${kind}-${task.id}`} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => openTask(task.id)} className="text-left text-sm font-medium hover:underline">
                      <span className="font-mono-tabular text-xs mr-1.5" style={{ color: 'var(--accent-text)' }}>{task.key}</span>
                      {task.title}
                    </button>
                    <StatusBadge status={task.status} />
                    {isOverdueDate(task.dueDate) ? <BlockedBadge label="Overdue" /> : null}
                  </div>
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    {task.projectName} · Owner: {task.primaryOwner?.displayName ?? 'Unassigned'} · Waiting {task.ageDays}d
                  </p>
                </div>
                <button type="button" onClick={() => openTask(task.id)} className="cadence-btn-primary text-xs shrink-0">
                  {kind === 'review' ? 'Open to Review' : 'Open to Verify QA'}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* 5. Waiting on Others */}
      {data.waitingFor.length > 0 ? (
        <section className="space-y-2">
          <h2 className="font-editorial text-xl font-medium pb-2" style={{ color: 'var(--ink-primary)', borderBottom: '1px solid var(--border-strong)' }}>
            Waiting on Others
            <span className="font-mono-tabular text-sm font-normal ml-2" style={{ color: 'var(--ink-muted)' }}>
              {data.waitingFor.length}
            </span>
          </h2>
          <ul className="divide-y divide-(--border-default)">
            {data.waitingFor.map((t) => (
              <li key={t.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="space-y-1 min-w-0">
                  <button type="button" onClick={() => openTask(t.id)} className="text-left text-sm font-medium hover:underline">
                    <span className="font-mono-tabular text-xs mr-1.5" style={{ color: 'var(--accent-text)' }}>{t.key}</span>
                    {t.title}
                  </button>
                  <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                    {waitingReason(t, member.id)}
                    {pendingExtensionIdSet.has(t.id) ? ' · Extension request pending' : ''}
                  </p>
                  {t.blockingDependencies.length > 0 ? (
                    <div className="flex flex-wrap gap-2 text-[11px]">
                      {t.blockingDependencies.map((dep) => (
                        <button
                          key={dep.taskId}
                          type="button"
                          onClick={() => openTask(dep.taskId)}
                          className="underline font-mono-tabular"
                          style={{ color: 'var(--accent-text)' }}
                        >
                          {dep.key} ({dep.primaryOwnerName ?? 'unowned'})
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <StatusBadge status={t.status} />
                  <span className="font-mono-tabular text-xs" style={{ color: 'var(--ink-muted)' }}>
                    {t.ageDays}d
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {approvalsQueue.length === 0 || blockedAttentionTasks.length === 0 || data.waitingFor.length === 0 ? (
        <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Clear queues:{' '}
          {[
            approvalsQueue.length === 0 ? 'no pending reviews or QA' : null,
            blockedAttentionTasks.length === 0 ? 'no blockers' : null,
            data.waitingFor.length === 0 ? 'nothing waiting on others' : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          .
        </p>
      ) : null}

      {data.recentCheckins.length > 0 ? (
        <section className="cadence-section-rule">
          <button
            type="button"
            onClick={() => setUpdatesOpen((v) => !v)}
            className="w-full py-3.5 flex items-center justify-between text-sm cadence-tap-target"
            aria-expanded={updatesOpen}
          >
            <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
              Recent Progress Updates ({data.recentCheckins.length})
            </span>
            <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform ${updatesOpen ? 'rotate-180' : ''}`} />
          </button>
          {updatesOpen ? (
            <ul className="pb-3 divide-y divide-(--border-default)">
              {data.recentCheckins.map((c) => (
                <li key={c.id} className="py-2.5 text-xs">
                  <div className="flex justify-between gap-2">
                    <button type="button" onClick={() => openTask(c.taskId)} className="font-mono-tabular font-semibold underline" style={{ color: 'var(--accent-text)' }}>
                      {c.taskKey}: {c.taskTitle}
                    </button>
                    <span className="font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
                      {formatRelativeTime(c.createdAt)}
                    </span>
                  </div>
                  <p className="mt-0.5">{c.summary}</p>
                  <p style={{ color: 'var(--ink-secondary)' }}>Next: {c.nextAction}</p>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
