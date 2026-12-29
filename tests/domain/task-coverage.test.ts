import { describe, expect, it } from 'vitest';
import type { ActivityEvent, TaskDetail, TaskStatus } from '@/domain/types';
import { eligibleCoverageApprovers, formatApprovalCandidateLabel, pendingCoverageRequest } from '@/domain/task-coverage';

function member(id: string, projectRole: TaskDetail['projectMembers'][number]['projectRole'], workspaceRole: TaskDetail['projectMembers'][number]['workspaceRole'] = 'member') {
  return { id, displayName: id, title: '', projectRole, workspaceRole, roleSlotIds: [], roleSlotNames: [] };
}

const coverageEvent: ActivityEvent = {
  id: 'request', workspaceId: 'workspace', projectId: 'project', taskId: 'task',
  taskKey: 'TASK-1', projectKey: 'PROJECT', actorMemberId: 'owner', actorName: 'Owner',
  action: 'coverage_requested', summary: 'Need a reviewer and QA owner',
  metadata: { gate: 'both' }, createdAt: '2026-12-29T00:00:00.000Z',
};

describe('focused task coverage controls', () => {
  it('keeps only independent project approvers and excludes the other approval gate', () => {
    const task = {
      primaryOwnerId: 'owner',
      supporters: [{ id: 'supporter', displayName: 'Supporter', title: '' }],
      projectMembers: [
        member('owner', 'backend'), member('supporter', 'backend'), member('reviewer', 'reviewer'),
        member('qa', 'qa'), member('viewer', 'qa', 'viewer'), member('intern', 'intern'),
      ],
    };
    expect(eligibleCoverageApprovers(task, 'qa').map(m => m.id)).toEqual(['reviewer']);
    expect(eligibleCoverageApprovers(task, 'reviewer').map(m => m.id)).toEqual(['qa']);
  });

  it('surfaces latest outstanding coverage even while the task has not started', () => {
    const task = { status: 'ready' as TaskStatus, reviewerId: null, qaOwnerId: null, activity: [coverageEvent] };
    expect(pendingCoverageRequest(task)).toBe(coverageEvent);
    expect(pendingCoverageRequest({ ...task, reviewerId: 'reviewer' })).toBe(coverageEvent);
    expect(pendingCoverageRequest({ ...task, reviewerId: 'reviewer', qaOwnerId: 'qa' })).toBeNull();
    expect(pendingCoverageRequest({ ...task, status: 'done' })).toBeNull();
    expect(pendingCoverageRequest({ ...task, activity: [] })).toBeNull();
    const reviewerAssigned: ActivityEvent = { ...coverageEvent, id: 'reviewer-assignment', action: 'approval_gate_reassigned', metadata: { field: 'reviewerId', toMemberId: 'reviewer' } };
    const qaAssigned: ActivityEvent = { ...coverageEvent, id: 'qa-assignment', action: 'approval_gate_reassigned', metadata: { field: 'qaOwnerId', toMemberId: 'qa' } };
    expect(pendingCoverageRequest({ ...task, activity: [reviewerAssigned, coverageEvent] })).toBe(coverageEvent);
    expect(pendingCoverageRequest({ ...task, activity: [qaAssigned, reviewerAssigned, coverageEvent] })).toBeNull();
    const reviewerOnly = { ...coverageEvent, metadata: { gate: 'reviewer' } };
    expect(pendingCoverageRequest({ ...task, activity: [reviewerAssigned, reviewerOnly] })).toBeNull();
  });
});

describe('approval candidate labels', () => {
  it('shows the actual responsibility rather than a generic project role', () => {
    expect(formatApprovalCandidateLabel('Iced', 'developer', ['Frontend'])).toBe('Iced (Frontend)');
    expect(formatApprovalCandidateLabel('Paper', 'developer', ['Backend', 'API Security'])).toBe('Paper (Backend / API Security)');
  });

  it('uses the legacy project role if no responsibility slots are staffed', () => {
    expect(formatApprovalCandidateLabel('Teammate', 'qa_lead', [])).toBe('Teammate (QA Lead)');
  });

  it('labels teammates without a project role without inventing one', () => {
    expect(formatApprovalCandidateLabel('New teammate', null, [])).toBe('New teammate (No project role)');
    expect(formatApprovalCandidateLabel('New teammate', null, [], '  Database Engineer  ')).toBe('New teammate (Database Engineer · No project role)');
    expect(formatApprovalCandidateLabel('New teammate', null, ['QA'], 'Database Engineer')).toBe('New teammate (QA)');
    expect(formatApprovalCandidateLabel('Multi-role teammate', undefined, ['Frontend', 'QA'])).toBe('Multi-role teammate (Frontend / QA)');
  });

  it('ignores empty or repeated slot labels', () => {
    expect(formatApprovalCandidateLabel('Teammate', 'developer', [' ', 'QA', 'QA'])).toBe('Teammate (QA)');
  });
});