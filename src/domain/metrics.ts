import type { Milestone, Project, ProjectHealth, ProjectHealthSummary, Task } from './types';

export const AGING_THRESHOLD_DAYS = 4;

export function getTaskAgeDays(task: Pick<Task, 'status' | 'statusChangedAt'>, now: Date = new Date()): number {
  if (task.status === 'done') return 0;
  const changed = new Date(task.statusChangedAt).getTime();
  if (Number.isNaN(changed)) return 0;
  return Math.max(0, Math.floor((now.getTime() - changed) / 86_400_000));
}

export function isTaskOverdue(task: Pick<Task, 'status' | 'dueDate'>, now: Date = new Date()): boolean {
  if (task.status === 'done' || !task.dueDate) return false;
  const dueEndOfDay = new Date(`${task.dueDate}T23:59:59Z`).getTime();
  return dueEndOfDay < now.getTime();
}

export function isTaskAging(
  task: Pick<Task, 'status' | 'statusChangedAt'>,
  now: Date = new Date(),
  thresholdDays: number = AGING_THRESHOLD_DAYS
): boolean {
  if (task.status !== 'in_progress' && task.status !== 'review' && task.status !== 'qa') {
    return false;
  }
  return getTaskAgeDays(task, now) >= thresholdDays;
}

export function isMilestoneMissed(milestone: Pick<Milestone, 'status' | 'targetDate'>, now: Date = new Date()): boolean {
  if (milestone.status === 'completed') return false;
  const dueEndOfDay = new Date(`${milestone.targetDate}T23:59:59Z`).getTime();
  return dueEndOfDay < now.getTime();
}

export function deriveProjectHealth(
  project: Pick<Project, 'status'>,
  tasks: Task[],
  milestones: Milestone[],
  now: Date = new Date(),
  incompletePhaseCount: number = 0,
  missingGateCount?: number
): ProjectHealthSummary {
  const totalTasks = tasks.length;
  const doneTasks = tasks.filter((t) => t.status === 'done').length;
  const openTasks = totalTasks - doneTasks;
  const blockedCount = tasks.filter((t) => t.status !== 'done' && t.isBlocked).length;
  const overdueCount = tasks.filter((t) => isTaskOverdue(t, now)).length;
  const unownedCount = tasks.filter((t) => t.status !== 'done' && !t.primaryOwnerId).length;
  const reviewCount = tasks.filter((t) => t.status === 'review').length;
  const qaCount = tasks.filter((t) => t.status === 'qa').length;
  const inProgressCount = tasks.filter((t) => t.status === 'in_progress').length;
  const agingCount = tasks.filter((t) => isTaskAging(t, now)).length;
  const missedMilestoneCount = milestones.filter((m) => isMilestoneMissed(m, now)).length;
  const gateGapCount =
    missingGateCount !== undefined
      ? missingGateCount
      : tasks.filter((t) => t.status !== 'done' && (!t.reviewerId || !t.qaOwnerId)).length;

  let health: ProjectHealth;
  let reason: string;

  if (totalTasks === 0) {
    health = 'not_started';
    reason = 'No tasks planned yet. Complete setup to start tracking delivery health.';
  } else if (openTasks === 0 && incompletePhaseCount === 0) {
    health = 'completed';
    reason = `All ${totalTasks} tasks completed.`;
  } else if (blockedCount >= 2) {
    health = 'blocked';
    reason = `${blockedCount} open tasks are currently flagged blocked.`;
  } else if (
    blockedCount === 1 &&
    tasks.some((t) => t.status !== 'done' && t.isBlocked && (t.priority === 'urgent' || t.priority === 'high'))
  ) {
    health = 'blocked';
    reason = 'A high or urgent priority task is flagged blocked.';
  } else if (
    overdueCount > 0 ||
    missedMilestoneCount > 0 ||
    blockedCount === 1 ||
    agingCount >= 2 ||
    unownedCount > 0 ||
    gateGapCount > 0
  ) {
    const parts: string[] = [];
    if (blockedCount === 1) parts.push('1 blocked task');
    if (unownedCount > 0) parts.push(`${unownedCount} unassigned open task${unownedCount === 1 ? '' : 's'}`);
    if (gateGapCount > 0) parts.push(`${gateGapCount} task${gateGapCount === 1 ? '' : 's'} missing reviewer or QA`);
    if (overdueCount > 0) parts.push(`${overdueCount} overdue task${overdueCount === 1 ? '' : 's'}`);
    if (missedMilestoneCount > 0) {
      parts.push(`${missedMilestoneCount} past-due milestone${missedMilestoneCount === 1 ? '' : 's'}`);
    }
    if (agingCount >= 2) parts.push(`${agingCount} aging active tasks`);
    health = 'at_risk';
    reason = `Needs attention: ${parts.join(', ')}.`;
  } else {
    health = 'on_track';
    reason =
      project.status === 'completed' && incompletePhaseCount > 0
        ? `${doneTasks} of ${totalTasks} tasks done; ${incompletePhaseCount} phase${incompletePhaseCount === 1 ? '' : 's'} still open.`
        : `${doneTasks} of ${totalTasks} tasks done; open work is staffed with review/QA coverage and no blockers.`;
  }

  return {
    health,
    reason,
    totalTasks,
    doneTasks,
    openTasks,
    blockedCount,
    overdueCount,
    unownedCount,
    reviewCount,
    qaCount,
    inProgressCount,
    agingCount,
  };
}

export function isDueSoon(dueDate: string | null, now: Date = new Date(), days: number = 7): boolean {
  if (!dueDate) return false;
  const due = new Date(`${dueDate}T23:59:59Z`).getTime();
  const start = now.getTime();
  const end = start + days * 86_400_000;
  return due >= start && due <= end;
}
