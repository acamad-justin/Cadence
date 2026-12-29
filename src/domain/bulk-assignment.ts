import { isEligibleProjectApprover } from './permissions';
import { isObserverRoleSlot } from './role-staffing';
import type { ProjectRoleSlot, ProjectWorkspaceData, TaskDetail, TaskListItem } from './types';

export type AssignmentField = 'primaryOwnerId' | 'reviewerId' | 'qaOwnerId';
export const ASSIGNMENT_FIELDS = ['primaryOwnerId', 'reviewerId', 'qaOwnerId'] as const;
export type AssignmentProposal = { taskId: string; expectedUpdatedAt: string } & Partial<Record<AssignmentField, string>>;
export type AssignmentResult = { taskId: string; applied: boolean; message: string };
type Candidate = TaskDetail['projectMembers'][number];
type AssignmentTask = Pick<TaskListItem, 'id' | 'status' | 'updatedAt' | 'primaryOwnerId' | 'reviewerId' | 'qaOwnerId' | 'supporters' | 'responsibleRoleId'>;
export function missingAssignment(task: AssignmentTask) {
  return task.status !== 'done' && ASSIGNMENT_FIELDS.some(field => !task[field]);
}

export function soleEligibleRoleHolder(slot: ProjectRoleSlot | undefined, excluded: readonly string[] = []): string {
  if (!slot || isObserverRoleSlot(slot)) return '';
  const candidates = slot.assignees.filter(m => m.workspaceRole !== 'viewer' && !excluded.includes(m.id)) ?? [];
  return candidates.length === 1 ? candidates[0]!.id : '';
}

export function projectCandidates(data: ProjectWorkspaceData): Candidate[] {
  return data.members.map(pm => ({
    id: pm.memberId, displayName: pm.member.displayName, title: pm.member.title,
    workspaceRole: pm.member.workspaceRole, projectRole: pm.projectRole,
    roleSlotIds: pm.roleSlots.map(slot => slot.id), roleSlotNames: pm.roleSlots.map(slot => slot.name)
  }));
}

export function assignmentCandidates(task: AssignmentTask, proposal: AssignmentProposal, field: AssignmentField, candidates: Candidate[]): Candidate[] {
  const supporterIds = task.supporters.map(s => s.id);
  const otherIds = ASSIGNMENT_FIELDS.filter(f => f !== field).map(f => task[f] || proposal[f]);
  return candidates.filter(m => m.workspaceRole !== 'viewer' && !supporterIds.includes(m.id) &&
    !otherIds.includes(m.id) && (field === 'primaryOwnerId' || isEligibleProjectApprover(m.workspaceRole, m.projectRole)));
}

export function buildAssignmentPreview(data: ProjectWorkspaceData): AssignmentProposal[] {
  const candidates = projectCandidates(data);
  return data.tasks.filter(missingAssignment).map(task => {
    const proposal: AssignmentProposal = { taskId: task.id, expectedUpdatedAt: task.updatedAt };
    if (!task.primaryOwnerId) {
      const role = data.roleSlots.find(slot => slot.id === task.responsibleRoleId);
      const excluded = [...task.supporters.map(s => s.id), task.reviewerId ?? '', task.qaOwnerId ?? ''];
      const owner = soleEligibleRoleHolder(role, excluded);
      if (owner && assignmentCandidates(task, proposal, 'primaryOwnerId', candidates).some(c => c.id === owner)) proposal.primaryOwnerId = owner;
    }
    if (task.primaryOwnerId || proposal.primaryOwnerId) {
      // Prefer actual approval roles. Ambiguous cases require a deliberate choice.
      for (const field of ['reviewerId', 'qaOwnerId'] as const) {
        if (task[field]) continue;
        const options = assignmentCandidates(task, proposal, field, candidates);
        const preferred = options.filter(m => field === 'qaOwnerId'
          ? m.projectRole === 'qa' || m.projectRole === 'qa_lead' || m.roleSlotNames.some(name => /^(qa|quality assurance)$/i.test(name))
          : m.projectRole === 'project_lead' || m.projectRole === 'reviewer' || m.roleSlotNames.some(name => /^(reviewer|project lead)$/i.test(name)));
        const eligible = preferred.length ? preferred : options;
        if (eligible.length === 1) proposal[field] = eligible[0]!.id;
      }
    }
    return proposal;
  });
}

export function validateAssignmentProposal(task: AssignmentTask, proposal: AssignmentProposal, candidates: Candidate[]): string | null {
  if (task.status === 'done') return 'Completed tasks are not changed.';
  if (task.updatedAt !== proposal.expectedUpdatedAt) return 'Task changed after preview. Refresh and try again.';
  if (!ASSIGNMENT_FIELDS.some(field => proposal[field])) return 'No assignments selected.';
  for (const field of ASSIGNMENT_FIELDS) {
    if (!proposal[field]) continue;
    if (task[field]) return 'Existing assignments are not replaced.';
    if (!assignmentCandidates(task, proposal, field, candidates).some(c => c.id === proposal[field])) {
      return 'Selected person is no longer eligible or conflicts with another assignment.';
    }
    if (field !== 'primaryOwnerId' && !task.primaryOwnerId && !proposal.primaryOwnerId) return 'Assign the owner first.';
  }
  return null;
}
