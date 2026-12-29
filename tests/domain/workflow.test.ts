import { describe, expect, it } from 'vitest';

import { getTransitionOptionsForActor, validateTaskTransition, wouldCreateDependencyCycle } from '@/domain/workflow';

describe('domain workflow and dependencies', () => {
  const lead = { id: 'm-lead', workspaceRole: 'lead' as const };
  const dev = { id: 'm-dev', workspaceRole: 'member' as const };
  const viewer = { id: 'm-viewer', workspaceRole: 'viewer' as const };
  const reviewer = { id: 'm-rev', workspaceRole: 'member' as const };
  const qaOwner = { id: 'm-qa', workspaceRole: 'member' as const };

  it('rejects review rejection without a note and records review_changes_requested with a note', () => {
    const task = {
      status: 'review' as const,
      isBlocked: false,
      primaryOwnerId: dev.id,
      reviewerId: reviewer.id,
      qaOwnerId: qaOwner.id,
    };
    const noNote = validateTaskTransition({
      actor: reviewer,
      projectRole: 'developer',
      isProjectMember: true,
      task,
      targetStatus: 'in_progress',
      note: ' ',
      unresolvedDependencies: [],
    });
    expect(noNote.ok).toBe(false);
    if (!noNote.ok) expect(noNote.code).toBe('NOTE_REQUIRED');

    const withNote = validateTaskTransition({
      actor: reviewer,
      projectRole: 'developer',
      isProjectMember: true,
      task,
      targetStatus: 'in_progress',
      note: 'Missing edge-case test for empty filter result.',
      unresolvedDependencies: [],
    });
    expect(withNote).toEqual({
      ok: true,
      action: 'review_changes_requested',
      label: 'Request Changes (In Progress)',
      isDependencyOverride: false,
    });
  });

  it('forbids unauthorized users and viewers from approving Review or passing QA', () => {
    const reviewTask = {
      status: 'review' as const,
      isBlocked: false,
      primaryOwnerId: dev.id,
      reviewerId: reviewer.id,
      qaOwnerId: qaOwner.id,
    };
    expect(
      validateTaskTransition({
        actor: dev,
        projectRole: 'developer',
        isProjectMember: true,
        task: reviewTask,
        targetStatus: 'qa',
        note: '',
        unresolvedDependencies: [],
      }).ok
    ).toBe(false);

    const qaTask = {
      status: 'qa' as const,
      isBlocked: false,
      primaryOwnerId: dev.id,
      reviewerId: reviewer.id,
      qaOwnerId: qaOwner.id,
    };
    expect(
      validateTaskTransition({
        actor: viewer,
        projectRole: 'qa_lead',
        isProjectMember: true,
        task: qaTask,
        targetStatus: 'done',
        note: '',
        unresolvedDependencies: [],
      }).ok
    ).toBe(false);

    const rejected = validateTaskTransition({
      actor: qaOwner,
      projectRole: 'developer',
      isProjectMember: true,
      task: qaTask,
      targetStatus: 'in_progress',
      note: 'Horizontal scroll clipped on 390px viewport.',
      unresolvedDependencies: [],
    });
    expect(rejected).toEqual({
      ok: true,
      action: 'qa_rejected',
      label: 'Reject QA (In Progress)',
      isDependencyOverride: false,
    });

    // Primary owner and reviewer cannot pass QA even with admin/lead role
    expect(
      validateTaskTransition({
        actor: { id: dev.id, workspaceRole: 'admin' },
        projectRole: 'project_lead',
        isProjectMember: true,
        task: qaTask,
        targetStatus: 'done',
        note: '',
        unresolvedDependencies: [],
      }).ok
    ).toBe(false);
    expect(
      validateTaskTransition({
        actor: { id: reviewer.id, workspaceRole: 'lead' },
        projectRole: 'qa_lead',
        isProjectMember: true,
        task: qaTask,
        targetStatus: 'done',
        note: '',
        unresolvedDependencies: [],
      }).ok
    ).toBe(false);
  });

  it('blocks marking Done when blocked or when prerequisites remain open', () => {
    const blockedTask = {
      status: 'qa' as const,
      isBlocked: true,
      primaryOwnerId: dev.id,
      reviewerId: reviewer.id,
      qaOwnerId: qaOwner.id,
    };
    const blockedRes = validateTaskTransition({
      actor: qaOwner,
      projectRole: 'qa',
      isProjectMember: true,
      task: blockedTask,
      targetStatus: 'done',
      note: '',
      unresolvedDependencies: [],
    });
    expect(blockedRes.ok).toBe(false);
    if (!blockedRes.ok) expect(blockedRes.code).toBe('BLOCKED');

    const depTask = {
      status: 'qa' as const,
      isBlocked: false,
      primaryOwnerId: dev.id,
      reviewerId: reviewer.id,
      qaOwnerId: qaOwner.id,
    };
    const depRes = validateTaskTransition({
      actor: qaOwner,
      projectRole: 'qa_lead',
      isProjectMember: true,
      task: depTask,
      targetStatus: 'done',
      note: '',
      unresolvedDependencies: [{ key: 'API-102', title: 'RBAC guard', status: 'review' }],
    });
    expect(depRes.ok).toBe(false);
    if (!depRes.ok) expect(depRes.code).toBe('UNRESOLVED_DEPENDENCIES');

    // Open prerequisites block Ready -> In Progress, In Progress -> Review, and Review -> QA.
    const openDep = [{ key: 'API-102', title: 'RBAC guard', status: 'in_progress' as const }];
    expect(
      validateTaskTransition({
        actor: dev,
        projectRole: 'backend',
        isProjectMember: true,
        task: { status: 'ready', isBlocked: false, primaryOwnerId: dev.id, reviewerId: reviewer.id, qaOwnerId: qaOwner.id },
        targetStatus: 'in_progress',
        note: '',
        unresolvedDependencies: openDep,
      })
    ).toMatchObject({ ok: false, code: 'UNRESOLVED_DEPENDENCIES' });

    // Manager parallel-prep override works for Ready -> In Progress with explicit reason.
    expect(
      validateTaskTransition({
        actor: lead,
        projectRole: 'project_lead',
        isProjectMember: true,
        task: { status: 'ready', isBlocked: false, primaryOwnerId: dev.id, reviewerId: reviewer.id, qaOwnerId: qaOwner.id },
        targetStatus: 'in_progress',
        note: 'Starting UI scaffold while API finishes',
        allowDependencyOverride: true,
        unresolvedDependencies: openDep,
      })
    ).toMatchObject({ ok: true, isDependencyOverride: true });

    // Non-manager cannot override open prerequisites.
    expect(
      validateTaskTransition({
        actor: dev,
        projectRole: 'backend',
        isProjectMember: true,
        task: { status: 'ready', isBlocked: false, primaryOwnerId: dev.id, reviewerId: reviewer.id, qaOwnerId: qaOwner.id },
        targetStatus: 'in_progress',
        note: 'Trying to skip prerequisite',
        allowDependencyOverride: true,
        unresolvedDependencies: openDep,
      })
    ).toMatchObject({ ok: false, code: 'FORBIDDEN' });

    // Review -> QA and QA -> Done cannot be overridden even by a manager.
    expect(
      validateTaskTransition({
        actor: lead,
        projectRole: 'project_lead',
        isProjectMember: true,
        task: { status: 'review', isBlocked: false, primaryOwnerId: dev.id, reviewerId: lead.id, qaOwnerId: qaOwner.id },
        targetStatus: 'qa',
        note: 'Override attempt',
        allowDependencyOverride: true,
        unresolvedDependencies: openDep,
      })
    ).toMatchObject({ ok: false, code: 'UNRESOLVED_DEPENDENCIES' });
  });

  it('requires an assigned owner or explicit manager reason to start and submit work', () => {
    const task = { status: 'ready' as const, isBlocked: false, primaryOwnerId: dev.id, reviewerId: reviewer.id, qaOwnerId: qaOwner.id };
    const args = { task, isProjectMember: true, unresolvedDependencies: [], targetStatus: 'in_progress' as const, note: '' };
    expect(validateTaskTransition({ ...args, actor: dev, projectRole: 'backend' }).ok).toBe(true);
    expect(validateTaskTransition({ ...args, actor: reviewer, projectRole: 'reviewer' })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(validateTaskTransition({ ...args, actor: lead, projectRole: 'project_lead' })).toMatchObject({ ok: false, code: 'NOTE_REQUIRED' });
    expect(validateTaskTransition({ ...args, actor: lead, projectRole: 'project_lead', note: 'Paper confirmed work started offline' }).ok).toBe(true);
    expect(getTransitionOptionsForActor(lead, 'project_lead', true, task, []).find(t => t.targetStatus === 'in_progress')).toMatchObject({ permitted: true, requiresNote: true, isOverride: true });
    expect(validateTaskTransition({ ...args, task: { ...task, status: 'in_progress' }, targetStatus: 'review', actor: lead, projectRole: 'project_lead' })).toMatchObject({ ok: false, code: 'NOTE_REQUIRED' });
    expect(validateTaskTransition({ ...args, task: { ...task, status: 'review' }, targetStatus: 'qa', actor: lead, projectRole: 'project_lead', note: 'Manager override' })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  });

  it('detects self, direct, and transitive dependency cycles', () => {
    expect(wouldCreateDependencyCycle([], 'A', 'A')).toBe(true);
    expect(wouldCreateDependencyCycle([{ taskId: 'A', dependsOnTaskId: 'B' }], 'B', 'A')).toBe(true);
    expect(
      wouldCreateDependencyCycle(
        [
          { taskId: 'A', dependsOnTaskId: 'B' },
          { taskId: 'B', dependsOnTaskId: 'C' },
        ],
        'C',
        'A'
      )
    ).toBe(true);
    expect(
      wouldCreateDependencyCycle(
        [
          { taskId: 'A', dependsOnTaskId: 'B' },
          { taskId: 'B', dependsOnTaskId: 'C' },
        ],
        'A',
        'D'
      )
    ).toBe(false);
  });

  it('requires assigned independent reviewer before Review and QA owner before QA', () => {
    const noReviewer = validateTaskTransition({
      actor: dev,
      projectRole: 'backend',
      isProjectMember: true,
      task: {
        status: 'in_progress',
        isBlocked: false,
        primaryOwnerId: dev.id,
        reviewerId: null,
        qaOwnerId: null,
      },
      targetStatus: 'review',
      note: '',
      unresolvedDependencies: [],
    });
    expect(noReviewer.ok).toBe(false);
    if (!noReviewer.ok) expect(noReviewer.code).toBe('PREREQUISITE_MISSING');

    const noQaOwner = validateTaskTransition({
      actor: reviewer,
      projectRole: 'backend',
      isProjectMember: true,
      task: {
        status: 'review',
        isBlocked: false,
        primaryOwnerId: dev.id,
        reviewerId: reviewer.id,
        qaOwnerId: null,
      },
      targetStatus: 'qa',
      note: '',
      unresolvedDependencies: [],
    });
    expect(noQaOwner.ok).toBe(false);
    if (!noQaOwner.ok) expect(noQaOwner.code).toBe('PREREQUISITE_MISSING');

    const noOwnerStart = validateTaskTransition({
      actor: dev,
      projectRole: 'backend',
      isProjectMember: true,
      task: {
        status: 'ready',
        isBlocked: false,
        primaryOwnerId: null,
        reviewerId: null,
        qaOwnerId: null,
      },
      targetStatus: 'in_progress',
      note: '',
      unresolvedDependencies: [],
    });
    expect(noOwnerStart.ok).toBe(false);
    if (!noOwnerStart.ok) expect(noOwnerStart.code).toBe('PREREQUISITE_MISSING');
  });
});
