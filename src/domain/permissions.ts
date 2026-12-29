import type { ProjectRole, Task, WorkspaceMember, WorkspaceRole } from './types';

type ActorLike = Pick<WorkspaceMember, 'id' | 'workspaceRole'>;

export const ELIGIBLE_APPROVER_PROJECT_ROLES: readonly ProjectRole[] = [
  'project_lead',
  'backend',
  'frontend',
  'database',
  'qa',
  'designer',
  'flexible',
  'reviewer',
  'qa_lead',
  'developer',
];

export function isWorkspaceAdminOrLead(actor: ActorLike): boolean {
  return actor.workspaceRole === 'admin' || actor.workspaceRole === 'lead';
}

export function isViewer(actor: ActorLike): boolean {
  return actor.workspaceRole === 'viewer';
}

export function canManageInvitations(actor: ActorLike): boolean {
  return isWorkspaceAdminOrLead(actor);
}

export function allowedWorkspaceRoles(actor: Pick<ActorLike, 'workspaceRole'>): readonly WorkspaceRole[] {
  if (actor.workspaceRole === 'admin') return ['admin', 'lead', 'member', 'viewer'];
  if (actor.workspaceRole === 'lead') return ['member', 'viewer'];
  return [];
}

export function canManageWorkspaceRole(actor: Pick<ActorLike, 'workspaceRole'>, targetRole: WorkspaceRole): boolean {
  return allowedWorkspaceRoles(actor).includes(targetRole);
}

export function canCreateProject(actor: ActorLike): boolean {
  return isWorkspaceAdminOrLead(actor);
}

export function canManageProject(actor: ActorLike, projectRole: ProjectRole | null): boolean {
  if (isViewer(actor)) return false;
  return isWorkspaceAdminOrLead(actor) || projectRole === 'project_lead';
}

export function canAssignApprovalGates(actor: ActorLike, projectRole: ProjectRole | null): boolean {
  return canManageProject(actor, projectRole);
}

export function isEligibleProjectApprover(
  workspaceRole: WorkspaceRole,
  projectRole: ProjectRole | null
): boolean {
  if (workspaceRole === 'viewer' || !projectRole) return false;
  return ELIGIBLE_APPROVER_PROJECT_ROLES.includes(projectRole);
}

export function canMutateProjectTasks(actor: ActorLike, isProjectMember: boolean): boolean {
  if (isViewer(actor)) return false;
  if (isWorkspaceAdminOrLead(actor)) return true;
  return isProjectMember;
}

export function canReviewTask(
  actor: ActorLike,
  task: Pick<Task, 'reviewerId' | 'primaryOwnerId'>,
  projectRole: ProjectRole | null,
  supporterIds: readonly string[] = []
): boolean {
  if (isViewer(actor)) return false;
  if (task.primaryOwnerId === actor.id || supporterIds.includes(actor.id)) return false;
  return projectRole !== null && task.reviewerId === actor.id;
}

export function canQaTask(
  actor: ActorLike,
  task: Pick<Task, 'qaOwnerId' | 'primaryOwnerId' | 'reviewerId'>,
  projectRole: ProjectRole | null,
  supporterIds: readonly string[] = []
): boolean {
  if (isViewer(actor)) return false;
  if (task.primaryOwnerId === actor.id || supporterIds.includes(actor.id)) return false;
  if (task.reviewerId && task.reviewerId === actor.id) return false;
  return projectRole !== null && task.qaOwnerId === actor.id;
}

export function canDeleteTask(actor: ActorLike, projectRole: ProjectRole | null): boolean {
  if (isViewer(actor)) return false;
  return isWorkspaceAdminOrLead(actor) || projectRole === 'project_lead';
}

export function canUpdateMemberAvailability(actor: ActorLike, targetMemberId: string): boolean {
  if (isViewer(actor)) return false;
  return isWorkspaceAdminOrLead(actor) || actor.id === targetMemberId;
}

export interface ApprovalAssigneeInfo {
  id: string;
  displayName: string;
  workspaceRole: WorkspaceRole;
  projectRole: ProjectRole | null;
}

export interface ApprovalAssignmentValidationResult {
  ok: true;
}

export interface ApprovalAssignmentValidationError {
  ok: false;
  status: 400 | 403;
  code: 'FORBIDDEN' | 'INVALID_APPROVER' | 'APPROVAL_CONFLICT';
  message: string;
}

export function validateApprovalAssignments(input: {
  actor: ActorLike;
  actorProjectRole: ProjectRole | null;
  isUpdate: boolean;
  existingReviewerId: string | null;
  existingQaOwnerId: string | null;
  nextPrimaryOwnerId: string | null;
  nextSupporterIds: readonly string[];
  nextReviewerId: string | null;
  nextQaOwnerId: string | null;
  resolveAssignee: (memberId: string) => ApprovalAssigneeInfo | null;
}): ApprovalAssignmentValidationResult | ApprovalAssignmentValidationError {
  const {
    actor,
    actorProjectRole,
    isUpdate,
    existingReviewerId,
    existingQaOwnerId,
    nextPrimaryOwnerId,
    nextSupporterIds,
    nextReviewerId,
    nextQaOwnerId,
    resolveAssignee,
  } = input;

  const reviewerChanged = nextReviewerId !== existingReviewerId;
  const qaChanged = nextQaOwnerId !== existingQaOwnerId;
  const canReassign = canAssignApprovalGates(actor, actorProjectRole);

  if (isUpdate && (reviewerChanged || qaChanged) && !canReassign) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Only workspace Admins/Leads or the Project Lead can reassign the Reviewer or QA Owner.',
    };
  }

  if (!isUpdate && !canReassign) {
    if (nextReviewerId === actor.id || nextQaOwnerId === actor.id) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Ordinary project members cannot assign themselves as Reviewer or QA Owner.',
      };
    }
  }

  const checkGateMember = (memberId: string, label: 'Reviewer' | 'QA Owner'): ApprovalAssignmentValidationError | null => {
    const info = resolveAssignee(memberId);
    if (!info) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_APPROVER',
        message: `${label} does not exist in this workspace.`,
      };
    }
    if (info.workspaceRole === 'viewer') {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_APPROVER',
        message: `${info.displayName} is a read-only Viewer and cannot be assigned as ${label}.`,
      };
    }
    if (!isEligibleProjectApprover(info.workspaceRole, info.projectRole)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_APPROVER',
        message: `${info.displayName} must be an eligible project member to serve as ${label}.`,
      };
    }
    if (nextPrimaryOwnerId === memberId) {
      return {
        ok: false,
        status: 400,
        code: 'APPROVAL_CONFLICT',
        message: `${label} must be distinct from the task primary owner to preserve independent approval.`,
      };
    }
    if (nextSupporterIds.includes(memberId)) {
      return {
        ok: false,
        status: 400,
        code: 'APPROVAL_CONFLICT',
        message: `${label} cannot be a supporting member on the same task.`,
      };
    }
    return null;
  };

  if (nextReviewerId) {
    const err = checkGateMember(nextReviewerId, 'Reviewer');
    if (err) return err;
  }

  if (nextQaOwnerId) {
    const err = checkGateMember(nextQaOwnerId, 'QA Owner');
    if (err) return err;
  }

  if (nextReviewerId && nextQaOwnerId && nextReviewerId === nextQaOwnerId) {
    return {
      ok: false,
      status: 400,
      code: 'APPROVAL_CONFLICT',
      message: 'Reviewer and QA Owner must be different members so Review and QA remain independent.',
    };
  }

  return { ok: true };
}
