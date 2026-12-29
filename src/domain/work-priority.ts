import type { DashboardSignal, ProjectRole, TaskListItem, WorkspaceMember, WorkspaceRole } from './types';
import { canQaTask, canReviewTask, isEligibleProjectApprover } from './permissions';

type RankedTask = Pick<TaskListItem, 'id' | 'key' | 'title' | 'priority' | 'dueDate' | 'ageDays'>;
const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3 } as const;
export function isOverdueDate(dueDate: string | null, now = Date.now()): boolean {
  return !!dueDate && new Date(`${dueDate}T23:59:59Z`).getTime() < now;
}

export function compareWorkTasks(a: RankedTask, b: RankedTask, now = Date.now()): number {
  return Number(isOverdueDate(b.dueDate, now)) - Number(isOverdueDate(a.dueDate, now))
    || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
    || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999')
    || b.ageDays - a.ageDays || a.key.localeCompare(b.key);
}

export type WorkActionKind = 'blocker' | 'review' | 'qa' | 'active' | 'ready' | 'backlog' | 'extension';
export type WorkAction = RankedTask & { kind: WorkActionKind; unblocks?: Array<{ id: string; key: string; title: string }> };
type DependencyTask = Pick<TaskListItem, 'id' | 'key' | 'title' | 'status' | 'blockingDependencies' | 'unresolvedDependencyCount'>;
const approval = (a: WorkAction) => a.kind === 'review' || a.kind === 'qa';

/**
 * Find directly actionable roots of actual unresolved dependency chains.
 * Text in a blocker note is never treated as a dependency. Missing context
 * cannot establish that a task is actionable, and cycles terminate safely.
 */
export function rankDependencyAwareActions(
  candidates: WorkAction[],
  waitingTargets: DependencyTask[],
  dependencyContext: DependencyTask[],
): WorkAction[] {
  const taskMap = new Map([...dependencyContext, ...waitingTargets].map((task) => [task.id, task]));
  const eligible = candidates.filter((candidate) => {
    if (candidate.kind === 'extension') return true;
    const task = taskMap.get(candidate.id);
    return !task || task.unresolvedDependencyCount === 0;
  });
  const candidateIds = new Set(eligible.filter((a) => a.kind !== 'extension').map((a) => a.id));
  const impact = new Map<string, Map<string, { id: string; key: string; title: string }>>();
  // A candidate can help multiple independent downstream tasks. Count each only once.
  for (const target of waitingTargets) {
    const visited = new Set<string>([target.id]);
    const visit = (id: string) => {
      if (visited.has(id)) return;
      visited.add(id);
      if (candidateIds.has(id)) {
        let leaves = impact.get(id);
        if (!leaves) { leaves = new Map(); impact.set(id, leaves); }
        leaves.set(target.id, { id: target.id, key: target.key, title: target.title });
      }
      const task = taskMap.get(id);
      if (!task || task.status === 'done') return;
      for (const dep of task.blockingDependencies) {
        if (dep.status !== 'done') visit(dep.taskId);
      }
    };
    for (const dep of target.blockingDependencies) {
      if (dep.status !== 'done') visit(dep.taskId);
    }
  }
  return eligible.map((candidate) => ({
    ...candidate,
    unblocks: candidate.kind === 'extension' ? undefined : [...(impact.get(candidate.id)?.values() ?? [])],
  }));
}


export function recommendWorkAction(candidates: WorkAction[], now = Date.now()): WorkAction | null {
  const rank = (a: WorkAction) => {
    if (a.unblocks?.length) return -1;
    if (a.kind === 'blocker') return 0;
    if (approval(a) && isOverdueDate(a.dueDate, now)) return 1;
    if (a.kind === 'active' && (a.priority === 'urgent' || isOverdueDate(a.dueDate, now))) return 2;
    if (a.kind === 'extension' && isOverdueDate(a.dueDate, now)) return 3;
    if (approval(a)) return 4;
    if (a.kind === 'extension') return 5;
    if (a.kind === 'active') return 6;
    return a.kind === 'ready' ? 7 : 8;
  };
  return [...candidates].sort((a, b) => rank(a) - rank(b) || (b.unblocks?.length ?? 0) - (a.unblocks?.length ?? 0) || compareWorkTasks(a, b, now))[0] ?? null;
}

export function dashboardSignalDestination(signal: DashboardSignal, role: WorkspaceRole) {
  if (role !== 'viewer' && signal.actionableForActor) return { label: signal.actionLabel, href: signal.href, focusSection: signal.focusSection ?? null };
  if (role !== 'viewer' && !signal.actionableForActor) {
    if (signal.taskId) return { label: 'View task', href: null, focusSection: null };
    return { label: signal.category === 'approval' ? 'View approval queue' : 'View project', href: signal.href, focusSection: null };
  }
  if (signal.taskId) return { label: 'View task', href: null, focusSection: null };
  if (signal.category === 'approval') return { label: 'View approval queue', href: signal.href, focusSection: null };
  return {
    label: 'View project',
    href: signal.projectId ? `/projects/${signal.projectId}` : signal.href,
    focusSection: null,
  };
}

export function sortDashboardSignals(signals: DashboardSignal[], role: WorkspaceRole): DashboardSignal[] {
  const severity = { high: 0, medium: 1, info: 2 } as const;
  return [...signals].sort((a, b) =>
    (role === 'viewer' ? 0 : Number(b.actionableForActor) - Number(a.actionableForActor))
    || severity[a.severity] - severity[b.severity]);
}


/**
 * A lead's queue contains operational decisions and handoff coordination.
 * Team-owned blockers and approvals stay visible but are not labeled as a mutation.
 */
export function leadDecisionQueue(signals: DashboardSignal[]): DashboardSignal[] {
  const rank: Partial<Record<DashboardSignal['category'], number>> = {
    blocker: 0, approval: 1, extension: 2, coverage_request: 3, unowned: 4, vacant_role: 5,
  };
  const severity = { high: 0, medium: 1, info: 2 } as const;
  return signals.filter((signal) => signal.category in rank)
    .sort((a, b) => Number(b.actionableForActor) - Number(a.actionableForActor)
      || (rank[a.category] ?? 99) - (rank[b.category] ?? 99)
      || severity[a.severity] - severity[b.severity] || a.id.localeCompare(b.id));
}


export function canActOnApproval(
  actor: Pick<WorkspaceMember, 'id' | 'workspaceRole'>,
  task: Pick<TaskListItem, 'status' | 'isBlocked' | 'unresolvedDependencyCount' | 'primaryOwnerId' | 'reviewerId' | 'qaOwnerId' | 'supporters'>,
  projectRole: ProjectRole | null,
): boolean {
  if (task.isBlocked || task.unresolvedDependencyCount > 0 || !isEligibleProjectApprover(actor.workspaceRole, projectRole)) return false;
  const supporters = task.supporters.map((member) => member.id);
  if (task.status === 'review') return canReviewTask(actor, task, projectRole, supporters);
  if (task.status === 'qa') return canQaTask(actor, task, projectRole, supporters);
  return false;
}
