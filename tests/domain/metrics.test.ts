import { describe, expect, it } from 'vitest';

import { deriveProjectHealth } from '@/domain/metrics';
import type { Milestone, Task } from '@/domain/types';

const now = new Date('2026-12-28T12:00:00Z');

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    workspaceId: 'w1',
    projectId: 'p1',
    key: 'API-101',
    milestoneId: null,
    phaseId: null,
    responsibleRoleId: null,
    title: 'Sample',
    description: '',
    acceptanceCriteria: '',
    status: 'in_progress',
    priority: 'medium',
    primaryOwnerId: 'm1',
    reviewerId: null,
    qaOwnerId: null,
    estimatedHours: 4,
    estimateUnit: 'hours',
    dueDate: '2027-01-05',
    isBlocked: false,
    blockerReason: null,
    blockerOwnerId: null,
    blockerNextAction: null,
    blockedSince: null,
    statusChangedAt: '2026-12-27T12:00:00Z',
    completedAt: null,
    isDemo: true,
    createdAt: '2026-12-20T00:00:00Z',
    updatedAt: '2026-12-27T12:00:00Z',
    ...overrides,
  };
}

describe('project health derivation', () => {
  it('distinguishes on_track, at_risk, blocked, and completed from real counts', () => {
    const milestones: Milestone[] = [];

    expect(deriveProjectHealth({ status: 'active' }, [makeTask({ status: 'done' })], milestones, now).health).toBe(
      'completed'
    );

    expect(
      deriveProjectHealth(
        { status: 'active' },
        [makeTask({ reviewerId: 'm2', qaOwnerId: 'm3' })],
        milestones,
        now
      ).health
    ).toBe('on_track');

    expect(
      deriveProjectHealth({ status: 'active' }, [makeTask({ dueDate: '2026-12-20' })], milestones, now).health
    ).toBe('at_risk');

    expect(
      deriveProjectHealth(
        { status: 'active' },
        [makeTask({ isBlocked: true, priority: 'high' })],
        milestones,
        now
      ).health
    ).toBe('blocked');

    // A project marked completed with open tasks must not report completed health
    expect(
      deriveProjectHealth(
        { status: 'completed' },
        [makeTask({ status: 'in_progress' })],
        milestones,
        now
      ).health
    ).not.toBe('completed');

    // A project with incomplete phases must not report completed health even when all tasks are done
    expect(
      deriveProjectHealth({ status: 'completed' }, [makeTask({ status: 'done' })], milestones, now, 1).health
    ).not.toBe('completed');
  });

  it('reports not_started health for empty projects instead of on_track', () => {
    const empty = deriveProjectHealth({ status: 'active' }, [], [], now);
    expect(empty.health).toBe('not_started');
    expect(empty.totalTasks).toBe(0);
  });

  it('never labels a project on_track when open tasks are unassigned', () => {
    const summary = deriveProjectHealth(
      { status: 'active' },
      [makeTask({ primaryOwnerId: null, status: 'ready', dueDate: '2027-02-01' })],
      [],
      now
    );

    expect(summary.health).toBe('at_risk');
    expect(summary.unownedCount).toBe(1);
    expect(summary.reason).toContain('1 unassigned open task');
  });
});
