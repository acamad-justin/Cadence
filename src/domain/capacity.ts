import type {
  AvailabilityStatus,
  LoadBand,
  MemberCapacitySummary,
  ProjectRole,
  Task,
  WorkspaceMember,
} from './types';

export const AVAILABILITY_FACTORS: Record<AvailabilityStatus, number> = {
  available: 1.0,
  focused: 0.85,
  limited: 0.5,
  out_of_office: 0.0,
};

export const WAITING_REVIEW_QA_RESERVE_FACTOR = 0.5;
export const READY_NEAR_TERM_FACTOR = 0.35;
export const SUPPORTING_IN_PROGRESS_FACTOR = 0.25;
export const QUEUE_ITEM_HOURS = 2;
export const NEAR_TERM_DAYS = 7;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function isDueWithinDays(dueDate: string | null, now: Date, days: number): boolean {
  if (!dueDate) return false;
  const due = new Date(`${dueDate}T23:59:59Z`).getTime();
  const limit = now.getTime() + days * 86_400_000;
  return due <= limit;
}

/**
 * Calculates member workload estimate without ranking individuals by activity counts or hours online.
 * Waiting in Review or QA keeps 50% of estimated effort reserved because rework and follow-up
 * still consume capacity until QA marks the task Done.
 */
export function calculateMemberCapacity(
  member: WorkspaceMember,
  allTasks: Task[],
  supporterTaskIdsByMember: Map<string, Set<string>>,
  projectRoles: Array<{
    projectId: string;
    projectKey: string;
    projectName: string;
    role: ProjectRole;
    roleNames?: string[];
  }>,
  now: Date = new Date()
): MemberCapacitySummary {
  const supportingSet = supporterTaskIdsByMember.get(member.id) ?? new Set<string>();

  let activeInProgressCount = 0;
  let waitingReviewQaCount = 0;
  let readyNearTermCount = 0;
  let reviewQueueCount = 0;
  let qaQueueCount = 0;
  let blockedOwnedCount = 0;
  let unestimatedActiveCount = 0;
  let upcomingDeadlineCount = 0;
  let nextDeadline: string | null = null;

  let activeInProgressHours = 0;
  let waitingReviewQaReserveHours = 0;
  let plannedNearTermHours = 0;
  let reviewQaQueueHours = 0;
  let supportingHours = 0;

  for (const task of allTasks) {
    if (task.isBlocked && task.blockerOwnerId === member.id) {
      blockedOwnedCount += 1;
    }

    if (task.status !== 'done') {
      const hours = task.estimatedHours ?? 0;
      if (task.primaryOwnerId === member.id) {
        if (task.dueDate && isDueWithinDays(task.dueDate, now, NEAR_TERM_DAYS)) {
          upcomingDeadlineCount += 1;
        }
        if (task.dueDate && (!nextDeadline || task.dueDate < nextDeadline)) {
          nextDeadline = task.dueDate;
        }

        if (task.status === 'in_progress') {
          activeInProgressCount += 1;
          if (task.estimatedHours === null) unestimatedActiveCount += 1;
          activeInProgressHours += hours;
        } else if (task.status === 'review' || task.status === 'qa') {
          waitingReviewQaCount += 1;
          if (task.estimatedHours === null) unestimatedActiveCount += 1;
          waitingReviewQaReserveHours += hours * WAITING_REVIEW_QA_RESERVE_FACTOR;
        } else if (task.status === 'ready' && isDueWithinDays(task.dueDate, now, NEAR_TERM_DAYS)) {
          readyNearTermCount += 1;
          if (task.estimatedHours === null) unestimatedActiveCount += 1;
          plannedNearTermHours += hours * READY_NEAR_TERM_FACTOR;
        }
      } else if (task.status === 'in_progress' && supportingSet.has(task.id)) {
        if (task.estimatedHours === null) unestimatedActiveCount += 1;
        supportingHours += hours * SUPPORTING_IN_PROGRESS_FACTOR;
      }

      if (task.status === 'review' && task.reviewerId === member.id) {
        reviewQueueCount += 1;
        reviewQaQueueHours += QUEUE_ITEM_HOURS;
      }

      if (task.status === 'qa' && task.qaOwnerId === member.id) {
        qaQueueCount += 1;
        reviewQaQueueHours += QUEUE_ITEM_HOURS;
      }
    }
  }

  const effectiveCapacityHours = round1(
    member.weeklyCapacityHours * AVAILABILITY_FACTORS[member.availabilityStatus]
  );
  const committedHours = round1(
    activeInProgressHours +
      waitingReviewQaReserveHours +
      plannedNearTermHours +
      reviewQaQueueHours +
      supportingHours
  );
  const remainingCapacityHours = round1(effectiveCapacityHours - committedHours);

  const utilizationRatio =
    effectiveCapacityHours > 0 ? Math.round((committedHours / effectiveCapacityHours) * 100) / 100 : null;

  let loadBand: LoadBand;
  if (member.availabilityStatus === 'out_of_office' || effectiveCapacityHours === 0) {
    loadBand = 'out_of_office';
  } else if (committedHours > effectiveCapacityHours) {
    loadBand = 'overloaded';
  } else if (committedHours >= effectiveCapacityHours * 0.85) {
    loadBand = 'full';
  } else if (committedHours >= effectiveCapacityHours * 0.5) {
    loadBand = 'balanced';
  } else {
    loadBand = 'has_bandwidth';
  }

  return {
    member,
    projectRoles: projectRoles.map((r) => ({
      ...r,
      roleNames: r.roleNames && r.roleNames.length > 0 ? r.roleNames : [],
    })),
    activeInProgressCount,
    waitingReviewQaCount,
    readyNearTermCount,
    reviewQueueCount,
    qaQueueCount,
    blockedOwnedCount,
    unestimatedActiveCount,
    activeInProgressHours: round1(activeInProgressHours),
    waitingReviewQaReserveHours: round1(waitingReviewQaReserveHours),
    plannedNearTermHours: round1(plannedNearTermHours),
    reviewQaQueueHours: round1(reviewQaQueueHours),
    supportingHours: round1(supportingHours),
    committedHours,
    effectiveCapacityHours,
    remainingCapacityHours,
    upcomingDeadlineCount,
    nextDeadline,
    utilizationRatio,
    loadBand,
  };
}
