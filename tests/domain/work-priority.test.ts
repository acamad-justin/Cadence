import { describe, expect, it } from 'vitest';
import { canActOnApproval, dashboardSignalDestination, leadDecisionQueue, rankDependencyAwareActions, recommendWorkAction, sortDashboardSignals, type WorkAction } from '@/domain/work-priority';
import type { DashboardSignal, TaskListItem } from '@/domain/types';

const now = Date.parse('2026-12-29T12:00:00Z');
function work(kind: WorkAction['kind'], priority: WorkAction['priority'] = 'medium', dueDate: string | null = null): WorkAction {
  return { kind, id: kind, key: kind.toUpperCase(), title: kind, priority, dueDate, ageDays: 2 };
}
function signal(category: DashboardSignal['category'], overrides: Partial<DashboardSignal> = {}): DashboardSignal {
  return {
    id: category, category, severity: 'medium', projectId: 'project1', projectKey: 'PRJ', projectName: 'Example',
    taskId: null, roleSlotId: null, phaseId: null, count: 1, message: 'Attention',
    actionLabel: 'Resume setup', href: '/projects/project1?setup=1', actionableForActor: false, ...overrides,
  };
}

describe('role-aware next action and attention ordering', () => {
  it('prioritizes a personally owned blocker over approvals and queued work', () => {
    expect(recommendWorkAction([work('ready', 'urgent'), work('review', 'urgent'), work('blocker')], now)?.kind).toBe('blocker');
  });
  it('prioritizes overdue QA over urgent active work and high-priority ready tasks', () => {
    expect(recommendWorkAction([work('active', 'urgent'), work('ready', 'high'), work('qa', 'medium', '2026-12-28')], now)?.kind).toBe('qa');
  });
  it('continues urgent active work before routine approvals but routine approvals before new work', () => {
    expect(recommendWorkAction([work('review'), work('active', 'urgent')], now)?.kind).toBe('active');
    expect(recommendWorkAction([work('qa'), work('ready', 'urgent')], now)?.kind).toBe('qa');
  });
  it('continues active work before starting ready or backlog tasks', () => {
    expect(recommendWorkAction([work('backlog', 'urgent'), work('ready', 'urgent'), work('active', 'low')], now)?.kind).toBe('active');
    expect(recommendWorkAction([], now)).toBeNull();
  });
  it('does not offer a viewer setup or unblock controls', () => {
    expect(dashboardSignalDestination(signal('readiness'), 'viewer')).toEqual({ label: 'View project', href: '/projects/project1', focusSection: null });
    const blocker = signal('blocker', { taskId: 'task1', actionLabel: 'Unblock task', focusSection: 'dependencies' });
    expect(dashboardSignalDestination(blocker, 'viewer')).toEqual({ label: 'View task', href: null, focusSection: null });
    expect(dashboardSignalDestination(blocker, 'lead').label).toBe('View task');
    expect(dashboardSignalDestination({ ...blocker, actionableForActor: true }, 'lead').label).toBe('Unblock task');
  });
  it('prioritizes actionable decisions for leads and severity for viewers', () => {
    const high = signal('blocker', { severity: 'high' });
    const action = signal('coverage_request', { actionableForActor: true });
    expect(sortDashboardSignals([high, action], 'lead')[0]).toBe(action);
    expect(sortDashboardSignals([high, action], 'viewer')[0]).toBe(high);
  });
});


describe('dependency-aware recommendations', () => {
  type ContextTask = Pick<TaskListItem, 'id' | 'key' | 'title' | 'status' | 'blockingDependencies' | 'unresolvedDependencyCount'>;
  const ctx = (id: string, dependencies: ContextTask[] = [], status: ContextTask['status'] = 'in_progress'): ContextTask => ({
    id, key: id, title: id, status, unresolvedDependencyCount: dependencies.length,
    blockingDependencies: dependencies.map((dep) => ({
      taskId: dep.id, key: dep.key, title: dep.title, status: dep.status,
      isBlocked: false, projectId: 'project1', projectName: 'Example', primaryOwnerName: null,
    })),
  });
  const candidate = (kind: WorkAction['kind'], id: string): WorkAction => ({ ...work(kind), id, key: id, title: id });

  it('recommends the root review instead of a blocked downstream task', () => {
    const root = ctx('API-102', [], 'review');
    const downstream = ctx('PORT-202', [root]);
    const blocker = candidate('blocker', downstream.id);
    const review = candidate('review', root.id);
    const ranked = rankDependencyAwareActions([blocker, review, work('active', 'urgent')], [downstream], [root, downstream]);
    expect(ranked.some((action) => action.id === downstream.id)).toBe(false);
    expect(recommendWorkAction(ranked, now)).toMatchObject({ id: root.id, unblocks: [{ id: downstream.id }] });
  });
  it('follows transitive links and deduplicates a target reached through two branches', () => {
    const root = ctx('ROOT', [], 'qa');
    const middle1 = ctx('MIDDLE1', [root]);
    const middle2 = ctx('MIDDLE2', [root]);
    const downstream = ctx('DOWNSTREAM', [middle1, middle2]);
    const ranked = rankDependencyAwareActions([candidate('qa', root.id), candidate('blocker', middle1.id)], [downstream], [root, middle1, middle2, downstream]);
    expect(recommendWorkAction(ranked, now)).toMatchObject({ id: root.id, unblocks: [{ id: downstream.id }] });
  });
  it('does not recommend a linked task if the actor cannot act on it', () => {
    const root = ctx('ROOT', [], 'review');
    const downstream = ctx('DOWNSTREAM', [root]);
    const ranked = rankDependencyAwareActions([candidate('blocker', downstream.id), work('ready')], [downstream], [root, downstream]);
    expect(recommendWorkAction(ranked, now)?.kind).toBe('ready');
  });
  it('does not treat textual key mentions or completed links as actionable dependencies', () => {
    const root = ctx('ROOT', [], 'done');
    const downstream = ctx('DOWNSTREAM', [root]);
    const textOnly = { ...ctx('TEXT'), title: 'Waiting for ROOT' };
    const ranked = rankDependencyAwareActions([candidate('review', root.id)], [downstream, textOnly], [root, downstream, textOnly]);
    expect(ranked[0]?.unblocks).toEqual([]);
  });
  it('terminates when old imported context contains cyclic links', () => {
    const a = ctx('A');
    const b = ctx('B', [a]);
    const cycle = ctx('A', [b]);
    expect(rankDependencyAwareActions([candidate('blocker', 'A'), candidate('blocker', 'B')], [cycle], [cycle, b])).toEqual([]);
  });
  it('lead queue puts actor decisions first, then blockers, approvals, extensions and staffing', () => {
    const items = [
      signal('unowned', { actionableForActor: true }),
      signal('overdue', { actionableForActor: false }),
      signal('extension', { actionableForActor: true }),
      signal('approval', { actionableForActor: true }),
      signal('blocker', { actionableForActor: true }),
      signal('readiness'),
    ];
    expect(leadDecisionQueue(items).map((s) => s.category)).toEqual(['blocker', 'approval', 'extension', 'unowned']);
  });
});


describe('approval eligibility', () => {
  const actor = { id: 'actor', workspaceRole: 'member' as const };
  const task = { status: 'review' as const, isBlocked: false, unresolvedDependencyCount: 0, primaryOwnerId: 'owner', reviewerId: 'actor', qaOwnerId: 'qa', supporters: [] };
  it('permits an independent assigned reviewer with an eligible project role', () => {
    expect(canActOnApproval(actor, task, 'frontend')).toBe(true);
  });
  it('rejects stale reviewer assignment, own work, blockers or unresolved dependencies', () => {
    expect(canActOnApproval(actor, task, null)).toBe(false);
    expect(canActOnApproval(actor, { ...task, primaryOwnerId: 'actor' }, 'frontend')).toBe(false);
    expect(canActOnApproval(actor, { ...task, isBlocked: true }, 'frontend')).toBe(false);
    expect(canActOnApproval(actor, { ...task, unresolvedDependencyCount: 1 }, 'frontend')).toBe(false);
  });
  it('rejects QA by the reviewer or a supporter', () => {
    const qaTask = { ...task, status: 'qa' as const, reviewerId: 'reviewer', qaOwnerId: 'actor' };
    expect(canActOnApproval(actor, qaTask, 'qa')).toBe(true);
    expect(canActOnApproval(actor, { ...qaTask, reviewerId: 'actor' }, 'qa')).toBe(false);
    expect(canActOnApproval(actor, { ...qaTask, supporters: [{ id: 'actor', displayName: 'Member', title: 'Dev' }] }, 'qa')).toBe(false);
  });
});
