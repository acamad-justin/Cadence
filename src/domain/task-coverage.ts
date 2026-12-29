import { isEligibleProjectApprover } from './permissions';
import { PROJECT_ROLE_LABELS, type ActivityEvent, type ProjectRole, type TaskDetail } from './types';

type CoverageTask = Pick<TaskDetail, 'status' | 'reviewerId' | 'qaOwnerId' | 'activity'>;
type CoverageCandidatesTask = Pick<TaskDetail, 'projectMembers' | 'primaryOwnerId' | 'supporters'>;

export function pendingCoverageRequest(task: CoverageTask): ActivityEvent | null {
  if (task.status === 'done' || (task.reviewerId && task.qaOwnerId)) return null;
  // History is newest-first. A successful assignment resolves requests for that
  // gate, even if a later edit makes the gate vacant again.
  let reviewerResolved = Boolean(task.reviewerId);
  let qaResolved = Boolean(task.qaOwnerId);
  for (const event of task.activity) {
    if (event.action === 'approval_gate_reassigned' && event.metadata.field === 'reviewerId' && event.metadata.toMemberId) reviewerResolved = true;
    if (event.action === 'approval_gate_reassigned' && event.metadata.field === 'qaOwnerId' && event.metadata.toMemberId) qaResolved = true;
    if (event.action !== 'coverage_requested') continue;
    const gate = event.metadata.gate;
    const reviewerRequested = gate !== 'qa' && !reviewerResolved;
    const qaRequested = gate !== 'reviewer' && !qaResolved;
    if (reviewerRequested || qaRequested) return event;
  }
  return null;
}

export function eligibleCoverageApprovers(task: CoverageCandidatesTask, otherGateId: string | null | undefined) {
  const supporterIds = new Set(task.supporters.map((member) => member.id));
  return task.projectMembers.filter((member) =>
    isEligibleProjectApprover(member.workspaceRole, member.projectRole) &&
    member.id !== task.primaryOwnerId &&
    member.id !== otherGateId &&
    !supporterIds.has(member.id)
  );
}

export function formatApprovalCandidateLabel(
  displayName: string,
  projectRole: ProjectRole | null | undefined,
  roleSlotNames: readonly string[],
  jobTitle?: string | null
): string {
  const roles = Array.from(new Set(roleSlotNames.map(name => name.trim()).filter(Boolean)));
  const fallback = jobTitle?.trim() ? `${jobTitle.trim()} · No project role` : 'No project role';
  return displayName + ' (' + (roles.length ? roles.join(' / ') : (projectRole ? PROJECT_ROLE_LABELS[projectRole] : fallback)) + ')';
}