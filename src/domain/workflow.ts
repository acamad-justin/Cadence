import { canManageProject, canMutateProjectTasks, canQaTask, canReviewTask } from './permissions';
import type { ActivityAction, ProjectRole, Task, TaskDependencyRef, TaskStatus, WorkspaceMember } from './types';

export interface TransitionRule {
  targetStatus: TaskStatus;
  label: string;
  requiresNote: boolean;
  gate: 'member' | 'reviewer' | 'qa';
  action: ActivityAction;
}

export const ALLOWED_TRANSITIONS: Record<TaskStatus, readonly TransitionRule[]> = {
  backlog: [
    { targetStatus: 'ready', label: 'Move to Ready', requiresNote: false, gate: 'member', action: 'status_changed' },
    { targetStatus: 'in_progress', label: 'Start Work', requiresNote: false, gate: 'member', action: 'status_changed' },
  ],
  ready: [
    { targetStatus: 'in_progress', label: 'Start Work', requiresNote: false, gate: 'member', action: 'status_changed' },
    { targetStatus: 'backlog', label: 'Return to Backlog', requiresNote: false, gate: 'member', action: 'status_changed' },
  ],
  in_progress: [
    { targetStatus: 'review', label: 'Submit for Review', requiresNote: false, gate: 'member', action: 'status_changed' },
    { targetStatus: 'ready', label: 'Move back to Ready', requiresNote: false, gate: 'member', action: 'status_changed' },
    { targetStatus: 'backlog', label: 'Return to Backlog', requiresNote: false, gate: 'member', action: 'status_changed' },
  ],
  review: [
    { targetStatus: 'qa', label: 'Approve to QA', requiresNote: false, gate: 'reviewer', action: 'review_approved' },
    {
      targetStatus: 'in_progress',
      label: 'Request Changes (In Progress)',
      requiresNote: true,
      gate: 'reviewer',
      action: 'review_changes_requested',
    },
    {
      targetStatus: 'ready',
      label: 'Request Changes (Ready)',
      requiresNote: true,
      gate: 'reviewer',
      action: 'review_changes_requested',
    },
  ],
  qa: [
    { targetStatus: 'done', label: 'Pass QA (Done)', requiresNote: false, gate: 'qa', action: 'qa_passed' },
    {
      targetStatus: 'in_progress',
      label: 'Reject QA (In Progress)',
      requiresNote: true,
      gate: 'qa',
      action: 'qa_rejected',
    },
    {
      targetStatus: 'review',
      label: 'Reject QA (Review)',
      requiresNote: true,
      gate: 'qa',
      action: 'qa_rejected',
    },
  ],
  done: [
    { targetStatus: 'in_progress', label: 'Reopen to In Progress', requiresNote: true, gate: 'member', action: 'status_changed' },
    { targetStatus: 'qa', label: 'Reopen to QA', requiresNote: true, gate: 'qa', action: 'status_changed' },
  ],
};

export interface UnresolvedDep {
  key: string;
  title: string;
  status: TaskStatus;
  taskId?: string;
  projectId?: string;
  projectName?: string;
  isBlocked?: boolean;
  primaryOwnerName?: string | null;
}

export interface TransitionCheckInput {
  actor: Pick<WorkspaceMember, 'id' | 'workspaceRole'>;
  projectRole: ProjectRole | null;
  isProjectMember: boolean;
  task: Pick<Task, 'status' | 'isBlocked' | 'primaryOwnerId' | 'reviewerId' | 'qaOwnerId'>;
  supporterIds?: readonly string[];
  targetStatus: TaskStatus;
  note: string;
  unresolvedDependencies: UnresolvedDep[];
  allowDependencyOverride?: boolean;
  submissionSummary?: string | null;
  requireReviewEvidence?: boolean;
  linkCount?: number;
}

export type TransitionCheckResult =
  | { ok: true; action: ActivityAction; label: string; isDependencyOverride: boolean }
  | {
      ok: false;
      code:
        | 'FORBIDDEN'
        | 'INVALID_TRANSITION'
        | 'NOTE_REQUIRED'
        | 'PREREQUISITE_MISSING'
        | 'BLOCKED'
        | 'UNRESOLVED_DEPENDENCIES';
      message: string;
    };

function isDependencyBlockedTransition(from: TaskStatus, to: TaskStatus): 'overridable' | 'strict' | 'none' {
  if ((from === 'backlog' || from === 'ready') && to === 'in_progress') return 'overridable';
  if (from === 'in_progress' && to === 'review') return 'overridable';
  if (from === 'review' && to === 'qa') return 'strict';
  if (to === 'done') return 'strict';
  return 'none';
}

function toDepRefs(deps: UnresolvedDep[]): TaskDependencyRef[] {
  return deps.map((d) => ({
    taskId: d.taskId ?? '',
    key: d.key,
    title: d.title,
    status: d.status,
    projectId: d.projectId ?? '',
    projectName: d.projectName ?? '',
    isBlocked: Boolean(d.isBlocked),
    primaryOwnerName: d.primaryOwnerName ?? null,
  }));
}

export function getTransitionOptionsForActor(
  actor: Pick<WorkspaceMember, 'id' | 'workspaceRole'>,
  projectRole: ProjectRole | null,
  isProjectMember: boolean,
  task: Pick<Task, 'status' | 'isBlocked' | 'primaryOwnerId' | 'reviewerId' | 'qaOwnerId'>,
  unresolvedDependencies: UnresolvedDep[],
  supporterIds: readonly string[] = []
): Array<{
  targetStatus: TaskStatus;
  label: string;
  requiresNote: boolean;
  permitted: boolean;
  denialReason: string | null;
  isOverride?: boolean;
  isDependencyOverride?: boolean;
  canDependencyOverride?: boolean;
  requiresSubmissionSummary?: boolean;
  blockingDependencies?: TaskDependencyRef[];
}> {
  const actorCanManage = canManageProject(actor, projectRole);
  const depRefs = toDepRefs(unresolvedDependencies);

  return ALLOWED_TRANSITIONS[task.status].map((rule) => {
    const check = checkRulePermission(actor, projectRole, isProjectMember, task, rule, supporterIds);
    const override =
      rule.gate === 'member' &&
      Boolean(task.primaryOwnerId && task.primaryOwnerId !== actor.id) &&
      actorCanManage;
    const label = override ? `${rule.label} on behalf of owner` : rule.label;
    const requiresNote = rule.requiresNote || override;
    const requiresSubmissionSummary = task.status === 'in_progress' && rule.targetStatus === 'review';
    const depMode = isDependencyBlockedTransition(task.status, rule.targetStatus);

    if (!check.permitted) {
      return {
        targetStatus: rule.targetStatus,
        label,
        requiresNote,
        isOverride: override,
        requiresSubmissionSummary,
        permitted: false,
        denialReason: check.reason,
      };
    }

    if (
      rule.targetStatus === 'in_progress' &&
      (task.status === 'backlog' || task.status === 'ready') &&
      !task.primaryOwnerId
    ) {
      return {
        targetStatus: rule.targetStatus,
        label,
        requiresNote,
        isOverride: override,
        requiresSubmissionSummary,
        permitted: false,
        denialReason: 'Assign a primary owner before starting work on this task.',
      };
    }

    if (task.status === 'in_progress' && rule.targetStatus === 'review' && !task.reviewerId) {
      return {
        targetStatus: rule.targetStatus,
        label,
        requiresNote,
        isOverride: override,
        requiresSubmissionSummary,
        permitted: false,
        denialReason: 'Assign an eligible independent reviewer before submitting for Review.',
      };
    }

    if (task.status === 'review' && rule.targetStatus === 'qa' && !task.qaOwnerId) {
      return {
        targetStatus: rule.targetStatus,
        label,
        requiresNote,
        isOverride: override,
        requiresSubmissionSummary,
        permitted: false,
        denialReason: 'Assign an eligible independent QA owner before approving to QA.',
      };
    }

    if (rule.targetStatus === 'done' && task.isBlocked) {
      return {
        targetStatus: rule.targetStatus,
        label,
        requiresNote,
        isOverride: override,
        requiresSubmissionSummary,
        permitted: false,
        denialReason: 'Clear the active blocker before marking Done.',
      };
    }

    if (unresolvedDependencies.length > 0 && depMode !== 'none') {
      const keys = unresolvedDependencies.map((d) => d.key).join(', ');
      if (depMode === 'overridable' && actorCanManage) {
        return {
          targetStatus: rule.targetStatus,
          label,
          requiresNote: true,
          isOverride: override,
          isDependencyOverride: true,
          canDependencyOverride: true,
          requiresSubmissionSummary,
          blockingDependencies: depRefs,
          permitted: true,
          denialReason: `Waiting on prerequisite task(s): ${keys}. Manager override requires a reason.`,
        };
      }

      return {
        targetStatus: rule.targetStatus,
        label,
        requiresNote,
        isOverride: override,
        isDependencyOverride: false,
        canDependencyOverride: false,
        requiresSubmissionSummary,
        blockingDependencies: depRefs,
        permitted: false,
        denialReason:
          depMode === 'overridable'
            ? `Waiting on prerequisite task(s): ${keys}. Complete prerequisites first or ask a project lead for parallel-work override.`
            : `Waiting on prerequisite task(s): ${keys}. Prerequisites must be Done before this gate can advance.`,
      };
    }

    return {
      targetStatus: rule.targetStatus,
      label,
      requiresNote,
      isOverride: override,
      requiresSubmissionSummary,
      permitted: true,
      denialReason: null,
    };
  });
}

function checkRulePermission(
  actor: Pick<WorkspaceMember, 'id' | 'workspaceRole'>,
  projectRole: ProjectRole | null,
  isProjectMember: boolean,
  task: Pick<Task, 'primaryOwnerId' | 'reviewerId' | 'qaOwnerId'>,
  rule: TransitionRule,
  supporterIds: readonly string[] = []
): { permitted: boolean; reason: string | null } {
  if (rule.gate === 'reviewer') {
    if (task.primaryOwnerId === actor.id || supporterIds.includes(actor.id)) {
      return {
        permitted: false,
        reason: 'The primary owner or supporting members cannot review their own task.',
      };
    }
    if (!canReviewTask(actor, task, projectRole, supporterIds)) {
      return {
        permitted: false,
        reason: 'Only the assigned independent reviewer can complete review actions. A lead can reassign the reviewer.',
      };
    }
    return { permitted: true, reason: null };
  }

  if (rule.gate === 'qa') {
    if (task.primaryOwnerId === actor.id || supporterIds.includes(actor.id)) {
      return {
        permitted: false,
        reason: 'The primary owner or supporting members cannot complete QA on their own task.',
      };
    }
    if (task.reviewerId && task.reviewerId === actor.id) {
      return {
        permitted: false,
        reason: 'QA approval must be performed independently of the assigned reviewer.',
      };
    }
    if (!canQaTask(actor, task, projectRole, supporterIds)) {
      return {
        permitted: false,
        reason: 'Only the assigned independent QA owner can complete QA actions. A lead can reassign the QA owner.',
      };
    }
    return { permitted: true, reason: null };
  }

  if (!canMutateProjectTasks(actor, isProjectMember)) {
    return {
      permitted: false,
      reason: 'Read-only viewers and non-project members cannot change task status.',
    };
  }
  if (task.primaryOwnerId && task.primaryOwnerId !== actor.id && !canManageProject(actor, projectRole)) {
    return {
      permitted: false,
      reason: 'Only the primary owner can update work progress. A lead can make a recorded change on their behalf.',
    };
  }
  if (!task.primaryOwnerId && rule.targetStatus !== 'in_progress' && !canManageProject(actor, projectRole)) {
    return {
      permitted: false,
      reason: 'A lead must assign an owner or move this unassigned task in the planning queue.',
    };
  }
  return { permitted: true, reason: null };
}

export function validateTaskTransition(input: TransitionCheckInput): TransitionCheckResult {
  const {
    actor,
    projectRole,
    isProjectMember,
    task,
    supporterIds = [],
    targetStatus,
    note,
    unresolvedDependencies,
    allowDependencyOverride = false,
    submissionSummary,
    requireReviewEvidence = false,
    linkCount = 0,
  } = input;

  if (task.status === targetStatus) {
    return {
      ok: false,
      code: 'INVALID_TRANSITION',
      message: `Task is already in ${targetStatus}.`,
    };
  }

  const rule = ALLOWED_TRANSITIONS[task.status].find((r) => r.targetStatus === targetStatus);
  if (!rule) {
    return {
      ok: false,
      code: 'INVALID_TRANSITION',
      message: `Cannot move task directly from ${task.status} to ${targetStatus}.`,
    };
  }

  const permission = checkRulePermission(actor, projectRole, isProjectMember, task, rule, supporterIds);
  if (!permission.permitted) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      message: permission.reason ?? 'You do not have permission for this transition.',
    };
  }

  const actorCanManage = canManageProject(actor, projectRole);
  const override =
    rule.gate === 'member' &&
    Boolean(task.primaryOwnerId && task.primaryOwnerId !== actor.id) &&
    actorCanManage;

  if (targetStatus === 'in_progress' && (task.status === 'backlog' || task.status === 'ready') && !task.primaryOwnerId) {
    return {
      ok: false,
      code: 'PREREQUISITE_MISSING',
      message: 'Assign a primary owner before starting work on this task.',
    };
  }

  if (task.status === 'in_progress' && targetStatus === 'review' && !task.reviewerId) {
    return {
      ok: false,
      code: 'PREREQUISITE_MISSING',
      message: 'Assign an eligible independent reviewer before submitting for Review.',
    };
  }

  if (task.status === 'review' && targetStatus === 'qa' && !task.qaOwnerId) {
    return {
      ok: false,
      code: 'PREREQUISITE_MISSING',
      message: 'Assign an eligible independent QA owner before approving to QA.',
    };
  }

  if (targetStatus === 'done' && task.isBlocked) {
    return {
      ok: false,
      code: 'BLOCKED',
      message: 'Cannot mark a blocked task Done. Clear the blocker first.',
    };
  }

  const depMode = isDependencyBlockedTransition(task.status, targetStatus);
  let usedDependencyOverride = false;
  if (unresolvedDependencies.length > 0 && depMode !== 'none') {
    const keys = unresolvedDependencies.map((d) => d.key).join(', ');
    if (depMode === 'strict') {
      return {
        ok: false,
        code: 'UNRESOLVED_DEPENDENCIES',
        message:
          targetStatus === 'done'
            ? `Cannot mark Done while prerequisites remain open: ${keys}.`
            : `Cannot approve to QA while prerequisites remain open: ${keys}.`,
      };
    }

    if (!allowDependencyOverride) {
      return {
        ok: false,
        code: 'UNRESOLVED_DEPENDENCIES',
        message: `Waiting on prerequisite task(s): ${keys}. Complete prerequisites first or request a documented manager override.`,
      };
    }

    if (!actorCanManage) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        message: 'Only a project manager can override open prerequisites for parallel work.',
      };
    }

    if (note.trim().length < 4) {
      return {
        ok: false,
        code: 'NOTE_REQUIRED',
        message: 'Provide a brief reason (at least 4 characters) to override open prerequisites.',
      };
    }
    usedDependencyOverride = true;
  }

  if (task.status === 'in_progress' && targetStatus === 'review') {
    const effectiveSummary = (submissionSummary ?? '').trim() || note.trim();
    if (effectiveSummary.length < 4) {
      return {
        ok: false,
        code: 'NOTE_REQUIRED',
        message: 'Add a brief submission summary (at least 4 characters) before submitting for Review.',
      };
    }
    if (requireReviewEvidence && linkCount === 0) {
      return {
        ok: false,
        code: 'PREREQUISITE_MISSING',
        message: 'This project requires at least one evidence link (PR, document, design, or URL) before submitting for Review.',
      };
    }
  }

  if ((rule.requiresNote || override) && note.trim().length < 4) {
    return {
      ok: false,
      code: 'NOTE_REQUIRED',
      message: override
        ? 'A reason is required when changing status on behalf of the assigned owner.'
        : `A brief reason (at least 4 characters) is required to ${rule.label.toLowerCase()}.`,
    };
  }

  return { ok: true, action: rule.action, label: rule.label, isDependencyOverride: usedDependencyOverride };
}

export function wouldCreateDependencyCycle(
  existingEdges: Array<{ taskId: string; dependsOnTaskId: string }>,
  taskId: string,
  dependsOnTaskId: string
): boolean {
  if (taskId === dependsOnTaskId) return true;

  const adjacency = new Map<string, string[]>();
  for (const edge of existingEdges) {
    const list = adjacency.get(edge.taskId) ?? [];
    list.push(edge.dependsOnTaskId);
    adjacency.set(edge.taskId, list);
  }

  const visited = new Set<string>();
  const stack = [dependsOnTaskId];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || visited.has(current)) continue;
    if (current === taskId) return true;
    visited.add(current);
    const nextNodes = adjacency.get(current) ?? [];
    for (const next of nextNodes) {
      if (!visited.has(next)) stack.push(next);
    }
  }

  return false;
}
