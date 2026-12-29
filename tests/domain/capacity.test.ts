import { describe, expect, it } from 'vitest';

import { calculateMemberCapacity } from '@/domain/capacity';
import type { Task, WorkspaceMember } from '@/domain/types';

function makeMember(overrides: Partial<WorkspaceMember> = {}): WorkspaceMember {
  return {
    id: 'm1',
    workspaceId: 'w1',
    authUserId: null,
    email: 'm1@demo.cadence.local',
    displayName: 'Demo Member',
    title: 'Developer',
    workspaceRole: 'member',
    availabilityStatus: 'available',
    weeklyCapacityHours: 20,
    availabilityNote: '',
    isDemo: true,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    workspaceId: 'w1',
    projectId: 'p1',
    key: 'API-101',
    milestoneId: null,
    phaseId: null,
    responsibleRoleId: null,
    title: 'Sample task',
    description: '',
    acceptanceCriteria: '',
    status: 'in_progress',
    priority: 'medium',
    primaryOwnerId: 'm1',
    reviewerId: null,
    qaOwnerId: null,
    estimatedHours: 10,
    estimateUnit: 'hours',
    dueDate: '2026-12-30',
    isBlocked: false,
    blockerReason: null,
    blockerOwnerId: null,
    blockerNextAction: null,
    blockedSince: null,
    statusChangedAt: '2026-12-27T00:00:00Z',
    completedAt: null,
    isDemo: true,
    createdAt: '2026-12-20T00:00:00Z',
    updatedAt: '2026-12-27T00:00:00Z',
    ...overrides,
  };
}

describe('capacity calculation', () => {
  const now = new Date('2026-12-28T12:00:00Z');

  it('keeps 50% capacity reserved when a task is waiting in Review or QA', () => {
    const member = makeMember({ weeklyCapacityHours: 20, availabilityStatus: 'available' });
    const tasks = [
      makeTask({ id: 't1', status: 'review', estimatedHours: 10 }),
      makeTask({ id: 't2', status: 'qa', estimatedHours: 8 }),
    ];
    const summary = calculateMemberCapacity(member, tasks, new Map(), [], now);
    expect(summary.activeInProgressHours).toBe(0);
    expect(summary.waitingReviewQaReserveHours).toBe(9);
    expect(summary.committedHours).toBe(9);
    expect(summary.loadBand).toBe('has_bandwidth');
  });

  it('accounts for active work, review/QA queue items, supporting tasks, and explicit availability', () => {
    const member = makeMember({ weeklyCapacityHours: 24, availabilityStatus: 'limited' });
    const tasks = [
      makeTask({ id: 't1', status: 'in_progress', primaryOwnerId: 'm1', estimatedHours: 8 }),
      makeTask({ id: 't2', status: 'review', primaryOwnerId: 'm2', reviewerId: 'm1', estimatedHours: 6 }),
      makeTask({ id: 't3', status: 'qa', primaryOwnerId: 'm2', qaOwnerId: 'm1', estimatedHours: 4 }),
      makeTask({ id: 't4', status: 'in_progress', primaryOwnerId: 'm2', estimatedHours: 8 }),
    ];
    const supporters = new Map([['m1', new Set(['t4'])]]);
    const summary = calculateMemberCapacity(member, tasks, supporters, [], now);

    // effective = 24 * 0.5 = 12h
    // committed = 8 (in_progress) + 2 (review queue) + 2 (qa queue) + 2 (supporting 25% of 8h) = 14h
    expect(summary.effectiveCapacityHours).toBe(12);
    expect(summary.committedHours).toBe(14);
    expect(summary.loadBand).toBe('overloaded');
  });

  it('counts unknown supporting estimates without inventing commitment hours', () => {
    const tasks = [
      makeTask({ id: 'support', primaryOwnerId: 'other', estimatedHours: null }),
      makeTask({ id: 'own', primaryOwnerId: 'm1', estimatedHours: 8 }),
    ];
    const summary = calculateMemberCapacity(makeMember(), tasks, new Map([['m1', new Set(['support', 'own'])]]), [], now);
    expect(summary.unestimatedActiveCount).toBe(1);
    expect(summary.supportingHours).toBe(0);
    expect(summary.committedHours).toBe(8);
  });

  it('includes only near-term Ready work and reserves active waiting work separately', () => {
    const tasks = [
      makeTask({ id: 'ready-soon', status: 'ready', dueDate: '2026-12-30', estimatedHours: 10 }),
      makeTask({ id: 'ready-late', status: 'ready', dueDate: '2027-01-14', estimatedHours: 10 }),
      makeTask({ id: 'ready-overdue', status: 'ready', dueDate: '2026-12-20', estimatedHours: 10 }),
      makeTask({ id: 'waiting', status: 'review', estimatedHours: 8 }),
    ];
    const summary = calculateMemberCapacity(makeMember(), tasks, new Map(), [], now);
    expect(summary.readyNearTermCount).toBe(2);
    expect(summary.plannedNearTermHours).toBe(7);
    expect(summary.waitingReviewQaReserveHours).toBe(4);
    expect(summary.committedHours).toBe(11);
  });

  it('marks out_of_office members with 0 effective capacity', () => {
    const member = makeMember({ availabilityStatus: 'out_of_office', weeklyCapacityHours: 32 });
    const summary = calculateMemberCapacity(member, [makeTask()], new Map(), [], now);
    expect(summary.effectiveCapacityHours).toBe(0);
    expect(summary.utilizationRatio).toBeNull();
    expect(summary.loadBand).toBe('out_of_office');
  });

  it('tracks unestimated active tasks transparently without fabricating hours', () => {
    const member = makeMember({ weeklyCapacityHours: 20, availabilityStatus: 'available' });
    const tasks = [
      makeTask({ id: 't1', status: 'in_progress', estimatedHours: null }),
      makeTask({ id: 't2', status: 'review', estimatedHours: 8 }),
      makeTask({ id: 't3', status: 'qa', estimatedHours: null }),
    ];
    const summary = calculateMemberCapacity(member, tasks, new Map(), [], now);
    expect(summary.unestimatedActiveCount).toBe(2);
    expect(summary.activeInProgressHours).toBe(0);
    expect(summary.waitingReviewQaReserveHours).toBe(4);
    expect(summary.committedHours).toBe(4);
    expect(summary.loadBand).toBe('has_bandwidth');
  });
});
