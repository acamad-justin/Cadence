import { describe, expect, it } from 'vitest';

import {
  canCreateProject,
  canDeleteTask,
  canManageInvitations,
  canManageProject,
  canMutateProjectTasks,
  canQaTask,
  canReviewTask,
  canUpdateMemberAvailability,
  validateApprovalAssignments,
} from '@/domain/permissions';

describe('domain permissions', () => {
  const admin = { id: 'm-admin', workspaceRole: 'admin' as const };
  const lead = { id: 'm-lead', workspaceRole: 'lead' as const };
  const member = { id: 'm-member', workspaceRole: 'member' as const };
  const viewer = { id: 'm-viewer', workspaceRole: 'viewer' as const };

  it('restricts invitation management and project creation to admin/lead', () => {
    expect(canManageInvitations(admin)).toBe(true);
    expect(canManageInvitations(lead)).toBe(true);
    expect(canManageInvitations(member)).toBe(false);
    expect(canManageInvitations(viewer)).toBe(false);

    expect(canCreateProject(admin)).toBe(true);
    expect(canCreateProject(lead)).toBe(true);
    expect(canCreateProject(member)).toBe(false);
    expect(canCreateProject(viewer)).toBe(false);
  });

  it('blocks viewers from all mutations even if assigned a project role', () => {
    expect(canManageProject(viewer, 'project_lead')).toBe(false);
    expect(canMutateProjectTasks(viewer, true)).toBe(false);
    expect(canReviewTask(viewer, { primaryOwnerId: 'm-other', reviewerId: viewer.id }, 'reviewer')).toBe(false);
    expect(canQaTask(viewer, { primaryOwnerId: 'm-other', reviewerId: 'm-rev', qaOwnerId: viewer.id }, 'qa_lead')).toBe(false);
    expect(canDeleteTask(viewer, 'project_lead')).toBe(false);
    expect(canUpdateMemberAvailability(viewer, viewer.id)).toBe(false);
  });

  it('separates workspace role from dynamic project role', () => {
    expect(canManageProject(member, 'project_lead')).toBe(true);
    expect(canManageProject(member, 'developer')).toBe(false);
    expect(canMutateProjectTasks(member, true)).toBe(true);
    expect(canMutateProjectTasks(member, false)).toBe(false);
    expect(canDeleteTask(member, 'project_lead')).toBe(true);
    expect(canDeleteTask(member, 'developer')).toBe(false);
  });

  it('restricts review and QA actions to their independent assigned owners', () => {
    const task = { primaryOwnerId: 'm-owner', reviewerId: 'm-member', qaOwnerId: 'm-qa' };
    expect(canReviewTask(member, task, 'developer')).toBe(true);
    expect(canReviewTask({ id: 'm-owner', workspaceRole: 'admin' }, task, 'project_lead')).toBe(false);
    expect(canReviewTask({ id: 'm-sup', workspaceRole: 'admin' }, task, 'project_lead', ['m-sup'])).toBe(false);
    expect(canReviewTask({ id: 'm-other', workspaceRole: 'member' }, task, 'developer')).toBe(false);
    expect(canReviewTask({ id: 'm-other', workspaceRole: 'member' }, task, 'reviewer')).toBe(false);

    expect(canQaTask({ id: 'm-qa', workspaceRole: 'member' }, task, 'developer')).toBe(true);
    expect(canQaTask(member, task, 'qa_lead')).toBe(false); // reviewer cannot also pass QA
    expect(canQaTask({ id: 'm-owner', workspaceRole: 'admin' }, task, 'project_lead')).toBe(false);
    expect(canQaTask({ id: 'm-other', workspaceRole: 'member' }, task, 'qa_lead')).toBe(false);
  });

  it('rejects ordinary member gate reassignment, self-approval, and ineligible approvers', () => {
    const directory: Record<string, { id: string; displayName: string; workspaceRole: 'admin' | 'member' | 'viewer'; projectRole: 'project_lead' | 'developer' | 'intern' | 'stakeholder' | null }> = {
      'm-admin': { id: 'm-admin', displayName: 'Admin', workspaceRole: 'admin', projectRole: 'project_lead' },
      'm-dev': { id: 'm-dev', displayName: 'Dev', workspaceRole: 'member', projectRole: 'developer' },
      'm-rev': { id: 'm-rev', displayName: 'Rev', workspaceRole: 'member', projectRole: 'developer' },
      'm-qa': { id: 'm-qa', displayName: 'QA', workspaceRole: 'member', projectRole: 'developer' },
      'm-intern': { id: 'm-intern', displayName: 'Intern', workspaceRole: 'member', projectRole: 'intern' },
      'm-out': { id: 'm-out', displayName: 'Outside', workspaceRole: 'member', projectRole: null },
      'm-viewer': { id: 'm-viewer', displayName: 'Viewer', workspaceRole: 'viewer', projectRole: 'stakeholder' },
    };
    const resolve = (id: string) => directory[id] ?? null;

    // Ordinary member cannot reassign reviewerId on update
    expect(
      validateApprovalAssignments({
        actor: { id: 'm-dev', workspaceRole: 'member' },
        actorProjectRole: 'developer',
        isUpdate: true,
        existingReviewerId: 'm-rev',
        existingQaOwnerId: 'm-qa',
        nextPrimaryOwnerId: 'm-dev',
        nextSupporterIds: [],
        nextReviewerId: 'm-dev',
        nextQaOwnerId: 'm-qa',
        resolveAssignee: resolve,
      })
    ).toMatchObject({ ok: false, status: 403 });

    // Ordinary member cannot self-assign on create
    expect(
      validateApprovalAssignments({
        actor: { id: 'm-dev', workspaceRole: 'member' },
        actorProjectRole: 'developer',
        isUpdate: false,
        existingReviewerId: null,
        existingQaOwnerId: null,
        nextPrimaryOwnerId: 'm-out',
        nextSupporterIds: [],
        nextReviewerId: 'm-dev',
        nextQaOwnerId: 'm-qa',
        resolveAssignee: resolve,
      })
    ).toMatchObject({ ok: false, status: 403 });

    // Reviewer and QA must be distinct
    expect(
      validateApprovalAssignments({
        actor: { id: 'm-admin', workspaceRole: 'admin' },
        actorProjectRole: 'project_lead',
        isUpdate: true,
        existingReviewerId: null,
        existingQaOwnerId: null,
        nextPrimaryOwnerId: 'm-dev',
        nextSupporterIds: [],
        nextReviewerId: 'm-rev',
        nextQaOwnerId: 'm-rev',
        resolveAssignee: resolve,
      })
    ).toMatchObject({ ok: false, status: 400, code: 'APPROVAL_CONFLICT' });

    // Non-project member, intern, and viewer rejected
    for (const badId of ['m-out', 'm-intern', 'm-viewer']) {
      expect(
        validateApprovalAssignments({
          actor: { id: 'm-admin', workspaceRole: 'admin' },
          actorProjectRole: 'project_lead',
          isUpdate: true,
          existingReviewerId: null,
          existingQaOwnerId: null,
          nextPrimaryOwnerId: 'm-dev',
          nextSupporterIds: [],
          nextReviewerId: badId,
          nextQaOwnerId: 'm-qa',
          resolveAssignee: resolve,
        })
      ).toMatchObject({ ok: false, status: 400, code: 'INVALID_APPROVER' });
    }
  });

  it('allows members to update only their own availability', () => {
    expect(canUpdateMemberAvailability(member, member.id)).toBe(true);
    expect(canUpdateMemberAvailability(member, 'm-other')).toBe(false);
    expect(canUpdateMemberAvailability(lead, 'm-other')).toBe(true);
  });

  it('supports dynamic project responsibilities as eligible approvers and QA owners', () => {
    const dynamicRoles = ['backend', 'frontend', 'database', 'qa', 'flexible'] as const;
    for (const role of dynamicRoles) {
      expect(
        validateApprovalAssignments({
          actor: admin,
          actorProjectRole: 'project_lead',
          isUpdate: true,
          existingReviewerId: null,
          existingQaOwnerId: null,
          nextPrimaryOwnerId: 'm-owner',
          nextSupporterIds: [],
          nextReviewerId: 'm-rev',
          nextQaOwnerId: 'm-qa',
          resolveAssignee: (id) => ({
            id,
            displayName: id,
            workspaceRole: 'member',
            projectRole: role,
          }),
        })
      ).toEqual({ ok: true });
    }

    const task = { primaryOwnerId: 'm-owner', reviewerId: 'm-rev', qaOwnerId: null };
    expect(canQaTask({ id: 'm-qa', workspaceRole: 'member' }, task, 'qa')).toBe(false);
  });
});
