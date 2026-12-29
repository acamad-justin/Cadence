import { describe, expect, it } from 'vitest';

import {
  formatEstimate,
  fromEstimatedHours,
  slugifyRoleName,
  toEstimatedHours,
  wouldCreatePhaseDependencyCycle,
} from '@/domain/phases';
import { buildDashboardSignals, buildProjectReadiness } from '@/domain/readiness';
import type { ProjectPhaseSummary, ProjectRoleSlot, ProjectSummary, TaskListItem } from '@/domain/types';

function makePhase(overrides: Partial<ProjectPhaseSummary> = {}): ProjectPhaseSummary {
  return {
    id: 'ph-1',
    workspaceId: 'w1',
    projectId: 'p1',
    title: 'Phase A: Release blockers',
    objective: '',
    estimatedTimespan: '2-3 weeks',
    startDate: null,
    targetDate: null,
    priority: 'high',
    status: 'active',
    displayOrder: 0,
    createdAt: '2026-12-28T00:00:00Z',
    updatedAt: '2026-12-28T00:00:00Z',
    totalTasks: 5,
    doneTasks: 3,
    blockedCount: 1,
    inProgressCount: 1,
    unownedTaskCount: 0,
    reviewCount: 0,
    qaCount: 0,
    dependsOnPhaseIds: [],
    dependsOnPhaseTitles: [],
    ...overrides,
  };
}

function makeSlot(overrides: Partial<ProjectRoleSlot> = {}): ProjectRoleSlot {
  return {
    id: 'rs-backend',
    workspaceId: 'w1',
    projectId: 'p1',
    name: 'Backend',
    slug: 'backend',
    description: '',
    displayOrder: 0,
    isDefaultSlot: true,
    assignees: [],
    waitingTasks: [
      { id: 't-wait-1', key: 'APP-101', title: 'Build API', status: 'ready', phaseTitle: 'Phase A' },
      { id: 't-wait-2', key: 'APP-102', title: 'Add webhook', status: 'backlog', phaseTitle: 'Phase A' },
    ],
    taskCount: 2,
    openTaskCount: 2,
    createdAt: '2026-12-28T00:00:00Z',
    updatedAt: '2026-12-28T00:00:00Z',
    ...overrides,
  };
}

function makeTaskItem(overrides: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id: 't1',
    workspaceId: 'w1',
    projectId: 'p1',
    key: 'APP-201',
    milestoneId: null,
    phaseId: 'ph-1',
    responsibleRoleId: null,
    title: 'Sample task',
    description: '',
    acceptanceCriteria: '',
    status: 'in_progress',
    priority: 'high',
    primaryOwnerId: 'm1',
    reviewerId: 'm2',
    qaOwnerId: 'm3',
    estimatedHours: 4,
    estimateUnit: 'hours',
    dueDate: '2026-12-20',
    isBlocked: false,
    blockerReason: null,
    blockerOwnerId: null,
    blockerNextAction: null,
    blockedSince: null,
    statusChangedAt: '2026-12-26T00:00:00Z',
    completedAt: null,
    isDemo: false,
    createdAt: '2026-12-20T00:00:00Z',
    updatedAt: '2026-12-26T00:00:00Z',
    projectKey: 'APP',
    projectName: 'Portal',
    milestoneTitle: null,
    phaseTitle: 'Phase A',
    responsibleRoleName: null,
    responsibleRoleVacant: false,
    supportingRoles: [],
    primaryOwner: { id: 'm1', displayName: 'Dev', title: 'Dev' },
    primaryOwnerProjectRole: 'backend',
    reviewer: { id: 'm2', displayName: 'Lead', title: 'Lead' },
    qaOwner: { id: 'm3', displayName: 'QA', title: 'QA' },
    blockerOwner: null,
    supporters: [],
    unresolvedDependencyCount: 0,
    dependencyCount: 0,
    blockingDependencies: [],
    linkCount: 0,
    ageDays: 2,
    ...overrides,
  };
}

describe('phases, estimates, readiness, and consolidated dashboard signals', () => {
  it('converts and formats hours, days, and weeks accurately', () => {
    expect(toEstimatedHours(null, 'days')).toBeNull();
    expect(toEstimatedHours(2, 'days')).toBe(16);
    expect(toEstimatedHours(1.5, 'weeks')).toBe(60);
    expect(fromEstimatedHours(16, 'days')).toBe(2);
    expect(formatEstimate(null, 'hours')).toBe('Not estimated');
    expect(formatEstimate(16, 'days')).toBe('2d');
    expect(formatEstimate(40, 'weeks')).toBe('1w');
    expect(formatEstimate(6, 'hours')).toBe('6h');
    expect(slugifyRoleName('Security & Auth Lead')).toBe('security_auth_lead');
  });

  it('detects self, direct, and transitive phase dependency cycles', () => {
    expect(wouldCreatePhaseDependencyCycle([], 'A', 'A')).toBe(true);
    expect(wouldCreatePhaseDependencyCycle([{ phaseId: 'A', dependsOnPhaseId: 'B' }], 'B', 'A')).toBe(true);
    expect(
      wouldCreatePhaseDependencyCycle(
        [
          { phaseId: 'A', dependsOnPhaseId: 'B' },
          { phaseId: 'B', dependsOnPhaseId: 'C' },
        ],
        'C',
        'A'
      )
    ).toBe(true);
    expect(
      wouldCreatePhaseDependencyCycle([{ phaseId: 'A', dependsOnPhaseId: 'B' }], 'A', 'C')
    ).toBe(false);
  });

  it('consolidates and deduplicates signals prioritized by blockers, vacant roles, approvals, overdue, and readiness', () => {
    const phase = makePhase();
    const vacantBackend = makeSlot();
    const readiness = buildProjectReadiness(
      { id: 'p1', name: 'Portal', summary: 'Portal work' },
      [phase],
      [vacantBackend],
      [
        {
          status: 'ready',
          primaryOwnerId: null,
          reviewerId: null,
          qaOwnerId: null,
          isBlocked: true,
          responsibleRoleId: vacantBackend.id,
          acceptanceCriteria: '',
        },
      ]
    );
    expect(readiness.total).toBe(5);
    expect(readiness.met).toBe(2);
    expect(readiness.readyToLaunch).toBe(false);
    expect(readiness.missingSummary).toBe('Backend role has 2 open task(s) without eligible delivery staffing.');

    const project = {
      id: 'p1',
      workspaceId: 'w1',
      key: 'APP',
      name: 'Portal',
      summary: 'Portal work',
      status: 'active',
      targetDate: null,
      lifecycleStage: 'planning',
      setupStep: 'tasks',
      setupCompletedAt: null,
      requireReviewEvidence: false,
      isDemo: false,
      createdAt: '2026-12-28T00:00:00Z',
      updatedAt: '2026-12-28T00:00:00Z',
      healthSummary: {
        health: 'blocked',
        reason: 'Blocked task',
        totalTasks: 5,
        doneTasks: 3,
        openTasks: 2,
        blockedCount: 1,
        overdueCount: 1,
        unownedCount: 2,
        reviewCount: 1,
        qaCount: 0,
        inProgressCount: 1,
        agingCount: 0,
      },
      memberCount: 1,
      milestoneCount: 0,
      completedMilestoneCount: 0,
      nextMilestone: null,
      actorProjectRole: 'project_lead',
      actorRoleNames: ['Project Lead'],
      activePhases: [],
      vacantRoles: [{ id: vacantBackend.id, name: 'Backend', openTaskCount: 2 }],
      unownedTaskCount: 2,
      readiness,
    } satisfies ProjectSummary;

    const blockedAndOverdue = makeTaskItem({
      id: 't-blk',
      key: 'APP-200',
      isBlocked: true,
      blockerReason: 'Waiting on DNS',
      dueDate: '2026-12-19',
    });
    const reviewTask = makeTaskItem({ id: 't-rev', key: 'APP-201', status: 'review', dueDate: '2027-01-10' });
    const pureOverdue = makeTaskItem({ id: 't-od', key: 'APP-202', dueDate: '2026-12-15' });

    const signals = buildDashboardSignals(
      [project],
      new Map([['p1', [phase]]]),
      new Map([['p1', [vacantBackend]]]),
      {
        blockers: [blockedAndOverdue],
        overdueTasks: [blockedAndOverdue, pureOverdue],
        reviewQueue: [reviewTask],
        qaQueue: [],
      }
    );

    // Order: blocker -> vacant_role -> approval -> overdue (and NO duplicate unowned, overdue-for-blocked, or readiness!)
    expect(signals.map((s) => s.category)).toEqual(['blocker', 'vacant_role', 'approval', 'overdue']);
    expect(signals[0]!.taskId).toBe('t-blk');
    expect(signals[1]!.href).toBe('/projects/p1?tab=responsibilities&role=rs-backend');
    expect(signals[2]!.taskId).toBe('t-rev');
    expect(signals[3]!.taskId).toBe('t-od');
  });
});
