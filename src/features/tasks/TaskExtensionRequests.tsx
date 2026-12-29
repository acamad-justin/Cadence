'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import type { TaskDetail } from '@/domain/types';
import type { TaskExtensionState } from '@/domain/extensions';
import { apiRequest } from '@/lib/api-client';

function displayDate(date: string) {
  return new Date(date + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export function TaskExtensionRequests({ task, actorId, highlighted = false, onChanged }: {
  task: TaskDetail;
  actorId: string | null;
  highlighted?: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const uid = useId();
  const [state, setState] = useState<TaskExtensionState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showRequest, setShowRequest] = useState(false);
  const [proposedDate, setProposedDate] = useState('');
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState<'approved' | 'rejected' | null>(null);
  const [decisionReason, setDecisionReason] = useState('');

  useEffect(() => {
    let active = true;
    if (!actorId) return;
    void apiRequest<TaskExtensionState>(`/api/tasks/${task.id}/extensions`).then((data) => {
      if (active) { setState(data); setError(null); }
    }).catch((err: unknown) => {
      if (active) setError(err instanceof Error ? err.message : 'Unable to load extension requests.');
    });
    return () => { active = false; };
  }, [task.id, actorId, task.dueDate, task.status, task.primaryOwnerId]);

  const pending = state?.requests.find((request) => request.status === 'pending');
  const pastRequests = state?.requests.filter((request) => request.status !== 'pending') ?? [];
  const isOwner = actorId === task.primaryOwnerId;
  if (!actorId) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!state?.canRequest) return;
    setBusy(true);
    setError(null);
    try {
      const result = await apiRequest<TaskExtensionState>(`/api/tasks/${task.id}/extensions`, {
        method: 'POST',
        body: JSON.stringify({ proposedDueDate: proposedDate, reason }),
      });
      setState(result);
      setReason('');
      setProposedDate('');
      setShowRequest(false);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to request an extension.');
    } finally { setBusy(false); }
  };

  const submitDecision = async (e: FormEvent) => {
    e.preventDefault();
    if (!state?.canDecide || !pending || !decision) return;
    setBusy(true);
    setError(null);
    try {
      const result = await apiRequest<TaskExtensionState>(`/api/tasks/${task.id}/extensions`, {
        method: 'PATCH',
        body: JSON.stringify({ requestId: pending.id, decision, reason: decisionReason }),
      });
      setState(result);
      setDecision(null);
      setDecisionReason('');
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to decide extension request.');
    } finally { setBusy(false); }
  };

  return (
    <section
      id="task-extension-requests"
      className="border-t border-(--border-default) pt-4 space-y-3 min-w-0 rounded"
      style={highlighted ? { outline: '2px solid var(--accent-ring)', outlineOffset: '6px' } : undefined}
      aria-labelledby={`${uid}-heading`}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 id={`${uid}-heading`} className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>Deadline extensions</h3>
        {state?.canRequest && !showRequest ? (
          <button type="button" onClick={() => setShowRequest(true)} className="cadence-btn-secondary text-xs">Request extension</button>
        ) : null}
      </div>
      {error ? <p role="alert" className="text-xs wrap-break-word" style={{ color: 'var(--status-danger-text)' }}>{error}</p> : null}
      {!state && !error ? <p role="status" className="text-xs" style={{ color: 'var(--ink-muted)' }}>Loading extension requests…</p> : null}
      {state && !pending && pastRequests.length === 0 && !showRequest ? <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
        {isOwner && !task.dueDate ? 'An extension can be requested after a due date is set.' : 'No deadline extension requests.'}
      </p> : null}
      {showRequest && state?.canRequest ? (
        <form onSubmit={submit} className="space-y-3 p-3 rounded border border-(--border-default)" style={{ backgroundColor: 'var(--bg-subtle)' }}>
          <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>Your current deadline remains unchanged until an independent lead approves the request.</p>
          <div>
            <label htmlFor={`${uid}-date`} className="block text-xs mb-1 font-medium">Proposed due date</label>
            <input id={`${uid}-date`} type="date" required min={task.dueDate ?? undefined} value={proposedDate} onChange={(e) => setProposedDate(e.target.value)} className="cadence-input w-full text-xs" />
          </div>
          <div>
            <label htmlFor={`${uid}-reason`} className="block text-xs mb-1 font-medium">Why do you need an extension?</label>
            <textarea id={`${uid}-reason`} rows={3} required minLength={4} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} className="cadence-input w-full text-xs" />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" disabled={busy} className="cadence-btn-secondary text-xs" onClick={() => setShowRequest(false)}>Cancel</button>
            <button type="submit" disabled={busy || !proposedDate || !task.dueDate || proposedDate <= task.dueDate || reason.trim().length < 4} className="cadence-btn-primary text-xs">{busy ? 'Submitting…' : 'Submit request'}</button>
          </div>
        </form>
      ) : null}
      {pending ? (
        <div className="p-3 rounded border border-(--border-default) space-y-3" style={{ backgroundColor: 'var(--bg-subtle)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold">Awaiting approval</p>
            <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>{pending.requesterName}</span>
          </div>
          <p className="text-sm wrap-break-word">{displayDate(pending.originalDueDate)} <span style={{ color: 'var(--ink-muted)' }}>→</span> {displayDate(pending.proposedDueDate)}</p>
          <p className="text-xs whitespace-pre-wrap wrap-break-word" style={{ color: 'var(--ink-secondary)' }}>{pending.reason}</p>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>Current due date is unchanged until approval.</p>
          {state?.canDecide && !decision ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="cadence-btn-primary text-xs" disabled={busy} onClick={() => { setDecision('approved'); setDecisionReason(''); }}>Approve extension</button>
              <button type="button" className="cadence-btn-secondary text-xs" disabled={busy} onClick={() => { setDecision('rejected'); setDecisionReason(''); }}>Reject extension</button>
            </div>
          ) : null}
          {state?.canDecide && decision ? (
            <form onSubmit={submitDecision} className="space-y-2">
              <label htmlFor={`${uid}-decision`} className="block text-xs font-medium">{decision === 'approved' ? 'Approval note (optional)' : 'Rejection reason (required)'}</label>
              <textarea id={`${uid}-decision`} rows={2} required={decision === 'rejected'} minLength={decision === 'rejected' ? 4 : undefined} maxLength={1000} value={decisionReason} onChange={(e) => setDecisionReason(e.target.value)} className="cadence-input w-full text-xs" />
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" disabled={busy} className="cadence-btn-secondary text-xs" onClick={() => setDecision(null)}>Cancel</button>
                <button type="submit" disabled={busy || (decision === 'rejected' && decisionReason.trim().length < 4)} className="cadence-btn-primary text-xs">{busy ? 'Saving…' : decision === 'approved' ? 'Confirm approval' : 'Confirm rejection'}</button>
              </div>
            </form>
          ) : null}
        </div>
      ) : null}
      {pastRequests.length > 0 ? (
        <details className="text-xs">
          <summary className="cursor-pointer font-medium" style={{ color: 'var(--ink-secondary)' }}>Extension history ({pastRequests.length})</summary>
          <ul className="mt-2 space-y-3">
            {pastRequests.map((request) => (
              <li key={request.id} className="border-t border-(--border-default) pt-2 space-y-1">
                <p className="font-medium">{request.status === 'approved' ? 'Approved' : 'Rejected'} by {request.decidedByName ?? 'manager'} · {displayDate(request.proposedDueDate)}</p>
                <p className="wrap-break-word" style={{ color: 'var(--ink-secondary)' }}>{request.requesterName}: {request.reason}</p>
                {request.decisionReason ? <p className="wrap-break-word" style={{ color: 'var(--ink-muted)' }}>Decision: {request.decisionReason}</p> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
