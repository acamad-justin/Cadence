import { isDeliveryRoleStaffed, isObserverRoleSlot } from './role-staffing';
import type {
  DashboardSignal,
  Project,
  ProjectPhaseSummary,
  ProjectReadinessCheck,
  ProjectReadinessSummary,
  ProjectRoleSlot,
  ProjectSetupStep,
  ProjectSummary,
  TaskListItem,
} from './types';

export interface DashboardAttentionInputs {
  blockers?: TaskListItem[];
  overdueTasks?: TaskListItem[];
  reviewQueue?: TaskListItem[];
  qaQueue?: TaskListItem[];
  actorId?: string | null;
  actorCanManageWorkspace?: boolean;
}

export function isProjectSetupStepComplete(
  step: ProjectSetupStep,
  project: Pick<Project, 'lifecycleStage' | 'setupCompletedAt'>,
  readiness: ProjectReadinessSummary,
  phaseCount: number,
): boolean {
  const met = (id: ProjectReadinessCheck['id']) => readiness.checks.some((check) => check.id === id && check.met);
  switch (step) {
    case 'details': return met('details');
    case 'responsibilities': return met('staffing');
    case 'phases': return phaseCount > 0;
    case 'tasks': return met('roadmap') && met('ownership') && met('gates');
    case 'readiness': return readiness.readyToLaunch;
    case 'launch': return Boolean(project.setupCompletedAt) && ['active', 'completed'].includes(project.lifecycleStage);
  }
}

export function roleReadinessBreakdown(slots: readonly ProjectRoleSlot[]) {
  const staffed = slots.filter(isDeliveryRoleStaffed);
  const incomplete = slots.filter(slot => !isDeliveryRoleStaffed(slot) && slot.openTaskCount > 0);
  const optional = slots.filter(slot => !isDeliveryRoleStaffed(slot) && slot.openTaskCount === 0 && !isObserverRoleSlot(slot));
  const observers = slots.filter(slot => isObserverRoleSlot(slot) && slot.openTaskCount === 0);
  return { configured: slots.length, staffed, incomplete, optional, observers };
}

export function conflictingApprovalTask(task: Pick<TaskListItem, 'status' | 'primaryOwnerId' | 'reviewerId' | 'qaOwnerId'>) {
  return task.status !== 'done' && (
    (Boolean(task.primaryOwnerId) && (task.primaryOwnerId === task.reviewerId || task.primaryOwnerId === task.qaOwnerId)) ||
    (Boolean(task.reviewerId) && task.reviewerId === task.qaOwnerId)
  );
}

export function buildProjectReadiness(
  project: Pick<Project, 'id' | 'name' | 'summary'>,
  phases: ProjectPhaseSummary[],
  roleSlots: ProjectRoleSlot[],
  tasks: Array<
    Pick<
      TaskListItem,
      | 'status'
      | 'primaryOwnerId'
      | 'reviewerId'
      | 'qaOwnerId'
      | 'isBlocked'
      | 'responsibleRoleId'
      | 'acceptanceCriteria'
    >
  >
): ProjectReadinessSummary {
  const openTasks = tasks.filter((t) => t.status !== 'done');
  const checks: ProjectReadinessCheck[] = [];

  // Required 1: Project details
  const detailsMet = project.name.trim().length >= 2 && project.summary.trim().length >= 4;
  checks.push({
    id: 'details',
    label: 'Project goal defined',
    met: detailsMet,
    required: true,
    detail: detailsMet ? 'Name and objective are set.' : 'Add a clear project objective before launching.',
    actionLabel: 'Edit details',
    href: `/projects/${project.id}/setup?step=details`,
  });

  // Required 2: Roadmap (at least one task; phases are optional)
  const roadmapMet = tasks.length > 0;
  const roadmapDetail =
    tasks.length === 0
      ? phases.length > 0
        ? `${phases.length} phase(s) defined, but no tasks planned yet.`
        : 'Add at least one task before launch. Phases are optional.'
      : phases.length > 0
        ? `${phases.length} phase(s) and ${tasks.length} task(s) planned.`
        : `${tasks.length} task(s) planned. Consider grouping them into phases.`;
  checks.push({
    id: 'roadmap',
    label: 'Work planned',
    met: roadmapMet,
    required: true,
    detail: roadmapDetail,
    actionLabel: 'Add tasks',
    href: `/projects/${project.id}/setup?step=tasks`,
  });

  // Required 3: Responsibilities staffed
  const roleBreakdown = roleReadinessBreakdown(roleSlots);
  const filledSlots = roleBreakdown.staffed;
  const vacantWithTasks = roleBreakdown.incomplete;
  const staffingMet = filledSlots.length > 0 && vacantWithTasks.length === 0;
  const staffingDetail =
    vacantWithTasks.length > 0
      ? `${vacantWithTasks[0]!.name} role has ${vacantWithTasks[0]!.openTaskCount} open task(s) without eligible delivery staffing.`
      : filledSlots.length === 0
        ? 'Assign at least one non-viewer teammate to a delivery role.'
        : `${roleBreakdown.configured} roles configured · ${filledSlots.length} staffed · ${roleBreakdown.optional.length} optional unstaffed${roleBreakdown.observers.length ? ` · ${roleBreakdown.observers.length} observer` : ''}. No required role is vacant.`;
  checks.push({
    id: 'staffing',
    label: 'Roles staffed',
    met: staffingMet,
    required: true,
    detail: staffingDetail,
    actionLabel: 'Assign roles',
    href:
      vacantWithTasks.length > 0
        ? `/projects/${project.id}?tab=responsibilities&role=${vacantWithTasks[0]!.id}`
        : `/projects/${project.id}?tab=responsibilities`,
  });

  // Required 4: Task ownership
  const unownedCount = openTasks.filter((t) => !t.primaryOwnerId).length;
  const ownershipMet = tasks.length > 0 && unownedCount === 0;
  checks.push({
    id: 'ownership',
    label: 'Owners assigned',
    met: ownershipMet,
    required: true,
    detail:
      tasks.length === 0
        ? 'Plan tasks first so each item has a clear owner.'
        : unownedCount > 0
          ? `${unownedCount} open task${unownedCount === 1 ? '' : 's'} still need${unownedCount === 1 ? 's' : ''} an owner.`
          : 'All open tasks have an assigned primary owner.',
    actionLabel: 'Assign owners',
    href: `/projects/${project.id}?tab=roadmap&assign=owners`,
  });

  // Required 5: Independent Review & QA coverage on open tasks
  const missingReviewerCount = openTasks.filter((t) => !t.reviewerId).length;
  const missingQaCount = openTasks.filter((t) => !t.qaOwnerId).length;
  const conflictingGateCount = openTasks.filter(conflictingApprovalTask).length;
  const gatesMet = tasks.length > 0 && missingReviewerCount === 0 && missingQaCount === 0 && conflictingGateCount === 0;
  let gatesDetail: string;
  if (tasks.length === 0) {
    gatesDetail = 'Add tasks and assign independent reviewers and QA owners.';
  } else if (missingReviewerCount > 0 && missingQaCount > 0) {
    gatesDetail = `${missingReviewerCount} missing reviewer and ${missingQaCount} missing QA owner.`;
  } else if (missingReviewerCount > 0) {
    gatesDetail = `${missingReviewerCount} open task${missingReviewerCount === 1 ? '' : 's'} missing an independent reviewer.`;
  } else if (missingQaCount > 0) {
    gatesDetail = `${missingQaCount} open task${missingQaCount === 1 ? '' : 's'} missing an independent QA owner.`;
  } else if (conflictingGateCount > 0) {
    gatesDetail = `${conflictingGateCount} open task(s) need separate owners, reviewers and QA owners.`;
  } else {
    gatesDetail = 'Every open task has independent Review and QA coverage.';
  }
  checks.push({
    id: 'gates',
    label: 'Review & QA coverage',
    met: gatesMet,
    required: true,
    detail: gatesDetail,
    actionLabel: 'Assign approval coverage',
    href: `/projects/${project.id}?tab=tasks&assign=coverage`,
  });

  // Advisory 1: Acceptance criteria
  const missingCriteriaCount = openTasks.filter((t) => t.acceptanceCriteria.trim().length < 4).length;
  checks.push({
    id: 'criteria',
    label: 'Acceptance criteria',
    met: tasks.length > 0 && missingCriteriaCount === 0,
    required: false,
    detail:
      tasks.length === 0
        ? 'Optional during initial drafting; recommended before work starts.'
        : missingCriteriaCount > 0
          ? `${missingCriteriaCount} open task${missingCriteriaCount === 1 ? '' : 's'} lack acceptance criteria.`
          : 'All open tasks have clear acceptance criteria.',
    actionLabel: 'Review tasks',
    href: `/projects/${project.id}?tab=tasks`,
  });

  // Advisory 2: Active blockers
  const blockedCount = openTasks.filter((t) => t.isBlocked).length;
  checks.push({
    id: 'blockers',
    label: 'No active blockers',
    met: blockedCount === 0,
    required: false,
    detail:
      blockedCount > 0
        ? `${blockedCount} open task${blockedCount === 1 ? '' : 's'} currently flagged blocked.`
        : 'No tasks are flagged blocked.',
    actionLabel: 'View blockers',
    href: `/projects/${project.id}?tab=tasks&blocked=1`,
  });

  const requiredChecks = checks.filter((c) => c.required);
  const met = requiredChecks.filter((c) => c.met).length;
  const total = requiredChecks.length;
  const firstMissing = requiredChecks.find((c) => !c.met) ?? null;

  return {
    met,
    total,
    readyToLaunch: met === total,
    missingSummary: firstMissing ? firstMissing.detail : null,
    checks,
  };
}

/**
 * Produces consolidated, deduplicated, prioritized signals for the Lead Overview.
 * Priority: blockers -> extensions -> coverage requests -> vacant roles / missing owners -> approvals -> overdue -> readiness.
 */
export function buildDashboardSignals(
  projects: ProjectSummary[],
  phasesByProject: Map<string, ProjectPhaseSummary[]>,
  roleSlotsByProject: Map<string, ProjectRoleSlot[]>,
  attention?: DashboardAttentionInputs
): DashboardSignal[] {
  const signals: DashboardSignal[] = [];
  const blockedTaskIds = new Set<string>();
  const actorId = attention?.actorId ?? null;
  const actorCanManage = Boolean(attention?.actorCanManageWorkspace);

  for (const project of projects) {
    const phases = phasesByProject.get(project.id) ?? [];
    const slots = roleSlotsByProject.get(project.id) ?? [];
    let hasProjectBlockerSignal = false;
    let hasProjectVacantRoleSignal = false;
    let hasProjectUnownedSignal = false;
    let hasProjectApprovalSignal = false;

    // 1. Blockers
    const projectBlockers = (attention?.blockers ?? []).filter((t) => t.projectId === project.id);
    if (projectBlockers.length > 0) {
      hasProjectBlockerSignal = true;
      for (const task of projectBlockers) {
        blockedTaskIds.add(task.id);
        signals.push({
          id: `blocker-${task.id}`,
          severity: 'high',
          category: 'blocker',
          projectId: project.id,
          projectKey: project.key,
          projectName: project.name,
          taskId: task.id,
          phaseId: task.phaseId,
          roleSlotId: task.responsibleRoleId,
          count: 1,
          message: `${task.key}: ${task.title}${task.blockerReason ? ` (${task.blockerReason})` : ' is blocked'}.`,
          actionLabel: 'Unblock task',
          href: null,
          actionableForActor: Boolean(actorId && task.blockerOwnerId === actorId),
        });
      }
    } else {
      for (const phase of phases) {
        if (phase.blockedCount > 0) {
          hasProjectBlockerSignal = true;
          signals.push({
            id: `phase-blk-${project.id}-${phase.id}`,
            severity: 'high',
            category: 'blocker',
            projectId: project.id,
            projectKey: project.key,
            projectName: project.name,
            taskId: null,
            phaseId: phase.id,
            roleSlotId: null,
            count: phase.blockedCount,
            message: `${phase.title}: ${phase.doneTasks} of ${phase.totalTasks} tasks completed. ${phase.blockedCount} task${phase.blockedCount === 1 ? '' : 's'} blocked.`,
            actionLabel: 'Open phase',
            href: `/projects/${project.id}?tab=roadmap&phase=${phase.id}`,
            actionableForActor: actorCanManage,
          });
        }
      }
    }

    // 2. Vacant role slots with waiting open tasks
    let coveredUnownedCount = 0;
    for (const slot of slots) {
      const waitingCount = slot.waitingTasks ? slot.waitingTasks.length : slot.openTaskCount;
      if (!isDeliveryRoleStaffed(slot) && slot.openTaskCount > 0) {
        hasProjectVacantRoleSignal = true;
        coveredUnownedCount += waitingCount;
        signals.push({
          id: `vacant-role-${project.id}-${slot.id}`,
          severity: 'high',
          category: 'vacant_role',
          projectId: project.id,
          projectKey: project.key,
          projectName: project.name,
          taskId: null,
          phaseId: null,
          roleSlotId: slot.id,
          count: slot.openTaskCount,
          message: `${slot.name} role lacks eligible delivery staffing on ${project.name}: ${slot.openTaskCount} open task${slot.openTaskCount === 1 ? '' : 's'}.`,
          actionLabel: 'Assign role',
          href: `/projects/${project.id}?tab=responsibilities&role=${slot.id}`,
          actionableForActor: actorCanManage,
        });
      }
    }

    // 3. Remaining unowned open tasks
    const remainingUnowned = Math.max(0, project.unownedTaskCount - coveredUnownedCount);
    if (remainingUnowned > 0) {
      hasProjectUnownedSignal = true;
      signals.push({
        id: `unowned-${project.id}`,
        severity: 'medium',
        category: 'unowned',
        projectId: project.id,
        projectKey: project.key,
        projectName: project.name,
        taskId: null,
        phaseId: null,
        roleSlotId: null,
        count: remainingUnowned,
        message: `${project.name}: ${remainingUnowned} task${remainingUnowned === 1 ? '' : 's'} need${remainingUnowned === 1 ? 's' : ''} an owner before work can start.`,
        actionLabel: 'Assign owners',
        href: `/projects/${project.id}?tab=roadmap&assign=owners`,
        actionableForActor: actorCanManage,
      });
    }

    // 4. Pending approvals (unified approvals queue + explicit Review / QA links)
    const projectReviews = (attention?.reviewQueue ?? []).filter((t) => t.projectId === project.id);
    const projectQa = (attention?.qaQueue ?? []).filter((t) => t.projectId === project.id);
    const approvalTotal = projectReviews.length + projectQa.length;
    if (approvalTotal > 0) {
      hasProjectApprovalSignal = true;
      const singleTask = approvalTotal === 1 ? (projectReviews[0] ?? projectQa[0] ?? null) : null;
      if (singleTask) {
        const isQa = singleTask.status === 'qa';
        const approverId = isQa ? singleTask.qaOwnerId : singleTask.reviewerId;
        const approver = isQa ? singleTask.qaOwner?.displayName : singleTask.reviewer?.displayName;
        signals.push({
          id: `approval-${singleTask.id}`,
          severity: 'medium',
          category: 'approval',
          projectId: project.id,
          projectKey: project.key,
          projectName: project.name,
          taskId: singleTask.id,
          phaseId: singleTask.phaseId,
          roleSlotId: null,
          count: 1,
          message: `${singleTask.key}: ${singleTask.title} waiting for ${isQa ? 'QA' : 'review'}${approver ? ` (${approver})` : ' (unassigned)'}.`,
          actionLabel: isQa ? 'Verify QA' : 'Open review',
          href: null,
          actionableForActor: Boolean(actorId && approverId === actorId),
          focusSection: 'review',
        });
      } else {
        const parts: string[] = [];
        if (projectReviews.length > 0) parts.push(`${projectReviews.length} review`);
        if (projectQa.length > 0) parts.push(`${projectQa.length} QA`);
        const actorHasAction = Boolean(
          actorId &&
            (projectReviews.some((t) => t.reviewerId === actorId) || projectQa.some((t) => t.qaOwnerId === actorId))
        );
        const secondaryActions: Array<{ label: string; href: string }> = [];
        if (projectReviews.length > 0 && projectQa.length > 0) {
          secondaryActions.push({
            label: `Review (${projectReviews.length})`,
            href: `/projects/${project.id}?tab=tasks&status=review`,
          });
          secondaryActions.push({
            label: `QA (${projectQa.length})`,
            href: `/projects/${project.id}?tab=tasks&status=qa`,
          });
        }
        const statusParam =
          projectReviews.length > 0 && projectQa.length > 0
            ? 'approvals'
            : projectReviews.length > 0
              ? 'review'
              : 'qa';
        signals.push({
          id: `approvals-${project.id}`,
          severity: 'medium',
          category: 'approval',
          projectId: project.id,
          projectKey: project.key,
          projectName: project.name,
          taskId: null,
          phaseId: null,
          roleSlotId: null,
          count: approvalTotal,
          message: `${project.name}: ${parts.join(' and ')} awaiting decision.`,
          actionLabel: 'Open approval queue',
          href: `/projects/${project.id}?tab=tasks&status=${statusParam}`,
          actionableForActor: actorHasAction,
          secondaryActions: secondaryActions.length > 0 ? secondaryActions : undefined,
        });
      }
    }

    // 5. Overdue tasks (excluding blocked tasks)
    const projectOverdue = (attention?.overdueTasks ?? []).filter(
      (t) => t.projectId === project.id && !blockedTaskIds.has(t.id)
    );
    for (const task of projectOverdue) {
      signals.push({
        id: `overdue-${task.id}`,
        severity: 'medium',
        category: 'overdue',
        projectId: project.id,
        projectKey: project.key,
        projectName: project.name,
        taskId: task.id,
        phaseId: task.phaseId,
        roleSlotId: task.responsibleRoleId,
        count: 1,
        message: `${task.key}: ${task.title} is past its due date (${task.dueDate}).`,
        actionLabel: 'Open task',
        href: null,
        actionableForActor: Boolean(actorId && task.primaryOwnerId === actorId),
      });
    }

    // 6. Readiness gap
    const coveredByOtherSignal =
      hasProjectBlockerSignal || hasProjectVacantRoleSignal || hasProjectUnownedSignal || hasProjectApprovalSignal;
    const isEmptyPlan = phases.length === 0 && project.healthSummary.totalTasks === 0;
    if (
      isEmptyPlan ||
      (!coveredByOtherSignal && !project.readiness.readyToLaunch && project.readiness.missingSummary)
    ) {
      const targetHref = !project.setupCompletedAt
        ? `/projects/${project.id}/setup`
        : (project.readiness.missingSummary ?? '').toLowerCase().includes('role')
          ? `/projects/${project.id}?tab=responsibilities`
          : `/projects/${project.id}?tab=tasks`;
      signals.push({
        id: `ready-${project.id}`,
        severity: 'info',
        category: 'readiness',
        projectId: project.id,
        projectKey: project.key,
        projectName: project.name,
        taskId: null,
        phaseId: null,
        roleSlotId: null,
        count: 1,
        message: `${project.name} readiness: ${project.readiness.met} of ${project.readiness.total} required checks met. ${project.readiness.missingSummary ?? 'Plan the first phase to start.'}`,
        actionLabel: !project.setupCompletedAt ? 'Resume setup' : 'Fix gap',
        href: targetHref,
        actionableForActor: actorCanManage,
      });
    }
  }

  const categoryRank: Record<DashboardSignal['category'], number> = {
    blocker: 0,
    extension: 1,
    coverage_request: 2,
    vacant_role: 3,
    unowned: 4,
    approval: 5,
    overdue: 6,
    readiness: 7,
  };
  return signals.sort((a, b) => categoryRank[a.category] - categoryRank[b.category]);
}
