'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState, type FormEvent } from 'react';

import { soleEligibleRoleHolder } from '@/domain/bulk-assignment';
import { isDeliveryRoleStaffed, isObserverRoleSlot } from '@/domain/role-staffing';
import { canAssignApprovalGates, isEligibleProjectApprover } from '@/domain/permissions';
import { toEstimatedHours } from '@/domain/phases';
import { formatApprovalCandidateLabel } from '@/domain/task-coverage';
import {
  LOAD_BAND_LABELS,
  type EstimateUnit,
  type MemberCapacitySummary,
  type ProjectMember,
  type ProjectPhaseSummary,
  type ProjectRoleSlot,
  type ProjectSummary,
  type TaskDetail,
  type TaskListItem,
  type TaskPriority,
  type WorkspaceMember,
} from '@/domain/types';
import { apiRequest } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { CheckIcon, ChevronDownIcon } from '@/components/ui/Icons';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { EmptyState } from '@/components/ui/StateViews';

interface CreateTaskModalProps {
  open: boolean;
  defaultProjectId: string | null;
  defaultPhaseId?: string | null;
  onClose: () => void;
}

export function CreateTaskModal({
  open,
  defaultProjectId,
  defaultPhaseId = null,
  onClose,
}: CreateTaskModalProps) {
  const { session, notifyDataChanged, openTask } = useSession();

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [capacityByMember, setCapacityByMember] = useState<Record<string, MemberCapacitySummary>>({});
  const [projectMembers, setProjectMembers] = useState<ProjectMember[]>([]);
  const [projectPhases, setProjectPhases] = useState<ProjectPhaseSummary[]>([]);
  const [roleSlots, setRoleSlots] = useState<ProjectRoleSlot[]>([]);
  const [projectTasks, setProjectTasks] = useState<TaskListItem[]>([]);
  const [loadingMeta, setLoadingMeta] = useState(open);

  // Quick-create fields
  const [projectId, setProjectId] = useState('');
  const [showProjectPicker, setShowProjectPicker] = useState(!defaultProjectId);
  const [title, setTitle] = useState('');
  const [phaseId, setPhaseId] = useState(defaultPhaseId ?? '');
  const [responsibleRoleId, setResponsibleRoleId] = useState('');
  const [primaryOwnerId, setPrimaryOwnerId] = useState('');
  const [ownerManuallyChosen, setOwnerManuallyChosen] = useState(false);
  const [statusManuallyChosen, setStatusManuallyChosen] = useState(false);

  // Optional progressive-disclosure fields
  const [moreOpen, setMoreOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [acceptanceCriteria, setAcceptanceCriteria] = useState('');
  const [supportingRoleIds, setSupportingRoleIds] = useState<string[]>([]);
  const [supporterIds, setSupporterIds] = useState<string[]>([]);
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [status, setStatus] = useState<'backlog' | 'ready' | 'in_progress'>('backlog');
  const [estimateValue, setEstimateValue] = useState('');
  const [estimateUnit, setEstimateUnit] = useState<EstimateUnit>('hours');
  const [dueDate, setDueDate] = useState('');
  const [dependsOnTaskIds, setDependsOnTaskIds] = useState<string[]>([]);
  const [reviewerId, setReviewerId] = useState('');
  const [qaOwnerId, setQaOwnerId] = useState('');
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [conflictNote, setConflictNote] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdTask, setCreatedTask] = useState<{ id: string; key: string; title: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    Promise.all([
      apiRequest<ProjectSummary[]>('/api/projects'),
      apiRequest<{ members: WorkspaceMember[]; capacityByMember?: Record<string, MemberCapacitySummary> }>('/api/team'),
    ])
      .then(([projList, team]) => {
        if (!active) return;
        setError(null);
        setProjects(projList);
        setMembers(team.members.filter((m) => m.workspaceRole !== 'viewer'));
        setCapacityByMember(team.capacityByMember ?? {});
        const initialProj =
          defaultProjectId && projList.some((p) => p.id === defaultProjectId)
            ? defaultProjectId
            : (projList[0]?.id ?? '');
        setProjectId(initialProj);
        setShowProjectPicker(!(defaultProjectId && projList.some((p) => p.id === defaultProjectId)));
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load projects and members.');
      })
      .finally(() => {
        if (active) setLoadingMeta(false);
      });
    return () => {
      active = false;
    };
  }, [open, defaultProjectId]);

  useEffect(() => {
    if (!open || !projectId) return;
    let active = true;
    apiRequest<{
      members: ProjectMember[];
      phases: ProjectPhaseSummary[];
      roleSlots: ProjectRoleSlot[];
      tasks: TaskListItem[];
    }>(`/api/projects/${projectId}`)
      .then((ws) => {
        if (!active) return;
        setProjectMembers(ws.members);
        setProjectPhases(ws.phases);
        setRoleSlots(ws.roleSlots);
        setProjectTasks(ws.tasks);
        setPhaseId((prev) =>
          defaultPhaseId && ws.phases.some((p) => p.id === defaultPhaseId)
            ? defaultPhaseId
            : ws.phases.some((p) => p.id === prev)
              ? prev
              : ''
        );
        setResponsibleRoleId('');
        setPrimaryOwnerId('');
        setOwnerManuallyChosen(false);
        setStatusManuallyChosen(false);
        setStatus('backlog');
        setSupportingRoleIds([]);
        setSupporterIds([]);
        setDependsOnTaskIds([]);
        setReviewerId('');
        setQaOwnerId('');
        setConflictNote(null);
      })
      .catch(() => {
        if (!active) return;
        setProjectMembers([]);
        setProjectPhases([]);
        setRoleSlots([]);
        setProjectTasks([]);
      });
    return () => {
      active = false;
    };
  }, [open, projectId, defaultPhaseId]);

  const actor = session?.actor ?? null;
  const actorProjectRole = useMemo(() => {
    if (!actor) return null;
    return projectMembers.find((pm) => pm.memberId === actor.id)?.projectRole ?? null;
  }, [actor, projectMembers]);
  const canSelfAssignApprover = actor ? canAssignApprovalGates(actor, actorProjectRole) : false;

  const selectedRoleSlot = roleSlots.find((s) => s.id === responsibleRoleId) ?? null;

  const ownerChoices = useMemo(() => {
    const slotMemberIds = new Set(selectedRoleSlot?.assignees.filter(a => a.workspaceRole !== 'viewer').map((a) => a.id) ?? []);
    const projectIds = new Set(projectMembers.map((pm) => pm.memberId));
    const sortByAvail = (a: WorkspaceMember, b: WorkspaceMember) => {
      const ca = capacityByMember[a.id]?.remainingCapacityHours ?? 0;
      const cb = capacityByMember[b.id]?.remainingCapacityHours ?? 0;
      return cb - ca;
    };
    const slotPeople = members.filter((m) => slotMemberIds.has(m.id)).sort(sortByAvail);
    const inProject = projectMembers
      .filter((pm) => pm.member.workspaceRole !== 'viewer' && !slotMemberIds.has(pm.memberId))
      .map((pm) => pm.member)
      .sort(sortByAvail);
    const others = members.filter((m) => !projectIds.has(m.id) && !slotMemberIds.has(m.id)).sort(sortByAvail);
    return { slotPeople, otherPeople: [...inProject, ...others] };
  }, [selectedRoleSlot, projectMembers, members, capacityByMember]);

  const ownerIsCrossRole = Boolean(
    selectedRoleSlot &&
      primaryOwnerId &&
      isDeliveryRoleStaffed(selectedRoleSlot) &&
      !selectedRoleSlot.assignees.some((a) => a.id === primaryOwnerId)
  );

  const formatMemberOptionLabel = (m: WorkspaceMember) => {
    const projectMember = projectMembers.find(pm => pm.memberId === m.id);
    const label = formatApprovalCandidateLabel(m.displayName, projectMember?.projectRole, projectMember?.roleSlots.map(slot => slot.name) ?? []);
    const cap = capacityByMember[m.id];
    if (!cap) return label;
    const rem = cap.remainingCapacityHours >= 0 ? `~${cap.remainingCapacityHours}h free` : `${Math.abs(cap.remainingCapacityHours)}h over`;
    return `${label} — ${rem}, ${LOAD_BAND_LABELS[cap.loadBand]}`;
  };

  const eligibleReviewerOptions = useMemo(() => {
    return projectMembers.filter((pm) => {
      if (!isEligibleProjectApprover(pm.member.workspaceRole, pm.projectRole)) return false;
      if (primaryOwnerId && pm.memberId === primaryOwnerId) return false;
      if (supporterIds.includes(pm.memberId)) return false;
      if (!canSelfAssignApprover && actor && pm.memberId === actor.id) return false;
      return true;
    });
  }, [projectMembers, primaryOwnerId, supporterIds, canSelfAssignApprover, actor]);

  const eligibleQaOptions = useMemo(() => {
    return projectMembers.filter((pm) => {
      if (!isEligibleProjectApprover(pm.member.workspaceRole, pm.projectRole)) return false;
      if (primaryOwnerId && pm.memberId === primaryOwnerId) return false;
      if (reviewerId && pm.memberId === reviewerId) return false;
      if (supporterIds.includes(pm.memberId)) return false;
      if (!canSelfAssignApprover && actor && pm.memberId === actor.id) return false;
      return true;
    });
  }, [projectMembers, primaryOwnerId, reviewerId, supporterIds, canSelfAssignApprover, actor]);

  const handleOwnerChange = (nextOwnerId: string, manual = true) => {
    if (manual) setOwnerManuallyChosen(true);
    setPrimaryOwnerId(nextOwnerId);
    if (!nextOwnerId) setStatus('backlog');
    else if (!statusManuallyChosen) setStatus('ready');
    if (nextOwnerId && supporterIds.includes(nextOwnerId)) setSupporterIds(prev => prev.filter(id => id !== nextOwnerId));
    const cleared: string[] = [];
    if (nextOwnerId && nextOwnerId !== actor?.id && status === 'in_progress') {
      setStatus('ready');
      cleared.push('Initial stage (reset to Ready)');
    }
    if (nextOwnerId && reviewerId === nextOwnerId) {
      setReviewerId('');
      cleared.push('Reviewer');
    }
    if (nextOwnerId && qaOwnerId === nextOwnerId) {
      setQaOwnerId('');
      cleared.push('QA Owner');
    }
    setConflictNote(
      cleared.length > 0 ? `Updated ${cleared.join(' and ')} to preserve workflow integrity.` : null
    );
  };

  const handleRoleChange = (nextRoleId: string) => {
    setResponsibleRoleId(nextRoleId);
    setSupportingRoleIds(prev => prev.filter(id => id !== nextRoleId));
    if (!ownerManuallyChosen) {
      const slot = roleSlots.find(s => s.id === nextRoleId);
      handleOwnerChange(soleEligibleRoleHolder(slot, [...supporterIds, reviewerId, qaOwnerId]), false);
    }
  };

  const selectedProject = projects.find((p) => p.id === projectId) ?? null;

  const moreSetCount =
    (description.trim() ? 1 : 0) +
    (acceptanceCriteria.trim() ? 1 : 0) +
    supportingRoleIds.length +
    supporterIds.length +
    (estimateValue.trim() ? 1 : 0) +
    (dueDate ? 1 : 0) +
    dependsOnTaskIds.length +
    (reviewerId ? 1 : 0) +
    (qaOwnerId ? 1 : 0) +
    (linkUrl.trim() ? 1 : 0) +
    (priority !== 'medium' ? 1 : 0) +
    (status !== (primaryOwnerId ? 'ready' : 'backlog') ? 1 : 0);

  const resetForAnother = () => {
    setCreatedTask(null);
    setTitle('');
    setDescription('');
    setAcceptanceCriteria('');
    setSupportingRoleIds([]);
    setSupporterIds([]);
    setEstimateValue('');
    setDueDate('');
    setDependsOnTaskIds([]);
    setReviewerId('');
    setQaOwnerId('');
    setLinkLabel('');
    setLinkUrl('');
    setConflictNote(null);
    setError(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const rawEst = estimateValue.trim() === '' ? null : Number(estimateValue);
      const estimatedHours = toEstimatedHours(rawEst, estimateUnit);
      const effectiveStatus = !primaryOwnerId ? 'backlog' : status === 'in_progress' && primaryOwnerId !== actor?.id ? 'ready' : status;

      const created = await apiRequest<TaskDetail>('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          projectId,
          phaseId: phaseId || null,
          responsibleRoleId: responsibleRoleId || null,
          supportingRoleIds,
          supporterIds,
          title: title.trim(),
          description,
          acceptanceCriteria,
          status: effectiveStatus,
          priority,
          primaryOwnerId: primaryOwnerId || null,
          reviewerId: reviewerId || null,
          qaOwnerId: qaOwnerId || null,
          estimatedHours,
          estimateUnit,
          dueDate: dueDate || null,
          dependsOnTaskIds,
          initialLink:
            linkLabel.trim() && linkUrl.trim()
              ? { label: linkLabel.trim(), url: linkUrl.trim() }
              : null,
        }),
      });
      notifyDataChanged();
      setCreatedTask({ id: created.id, key: created.key, title: created.title });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create task.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={createdTask ? 'Task created' : 'Add Task'}
      description={
        createdTask
          ? undefined
          : 'You can assign a task to a vacant role now and choose an individual owner later.'
      }
      maxWidthClass="max-w-xl"
    >
      {loadingMeta ? (
        <p className="text-sm py-4" style={{ color: 'var(--ink-secondary)' }}>
          Loading project details...
        </p>
      ) : projects.length === 0 ? (
        <EmptyState
          title="Create a project first"
          description="Tasks belong to a project with its own phases and roles."
          action={
            <Link href="/projects?create=1" onClick={onClose} className="cadence-btn-primary text-xs">
              Go to Projects
            </Link>
          }
        />
      ) : createdTask ? (
        <div className="space-y-4">
          <div
            className="p-4 rounded flex items-start gap-3"
            style={{
              backgroundColor: 'var(--status-ok-bg)',
              border: '1px solid var(--status-ok-border)',
              color: 'var(--status-ok-text)',
            }}
            role="status"
          >
            <CheckIcon className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="text-xs space-y-0.5">
              <p className="font-semibold">
                Created <span className="tabular-nums">{createdTask.key}</span>
              </p>
              <p>{createdTask.title}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button type="button" onClick={onClose} className="cadence-btn-secondary text-xs">
              Done
            </button>
            <button type="button" onClick={resetForAnother} className="cadence-btn-secondary text-xs">
              Add another task
            </button>
            <button
              type="button"
              onClick={() => {
                const id = createdTask.id;
                onClose();
                openTask(id);
              }}
              className="cadence-btn-primary text-xs"
            >
              View task details
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {error ? (
            <div
              className="p-3 text-xs rounded"
              role="alert"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                border: '1px solid var(--status-danger-border)',
                color: 'var(--status-danger-text)',
              }}
            >
              {error}
            </div>
          ) : null}

          {/* Project context */}
          {selectedProject && !showProjectPicker ? (
            <div
              className="px-3 py-2 rounded flex items-center justify-between gap-2 text-xs"
              style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }}
            >
              <span>
                <span style={{ color: 'var(--ink-secondary)' }}>Project:</span>{' '}
                <strong className="tabular-nums" style={{ color: 'var(--accent-text)' }}>
                  {selectedProject.key}
                </strong>{' '}
                <span style={{ color: 'var(--ink-primary)' }}>{selectedProject.name}</span>
              </span>
              {projects.length > 1 ? (
                <button type="button" onClick={() => setShowProjectPicker(true)} className="underline" style={{ color: 'var(--accent-text)' }}>
                  Change
                </button>
              ) : null}
            </div>
          ) : (
            <div>
              <label htmlFor="ct-project" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Project *
              </label>
              <select
                id="ct-project"
                required
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="cadence-input w-full"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>{p.key}: {p.name}</option>
                ))}
              </select>
            </div>
          )}

          {/* Quick-create fields */}
          <div>
            <label htmlFor="ct-title" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
              Task title *
            </label>
            <input
              id="ct-title"
              type="text"
              required
              minLength={3}
              maxLength={140}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="What needs to get done?"
              className="cadence-input w-full"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="ct-phase" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Phase
              </label>
              <select
                id="ct-phase"
                value={phaseId}
                onChange={(e) => setPhaseId(e.target.value)}
                className="cadence-input w-full text-xs"
              >
                <option value="">Unplanned</option>
                {projectPhases.map((ph) => (
                  <option key={ph.id} value={ph.id}>{ph.title}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ct-role-slot" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Responsible role
              </label>
              <select
                id="ct-role-slot"
                value={responsibleRoleId}
                onChange={(e) => handleRoleChange(e.target.value)}
                className="cadence-input w-full text-xs"
              >
                <option value="">Select role...</option>
                {roleSlots.map((rs) => (
                  <option key={rs.id} value={rs.id} disabled={isObserverRoleSlot(rs)}>
                    {rs.name}{isObserverRoleSlot(rs) ? ' (Observer)' : !isDeliveryRoleStaffed(rs) ? ' (Vacant)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ct-owner" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Owner (if known)
              </label>
              <select
                id="ct-owner"
                value={primaryOwnerId}
                onChange={(e) => handleOwnerChange(e.target.value)}
                className="cadence-input w-full text-xs"
              >
                <option value="">Needs owner</option>
                {ownerChoices.slotPeople.length > 0 ? (
                  <optgroup label={`Suggested (${selectedRoleSlot?.name ?? 'role'})`}>
                    {ownerChoices.slotPeople.map((m) => (
                      <option key={m.id} value={m.id}>{formatMemberOptionLabel(m)}</option>
                    ))}
                  </optgroup>
                ) : null}
                <optgroup label={ownerChoices.slotPeople.length > 0 ? 'Other teammates' : 'Teammates'}>
                  {ownerChoices.otherPeople.map((m) => (
                    <option key={m.id} value={m.id}>{formatMemberOptionLabel(m)}</option>
                  ))}
                </optgroup>
              </select>
            </div>
          </div>

          {primaryOwnerId && !ownerManuallyChosen && selectedRoleSlot ? (
            <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>Owner selected automatically from {selectedRoleSlot.name}. You can choose someone else.</p>
          ) : null}
          {!primaryOwnerId ? (
            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>Without an owner, this task starts in Backlog.</p>
          ) : null}
          {ownerIsCrossRole ? (
            <p className="text-[11px]" style={{ color: 'var(--status-warn-text)' }}>
              Note: selected owner is not currently assigned to the {selectedRoleSlot?.name} role slot. Cross-role assignment is allowed if intentional.
            </p>
          ) : null}

          {!reviewerId || !qaOwnerId ? (
            <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              Review and QA coverage are not set yet. You can assign independent approvers now under More details, or before starting execution.
            </p>
          ) : null}

          {selectedRoleSlot && !isDeliveryRoleStaffed(selectedRoleSlot) && !primaryOwnerId ? (
            <p className="text-[11px]" style={{ color: 'var(--status-warn-text)' }}>
              {selectedRoleSlot.name} is currently vacant. This task will be marked &quot;Needs owner&quot; and cannot move to In Progress until assigned.
            </p>
          ) : null}

          {/* Progressive disclosure: More details */}
          <div className="rounded" style={{ border: '1px solid var(--border-default)' }}>
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              className="w-full px-3 py-2.5 flex items-center justify-between text-xs font-medium cadence-tap-target"
              style={{ color: 'var(--ink-secondary)', backgroundColor: 'var(--bg-subtle)' }}
              aria-expanded={moreOpen}
            >
              <span>More details{moreSetCount > 0 ? ` (${moreSetCount} set)` : ''}</span>
              <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform ${moreOpen ? 'rotate-180' : ''}`} />
            </button>

            {moreOpen ? (
              <div className="p-3.5 space-y-3" style={{ borderTop: '1px solid var(--border-default)' }}>
                <div>
                  <label htmlFor="ct-description" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                    What needs to be done
                  </label>
                  <textarea
                    id="ct-description"
                    rows={2}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Scope, context, or technical notes"
                    className="cadence-input w-full text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="ct-criteria" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                    Acceptance criteria
                  </label>
                  <textarea
                    id="ct-criteria"
                    rows={2}
                    value={acceptanceCriteria}
                    onChange={(e) => setAcceptanceCriteria(e.target.value)}
                    placeholder="How QA will verify completion"
                    className="cadence-input w-full text-xs"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="ct-priority" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Priority
                    </label>
                    <select id="ct-priority" value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)} className="cadence-input w-full text-xs">
                      <option value="urgent">Urgent</option>
                      <option value="high">High</option>
                      <option value="medium">Medium</option>
                      <option value="low">Low</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="ct-status" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Initial stage
                    </label>
                    <select
                      id="ct-status"
                      value={status}
                      onChange={(e) => { setStatusManuallyChosen(true); setStatus(e.target.value as 'backlog' | 'ready' | 'in_progress'); }}
                      className="cadence-input w-full text-xs"
                    >
                      <option value="backlog">Backlog</option>
                      <option value="ready" disabled={!primaryOwnerId}>Ready (owner required)</option>
                      <option value="in_progress" disabled={!primaryOwnerId || primaryOwnerId !== actor?.id}>
                        In Progress{!primaryOwnerId || primaryOwnerId !== actor?.id ? ' (owner starts work)' : ''}
                      </option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="ct-due" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Due date
                    </label>
                    <input id="ct-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="cadence-input w-full text-xs" />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="ct-est-val" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Estimate (optional)
                    </label>
                    <input
                      id="ct-est-val"
                      type="number"
                      min={0.5}
                      max={160}
                      step={0.5}
                      value={estimateValue}
                      onChange={(e) => setEstimateValue(e.target.value)}
                      placeholder="Not estimated"
                      className="cadence-input w-full text-xs tabular-nums"
                    />
                  </div>
                  <div>
                    <label htmlFor="ct-est-unit" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Unit
                    </label>
                    <select
                      id="ct-est-unit"
                      value={estimateUnit}
                      onChange={(e) => setEstimateUnit(e.target.value as EstimateUnit)}
                      className="cadence-input w-full text-xs"
                    >
                      <option value="hours">Hours</option>
                      <option value="days">Days (8h)</option>
                      <option value="weeks">Weeks (40h)</option>
                    </select>
                  </div>
                </div>

                {roleSlots.length > 0 ? (
                  <div>
                    <p className="text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>Supporting roles</p>
                    <div className="flex flex-wrap gap-3 text-xs">
                      {roleSlots
                        .filter((rs) => rs.id !== responsibleRoleId)
                        .map((rs) => {
                          const checked = supportingRoleIds.includes(rs.id);
                          return (
                            <label key={rs.id} className="inline-flex items-center gap-1.5">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setSupportingRoleIds((prev) =>
                                    checked ? prev.filter((id) => id !== rs.id) : [...prev, rs.id]
                                  )
                                }
                              />
                              <span>{rs.name}</span>
                            </label>
                          );
                        })}
                    </div>
                  </div>
                ) : null}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="ct-reviewer" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Reviewer
                    </label>
                    <select
                      id="ct-reviewer"
                      value={reviewerId}
                      onChange={(e) => {
                        const next = e.target.value;
                        setReviewerId(next);
                        if (next && qaOwnerId === next) {
                          setQaOwnerId('');
                          setConflictNote('Cleared QA Owner so Review and QA remain distinct.');
                        } else {
                          setConflictNote(null);
                        }
                      }}
                      className="cadence-input w-full text-xs"
                    >
                      <option value="">Assign later</option>
                      {eligibleReviewerOptions.map((pm) => (
                        <option key={pm.memberId} value={pm.memberId}>{formatApprovalCandidateLabel(pm.member.displayName, pm.projectRole, pm.roleSlots.map(slot => slot.name))}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="ct-qa" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      QA Owner
                    </label>
                    <select id="ct-qa" value={qaOwnerId} onChange={(e) => setQaOwnerId(e.target.value)} className="cadence-input w-full text-xs">
                      <option value="">Assign later</option>
                      {eligibleQaOptions.map((pm) => (
                        <option key={pm.memberId} value={pm.memberId}>{formatApprovalCandidateLabel(pm.member.displayName, pm.projectRole, pm.roleSlots.map(slot => slot.name))}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {projectTasks.length > 0 ? (
                  <div>
                    <label htmlFor="ct-dep" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Depends on task (optional)
                    </label>
                    <select
                      id="ct-dep"
                      value={dependsOnTaskIds[0] ?? ''}
                      onChange={(e) => setDependsOnTaskIds(e.target.value ? [e.target.value] : [])}
                      className="cadence-input w-full text-xs"
                    >
                      <option value="">None</option>
                      {projectTasks.map((pt) => (
                        <option key={pt.id} value={pt.id}>{pt.key}: {pt.title}</option>
                      ))}
                    </select>
                  </div>
                ) : null}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="ct-link-label" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Evidence label (optional)
                    </label>
                    <input id="ct-link-label" value={linkLabel} onChange={(e) => setLinkLabel(e.target.value)} placeholder="Spec or PR title" className="cadence-input w-full text-xs" />
                  </div>
                  <div>
                    <label htmlFor="ct-link-url" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Evidence URL
                    </label>
                    <input id="ct-link-url" type="url" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://..." className="cadence-input w-full text-xs" />
                  </div>
                </div>

                {conflictNote ? (
                  <p className="text-[11px]" style={{ color: 'var(--status-warn-text)' }}>{conflictNote}</p>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2" style={{ borderTop: '1px solid var(--border-default)' }}>
            <button type="button" onClick={onClose} className="cadence-btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={submitting || !projectId} className="cadence-btn-primary">
              {submitting ? 'Creating...' : 'Create Task'}
            </button>
          </div>
        </form>
      )}
    </ModalDialog>
  );
}
