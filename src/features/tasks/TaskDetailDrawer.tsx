'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import { isEligibleProjectApprover } from '@/domain/permissions';
import { getTaskSignoffs, type SignoffRecord } from '@/domain/task-signoffs';
import { useRouter } from 'next/navigation';
import { eligibleCoverageApprovers, formatApprovalCandidateLabel, pendingCoverageRequest } from '@/domain/task-coverage';
import { formatEstimate, fromEstimatedHours, toEstimatedHours } from '@/domain/phases';
import {
  EVIDENCE_KIND_LABELS,
  TASK_STATUS_LABELS,
  type EstimateUnit,
  type ProjectPhaseSummary,
  type ProjectRoleSlot,
  type TaskDetail,
  type TaskListItem,
  type TaskPriority,
  type TaskStatus,
  type WorkspaceMember,
} from '@/domain/types';
import { apiRequest, formatRelativeTime, formatShortDate } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { BlockedBadge, PriorityBadge, StatusBadge } from '@/components/ui/Badges';
import { CheckIcon, ChevronDownIcon } from '@/components/ui/Icons';
import { SlideOverDrawer } from '@/components/ui/SlideOverDrawer';
import { ErrorState, LoadingState } from '@/components/ui/StateViews';
import { TaskExtensionRequests } from '@/features/tasks/TaskExtensionRequests';
import { GitHubEvidenceStatus } from '@/features/integrations/GitHubEvidenceStatus';

import { TaskCanvasPanel } from '@/features/canvas/TaskCanvasPanel';

type DrawerTab = 'overview' | 'dependencies' | 'evidence' | 'history' | 'canvas';

function getPrimaryTargets(status: TaskStatus): TaskStatus[] {
  switch (status) {
    case 'backlog':
    case 'ready':
      return ['in_progress'];
    case 'in_progress':
      return ['review'];
    case 'review':
      return ['qa', 'in_progress'];
    case 'qa':
      return ['done', 'in_progress'];
    case 'done':
      return [];
  }
}

function getPrimaryLabel(status: TaskStatus, target: TaskStatus, fallback: string): string {
  if (status === 'review' && target === 'in_progress') return 'Request Changes';
  if (status === 'qa' && target === 'done') return 'Pass QA';
  if (status === 'qa' && target === 'in_progress') return 'Reject QA';
  return fallback;
}

function isVerificationDecision(status: TaskStatus, target: TaskStatus) {
  return (status === 'review' && target === 'qa') || (status === 'qa' && target === 'done');
}

function SignoffSummary({ title, record, empty }: { title: string; record: SignoffRecord | null; empty: string }) {
  return (
    <div>
      <p className="font-medium mb-1" style={{ color: 'var(--ink-primary)' }}>{title}</p>
      {record ? (
        <div className="space-y-1" style={{ color: 'var(--ink-secondary)' }}>
          <p className="flex flex-wrap items-baseline gap-x-2">
            <strong>{record.actorName}</strong>
            <time dateTime={record.createdAt} title={new Date(record.createdAt).toLocaleString()} style={{ color: 'var(--ink-muted)' }}>
              {new Date(record.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
            </time>
          </p>
          <p className="whitespace-pre-wrap wrap-break-word">{record.result || 'Decision recorded without a verification result (legacy record).'}</p>
        </div>
      ) : <p style={{ color: 'var(--ink-muted)' }}>{empty}</p>}
    </div>
  );
}

export function TaskDetailDrawer({ taskId, onClose }: { taskId: string | null; onClose: () => void }) {
  const router = useRouter();
  const { session, notifyDataChanged, openTask, openTaskFocusSection } = useSession();
  const actorId = session?.actor?.id ?? null;

  const [task, setTask] = useState<TaskDetail | null>(null);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [allTasks, setAllTasks] = useState<TaskListItem[]>([]);
  const [loading, setLoading] = useState(Boolean(taskId));
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [handoffComplete, setHandoffComplete] = useState(false);
  const [activeTab, setActiveTab] = useState<DrawerTab>('overview');
  const appliedFocus = useRef<string | null>(null);

  // Edit metadata form
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editCriteria, setEditCriteria] = useState('');
  const [editPriority, setEditPriority] = useState<TaskPriority>('medium');
  const [editHours, setEditHours] = useState('');
  const [editEstimateUnit, setEditEstimateUnit] = useState<EstimateUnit>('hours');
  const [editPhaseId, setEditPhaseId] = useState('');
  const [editRoleSlotId, setEditRoleSlotId] = useState('');
  const [projectPhases, setProjectPhases] = useState<ProjectPhaseSummary[]>([]);
  const [roleSlots, setRoleSlots] = useState<ProjectRoleSlot[]>([]);
  const [editDueDate, setEditDueDate] = useState('');
  const [editOwner, setEditOwner] = useState('');
  const [editReviewer, setEditReviewer] = useState('');
  const [editQa, setEditQa] = useState('');
  const [editConflictNote, setEditConflictNote] = useState<string | null>(null);

  // Contextual actions & reason/submission/override prompt
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [pendingReasonTransition, setPendingReasonTransition] = useState<{
    targetStatus: TaskStatus;
    label: string;
    isDependencyOverride?: boolean;
    requiresSubmissionSummary?: boolean;
    blockingKeys?: string[];
  } | null>(null);
  const [transitionNote, setTransitionNote] = useState('');
  const [verificationDraft, setVerificationDraft] = useState({ key: '', checked: [false, false, false], note: '' });
  const [submissionSummary, setSubmissionSummary] = useState('');
  const [submitLinkLabel, setSubmitLinkLabel] = useState('');
  const [submitLinkUrl, setSubmitLinkUrl] = useState('');
  const [overrideConfirmed, setOverrideConfirmed] = useState(false);
  const [coverageRequestNote, setCoverageRequestNote] = useState('');
  const [showCoverageRequest, setShowCoverageRequest] = useState(false);

  // Inline prerequisite assignment
  const [quickOwnerId, setQuickOwnerId] = useState('');
  const [quickReviewerId, setQuickReviewerId] = useState('');
  const [quickQaId, setQuickQaId] = useState('');

  // Blocker form
  const [showBlockerForm, setShowBlockerForm] = useState(false);
  const [blockerReason, setBlockerReason] = useState('');
  const [blockerOwnerId, setBlockerOwnerId] = useState('');
  const [blockerNextAction, setBlockerNextAction] = useState('');
  const [resolutionNote, setResolutionNote] = useState('');

  // Dependencies form
  const [newPrereqId, setNewPrereqId] = useState('');

  // Evidence link form
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('');

  // Check-in form
  const [checkinSummary, setCheckinSummary] = useState('');
  const [checkinNext, setCheckinNext] = useState('');
  const [checkinUrl, setCheckinUrl] = useState('');

  const [busy, setBusy] = useState(false);

  const hydrateFromDetail = (detail: TaskDetail, teamMembers: WorkspaceMember[]) => {
    setEditTitle(detail.title);
    setEditDescription(detail.description);
    setEditCriteria(detail.acceptanceCriteria);
    setEditPriority(detail.priority);
    setEditEstimateUnit(detail.estimateUnit);
    const converted = fromEstimatedHours(detail.estimatedHours, detail.estimateUnit);
    setEditHours(converted !== null ? String(converted) : '');
    setEditPhaseId(detail.phaseId ?? '');
    setEditRoleSlotId(detail.responsibleRoleId ?? '');
    setEditDueDate(detail.dueDate ?? '');
    setEditOwner(detail.primaryOwnerId ?? '');
    setEditReviewer(detail.reviewerId ?? '');
    setEditQa(detail.qaOwnerId ?? '');
    setEditConflictNote(null);
    setBlockerReason(detail.blockerReason ?? '');
    setBlockerOwnerId(detail.blockerOwnerId ?? detail.primaryOwnerId ?? teamMembers[0]?.id ?? '');
    setBlockerNextAction(detail.blockerNextAction ?? '');
    setQuickOwnerId('');
    setQuickReviewerId('');
    setQuickQaId('');
  };

  const load = useCallback(async () => {
    if (!taskId) return;
    setLoading(true);
    setError(null);
    setActionError(null);
    try {
      const [detail, team, tasksList] = await Promise.all([
        apiRequest<TaskDetail>(`/api/tasks/${taskId}`),
        apiRequest<{ members: WorkspaceMember[] }>('/api/team?view=members'),
        apiRequest<TaskListItem[]>('/api/tasks'),
      ]);
      const [phasesList, slotsList] = await Promise.all([
        apiRequest<ProjectPhaseSummary[]>(`/api/projects/${detail.projectId}/phases`).catch(() => []),
        apiRequest<ProjectRoleSlot[]>(`/api/projects/${detail.projectId}/roles`).catch(() => []),
      ]);
      const nonViewers = team.members.filter((m) => m.workspaceRole !== 'viewer');
      setTask(detail);
      setMembers(nonViewers);
      setAllTasks(tasksList);
      setProjectPhases(phasesList);
      setRoleSlots(slotsList);
      hydrateFromDetail(detail, nonViewers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load task details.');
    } finally {
      setLoading(false);
    }
  }, [taskId]);

  useEffect(() => {
    if (!taskId) return;
    let active = true;
    Promise.all([
      apiRequest<TaskDetail>(`/api/tasks/${taskId}`),
      apiRequest<{ members: WorkspaceMember[] }>('/api/team?view=members'),
      apiRequest<TaskListItem[]>('/api/tasks'),
    ])
      .then(async ([detail, team, tasksList]) => {
        if (!active) return;
        const [phasesList, slotsList] = await Promise.all([
          apiRequest<ProjectPhaseSummary[]>(`/api/projects/${detail.projectId}/phases`).catch(() => []),
          apiRequest<ProjectRoleSlot[]>(`/api/projects/${detail.projectId}/roles`).catch(() => []),
        ]);
        if (!active) return;
        const nonViewers = team.members.filter((m) => m.workspaceRole !== 'viewer');
        setActiveTab('overview');
        setEditing(false);
        setShowBlockerForm(false);
        setMoreMenuOpen(false);
        setPendingReasonTransition(null);
        setTransitionNote('');
        setActionSuccess(null);
        setActionError(null);
        setError(null);
        setTask(detail);
        setMembers(nonViewers);
        setAllTasks(tasksList);
        setProjectPhases(phasesList);
        setRoleSlots(slotsList);
        hydrateFromDetail(detail, nonViewers);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load task details.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [taskId]);

  useEffect(() => {
    if (!task || !openTaskFocusSection) {
      appliedFocus.current = null;
      return;
    }
    const focusKey = `${task.id}:${openTaskFocusSection}`;
    if (appliedFocus.current === focusKey) return;
    const frame = requestAnimationFrame(() => {
      appliedFocus.current = focusKey;
      if (openTaskFocusSection === 'dependencies') {
        setActiveTab('dependencies');
      } else {
        setActiveTab('overview');
        if (openTaskFocusSection === 'extensions') {
          requestAnimationFrame(() => {
            document.getElementById('task-extension-requests')?.scrollIntoView({ block: 'start' });
          });
        } else if (openTaskFocusSection === 'gates') {
          const panel = document.getElementById('task-coverage-section') ?? document.getElementById('task-next-action');
          panel?.scrollIntoView({ block: 'start' });
          const control = panel?.querySelector<HTMLElement>('select:not(:disabled)') ?? panel;
          control?.focus({ preventScroll: true });
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [task, openTaskFocusSection]);

  useEffect(() => {
    if (!editing && !showBlockerForm) return;
    const frame = requestAnimationFrame(() => {
      const field = document.getElementById(editing ? 'ed-title' : 'blk-reason');
      field?.scrollIntoView({ block: 'center' });
      field?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [editing, showBlockerForm]);
  const supporterIds = useMemo(() => new Set(task?.supporters.map((s) => s.id) ?? []), [task]);

  const eligibleReviewersForEdit = useMemo(() => {
    if (!task) return [];
    return task.projectMembers.filter((pm) => {
      if (!isEligibleProjectApprover(pm.workspaceRole, pm.projectRole)) return false;
      if (editOwner && pm.id === editOwner) return false;
      if (supporterIds.has(pm.id)) return false;
      return true;
    });
  }, [task, editOwner, supporterIds]);

  const eligibleQaForEdit = useMemo(() => {
    if (!task) return [];
    return task.projectMembers.filter((pm) => {
      if (!isEligibleProjectApprover(pm.workspaceRole, pm.projectRole)) return false;
      if (editOwner && pm.id === editOwner) return false;
      if (editReviewer && pm.id === editReviewer) return false;
      if (supporterIds.has(pm.id)) return false;
      return true;
    });
  }, [task, editOwner, editReviewer, supporterIds]);

  const eligibleReviewersForQuickAssign = useMemo(
    () => task ? eligibleCoverageApprovers(task, task.qaOwnerId ?? quickQaId) : [],
    [task, quickQaId]
  );
  const eligibleQaForQuickAssign = useMemo(
    () => task ? eligibleCoverageApprovers(task, task.reviewerId ?? quickReviewerId) : [],
    [task, quickReviewerId]
  );
  const runAction = async (fn: () => Promise<unknown>, successMessage: string, handoff = false) => {
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const result = await fn();
      if (result && typeof result === 'object' && 'allowedTransitions' in result && 'permissions' in result) {
        const detail = result as TaskDetail;
        setTask(detail);
        hydrateFromDetail(detail, members);
      } else {
        await load();
      }
      notifyDataChanged();
      setActionSuccess(successMessage);
      setHandoffComplete(handoff);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMetadata = (e: FormEvent) => {
    e.preventDefault();
    if (!task) return;
    void runAction(async () => {
      const rawEst = editHours.trim() === '' ? null : Number(editHours);
      const payload: Record<string, unknown> = {
        title: editTitle,
        description: editDescription,
        acceptanceCriteria: editCriteria,
        priority: editPriority,
        phaseId: editPhaseId || null,
        responsibleRoleId: editRoleSlotId || null,
        estimatedHours: toEstimatedHours(rawEst, editEstimateUnit),
        estimateUnit: editEstimateUnit,
      };
      if (task.permissions.canAssignApprovalGates) {
        payload.dueDate = editDueDate || null;
        payload.primaryOwnerId = editOwner || null;
        payload.reviewerId = editReviewer || null;
        payload.qaOwnerId = editQa || null;
      }
      await apiRequest(`/api/tasks/${task.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setEditing(false);
    }, 'Task details saved.');
  };

  const handleTransitionClick = (opt: TaskDetail['allowedTransitions'][number]) => {
    setMoreMenuOpen(false);
    if (!task || !opt.permitted) return;
    const verificationDecision = isVerificationDecision(task.status, opt.targetStatus);
    if (verificationDecision && !verificationReady) return;
    const label = getPrimaryLabel(task.status, opt.targetStatus, opt.label);
    const needsPrompt = Boolean(
      !verificationDecision && (opt.requiresNote || opt.isDependencyOverride || opt.requiresSubmissionSummary)
    );
    if (needsPrompt) {
      setPendingReasonTransition({
        targetStatus: opt.targetStatus,
        label,
        isDependencyOverride: opt.isDependencyOverride,
        requiresSubmissionSummary: opt.requiresSubmissionSummary,
        blockingKeys: opt.blockingDependencies?.map((d) => d.key),
      });
      setTransitionNote('');
      setSubmissionSummary('');
      setSubmitLinkLabel('');
      setSubmitLinkUrl('');
      setOverrideConfirmed(false);
      return;
    }
    if (!task) return;
    void runAction(async () => {
      return apiRequest<TaskDetail>(`/api/tasks/${task.id}/transition`, {
        method: 'POST',
        body: JSON.stringify({ targetStatus: opt.targetStatus, note: verificationDecision ? 'Verification: ' + verification.note.trim() : '' }),
      });
    }, `Moved task to ${TASK_STATUS_LABELS[opt.targetStatus]}.`, verificationDecision);
  };

  const handleConfirmReasonTransition = (e: FormEvent) => {
    e.preventDefault();
    if (!task || !pendingReasonTransition) return;
    const { targetStatus, isDependencyOverride, requiresSubmissionSummary } = pendingReasonTransition;
    void runAction(async () => {
      const payload: Record<string, unknown> = {
        targetStatus,
        note: transitionNote.trim(),
        allowDependencyOverride: Boolean(isDependencyOverride && overrideConfirmed),
      };
      if (requiresSubmissionSummary) {
        payload.submissionSummary = submissionSummary.trim();
        if (submitLinkLabel.trim() && submitLinkUrl.trim()) {
          payload.evidenceLink = { label: submitLinkLabel.trim(), url: submitLinkUrl.trim() };
        }
      }
      const updated = await apiRequest<TaskDetail>(`/api/tasks/${task.id}/transition`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setPendingReasonTransition(null);
      setTransitionNote('');
      setSubmissionSummary('');
      setSubmitLinkLabel('');
      setSubmitLinkUrl('');
      setOverrideConfirmed(false);
      return updated;
    }, `Moved task to ${TASK_STATUS_LABELS[targetStatus]}.`, targetStatus === 'review' && Boolean(requiresSubmissionSummary));
  };

  const handleRequestCoverage = (e: FormEvent) => {
    e.preventDefault();
    if (!task) return;
    const gate = !task.reviewerId && !task.qaOwnerId ? 'both' : !task.reviewerId ? 'reviewer' : 'qa';
    void runAction(async () => {
      await apiRequest(`/api/tasks/${task.id}/request-coverage`, {
        method: 'POST',
        body: JSON.stringify({ gate, note: coverageRequestNote.trim() }),
      });
      setCoverageRequestNote('');
      setShowCoverageRequest(false);
    }, 'Coverage request sent to project leads.');
  };

  const handleQuickAssignOwner = () => {
    if (!task || !quickOwnerId) return;
    void runAction(
      () =>
        apiRequest(`/api/tasks/${task.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ primaryOwnerId: quickOwnerId }),
        }),
      'Primary owner assigned.'
    );
  };

  const handleQuickAssignCoverage = (e: FormEvent) => {
    e.preventDefault();
    if (!task || !task.permissions.canAssignApprovalGates) return;
    const payload: { reviewerId?: string; qaOwnerId?: string } = {};
    if (!task.reviewerId && eligibleReviewersForQuickAssign.some((m) => m.id === quickReviewerId)) {
      payload.reviewerId = quickReviewerId;
    }
    if (!task.qaOwnerId && eligibleQaForQuickAssign.some((m) => m.id === quickQaId)) {
      payload.qaOwnerId = quickQaId;
    }
    if (!payload.reviewerId && !payload.qaOwnerId) return;
    void runAction(
      () => apiRequest(`/api/tasks/${task.id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
      'Approval coverage saved.'
    );
  };
  const handleFlagBlocker = (e: FormEvent) => {
    e.preventDefault();
    if (!task) return;
    void runAction(async () => {
      await apiRequest(`/api/tasks/${task.id}/blocker`, {
        method: 'PATCH',
        body: JSON.stringify({
          isBlocked: true,
          reason: blockerReason,
          ownerId: blockerOwnerId,
          nextAction: blockerNextAction,
        }),
      });
      setShowBlockerForm(false);
    }, 'Blocker recorded.');
  };

  const handleClearBlocker = () => {
    if (!task) return;
    void runAction(async () => {
      await apiRequest(`/api/tasks/${task.id}/blocker`, {
        method: 'PATCH',
        body: JSON.stringify({ isBlocked: false, resolutionNote }),
      });
      setResolutionNote('');
    }, 'Blocker cleared.');
  };

  const handleAddDependency = (e: FormEvent) => {
    e.preventDefault();
    if (!task || !newPrereqId) return;
    void runAction(async () => {
      await apiRequest(`/api/tasks/${task.id}/dependencies`, {
        method: 'POST',
        body: JSON.stringify({ dependsOnTaskId: newPrereqId }),
      });
      setNewPrereqId('');
    }, 'Prerequisite added.');
  };

  const handleAddLink = (e: FormEvent) => {
    e.preventDefault();
    if (!task) return;
    void runAction(async () => {
      await apiRequest(`/api/tasks/${task.id}/links`, {
        method: 'POST',
        body: JSON.stringify({ label: linkLabel, url: linkUrl }),
      });
      setLinkLabel('');
      setLinkUrl('');
    }, 'Evidence link added.');
  };

  const handleAddCheckin = (e: FormEvent) => {
    e.preventDefault();
    if (!task) return;
    void runAction(async () => {
      await apiRequest(`/api/tasks/${task.id}/checkins`, {
        method: 'POST',
        body: JSON.stringify({
          summary: checkinSummary,
          nextAction: checkinNext,
          evidenceUrl: checkinUrl.trim() || null,
        }),
      });
      setCheckinSummary('');
      setCheckinNext('');
      setCheckinUrl('');
    }, 'Progress update posted.');
  };

  const handleDeleteTask = async () => {
    if (!task) return;
    setMoreMenuOpen(false);
    if (!window.confirm(`Delete ${task.key}? This removes the task permanently.`)) return;
    setBusy(true);
    setActionError(null);
    try {
      await apiRequest(`/api/tasks/${task.id}`, { method: 'DELETE' });
      notifyDataChanged();
      onClose();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to delete task.');
    } finally {
      setBusy(false);
    }
  };

  const memberOptionLabel = (member: WorkspaceMember) => {
    const projectMember = task?.projectMembers.find(candidate => candidate.id === member.id);
    return formatApprovalCandidateLabel(member.displayName, projectMember?.projectRole, projectMember?.roleSlotNames ?? [], projectMember?.title ?? member.title);
  };

  const candidatePrereqs = task
    ? allTasks.filter((t) => t.id !== task.id && !task.dependencies.some((d) => d.taskId === t.id))
    : [];

  const primaryTargets = task ? getPrimaryTargets(task.status) : [];
  const primaryTransitions = task
    ? task.allowedTransitions.filter((t) => primaryTargets.includes(t.targetStatus) && !t.isOverride)
    : [];
  const secondaryTransitions = task
    ? task.allowedTransitions.filter((t) => t.permitted && (!primaryTargets.includes(t.targetStatus) || t.isOverride))
    : [];

  const waitingFor = task?.status === 'review' ? task.reviewer : task?.status === 'qa' ? task.qaOwner : task?.primaryOwner;
  const waitingForOther = Boolean(task && task.status !== 'done' && waitingFor && waitingFor.id !== actorId);
  const waitingMessage = task?.status === 'review' ? `Waiting for ${waitingFor?.displayName} to review` : task?.status === 'qa' ? `Waiting for ${waitingFor?.displayName} to verify QA` : task?.status === 'in_progress' ? `Waiting for ${waitingFor?.displayName} to submit for review` : `Waiting for ${waitingFor?.displayName} to start`;

  const openBlockingDeps = task ? task.dependencies.filter((d) => d.status !== 'done') : [];
  const signoffs = task ? getTaskSignoffs(task) : null;
  const historyEvents = task ? Array.from(new Map([...task.activity, ...(task.workflowActivity ?? [])].map((event) => [event.id, event])).values()).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)) : [];
  const latestSubmission = signoffs?.submission ?? null;
  const verificationKey = JSON.stringify([task?.id, task?.status, task?.updatedAt, task?.acceptanceCriteria, latestSubmission?.id, task?.links.map((link) => [link.id, link.url])]);
  const verification = verificationDraft.key === verificationKey
    ? verificationDraft
    : { key: verificationKey, checked: [false, false, false], note: '' };
  const verificationReady = verification.checked.every(Boolean) && verification.note.trim().length >= 4 &&
    (!task?.projectRequireReviewEvidence || Boolean(task.links.length));
  const canVerify = Boolean(task && primaryTransitions.some((opt) => opt.permitted && isVerificationDecision(task.status, opt.targetStatus)));
  const verificationLabels = [
    task?.acceptanceCriteria ? 'I checked the work against its acceptance criteria.' : 'I checked the task description; no acceptance criteria are specified.',
    task?.links.length ? 'I inspected the submission and linked evidence.' : 'I verified the work directly; there are no evidence links.',
    task?.status === 'qa' ? 'I ran the applicable acceptance checks and confirmed the results.' : 'I independently reviewed the implementation and found no changes required.',
  ];
  const missingAnyGate = Boolean(task && task.status !== 'done' && (!task.reviewerId || !task.qaOwnerId));
  const coverageRequest = task ? pendingCoverageRequest(task) : null;
  const missingOwnerPrerequisite =
    (task?.status === 'backlog' || task?.status === 'ready') && !task.primaryOwnerId;

  return (
    <SlideOverDrawer
      open={Boolean(taskId)}
      onClose={onClose}
      title={task ? task.title : 'Task Details'}
      subtitle={task ? `${task.key} · ${task.projectName}` : undefined}
      headerBadge={
        task ? (
          <div className="flex items-center gap-1.5 flex-wrap">
            <StatusBadge status={task.status} />
            <PriorityBadge priority={task.priority} />
            {task.isBlocked ? <BlockedBadge /> : null}
          </div>
        ) : undefined
      }
    >
      {loading && !task ? (
        <LoadingState label="Loading task details..." />
      ) : error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : task ? (
        <div className="space-y-4">
          {actionError ? (
            <div
              className="p-3 rounded text-xs"
              role="alert"
              style={{
                backgroundColor: 'var(--status-danger-bg)',
                border: '1px solid var(--status-danger-border)',
                color: 'var(--status-danger-text)',
              }}
            >
              {actionError}
            </div>
          ) : null}
          {actionSuccess ? (
            <div
              className="p-2.5 rounded text-xs"
              role="status"
              style={{
                backgroundColor: 'var(--status-ok-bg)',
                border: '1px solid var(--status-ok-border)',
                color: 'var(--status-ok-text)',
              }}
            >
              {actionSuccess}
              {handoffComplete ? (
                <button type="button" onClick={() => { onClose(); router.push('/my-work'); router.refresh(); }}
                  className="cadence-btn-secondary text-xs mt-2 block">
                  Return to My Work
                </button>
              ) : null}
            </div>
          ) : null}

          {/* 4. Guided Next Action */}
          <section id="task-next-action" tabIndex={-1} className="p-4 rounded space-y-3" style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }}>
            <h3 className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>Next action</h3>

            {/* 1. Prominent blocker callout */}
            {task.isBlocked ? (
              <section
                className="p-4 rounded space-y-2"
                style={{
                  backgroundColor: 'var(--status-danger-bg)',
                  border: '1px solid var(--status-danger-border)',
                  color: 'var(--status-danger-text)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold">Blocked</h3>
                  <span className="text-[11px] tabular-nums">
                    Owner: {task.blockerOwner?.displayName ?? 'Unassigned'}
                  </span>
                </div>
                <p className="text-xs">{task.blockerReason}</p>
                <p className="text-xs font-medium">Next action: {task.blockerNextAction}</p>
                {task.permissions.canManageBlocker ? (
                  <div className="pt-2 flex flex-wrap gap-2 items-center">
                    <input
                      type="text"
                      value={resolutionNote}
                      onChange={(e) => setResolutionNote(e.target.value)}
                      placeholder="Optional resolution note"
                      className="cadence-input text-xs flex-1 min-w-40"
                      aria-label="Blocker resolution note"
                    />
                    <button type="button" disabled={busy} onClick={handleClearBlocker} className="cadence-btn-secondary text-xs">
                      Clear blocker
                    </button>
                  </div>
                ) : null}
              </section>
            ) : null}

            {/* 1b. Open prerequisite warning */}
            {openBlockingDeps.length > 0 && task.status !== 'done' ? (
              <section
                className="p-3.5 rounded space-y-2 text-xs"
                style={{
                  backgroundColor: 'var(--status-warn-bg)',
                  border: '1px solid var(--status-warn-border)',
                  color: 'var(--status-warn-text)',
                }}
              >
                <p className="font-semibold">
                  Waiting on {openBlockingDeps.length} open prerequisite task{openBlockingDeps.length === 1 ? '' : 's'}
                </p>
                <ul className="space-y-1">
                  {openBlockingDeps.map((dep) => (
                    <li key={dep.taskId} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <button
                        type="button"
                        onClick={() => openTask(dep.taskId)}
                        className="tabular-nums font-semibold underline"
                        style={{ color: 'var(--accent-text)' }}
                      >
                        {dep.key}
                      </button>
                      <span style={{ color: 'var(--ink-primary)' }}>{dep.title}</span>
                      <span>({TASK_STATUS_LABELS[dep.status]}{dep.primaryOwnerName ? `, ${dep.primaryOwnerName}` : ''})</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {/* Inline prerequisite guidance: missing primary owner */}
            {missingOwnerPrerequisite ? (
              <div
                className="p-3 rounded text-xs space-y-2"
                style={{
                  backgroundColor: 'var(--status-warn-bg)',
                  border: '1px solid var(--status-warn-border)',
                  color: 'var(--status-warn-text)',
                }}
              >
                <p className="font-medium">
                  Assign a primary owner before starting work on this task.
                </p>
                {task.permissions.canAssignApprovalGates ? (
                  <div className="flex flex-wrap gap-2">
                    <select
                      aria-label="Select primary owner"
                      value={quickOwnerId}
                      onChange={(e) => setQuickOwnerId(e.target.value)}
                      className="cadence-input text-xs flex-1 min-w-44 py-1 min-h-8.5"
                    >
                      <option value="">Choose teammate...</option>
                      {members.map((m) => (
                        <option key={m.id} value={m.id}>{memberOptionLabel(m)}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy || !quickOwnerId}
                      onClick={handleQuickAssignOwner}
                      className="cadence-btn-primary text-xs py-1 min-h-8.5"
                    >
                      Assign Owner
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {missingAnyGate ? (
              <section
                id="task-coverage-section"
                tabIndex={-1}
                aria-labelledby="task-coverage-heading"
                className="p-3 space-y-3 rounded text-sm min-w-0"
                style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-strong)' }}
              >
                <div>
                  <h4 id="task-coverage-heading" className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {task.permissions.canAssignApprovalGates ? 'Assign approval coverage' : 'Approval coverage needed'}
                  </h4>
                  <p className="text-xs mt-1" style={{ color: 'var(--ink-secondary)' }}>
                    Missing {!task.reviewerId && !task.qaOwnerId ? 'reviewer and QA owner' : !task.reviewerId ? 'reviewer' : 'QA owner'}.
                    {' '}Review and QA must be performed by independent teammates.
                  </p>
                </div>
                {coverageRequest ? (
                  <div className="space-y-1 text-xs border-l-2 pl-3 wrap-break-word" style={{ borderColor: 'var(--status-info-border)', color: 'var(--ink-secondary)' }}>
                    <p className="font-semibold" style={{ color: 'var(--status-info-text)' }}>Coverage requested <span className="font-normal">{formatRelativeTime(coverageRequest.createdAt)}</span></p>
                    <p>{coverageRequest.summary}</p>
                  </div>
                ) : null}
                {task.permissions.canAssignApprovalGates ? (
                  <form onSubmit={handleQuickAssignCoverage} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="min-w-0">
                                                {task.reviewerId ? (
                          <p className="text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>Reviewer</p>
                        ) : (
                          <label htmlFor="quick-reviewer" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>Reviewer</label>
                        )}
                        {task.reviewerId ? (
                          <p className="text-sm wrap-break-word">{task.reviewer?.displayName ?? 'Assigned'}</p>
                        ) : (
                          <>
                            <select
                              id="quick-reviewer"
                              value={quickReviewerId}
                              disabled={busy || eligibleReviewersForQuickAssign.length === 0}
                              onChange={(e) => setQuickReviewerId(e.target.value)}
                              className="cadence-input w-full min-w-0 text-sm cadence-tap-target"
                            >
                              <option value="">Choose reviewer...</option>
                              {eligibleReviewersForQuickAssign.map((member) => (
                                <option key={member.id} value={member.id}>{formatApprovalCandidateLabel(member.displayName, member.projectRole, member.roleSlotNames, member.title)}</option>
                              ))}
                            </select>
                            {eligibleReviewersForQuickAssign.length === 0 ? (
                              <p className="text-xs mt-1" style={{ color: 'var(--ink-muted)' }}>No independent reviewer available. Add another eligible project member in Responsibilities.</p>
                            ) : null}
                          </>
                        )}
                      </div>
                      <div className="min-w-0">
                                                {task.qaOwnerId ? (
                          <p className="text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>QA owner</p>
                        ) : (
                          <label htmlFor="quick-qa" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>QA owner</label>
                        )}
                        {task.qaOwnerId ? (
                          <p className="text-sm wrap-break-word">{task.qaOwner?.displayName ?? 'Assigned'}</p>
                        ) : (
                          <>
                            <select
                              id="quick-qa"
                              value={quickQaId}
                              disabled={busy || eligibleQaForQuickAssign.length === 0}
                              onChange={(e) => setQuickQaId(e.target.value)}
                              className="cadence-input w-full min-w-0 text-sm cadence-tap-target"
                            >
                              <option value="">Choose QA owner...</option>
                              {eligibleQaForQuickAssign.map((member) => (
                                <option key={member.id} value={member.id}>{formatApprovalCandidateLabel(member.displayName, member.projectRole, member.roleSlotNames, member.title)}</option>
                              ))}
                            </select>
                            {eligibleQaForQuickAssign.length === 0 ? (
                              <p className="text-xs mt-1" style={{ color: 'var(--ink-muted)' }}>No independent QA owner available. Choose a different reviewer or add another eligible member.</p>
                            ) : null}
                          </>
                        )}
                      </div>
                    </div>
                    <button type="submit" disabled={busy || (!quickReviewerId && !quickQaId)} className="cadence-btn-primary text-xs cadence-tap-target">
                      {busy ? 'Saving...' : 'Save coverage'}
                    </button>
                    <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>You can save one assignment now and add the other later.</p>
                  </form>
                ) : (
                  <>
                    <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                      {coverageRequest ? 'Waiting for a project lead to assign coverage.' : 'A project lead or workspace manager can assign coverage.'}
                    </p>
                    {!coverageRequest && task.permissions.canEdit ? (
                      <>
                        <button type="button" aria-expanded={showCoverageRequest} onClick={() => setShowCoverageRequest((v) => !v)} className="cadence-btn-secondary text-xs cadence-tap-target">
                          {showCoverageRequest ? 'Cancel request' : 'Request coverage'}
                        </button>
                        {showCoverageRequest ? (
                          <form onSubmit={handleRequestCoverage} className="space-y-2">
                            <label htmlFor="coverage-request-note" className="block text-xs font-medium" style={{ color: 'var(--ink-secondary)' }}>
                              Note for the lead (optional)
                            </label>
                            <input
                              id="coverage-request-note"
                              value={coverageRequestNote}
                              onChange={(e) => setCoverageRequestNote(e.target.value)}
                              placeholder="Why do you need coverage?"
                              className="cadence-input w-full text-sm"
                            />
                            <button type="submit" disabled={busy} className="cadence-btn-primary text-xs cadence-tap-target">
                              {busy ? 'Sending...' : 'Send request'}
                            </button>
                          </form>
                        ) : null}
                      </>
                    ) : null}
                  </>
                )}
              </section>
            ) : null}
            {(task.status === 'review' || task.status === 'qa') ? (
              <section className="space-y-3 text-xs p-3 rounded" style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-default)' }}>
                <h4 className="font-semibold text-sm" style={{ color: 'var(--ink-primary)' }}>
                  {task.status === 'qa' ? 'QA verification' : 'Review submission'}
                </h4>
                <div>
                  <p className="font-medium mb-1" style={{ color: 'var(--ink-primary)' }}>Acceptance criteria</p>
                  <p className="whitespace-pre-wrap wrap-break-word" style={{ color: 'var(--ink-secondary)' }}>
                    {task.acceptanceCriteria || 'No acceptance criteria recorded.'}
                  </p>
                </div>
                <SignoffSummary title="Developer submission" record={latestSubmission} empty="No submission recorded for this cycle." />
                {task.status === 'qa' ? (
                  <SignoffSummary title="Reviewer verification" record={signoffs?.review ?? null}
                    empty="No reviewer approval recorded for this cycle. A previous approval does not establish a current sign-off." />
                ) : null}
                {Boolean(signoffs?.historicalDecisionCount) ? (
                  <button type="button" className="underline text-xs" style={{ color: 'var(--accent-text)' }}
                    onClick={() => setActiveTab('history')}>Previous-cycle decisions are available in History</button>
                ) : null}
                <div>
                  <p className="font-medium mb-1" style={{ color: 'var(--ink-primary)' }}>Evidence ({task.links.length})</p>
                  {task.links.length ? (
                    <ul className="space-y-1">
                      {task.links.map((link) => (
                        <li key={link.id}>
                          <a href={link.url} target="_blank" rel="noreferrer" className="underline font-medium wrap-break-word" style={{ color: 'var(--accent-text)' }}>{link.label}</a>
                          <span className="ml-1.5" style={{ color: 'var(--ink-muted)' }}>({EVIDENCE_KIND_LABELS[link.kind]})</span>
                        </li>
                      ))}
                    </ul>
                  ) : <p style={{ color: task.projectRequireReviewEvidence ? 'var(--status-warn-text)' : 'var(--ink-muted)' }}>
                    {task.projectRequireReviewEvidence ? 'Evidence is required by this project. Attach evidence before approving.' : 'No evidence attached. This project allows direct verification.'}
                  </p>}
                </div>
                <GitHubEvidenceStatus taskId={task.id} links={task.links} />
                {canVerify ? (
                  <fieldset className="space-y-2 pt-3" style={{ borderTop: '1px solid var(--border-default)' }}>
                    <legend className="font-semibold pr-2" style={{ color: 'var(--ink-primary)' }}>Verification checklist</legend>
                    {verificationLabels.map((label, index) => (
                      <label key={index} className="flex items-start gap-2 cursor-pointer leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                        <input type="checkbox" className="mt-0.5 shrink-0" checked={verification.checked[index]} disabled={busy}
                          onChange={(event) => setVerificationDraft({ ...verification, checked: verification.checked.map((value, i) => i === index ? event.target.checked : value) })} />
                        <span>{label}</span>
                      </label>
                    ))}
                    <label className="block font-medium" style={{ color: 'var(--ink-primary)' }}>
                      Verification result (required)
                      <textarea rows={2} maxLength={380} className="cadence-input w-full mt-1 text-sm" value={verification.note} disabled={busy}
                        onChange={(event) => setVerificationDraft({ ...verification, note: event.target.value })}
                        placeholder={task.status === 'qa' ? 'What did you test? What was the result?' : 'What did you review? What was the result?'} />
                    </label>
                    <p style={{ color: 'var(--ink-muted)' }}>Check every item and record your result to approve. You can request changes or reject without completing this checklist.</p>
                  </fieldset>
                ) : null}
              </section>
            ) : null}
            {task.status === 'done' ? (
              <section className="space-y-3 text-xs p-3 rounded" style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-default)' }}>
                <h4 className="font-semibold text-sm" style={{ color: 'var(--ink-primary)' }}>Current completion sign-offs</h4>
                <div className="grid gap-3 sm:grid-cols-2">
                  <SignoffSummary title="Reviewer approval" record={signoffs?.review ?? null} empty="No approval recorded for this completion cycle." />
                  <SignoffSummary title="QA passed" record={signoffs?.qa ?? null} empty="No QA decision recorded for this completion cycle." />
                </div>
                {Boolean(signoffs?.historicalDecisionCount) ? (
                  <button type="button" className="underline text-xs" style={{ color: 'var(--accent-text)' }}
                    onClick={() => setActiveTab('history')}>View previous-cycle decisions in History</button>
                ) : null}
              </section>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                {task.status === 'done' ? (
                  <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--status-ok-text)' }}>
                    <CheckIcon className="w-4 h-4 shrink-0" />
                    <span>Completed.</span>
                  </div>
                ) : waitingForOther && primaryTransitions.every((opt) => !opt.permitted) ? (
                  <p className="text-sm font-medium" style={{ color: 'var(--ink-secondary)' }}>{waitingMessage}.</p>
                ) : (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {primaryTransitions.filter((opt) => opt.permitted).map((opt) => (
                        <button
                          key={opt.targetStatus}
                          type="button"
                          disabled={busy || (isVerificationDecision(task.status, opt.targetStatus) && !verificationReady)}
                          onClick={() => handleTransitionClick(opt)}
                          className={opt.requiresNote && !opt.isDependencyOverride && !opt.requiresSubmissionSummary ? 'cadence-btn-danger text-xs' : 'cadence-btn-primary text-xs'}
                        >
                          {opt.isDependencyOverride
                            ? `${getPrimaryLabel(task.status, opt.targetStatus, opt.label)} (override)`
                            : getPrimaryLabel(task.status, opt.targetStatus, opt.label)}
                        </button>
                      ))}
                    </div>
                    {primaryTransitions.filter((opt) => opt.permitted).length === 0
                      ? [...new Set(primaryTransitions.filter((opt) => !opt.permitted && opt.denialReason).map((opt) => opt.denialReason!))]
                          .slice(0, 1)
                          .map((reason) => (
                            <p key={reason} className="text-xs" style={{ color: 'var(--ink-muted)' }}>{reason}</p>
                          ))
                      : null}
                  </div>
                )}
              </div>
              {secondaryTransitions.length > 0 || task.permissions.canEdit || task.permissions.canManageBlocker || task.permissions.canDelete ? (<div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setMoreMenuOpen((v) => !v)}
                  className="cadence-btn-secondary text-xs py-1 min-h-8.5"
                  aria-expanded={moreMenuOpen}
                >
                  <span>More actions</span>
                  <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform ${moreMenuOpen ? 'rotate-180' : ''}`} />
                </button>

                {moreMenuOpen ? (
                  <div
                    className="absolute right-0 top-full mt-1 w-56 rounded-md p-1.5 z-20 space-y-0.5"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      border: '1px solid var(--border-strong)',
                      boxShadow: 'var(--shadow-overlay)',
                    }}
                  >
                    {secondaryTransitions.map((opt) => (
                      <button
                        key={opt.targetStatus}
                        type="button"
                        disabled={busy || !opt.permitted}
                        title={opt.denialReason ?? undefined}
                        onClick={() => handleTransitionClick(opt)}
                        className="w-full text-left px-2.5 py-2 text-xs rounded hover:bg-(--bg-hover) disabled:opacity-50"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {opt.label}
                      </button>
                    ))}
                    {!task.isBlocked && task.permissions.canManageBlocker ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          setActiveTab('overview');
                          setShowBlockerForm(true);
                        }}
                        className="w-full text-left px-2.5 py-2 text-xs rounded hover:bg-(--bg-hover)"
                        style={{ color: 'var(--status-danger-text)' }}
                      >
                        Flag as blocked
                      </button>
                    ) : null}
                    {task.permissions.canEdit ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          setActiveTab('overview');
                          setEditing(true);
                        }}
                        className="w-full text-left px-2.5 py-2 text-xs rounded hover:bg-(--bg-hover)"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        Edit details
                      </button>
                    ) : null}
                    {task.permissions.canDelete ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteTask()}
                        className="w-full text-left px-2.5 py-2 text-xs rounded hover:bg-(--bg-hover)"
                        style={{ color: 'var(--status-danger-text)' }}
                      >
                        Delete task
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>) : null}
            </div>

            {pendingReasonTransition ? (
              <form onSubmit={handleConfirmReasonTransition} className="p-3 rounded space-y-2.5" style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-strong)' }}>
                <p className="text-xs font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {pendingReasonTransition.label}
                </p>

                {pendingReasonTransition.isDependencyOverride ? (
                  <div className="p-2.5 rounded text-xs space-y-2" style={{ backgroundColor: 'var(--status-warn-bg)', border: '1px solid var(--status-warn-border)', color: 'var(--status-warn-text)' }}>
                    <p>
                      Open prerequisite(s): <strong>{pendingReasonTransition.blockingKeys?.join(', ')}</strong>. Only parallel preparation can proceed; QA completion remains blocked until prerequisites are Done.
                    </p>
                    <label className="inline-flex items-center gap-2 font-medium">
                      <input
                        type="checkbox"
                        checked={overrideConfirmed}
                        onChange={(e) => setOverrideConfirmed(e.target.checked)}
                      />
                      <span>I confirm this manager override for parallel work.</span>
                    </label>
                  </div>
                ) : null}

                {pendingReasonTransition.requiresSubmissionSummary ? (
                  <div className="space-y-2">
                    <div>
                      <label htmlFor="submission-summary-input" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                        Submission summary (required, min 4 chars)
                      </label>
                      <textarea
                        id="submission-summary-input"
                        required
                        minLength={4}
                        rows={2}
                        value={submissionSummary}
                        onChange={(e) => setSubmissionSummary(e.target.value)}
                        placeholder="Summarize what changed and how the reviewer should verify it."
                        className="cadence-input w-full text-xs"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="min-w-0">
                        <label htmlFor="submission-evidence-label" className="text-xs block mb-1" style={{ color: 'var(--ink-secondary)' }}>Evidence label{task.projectRequireReviewEvidence && task.linkCount === 0 ? ' (required)' : ' (optional)'}</label>
                        <input
                          id="submission-evidence-label"
                          value={submitLinkLabel}
                          onChange={(e) => setSubmitLinkLabel(e.target.value)}
                          placeholder="Pull request or test result"
                          required={(task.projectRequireReviewEvidence && task.linkCount === 0) || Boolean(submitLinkUrl.trim())}
                          className="cadence-input w-full text-xs"
                        />
                      </div>
                      <div className="min-w-0">
                        <label htmlFor="submission-evidence-url" className="text-xs block mb-1" style={{ color: 'var(--ink-secondary)' }}>Evidence URL</label>
                        <input
                          id="submission-evidence-url"
                          type="url"
                          value={submitLinkUrl}
                          onChange={(e) => setSubmitLinkUrl(e.target.value)}
                          placeholder="https://..."
                          required={(task.projectRequireReviewEvidence && task.linkCount === 0) || Boolean(submitLinkLabel.trim())}
                          className="cadence-input w-full text-xs"
                        />
                      </div>
                    </div>
                    {task.projectRequireReviewEvidence && task.linkCount === 0 ? (
                      <p className="text-[11px]" style={{ color: 'var(--status-warn-text)' }}>
                        This project requires at least one evidence link before submitting for Review.
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {(!pendingReasonTransition.requiresSubmissionSummary || pendingReasonTransition.isDependencyOverride) ? (
                  <div>
                    <label htmlFor="reason-input" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      {pendingReasonTransition.isDependencyOverride ? 'Reason for dependency override (required)' : 'Reason (required)'}
                    </label>
                    <textarea
                      id="reason-input"
                      required
                      minLength={4}
                      rows={2}
                      value={transitionNote}
                      onChange={(e) => setTransitionNote(e.target.value)}
                      placeholder="Explain the status change. This reason will be recorded."
                      className="cadence-input w-full text-xs"
                    />
                  </div>
                ) : null}

                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => { setPendingReasonTransition(null); setTransitionNote(''); setSubmissionSummary(''); setOverrideConfirmed(false); }} className="cadence-btn-secondary text-xs">Cancel</button>
                  <button
                    type="submit"
                    disabled={busy || (Boolean(pendingReasonTransition.isDependencyOverride) && !overrideConfirmed)}
                    className="cadence-btn-primary text-xs"
                  >
                    Confirm change
                  </button>
                </div>
              </form>
            ) : null}

          </section>

          {/* Drawer Tabs */}
          <div className="flex gap-1 overflow-x-auto pb-px" style={{ borderBottom: '1px solid var(--border-default)' }} role="tablist">
            {(
              [
                ['overview', 'Overview'],
                ['dependencies', `Dependencies (${task.dependencies.length + task.dependents.length})`],
                ['canvas', 'Canvas'],
                ['evidence', `Evidence (${task.links.length})`],
                ['history', `Updates & History (${task.checkins.length + historyEvents.length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={activeTab === key}
                onClick={() => setActiveTab(key)}
                className="px-3 py-1.5 text-xs font-medium whitespace-nowrap cadence-tap-target"
                style={{
                  color: activeTab === key ? 'var(--accent-text)' : 'var(--ink-secondary)',
                  borderBottom: activeTab === key ? '2px solid var(--accent-fill)' : '2px solid transparent',
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {activeTab === 'overview' ? (
            <div className="space-y-5">
              {/* Blocker flag form (opened from More actions) */}
              {!task.isBlocked && task.permissions.canManageBlocker && showBlockerForm ? (
                <form
                  onSubmit={handleFlagBlocker}
                  className="p-4 rounded space-y-3"
                  style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-strong)' }}
                >
                  <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    Flag Task as Blocked
                  </h3>
                  <div>
                    <label htmlFor="blk-reason" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Reason *
                    </label>
                    <input
                      id="blk-reason"
                      required
                      minLength={4}
                      value={blockerReason}
                      onChange={(e) => setBlockerReason(e.target.value)}
                      className="cadence-input w-full text-xs"
                      placeholder="What is preventing progress?"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="blk-owner" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                        Who can clear this? *
                      </label>
                      <select
                        id="blk-owner"
                        required
                        value={blockerOwnerId}
                        onChange={(e) => setBlockerOwnerId(e.target.value)}
                        className="cadence-input w-full text-xs"
                      >
                        {members.map((m) => (
                          <option key={m.id} value={m.id}>
                            {memberOptionLabel(m)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="blk-next" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                        Next action *
                      </label>
                      <input
                        id="blk-next"
                        required
                        minLength={4}
                        value={blockerNextAction}
                        onChange={(e) => setBlockerNextAction(e.target.value)}
                        className="cadence-input w-full text-xs"
                        placeholder="Concrete unblock step"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setShowBlockerForm(false)} className="cadence-btn-secondary text-xs">
                      Cancel
                    </button>
                    <button type="submit" disabled={busy} className="cadence-btn-danger text-xs">
                      Confirm Blocker
                    </button>
                  </div>
                </form>
              ) : null}

              {/* Edit Details Form OR Reading View */}
              {editing ? (
                <form onSubmit={handleSaveMetadata} className="space-y-3 p-4 rounded" style={{ border: '1px solid var(--border-strong)' }}>
                  <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-primary)' }}>Edit Details</h3>
                  <div>
                    <label htmlFor="ed-title" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Title
                    </label>
                    <input id="ed-title" required value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className="cadence-input w-full text-xs" />
                  </div>
                  <div>
                    <label htmlFor="ed-desc" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Description
                    </label>
                    <textarea id="ed-desc" rows={3} value={editDescription} onChange={(e) => setEditDescription(e.target.value)} className="cadence-input w-full text-xs" />
                  </div>
                  <div>
                    <label htmlFor="ed-ac" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Acceptance Criteria
                    </label>
                    <textarea id="ed-ac" rows={3} value={editCriteria} onChange={(e) => setEditCriteria(e.target.value)} className="cadence-input w-full text-xs" />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="ed-phase" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                        Phase
                      </label>
                      <select id="ed-phase" value={editPhaseId} onChange={(e) => setEditPhaseId(e.target.value)} className="cadence-input w-full text-xs">
                        <option value="">Unplanned</option>
                        {projectPhases.map((ph) => (
                          <option key={ph.id} value={ph.id}>{ph.title}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="ed-role-slot" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                        Responsible role
                      </label>
                      <select id="ed-role-slot" value={editRoleSlotId} onChange={(e) => setEditRoleSlotId(e.target.value)} className="cadence-input w-full text-xs">
                        <option value="">None</option>
                        {roleSlots.map((rs) => (
                          <option key={rs.id} value={rs.id}>
                            {rs.name}{rs.assignees.length === 0 ? ' (Vacant)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label htmlFor="ed-priority" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                        Priority
                      </label>
                      <select id="ed-priority" value={editPriority} onChange={(e) => setEditPriority(e.target.value as TaskPriority)} className="cadence-input w-full text-xs">
                        <option value="urgent">Urgent</option>
                        <option value="high">High</option>
                        <option value="medium">Medium</option>
                        <option value="low">Low</option>
                      </select>
                    </div>
                    <div className="flex gap-1.5 items-end">
                      <div className="flex-1 min-w-0">
                        <label htmlFor="ed-hours" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                          Estimate
                        </label>
                        <input
                          id="ed-hours"
                          type="number"
                          step={0.5}
                          min={0.5}
                          max={160}
                          placeholder="Not set"
                          value={editHours}
                          onChange={(e) => setEditHours(e.target.value)}
                          className="cadence-input w-full text-xs"
                        />
                      </div>
                      <select
                        aria-label="Estimate unit"
                        value={editEstimateUnit}
                        onChange={(e) => setEditEstimateUnit(e.target.value as EstimateUnit)}
                        className="cadence-input text-xs"
                      >
                        <option value="hours">h</option>
                        <option value="days">d</option>
                        <option value="weeks">w</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="ed-due" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                        Due Date
                      </label>
                      <input id="ed-due" type="date" disabled={!task.permissions.canAssignApprovalGates} value={editDueDate} onChange={(e) => setEditDueDate(e.target.value)} className="cadence-input w-full text-xs" />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label htmlFor="ed-owner" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                        Primary Owner
                      </label>
                      <select
                        id="ed-owner"
                        disabled={!task.permissions.canAssignApprovalGates}
                        value={editOwner}
                        onChange={(e) => {
                          const next = e.target.value;
                          setEditOwner(next);
                          const cleared: string[] = [];
                          if (next && editReviewer === next) {
                            setEditReviewer('');
                            cleared.push('Reviewer');
                          }
                          if (next && editQa === next) {
                            setEditQa('');
                            cleared.push('QA Owner');
                          }
                          setEditConflictNote(
                            cleared.length > 0
                              ? `Cleared ${cleared.join(' and ')} to keep approval independent.`
                              : null
                          );
                        }}
                        className="cadence-input w-full text-xs"
                      >
                        <option value="">Unassigned</option>
                        {members.map((m) => (
                          <option key={m.id} value={m.id}>{memberOptionLabel(m)}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="ed-rev" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                        Reviewer
                      </label>
                      <select
                        id="ed-rev"
                        disabled={!task.permissions.canAssignApprovalGates}
                        value={editReviewer}
                        onChange={(e) => {
                          const next = e.target.value;
                          setEditReviewer(next);
                          if (next && editQa === next) {
                            setEditQa('');
                            setEditConflictNote('Cleared QA Owner so Review and QA stay distinct.');
                          } else {
                            setEditConflictNote(null);
                          }
                        }}
                        className="cadence-input w-full text-xs"
                        title={
                          task.permissions.canAssignApprovalGates
                            ? undefined
                            : 'Only workspace Admins/Leads or the Project Lead can reassign reviewers.'
                        }
                      >
                        <option value="">Unassigned</option>
                        {eligibleReviewersForEdit.map((pm) => (
                          <option key={pm.id} value={pm.id}>{formatApprovalCandidateLabel(pm.displayName, pm.projectRole, pm.roleSlotNames, pm.title)}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="ed-qa" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                        QA Owner
                      </label>
                      <select
                        id="ed-qa"
                        disabled={!task.permissions.canAssignApprovalGates}
                        value={editQa}
                        onChange={(e) => {
                          setEditQa(e.target.value);
                          setEditConflictNote(null);
                        }}
                        className="cadence-input w-full text-xs"
                        title={
                          task.permissions.canAssignApprovalGates
                            ? undefined
                            : 'Only workspace Admins/Leads or the Project Lead can reassign QA owners.'
                        }
                      >
                        <option value="">Unassigned</option>
                        {eligibleQaForEdit.map((pm) => (
                          <option key={pm.id} value={pm.id}>{formatApprovalCandidateLabel(pm.displayName, pm.projectRole, pm.roleSlotNames, pm.title)}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  {editConflictNote ? (
                    <p className="text-[11px]" style={{ color: 'var(--status-warn-text)' }}>{editConflictNote}</p>
                  ) : null}
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setEditing(false)} className="cadence-btn-secondary text-xs">
                      Cancel
                    </button>
                    <button type="submit" disabled={busy} className="cadence-btn-primary text-xs">
                      Save Changes
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  {/* 2. Description & Acceptance Criteria */}
                  <div className="space-y-4">
                    <div>
                      <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>Description</h3>
                      <p className="text-sm mt-1 whitespace-pre-wrap" style={{ color: task.description ? 'var(--ink-primary)' : 'var(--ink-muted)' }}>
                        {task.description || 'No description added yet.'}
                      </p>
                    </div>

                    <div>
                      <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>Acceptance Criteria</h3>
                      <p className="text-sm mt-1 whitespace-pre-wrap" style={{ color: task.acceptanceCriteria ? 'var(--ink-primary)' : 'var(--ink-muted)' }}>
                        {task.acceptanceCriteria || 'No acceptance criteria recorded yet.'}
                      </p>
                    </div>
                  </div>

                  {/* 3. Responsible People & Status Summary */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs p-3.5 rounded" style={{ border: '1px solid var(--border-default)' }}>
                    <div>
                      <p style={{ color: 'var(--ink-muted)' }}>Phase</p>
                      <p className="font-medium mt-0.5">{task.phaseTitle ?? 'Unplanned'}</p>
                    </div>
                    <div>
                      <p style={{ color: 'var(--ink-muted)' }}>Responsible Role</p>
                      <p className="font-medium mt-0.5" style={{ color: task.responsibleRoleVacant ? 'var(--status-warn-text)' : 'var(--ink-primary)' }}>
                        {task.responsibleRoleName ? `${task.responsibleRoleName}${task.responsibleRoleVacant ? ' (vacant)' : ''}` : 'None'}
                      </p>
                    </div>
                    <div>
                      <p style={{ color: 'var(--ink-muted)' }}>Primary Owner</p>
                      <p className="font-medium mt-0.5" style={{ color: !task.primaryOwner ? 'var(--status-warn-text)' : 'var(--ink-primary)' }}>
                        {task.primaryOwner?.displayName ?? 'Needs owner'}
                      </p>
                    </div>
                    <div>
                      <p style={{ color: 'var(--ink-muted)' }}>Reviewer</p>
                      <p className="font-medium mt-0.5">{task.reviewer?.displayName ?? 'Unassigned'}</p>
                    </div>
                    <div>
                      <p style={{ color: 'var(--ink-muted)' }}>QA Owner</p>
                      <p className="font-medium mt-0.5">{task.qaOwner?.displayName ?? 'Unassigned'}</p>
                    </div>
                    <div>
                      <p style={{ color: 'var(--ink-muted)' }}>Stage</p>
                      <p className="font-medium mt-0.5">{TASK_STATUS_LABELS[task.status]}</p>
                    </div>
                    <div>
                      <p style={{ color: 'var(--ink-muted)' }}>Due Date</p>
                      <p className="tabular-nums font-medium mt-0.5">{formatShortDate(task.dueDate)}</p>
                    </div>
                    <div>
                      <p style={{ color: 'var(--ink-muted)' }}>Estimate</p>
                      <p className="tabular-nums font-medium mt-0.5" style={{ color: task.estimatedHours === null ? 'var(--ink-muted)' : 'var(--ink-primary)' }}>
                        {formatEstimate(task.estimatedHours, task.estimateUnit)}
                      </p>
                    </div>
                    {task.supportingRoles.length > 0 ? (
                      <div className="col-span-2 sm:col-span-3">
                        <p style={{ color: 'var(--ink-muted)' }}>Supporting Roles</p>
                        <p className="mt-0.5">{task.supportingRoles.map((r) => r.name).join(', ')}</p>
                      </div>
                    ) : null}
                    {task.milestoneTitle ? (
                      <div className="col-span-2 sm:col-span-3 pt-2" style={{ borderTop: '1px solid var(--border-default)' }}>
                        <p style={{ color: 'var(--ink-muted)' }}>Milestone</p>
                        <p className="font-medium mt-0.5">{task.milestoneTitle}</p>
                      </div>
                    ) : null}
                    {task.supporters.length > 0 ? (
                      <div className="col-span-2 sm:col-span-3">
                        <p style={{ color: 'var(--ink-muted)' }}>Supporting Members</p>
                        <p className="mt-0.5">{task.supporters.map((s) => s.displayName).join(', ')}</p>
                      </div>
                    ) : null}
                  </div>

                  <TaskExtensionRequests
                    task={task}
                    actorId={actorId}
                    highlighted={openTaskFocusSection === 'extensions'}
                    onChanged={async () => { await load(); notifyDataChanged(); }}
                  />

                  <p className="text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    In current stage for {task.ageDays}d · Updated {formatRelativeTime(task.updatedAt)}
                  </p>
                </>
              )}
            </div>
          ) : null}

          {activeTab === 'dependencies' ? (
            <div className="space-y-4">
              <div>
                <h3 className="text-xs font-semibold mb-2" style={{ color: 'var(--ink-secondary)' }}>
                  Prerequisites (must be Done before this task can finish)
                </h3>
                {task.dependencies.length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>No prerequisites linked.</p>
                ) : (
                  <ul className="space-y-2">
                    {task.dependencies.map((dep) => (
                      <li key={dep.taskId} className="flex items-center justify-between gap-2 p-2.5 rounded text-xs" style={{ border: '1px solid var(--border-default)' }}>
                        <div className="min-w-0">
                          <button type="button" onClick={() => openTask(dep.taskId)} className="tabular-nums font-semibold underline" style={{ color: 'var(--accent-text)' }}>
                            {dep.key}
                          </button>{' '}
                          <span>{dep.title}</span>
                          <div className="flex items-center gap-1.5 mt-1">
                            <StatusBadge status={dep.status} />
                            {dep.isBlocked ? <BlockedBadge /> : null}
                          </div>
                        </div>
                        {task.permissions.canEdit ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void runAction(
                                () => apiRequest(`/api/tasks/${task.id}/dependencies/${dep.taskId}`, { method: 'DELETE' }),
                                `Removed ${dep.key}.`
                              )
                            }
                            className="cadence-btn-secondary text-xs"
                          >
                            Remove
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}

                {task.permissions.canEdit ? (
                  <form onSubmit={handleAddDependency} className="flex flex-wrap gap-2 mt-3">
                    <select
                      aria-label="Add prerequisite task"
                      value={newPrereqId}
                      onChange={(e) => setNewPrereqId(e.target.value)}
                      className="cadence-input text-xs flex-1 min-w-50"
                    >
                      <option value="">Select prerequisite task...</option>
                      {candidatePrereqs.map((cand) => (
                        <option key={cand.id} value={cand.id}>
                          {cand.key}: {cand.title}
                        </option>
                      ))}
                    </select>
                    <button type="submit" disabled={busy || !newPrereqId} className="cadence-btn-primary text-xs">
                      Add Prerequisite
                    </button>
                  </form>
                ) : null}
              </div>

              <div className="pt-3" style={{ borderTop: '1px solid var(--border-default)' }}>
                <h3 className="text-xs font-semibold mb-2" style={{ color: 'var(--ink-secondary)' }}>
                  Downstream Tasks Waiting on {task.key}
                </h3>
                {task.dependents.length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>No downstream tasks depend on this item.</p>
                ) : (
                  <ul className="space-y-2">
                    {task.dependents.map((dep) => (
                      <li key={dep.taskId} className="p-2.5 rounded text-xs" style={{ border: '1px solid var(--border-default)' }}>
                        <button type="button" onClick={() => openTask(dep.taskId)} className="tabular-nums font-semibold underline" style={{ color: 'var(--accent-text)' }}>
                          {dep.key}
                        </button>{' '}
                        <span>{dep.title}</span>
                        <span className="ml-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          ({dep.projectName})
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : null}

          {activeTab === 'evidence' ? (
            <div className="space-y-4">
              {task.status !== 'review' && task.status !== 'qa' ? <GitHubEvidenceStatus taskId={task.id} links={task.links} /> : null}
              <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                Attach links to GitHub PRs/Issues, Figma frames, Google Docs/Drive, or other references.
              </p>

              {task.links.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>No evidence links attached yet.</p>
              ) : (
                <ul className="space-y-2">
                  {task.links.map((l) => (
                    <li key={l.id} className="flex items-start justify-between gap-2 p-2.5 rounded text-xs" style={{ border: '1px solid var(--border-default)' }}>
                      <div className="min-w-0">
                        <span
                          className="inline-block px-1.5 py-0.5 text-[10px] font-medium mb-1"
                          style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)', borderRadius: '3px' }}
                        >
                          {EVIDENCE_KIND_LABELS[l.kind]}
                        </span>
                        <p className="font-medium wrap-break-word">{l.label}</p>
                        <a href={l.url} target="_blank" rel="noreferrer" className="text-[11px] underline break-all" style={{ color: 'var(--accent-text)' }}>
                          {l.url}
                        </a>
                        <p className="text-[10px] mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                          Added by {l.addedByName} · {formatRelativeTime(l.createdAt)}
                        </p>
                      </div>
                      {task.permissions.canEdit ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void runAction(
                              () => apiRequest(`/api/tasks/${task.id}/links/${l.id}`, { method: 'DELETE' }),
                              'Removed evidence link.'
                            )
                          }
                          className="cadence-btn-secondary text-xs shrink-0"
                        >
                          Remove
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}

              {task.permissions.canEdit ? (
                <form onSubmit={handleAddLink} className="space-y-2 p-3 rounded" style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }}>
                  <h3 className="text-xs font-semibold">Attach Evidence Link</h3>
                  <input
                    required
                    minLength={2}
                    placeholder="Label (e.g. PR #145: Filter reset fix)"
                    value={linkLabel}
                    onChange={(e) => setLinkLabel(e.target.value)}
                    className="cadence-input w-full text-xs"
                    aria-label="Evidence link label"
                  />
                  <input
                    required
                    type="url"
                    placeholder="https://github.com/..."
                    value={linkUrl}
                    onChange={(e) => setLinkUrl(e.target.value)}
                    className="cadence-input w-full text-xs"
                    aria-label="Evidence URL"
                  />
                  <button type="submit" disabled={busy} className="cadence-btn-primary text-xs">
                    Add Link
                  </button>
                </form>
              ) : null}
            </div>
          ) : null}

          {activeTab === 'canvas' ? <TaskCanvasPanel taskId={task.id} /> : null}

          {activeTab === 'history' ? (
            <div className="space-y-5">
              {task.permissions.canEdit ? (
                <form onSubmit={handleAddCheckin} className="space-y-2 p-3 rounded" style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }}>
                  <h3 className="text-xs font-semibold">Post Progress Update</h3>
                  <textarea
                    required
                    minLength={4}
                    rows={2}
                    placeholder="What changed since the last update?"
                    value={checkinSummary}
                    onChange={(e) => setCheckinSummary(e.target.value)}
                    className="cadence-input w-full text-xs"
                    aria-label="Progress summary"
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      required
                      minLength={3}
                      placeholder="Next concrete action"
                      value={checkinNext}
                      onChange={(e) => setCheckinNext(e.target.value)}
                      className="cadence-input w-full text-xs"
                      aria-label="Next action"
                    />
                    <input
                      type="url"
                      placeholder="Optional evidence URL (https://...)"
                      value={checkinUrl}
                      onChange={(e) => setCheckinUrl(e.target.value)}
                      className="cadence-input w-full text-xs"
                      aria-label="Optional evidence URL"
                    />
                  </div>
                  <button type="submit" disabled={busy} className="cadence-btn-primary text-xs">
                    Post Update
                  </button>
                </form>
              ) : null}

              <div>
                <h3 className="text-xs font-semibold mb-2" style={{ color: 'var(--ink-secondary)' }}>
                  Progress Updates ({task.checkins.length})
                </h3>
                {task.checkins.length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>No progress updates posted yet.</p>
                ) : (
                  <ul className="space-y-2">
                    {task.checkins.map((c) => (
                      <li key={c.id} className="p-3 rounded text-xs space-y-1" style={{ border: '1px solid var(--border-default)' }}>
                        <div className="flex justify-between gap-2">
                          <span className="font-semibold">{c.authorName}</span>
                          <span className="tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                            {formatRelativeTime(c.createdAt)}
                          </span>
                        </div>
                        <p>{c.summary}</p>
                        <p style={{ color: 'var(--ink-secondary)' }}>Next: {c.nextAction}</p>
                        {c.evidenceUrl ? (
                          <a href={c.evidenceUrl} target="_blank" rel="noreferrer" className="underline break-all" style={{ color: 'var(--accent-text)' }}>
                            {c.evidenceUrl}
                          </a>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h3 className="text-xs font-semibold mb-2" style={{ color: 'var(--ink-secondary)' }}>
                  Activity History ({historyEvents.length})
                </h3>
                <ul className="space-y-1.5">
                  {historyEvents.map((a) => (
                    <li key={a.id} className="text-xs py-2" style={{ borderBottom: '1px solid var(--border-default)' }}>
                      <div className="flex justify-between gap-2">
                        <span className="font-medium">{a.actorName}</span>
                        <span className="tabular-nums text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {formatRelativeTime(a.createdAt)}
                        </span>
                      </div>
                      <p className="mt-0.5" style={{ color: 'var(--ink-secondary)' }}>{a.summary}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </SlideOverDrawer>
  );
}
