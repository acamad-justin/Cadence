import { describe, it, expect } from 'vitest';
import { buildProjectReadiness, isProjectSetupStepComplete, roleReadinessBreakdown } from '@/domain/readiness';
import type { ProjectRoleSlot, TaskListItem } from '@/domain/types';

const slot = (id: string, name: string, openTaskCount: number, workspaceRole?: 'member' | 'viewer') => ({
  id, name, openTaskCount, assignees: workspaceRole ? [{ id: name, displayName: name, title: '', workspaceRole, availabilityStatus: 'available' }] : [],
} as ProjectRoleSlot);
const project = { id: 'p1', name: 'Project', summary: 'Real outcome' };
const task = { status: 'backlog', primaryOwnerId: 'owner', reviewerId: 'reviewer', qaOwnerId: 'qa', isBlocked: false, responsibleRoleId: 'backend', acceptanceCriteria: 'Well defined' } as TaskListItem;

describe('truthful readiness', () => {
  it('distinguishes configured, staffed, observer, optional and delivery vacancies', () => {
    const roles = [
      slot('backend', 'Backend', 1, 'member'),
      slot('frontend', 'Frontend', 0),
      slot('database', 'Database', 2, 'viewer'),
      slot('observer', 'Stakeholder', 0, 'viewer')
    ];
    const summary = roleReadinessBreakdown(roles);
    expect(summary.configured).toBe(4);
    expect(summary.staffed.map(s => s.id)).toEqual(['backend']);
    expect(summary.incomplete.map(s => s.id)).toEqual(['database']);
    expect(summary.optional.map(s => s.id)).toEqual(['frontend']);
    expect(summary.observers.map(s => s.id)).toEqual(['observer']);
    expect(buildProjectReadiness(project, [], roles, [task]).readyToLaunch).toBe(false);
  });

  it('allows optional roles and phases to remain unfilled without marking skipped steps complete', () => {
    const roles = [slot('backend', 'Backend', 1, 'member'), slot('frontend', 'Frontend', 0)];
    const readiness = buildProjectReadiness(project, [], roles, [task]);
    const planning = { lifecycleStage: 'planning', setupCompletedAt: null } as const;
    expect(readiness.readyToLaunch).toBe(true);
    expect(isProjectSetupStepComplete('responsibilities', planning, readiness, 0)).toBe(true);
    expect(isProjectSetupStepComplete('phases', planning, readiness, 0)).toBe(false);
    expect(isProjectSetupStepComplete('tasks', planning, readiness, 0)).toBe(true);
    expect(isProjectSetupStepComplete('launch', planning, readiness, 0)).toBe(false);
    const unready = buildProjectReadiness(project, [], roles, [{ ...task, primaryOwnerId: null, reviewerId: null }]);
    expect(isProjectSetupStepComplete('tasks', planning, unready, 0)).toBe(false);
    expect(isProjectSetupStepComplete('readiness', planning, unready, 0)).toBe(false);
    expect(unready.checks.find(c => c.id === 'ownership')?.href).toContain('assign=owners');
    expect(unready.checks.find(c => c.id === 'gates')?.href).toContain('assign=coverage');
  });
});
