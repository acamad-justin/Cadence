'use client';

import { useState } from 'react';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { apiRequest } from '@/lib/api-client';
import { formatApprovalCandidateLabel } from '@/domain/task-coverage';
import { ASSIGNMENT_FIELDS, assignmentCandidates, buildAssignmentPreview, projectCandidates, type AssignmentField, type AssignmentProposal, type AssignmentResult } from '@/domain/bulk-assignment';
import type { ProjectWorkspaceData } from '@/domain/types';

const labels: Record<AssignmentField, string> = { primaryOwnerId: 'Owner', reviewerId: 'Reviewer', qaOwnerId: 'QA owner' };

export type BulkAssignmentFocus = 'all' | 'owners' | 'coverage';

export function BulkAssignmentModal({ data, focus = 'all', onClose, onApplied }: {
  data: ProjectWorkspaceData;
  focus?: BulkAssignmentFocus;
  onClose: () => void;
  onApplied: () => Promise<void>;
}) {
  const [snapshot] = useState(data);
  const [rows, setRows] = useState(() => buildAssignmentPreview(data).filter(row => {
    const task = data.tasks.find(t => t.id === row.taskId)!;
    return focus === 'all' || (focus === 'owners' ? !task.primaryOwnerId : !task.reviewerId || !task.qaOwnerId);
  }));
  const [results, setResults] = useState<AssignmentResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const candidates = projectCandidates(snapshot);
  const selectedRows = rows.filter(row => ASSIGNMENT_FIELDS.some(field => row[field]));
  const selectedCount = selectedRows.reduce((sum, row) => sum + ASSIGNMENT_FIELDS.filter(field => row[field]).length, 0);
  function select(row: AssignmentProposal, field: AssignmentField, value: string) {
    setRows(previous => previous.map(item => {
      if (item.taskId !== row.taskId) return item;
      const next = { ...item, [field]: value || undefined };
      const task = snapshot.tasks.find(t => t.id === row.taskId)!;
      if (!task.primaryOwnerId && !next.primaryOwnerId) {
        next.reviewerId = undefined;
        next.qaOwnerId = undefined;
      }
      return next;
    }));
  }
  async function apply() {
    setBusy(true);
    setError('');
    try {
      // The request cap is intentional. Process large project previews in bounded batches.
      const all: AssignmentResult[] = [];
      for (let i = 0; i < selectedRows.length; i += 200) {
        const batch = selectedRows.slice(i, i + 200);
        try {
          const saved = await apiRequest<AssignmentResult[]>('/api/projects/' + snapshot.project.id + '/assign-missing-coverage', {
            method: 'POST', body: JSON.stringify({ rows: batch })
          });
          all.push(...saved);
        } catch {
          all.push(...batch.map(row => ({ taskId: row.taskId, applied: false, message: 'Could not verify this batch. Refresh before trying again.' })));
        }
      }
      setResults(all);
      await onApplied();
    } catch {
      setError('Unable to refresh the project. Close the panel and reload before retrying.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <ModalDialog open onClose={() => { if (!busy) onClose(); }} title={focus === 'owners' ? 'Assign missing owners' : focus === 'coverage' ? 'Assign missing approval coverage' : 'Assign missing responsibilities'}
      description="Review suggested assignments. Existing owners, reviewers and QA owners will not be changed." maxWidthClass="max-w-5xl">
      {error && <p role="alert" className="mb-3 text-sm" style={{ color: 'var(--status-danger-text)' }}>{error}</p>}
      {results ? (
        <div className="space-y-3">
          <p className="font-medium" role="status">{results.filter(r => r.applied).length} of {results.length} tasks verified saved.</p>
          <ul className="space-y-1 text-sm">
            {results.map(result => <li key={result.taskId}><strong>{snapshot.tasks.find(t => t.id === result.taskId)?.key}</strong>: {result.message}</li>)}
          </ul>
          <button type="button" className="cadence-btn-primary" onClick={onClose}>Done</button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="space-y-2">
            {rows.map(row => {
              const task = snapshot.tasks.find(t => t.id === row.taskId)!;
              return (
                <div key={task.id} className="grid grid-cols-1 md:grid-cols-4 gap-3 p-3 rounded" style={{ border: '1px solid var(--border-default)' }}>
                  <div className="min-w-0 text-sm">
                    <p className="text-xs font-medium" style={{ color: 'var(--ink-secondary)' }}>{task.key} · {task.responsibleRoleName ?? 'No role'}</p>
                    <p className="font-medium wrap-break-word">{task.title}</p>
                  </div>
                  {ASSIGNMENT_FIELDS.map(field => {
                    const existing = field === 'primaryOwnerId' ? task.primaryOwner : field === 'reviewerId' ? task.reviewer : task.qaOwner;
                    const ownerRequired = field !== 'primaryOwnerId' && !task.primaryOwnerId && !row.primaryOwnerId;
                    return (
                      <div className="min-w-0" key={field}>
                        <label className="block text-xs font-medium mb-1" htmlFor={row.taskId + field}>{labels[field]}</label>
                        {task[field] ? <p className="text-sm">{existing?.displayName ?? 'Already assigned'} <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>(kept)</span></p> :
                          <select id={row.taskId + field} disabled={busy || ownerRequired} className="cadence-input w-full text-xs" value={row[field] ?? ''} onChange={e => select(row, field, e.target.value)}>
                            <option value="">{ownerRequired ? 'Assign owner first' : 'Leave unassigned'}</option>
                            {assignmentCandidates(task, row, field, candidates).map(member => <option key={member.id} value={member.id}>{formatApprovalCandidateLabel(member.displayName, member.projectRole, member.roleSlotNames, member.title)}</option>)}
                          </select>}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between flex-wrap gap-2 pt-3" style={{ borderTop: '1px solid var(--border-default)' }}>
            <p className="text-sm" aria-live="polite">{selectedCount} assignments across {selectedRows.length} of {rows.length} tasks selected.</p>
            <div className="flex gap-2">
              <button type="button" className="cadence-btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
              <button type="button" className="cadence-btn-primary" disabled={busy || !selectedRows.length} onClick={() => void apply()}>{busy ? 'Applying…' : 'Confirm assignments'}</button>
            </div>
          </div>
        </div>
      )}
    </ModalDialog>
  );
}
