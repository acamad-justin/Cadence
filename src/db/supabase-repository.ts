import { SupabaseCanvasStore } from './canvas-store';
import type { SupabaseClient } from '@supabase/supabase-js';

import { calculateMemberCapacity } from '@/domain/capacity';
import type { InboxWorkData } from '@/domain/inbox';
import { deriveProjectHealth, getTaskAgeDays, isDueSoon, isTaskAging, isTaskOverdue } from '@/domain/metrics';
import { slugifyRoleName, wouldCreatePhaseDependencyCycle } from '@/domain/phases';
import { buildDashboardSignals, buildProjectReadiness } from '@/domain/readiness';
import { previewPlanOwners, validateProjectPlan } from '@/domain/templates';
import {
  canAssignApprovalGates,
  canCreateProject,
  canDeleteTask,
  canManageInvitations,
  canManageWorkspaceRole,
  canManageProject,
  canMutateProjectTasks,
  canQaTask,
  canReviewTask,
  canUpdateMemberAvailability,
  validateApprovalAssignments,
  type ApprovalAssigneeInfo,
} from '@/domain/permissions';
import {
  type ActivityEvent,
  type AvailabilityStatus,
  type DemoClearResult,
  type DemoDataStatus,
  type DemoLoadResult,
  type EstimateUnit,
  type EvidenceKind,
  type ExecutiveDashboardData,
  type InvitationStatus,
  type Milestone,
  type MyWorkData,
  type OnboardingStep,
  type PhaseStatus,
  type Project,
  type ProjectLifecycleStage,
  type ProjectMember,
  type ProjectPhaseSummary,
  type ProjectPlanApplyResult,
  type ProjectPlanPayload,
  type ProjectRole,
  type ProjectRoleSlot,
  type ProjectSetupStep,
  type ProjectStatus,
  type ProjectSummary,
  type ProjectTemplate,
  type ProjectWorkspaceData,
  type Task,
  type TaskCheckin,
  type TaskDependencyRef,
  type TaskDetail,
  type TaskLink,
  type TaskListItem,
  type TaskPriority,
  type TaskStatus,
  type Workspace,
  type WorkspaceInvitation,
  type WorkspaceMember,
  type WorkspaceRole,
} from '@/domain/types';
import { canAssignRoleSlotMember, isObserverRoleSlot, isDeliveryRoleVacant } from '@/domain/role-staffing';
import { canDecideExtension, canRequestExtension, mapTaskExtension, type TaskExtensionState, type CreateExtensionInput, type DecideExtensionInput } from '@/domain/extensions';
import { getTransitionOptionsForActor, validateTaskTransition, wouldCreateDependencyCycle } from '@/domain/workflow';
import { detectEvidenceKind } from '@/integrations/registry';
import { AppError } from './errors';
import { parseReviewEvidence } from './review-evidence';
import type {
  AddLinkInput,
  CadenceRepository,
  CreateCheckinInput,
  CreateInvitationInput,
  CreateMemberInput,
  CreateMilestoneInput,
  CreatePhaseInput,
  CreateProjectInput,
  CreateTaskInput,
  TransitionTaskOptions,
  UpdateAvailabilityInput,
  UpdateBlockerInput,
  UpdateOnboardingInput,
  UpdatePhaseInput,
  UpdatePlanningMemberInput,
  UpdateProjectInput,
  UpdateTaskInput,
} from './repository';

function mapWorkspace(row: Record<string, unknown>): Workspace {
  const stepRaw = row.onboarding_step ? String(row.onboarding_step) : 'team';
  const onboardingStep: OnboardingStep =
    stepRaw === 'workspace' ||
    stepRaw === 'team' ||
    stepRaw === 'project' ||
    stepRaw === 'responsibilities' ||
    stepRaw === 'completed'
      ? stepRaw
      : 'team';
  return {
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    isDemo: Boolean(row.is_demo),
    onboardingStep,
    onboardingCompletedAt: row.onboarding_completed_at ? String(row.onboarding_completed_at) : null,
    onboardingProjectId: row.onboarding_project_id ? String(row.onboarding_project_id) : null,
    createdAt: String(row.created_at),
  };
}

function mapMember(row: Record<string, unknown>): WorkspaceMember {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    authUserId: row.auth_user_id ? String(row.auth_user_id) : null,
    email: String(row.email),
    displayName: String(row.display_name),
    title: String(row.title ?? ''),
    workspaceRole: String(row.workspace_role) as WorkspaceRole,
    availabilityStatus: String(row.availability_status) as AvailabilityStatus,
    weeklyCapacityHours: Number(row.weekly_capacity_hours ?? 32),
    availabilityNote: String(row.availability_note ?? ''),
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapProject(row: Record<string, unknown>): Project {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    key: String(row.key),
    name: String(row.name),
    summary: String(row.summary ?? ''),
    status: String(row.status) as ProjectStatus,
    targetDate: row.target_date ? String(row.target_date) : null,
    lifecycleStage: (row.lifecycle_stage ? String(row.lifecycle_stage) : 'planning') as ProjectLifecycleStage,
    setupStep: (row.setup_step ? String(row.setup_step) : 'details') as ProjectSetupStep,
    setupCompletedAt: row.setup_completed_at ? String(row.setup_completed_at) : null,
    requireReviewEvidence: Boolean(row.require_review_evidence),
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMilestone(row: Record<string, unknown>): Milestone {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    title: String(row.title),
    description: String(row.description ?? ''),
    targetDate: String(row.target_date),
    status: String(row.status) as 'planned' | 'active' | 'completed',
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapTask(row: Record<string, unknown>): Task {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    key: String(row.key),
    milestoneId: row.milestone_id ? String(row.milestone_id) : null,
    phaseId: row.phase_id ? String(row.phase_id) : null,
    responsibleRoleId: row.responsible_role_id ? String(row.responsible_role_id) : null,
    title: String(row.title),
    description: String(row.description ?? ''),
    acceptanceCriteria: String(row.acceptance_criteria ?? ''),
    status: String(row.status) as TaskStatus,
    priority: String(row.priority) as TaskPriority,
    primaryOwnerId: row.primary_owner_id ? String(row.primary_owner_id) : null,
    reviewerId: row.reviewer_id ? String(row.reviewer_id) : null,
    qaOwnerId: row.qa_owner_id ? String(row.qa_owner_id) : null,
    estimatedHours:
      row.estimated_hours === null || row.estimated_hours === undefined ? null : Number(row.estimated_hours),
    estimateUnit: (row.estimate_unit ? String(row.estimate_unit) : 'hours') as EstimateUnit,
    dueDate: row.due_date ? String(row.due_date) : null,
    isBlocked: Boolean(row.is_blocked),
    blockerReason: row.blocker_reason ? String(row.blocker_reason) : null,
    blockerOwnerId: row.blocker_owner_id ? String(row.blocker_owner_id) : null,
    blockerNextAction: row.blocker_next_action ? String(row.blocker_next_action) : null,
    blockedSince: row.blocked_since ? String(row.blocked_since) : null,
    statusChangedAt: String(row.status_changed_at),
    completedAt: row.completed_at ? String(row.completed_at) : null,
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

/** Read large RLS-filtered tables in deterministic pages instead of silently accepting PostgREST's row cap. */
async function readAllRows<T>(query: {
  range(from: number, to: number): PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null }>;
}) {
  const data: T[] = [];
  const size = 500;
  for (let offset = 0; ; offset += size) {
    const result = await query.range(offset, offset + size - 1);
    if (result.error) return { data: [] as T[], error: result.error };
    const batch = result.data ?? [];
    data.push(...batch);
    if (batch.length < size) return { data, error: null };
  }
}

/**
 * Production repository backed by Supabase PostgreSQL + Row-Level Security.
 * All queries execute under the authenticated user's session client so Postgres RLS
 * acts as a second defense boundary behind application permission checks.
 */
export class SupabaseCadenceRepository implements CadenceRepository {
  readonly canvas: SupabaseCanvasStore;
  constructor(private readonly client: SupabaseClient) { this.canvas = new SupabaseCanvasStore(client); }

  private throwOnError(error: { message: string; code?: string } | null, fallbackStatus = 500): void {
    if (!error) return;
    if (error.code === 'PGRST202') {
      throw new AppError(
        503,
        'MIGRATION_REQUIRED',
        'Apply all pending Cadence migrations in Supabase before using this operation.'
      );
    }
    if (error.code === '23505') throw new AppError(409, 'CONFLICT', error.message);
    if (error.code === '42501') throw new AppError(403, 'FORBIDDEN', error.message);
    if (error.code === '23514' || error.code === '22023') throw new AppError(400, 'VALIDATION_ERROR', error.message);
    throw new AppError(fallbackStatus, error.code ?? 'DB_ERROR', error.message);
  }

  public async getWorkspace(): Promise<Workspace> {
    const { data, error } = await this.client.from('workspaces').select('*').limit(1).maybeSingle();
    this.throwOnError(error);
    if (!data) throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'No accessible workspace found.');
    return mapWorkspace(data as Record<string, unknown>);
  }

  public async updateOnboarding(input: UpdateOnboardingInput, actor: WorkspaceMember): Promise<Workspace> {
    if (!canManageInvitations(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can update setup progress.');
    }
    const workspace = await this.getWorkspace();
    const nextStep: OnboardingStep = input.complete ? 'completed' : input.step;
    const completedAt = input.complete
      ? (workspace.onboardingCompletedAt ?? new Date().toISOString())
      : workspace.onboardingCompletedAt;
    const { data, error } = await this.client
      .from('workspaces')
      .update({
        onboarding_step: nextStep,
        onboarding_completed_at: completedAt,
        ...(input.projectId !== undefined ? { onboarding_project_id: input.projectId } : {}),
      })
      .eq('id', workspace.id)
      .select('*')
      .single();
    this.throwOnError(error, 400);
    return mapWorkspace(data as Record<string, unknown>);
  }

  public async listMembers(): Promise<WorkspaceMember[]> {
    const { data, error } = await this.client.from('workspace_members').select('*').order('display_name');
    this.throwOnError(error);
    return (data ?? []).map((r) => mapMember(r as Record<string, unknown>));
  }

  public async getMemberById(memberId: string): Promise<WorkspaceMember | null> {
    const { data, error } = await this.client.from('workspace_members').select('*').eq('id', memberId).maybeSingle();
    this.throwOnError(error);
    return data ? mapMember(data as Record<string, unknown>) : null;
  }

  public async getMemberByAuthUserId(authUserId: string): Promise<WorkspaceMember | null> {
    const { data, error } = await this.client
      .from('workspace_members')
      .select('*')
      .eq('auth_user_id', authUserId)
      .maybeSingle();
    this.throwOnError(error);
    return data ? mapMember(data as Record<string, unknown>) : null;
  }

  public async createMember(input: CreateMemberInput, actor: WorkspaceMember): Promise<WorkspaceMember> {
    if (!canManageInvitations(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can add workspace members.');
    }
    if (!canManageWorkspaceRole(actor, input.workspaceRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins can grant Admin or Lead access.');
    }
    const workspace = await this.getWorkspace();
    const { data, error } = await this.client
      .from('workspace_members')
      .insert({
        workspace_id: workspace.id,
        email: input.email.trim().toLowerCase(),
        display_name: input.displayName.trim(),
        title: (input.title ?? '').trim(),
        workspace_role: input.workspaceRole,
        availability_status: input.availabilityStatus ?? 'available',
        weekly_capacity_hours: input.weeklyCapacityHours ?? 32,
        availability_note: (input.availabilityNote ?? '').trim(),
        is_demo: false,
      })
      .select('*')
      .single();
    this.throwOnError(error, 400);
    const member = mapMember(data as Record<string, unknown>);
    await this.logActivity({
      workspaceId: workspace.id,
      actorMemberId: actor.id,
      action: 'member_created',
      summary: `Added workspace member ${member.displayName} (${member.workspaceRole}).`,
    });
    return member;
  }

  public async updatePlanningMember(
    memberId: string,
    input: UpdatePlanningMemberInput,
    actor: WorkspaceMember
  ): Promise<WorkspaceMember> {
    if (!canManageInvitations(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can edit member profiles.');
    }
    const target = await this.getMemberById(memberId);
    if (!target) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    if (!canManageWorkspaceRole(actor, target.workspaceRole) || !canManageWorkspaceRole(actor, input.workspaceRole ?? target.workspaceRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins can manage Admin or Lead profiles.');
    }
    const { error } = await this.client.rpc('cadence_update_planning_member', {
      p_member_id: memberId,
      p_display_name: input.displayName ?? null,
      p_title: input.title ?? null,
      p_workspace_role: input.workspaceRole ?? null,
    });
    this.throwOnError(error, 400);
    const updated = await this.getMemberById(memberId);
    if (!updated) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    return updated;
  }

  public async deletePlanningMember(memberId: string, actor: WorkspaceMember): Promise<void> {
    if (!canManageInvitations(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can remove planning profiles.');
    }
    const target = await this.getMemberById(memberId);
    if (!target) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    if (!canManageWorkspaceRole(actor, target.workspaceRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins can manage Admin or Lead profiles.');
    }
    if (target.authUserId) {
      throw new AppError(409, 'CANNOT_DELETE_MEMBER', 'Linked user accounts cannot be deleted.');
    }
    const { error } = await this.client.from('workspace_members').delete().eq('id', memberId).is('auth_user_id', null);
    this.throwOnError(error, 409);
  }

  public async getProjectRolesForMember(memberId: string): Promise<Record<string, ProjectRole>> {
    const { data, error } = await this.client
      .from('project_members')
      .select('project_id, project_role')
      .eq('member_id', memberId);
    this.throwOnError(error);
    const out: Record<string, ProjectRole> = {};
    for (const r of data ?? []) out[String(r.project_id)] = String(r.project_role) as ProjectRole;
    return out;
  }

  public async getProjectRole(projectId: string, memberId: string): Promise<ProjectRole | null> {
    const { data, error } = await this.client
      .from('project_members')
      .select('project_role')
      .eq('project_id', projectId)
      .eq('member_id', memberId)
      .maybeSingle();
    this.throwOnError(error);
    return data ? (String(data.project_role) as ProjectRole) : null;
  }

  private async logActivity(params: {
    workspaceId: string;
    projectId?: string | null;
    taskId?: string | null;
    actorMemberId: string;
    action: string;
    summary: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const { error } = await this.client.from('activity_events').insert({
      workspace_id: params.workspaceId,
      project_id: params.projectId ?? null,
      task_id: params.taskId ?? null,
      actor_member_id: params.actorMemberId,
      action: params.action,
      summary: params.summary,
      metadata: params.metadata ?? {},
    });
    this.throwOnError(error, 500);
  }

  private async enrichTasks(rawTasks: Task[]): Promise<TaskListItem[]> {
    const now = new Date();
    const [membersRes, projectsRes, milestonesRes, phasesRes, roleSlotsRes, roleAssignRes, supRolesRes, supRes, depRes, linkRes, pmRes, statusRes] = await Promise.all([
      this.client.from('workspace_members').select('id, display_name, title, workspace_role'),
      this.client.from('projects').select('id, key, name'),
      this.client.from('milestones').select('id, title'),
      this.client.from('project_phases').select('id, title'),
      this.client.from('project_role_slots').select('id, name'),
      this.client.from('project_role_assignments').select('role_slot_id, member_id'),
      this.client.from('task_supporting_roles').select('task_id, role_slot_id'),
      this.client.from('task_supporters').select('task_id, member_id'),
      this.client.from('task_dependencies').select('task_id, depends_on_task_id'),
      this.client.from('task_links').select('task_id'),
      this.client.from('project_members').select('project_id, member_id, project_role'),
      this.client.from('tasks').select('id, key, title, status, project_id, is_blocked, primary_owner_id'),
    ]);
    this.throwOnError(membersRes.error);
    this.throwOnError(projectsRes.error);
    this.throwOnError(milestonesRes.error);
    this.throwOnError(phasesRes.error);
    this.throwOnError(roleSlotsRes.error);
    this.throwOnError(roleAssignRes.error);
    this.throwOnError(supRolesRes.error);
    this.throwOnError(supRes.error);
    this.throwOnError(depRes.error);
    this.throwOnError(linkRes.error);
    this.throwOnError(pmRes.error);
    this.throwOnError(statusRes.error);

    const memberMap = new Map(
      (membersRes.data ?? []).map((m) => [String(m.id), { id: String(m.id), displayName: String(m.display_name), title: String(m.title ?? '') }])
    );
    const projectMap = new Map((projectsRes.data ?? []).map((p) => [String(p.id), { key: String(p.key), name: String(p.name) }]));
    const milestoneMap = new Map((milestonesRes.data ?? []).map((ms) => [String(ms.id), String(ms.title)]));
    const phaseMap = new Map((phasesRes.data ?? []).map((ph) => [String(ph.id), String(ph.title)]));
    const slotNameMap = new Map((roleSlotsRes.data ?? []).map((rs) => [String(rs.id), String(rs.name)]));
    const slotAssignCounts = new Map<string, number>();
    const eligibleMemberIds = new Set((membersRes.data ?? []).filter(m => m.workspace_role !== 'viewer').map(m => String(m.id)));
    for (const ra of roleAssignRes.data ?? []) {
      if (!eligibleMemberIds.has(String(ra.member_id))) continue;
      const sid = String(ra.role_slot_id);
      slotAssignCounts.set(sid, (slotAssignCounts.get(sid) ?? 0) + 1);
    }
    const supRolesByTask = new Map<string, Array<{ id: string; name: string }>>();
    for (const sr of supRolesRes.data ?? []) {
      const tid = String(sr.task_id);
      const rsid = String(sr.role_slot_id);
      const list = supRolesByTask.get(tid) ?? [];
      list.push({ id: rsid, name: slotNameMap.get(rsid) ?? 'Role' });
      supRolesByTask.set(tid, list);
    }
    const taskSummaryMap = new Map(
      (statusRes.data ?? []).map((t) => [
        String(t.id),
        {
          id: String(t.id),
          key: String(t.key),
          title: String(t.title),
          status: String(t.status) as TaskStatus,
          projectId: String(t.project_id),
          isBlocked: Boolean(t.is_blocked),
          primaryOwnerId: t.primary_owner_id ? String(t.primary_owner_id) : null,
        },
      ])
    );
    const supByTask = new Map<string, string[]>();
    for (const s of supRes.data ?? []) {
      const list = supByTask.get(String(s.task_id)) ?? [];
      list.push(String(s.member_id));
      supByTask.set(String(s.task_id), list);
    }
    const depsByTask = new Map<string, string[]>();
    for (const d of depRes.data ?? []) {
      const list = depsByTask.get(String(d.task_id)) ?? [];
      list.push(String(d.depends_on_task_id));
      depsByTask.set(String(d.task_id), list);
    }
    const linkCounts = new Map<string, number>();
    for (const l of linkRes.data ?? []) {
      const tid = String(l.task_id);
      linkCounts.set(tid, (linkCounts.get(tid) ?? 0) + 1);
    }
    const pmMap = new Map<string, ProjectRole>();
    for (const pm of pmRes.data ?? []) {
      pmMap.set(`${String(pm.project_id)}:${String(pm.member_id)}`, String(pm.project_role) as ProjectRole);
    }

    return rawTasks.map((t) => {
      const proj = projectMap.get(t.projectId);
      const taskDeps = depsByTask.get(t.id) ?? [];
      const blockingDependencies: TaskDependencyRef[] = taskDeps
        .map((id) => taskSummaryMap.get(id))
        .filter((d): d is NonNullable<typeof d> => Boolean(d && d.status !== 'done'))
        .map((d) => ({
          taskId: d.id,
          key: d.key,
          title: d.title,
          status: d.status,
          projectId: d.projectId,
          projectName: projectMap.get(d.projectId)?.name ?? 'Project',
          isBlocked: d.isBlocked,
          primaryOwnerName: d.primaryOwnerId ? (memberMap.get(d.primaryOwnerId)?.displayName ?? null) : null,
        }));
      const unresolvedDependencyCount = blockingDependencies.length;
      const supporters = (supByTask.get(t.id) ?? [])
        .map((id) => memberMap.get(id))
        .filter((x): x is { id: string; displayName: string; title: string } => Boolean(x));

      return {
        ...t,
        projectKey: proj?.key ?? 'TASK',
        projectName: proj?.name ?? 'Project',
        milestoneTitle: t.milestoneId ? (milestoneMap.get(t.milestoneId) ?? null) : null,
        phaseTitle: t.phaseId ? (phaseMap.get(t.phaseId) ?? null) : null,
        responsibleRoleName: t.responsibleRoleId ? (slotNameMap.get(t.responsibleRoleId) ?? null) : null,
        responsibleRoleVacant: t.responsibleRoleId ? (isObserverRoleSlot({ name: slotNameMap.get(t.responsibleRoleId) ?? '' }) || (slotAssignCounts.get(t.responsibleRoleId) ?? 0) === 0) : false,
        supportingRoles: supRolesByTask.get(t.id) ?? [],
        primaryOwner: t.primaryOwnerId ? (memberMap.get(t.primaryOwnerId) ?? null) : null,
        primaryOwnerProjectRole: t.primaryOwnerId ? (pmMap.get(`${t.projectId}:${t.primaryOwnerId}`) ?? null) : null,
        reviewer: t.reviewerId ? (memberMap.get(t.reviewerId) ?? null) : null,
        qaOwner: t.qaOwnerId ? (memberMap.get(t.qaOwnerId) ?? null) : null,
        blockerOwner: t.blockerOwnerId ? (memberMap.get(t.blockerOwnerId) ?? null) : null,
        supporters,
        unresolvedDependencyCount,
        dependencyCount: taskDeps.length,
        blockingDependencies,
        linkCount: linkCounts.get(t.id) ?? 0,
        ageDays: getTaskAgeDays(t, now),
      };
    });
  }

  /** Fetch the planning inputs once per read, rather than querying each project in series. */
  private async loadProjectPortfolio(actor: WorkspaceMember, projectId?: string) {
    const now = new Date();
    const membersPromise = this.listMembers();
    let projectsQuery = this.client.from('projects').select('*').order('created_at').order('id');
    let tasksQuery = this.client.from('tasks').select('*').order('due_date').order('id');
    let milestonesQuery = this.client.from('milestones').select('*').order('target_date').order('id');
    let membershipQuery = this.client.from('project_members').select('project_id, member_id, project_role, created_at').order('project_id').order('member_id');
    if (projectId) {
      projectsQuery = projectsQuery.eq('id', projectId);
      tasksQuery = tasksQuery.eq('project_id', projectId);
      milestonesQuery = milestonesQuery.eq('project_id', projectId);
      membershipQuery = membershipQuery.eq('project_id', projectId);
    }
    const [projectsRes, tasksRes, milestonesRes, pmRes, allPhases, allRoleSlots, allMembers] = await Promise.all([
      readAllRows(projectsQuery), readAllRows(tasksQuery), readAllRows(milestonesQuery), readAllRows(membershipQuery),
      this.loadProjectPhases(projectId),
      this.loadProjectRoleSlots(projectId, membersPromise),
      membersPromise,
    ]);
    this.throwOnError(projectsRes.error);
    this.throwOnError(tasksRes.error);
    this.throwOnError(milestonesRes.error);
    this.throwOnError(pmRes.error);

    const allTasks = (tasksRes.data ?? []).map((r) => mapTask(r as Record<string, unknown>));
    const allMilestones = (milestonesRes.data ?? []).map((r) => mapMilestone(r as Record<string, unknown>));

    const phasesByProject = new Map<string, ProjectPhaseSummary[]>();
    const roleSlotsByProject = new Map<string, ProjectRoleSlot[]>();
    for (const phase of allPhases) {
      const list = phasesByProject.get(phase.projectId) ?? [];
      list.push(phase);
      phasesByProject.set(phase.projectId, list);
    }
    for (const slot of allRoleSlots) {
      const list = roleSlotsByProject.get(slot.projectId) ?? [];
      list.push(slot);
      roleSlotsByProject.set(slot.projectId, list);
    }
    const out: ProjectSummary[] = [];
    for (const raw of projectsRes.data ?? []) {
      const p = mapProject(raw as Record<string, unknown>);
      const pTasks = allTasks.filter((t) => t.projectId === p.id);
      const pMilestones = allMilestones.filter((m) => m.projectId === p.id);
      const members = (pmRes.data ?? []).filter((pm) => String(pm.project_id) === p.id);
      const actorRow = members.find((pm) => String(pm.member_id) === actor.id);
      const phases = phasesByProject.get(p.id) ?? [];
      const roleSlots = roleSlotsByProject.get(p.id) ?? [];
      const incompletePhaseCount = phases.filter((ph) => ph.status !== 'completed').length;
      const activePhases = phases
        .filter((ph) => ph.status === 'active' || ph.status === 'blocked' || (ph.totalTasks > 0 && ph.doneTasks < ph.totalTasks))
        .slice(0, 3)
        .map((ph) => ({
          id: ph.id,
          title: ph.title,
          status: ph.status,
          estimatedTimespan: ph.estimatedTimespan,
          totalTasks: ph.totalTasks,
          doneTasks: ph.doneTasks,
          blockedCount: ph.blockedCount,
        }));
      const vacantRoles = roleSlots
        .filter(isDeliveryRoleVacant)
        .map((s) => ({ id: s.id, name: s.name, openTaskCount: s.openTaskCount }));
      const unownedTaskCount = pTasks.filter((t) => t.status !== 'done' && !t.primaryOwnerId).length;
      const readiness = buildProjectReadiness(p, phases, roleSlots, pTasks);
      const actorRoleNames = roleSlots
        .filter((s) => s.assignees.some((a) => a.id === actor.id))
        .map((s) => s.name);

      out.push({
        ...p,
        healthSummary: deriveProjectHealth(p, pTasks, pMilestones, now, incompletePhaseCount),
        memberCount: members.length,
        milestoneCount: pMilestones.length,
        completedMilestoneCount: pMilestones.filter((m) => m.status === 'completed').length,
        nextMilestone: pMilestones.find((m) => m.status !== 'completed') ?? pMilestones[0] ?? null,
        actorProjectRole: actorRow ? (String(actorRow.project_role) as ProjectRole) : null,
        actorRoleNames,
        activePhases,
        vacantRoles,
        unownedTaskCount,
        readiness,
      });
    }
    return { projects: out, phasesByProject, roleSlotsByProject, rawTasks: allTasks, milestones: allMilestones, members: allMembers, pmRows: pmRes.data ?? [] };
  }

  public async listProjects(actor: WorkspaceMember): Promise<ProjectSummary[]> {
    return (await this.loadProjectPortfolio(actor)).projects;
  }

  public async getExecutiveDashboard(actor: WorkspaceMember, includeTeamData = false): Promise<ExecutiveDashboardData> {
    const now = new Date();
    const [workspace, portfolio, supRes, depRes, recentActivity, coverageRes, extensionRes] = await Promise.all([
      this.getWorkspace(),
      this.loadProjectPortfolio(actor),
      this.client.from('task_supporters').select('task_id, member_id'),
      this.client.from('task_dependencies').select('task_id, depends_on_task_id'),
      this.listActivity(20),
      this.client.from('activity_events').select('task_id, summary, created_at').eq('action', 'coverage_requested').not('task_id', 'is', null).order('created_at', { ascending: false }).limit(50),
      this.client.from('task_extension_requests').select('*').eq('status', 'pending').order('created_at'),
    ]);
    this.throwOnError(supRes.error);
    this.throwOnError(depRes.error);
    const { projects, members, rawTasks, phasesByProject, roleSlotsByProject, pmRows } = portfolio;
    const enriched = await this.enrichTasks(rawTasks);
    const taskMap = new Map(enriched.map((t) => [t.id, t]));
    const projectMap = new Map(projects.map((p) => [p.id, p]));

    const supByMember = new Map<string, Set<string>>();
    for (const s of supRes.data ?? []) {
      const mid = String(s.member_id);
      let set = supByMember.get(mid);
      if (!set) {
        set = new Set();
        supByMember.set(mid, set);
      }
      set.add(String(s.task_id));
    }

    const openTasks = enriched.filter((t) => t.status !== 'done');
    const blockers = openTasks.filter((t) => t.isBlocked);
    const overdueTasks = openTasks.filter((t) => isTaskOverdue(t, now));
    const upcomingDeadlines = openTasks.filter((t) => isDueSoon(t.dueDate, now, 7));
    const reviewQueue = enriched.filter((t) => t.status === 'review');
    const qaQueue = enriched.filter((t) => t.status === 'qa');
    const agingTasks = openTasks.filter((t) => isTaskAging(t, now)).sort((a, b) => b.ageDays - a.ageDays);

    const dependencyRisks: ExecutiveDashboardData['dependencyRisks'] = [];
    for (const t of openTasks) {
      const waitingOn: TaskDependencyRef[] = (depRes.data ?? [])
        .filter((d) => String(d.task_id) === t.id)
        .map((d) => taskMap.get(String(d.depends_on_task_id)))
        .filter((dep): dep is TaskListItem => Boolean(dep && dep.status !== 'done'))
        .map((dep) => ({
          taskId: dep.id,
          key: dep.key,
          title: dep.title,
          status: dep.status,
          projectId: dep.projectId,
          projectName: dep.projectName,
          isBlocked: dep.isBlocked,
          primaryOwnerName: dep.primaryOwner?.displayName ?? null,
        }));
      if (waitingOn.length > 0) dependencyRisks.push({ task: t, waitingOn });
    }

    const capacity = members
      .filter((m) => m.workspaceRole !== 'viewer')
      .map((member) => {
        const roles = pmRows
          .filter((pm) => String(pm.member_id) === member.id)
          .map((pm) => {
            const pid = String(pm.project_id);
            const p = projectMap.get(pid);
            if (!p) return null;
            const roleNames = (roleSlotsByProject.get(pid) ?? [])
              .filter((s) => s.assignees.some((a) => a.id === member.id))
              .map((s) => s.name);
            return {
              projectId: p.id,
              projectKey: p.key,
              projectName: p.name,
              role: String(pm.project_role) as ProjectRole,
              roleNames,
            };
          })
          .filter(
            (x): x is { projectId: string; projectKey: string; projectName: string; role: ProjectRole; roleNames: string[] } =>
              Boolean(x)
          );
        return calculateMemberCapacity(member, rawTasks, supByMember, roles, now);
      });

    const signals = buildDashboardSignals(projects, phasesByProject, roleSlotsByProject, {
      blockers,
      overdueTasks,
      reviewQueue,
      qaQueue,
      actorId: actor.id,
      actorCanManageWorkspace: actor.workspaceRole === 'admin' || actor.workspaceRole === 'lead',
    });

    if (!coverageRes.error) {
      const seenCov = new Set<string>();
      for (const row of coverageRes.data ?? []) {
        const tid = String(row.task_id);
        if (seenCov.has(tid)) continue;
        seenCov.add(tid);
        const task = taskMap.get(tid);
        if (!task || task.status === 'done' || (task.reviewerId && task.qaOwnerId)) continue;
        const projRole = pmRows.find((pm) => pm.project_id === task.projectId && pm.member_id === actor.id)?.project_role as ProjectRole | undefined;
        signals.unshift({
          id: `coverage-${tid}`,
          severity: 'high',
          category: 'coverage_request',
          projectId: task.projectId,
          projectKey: task.projectKey,
          projectName: task.projectName,
          taskId: task.id,
          phaseId: task.phaseId,
          roleSlotId: task.responsibleRoleId,
          count: 1,
          message: `${task.key}: ${String(row.summary)}`,
          actionLabel: 'Assign coverage',
          href: null,
          actionableForActor: canManageProject(actor, projRole ?? null),
          focusSection: 'gates',
        });
      }
    }

    // Deployments awaiting migration 009 should retain the rest of the dashboard.
    if (extensionRes.error && !['42P01', 'PGRST205'].includes(extensionRes.error.code)) this.throwOnError(extensionRes.error);
    for (const request of (extensionRes.data ?? []).map(mapTaskExtension)) {
      const task = taskMap.get(request.taskId);
      const projectRole = pmRows.find((pm) => pm.project_id === task?.projectId && pm.member_id === actor.id)?.project_role as ProjectRole | undefined;
      if (!task || !canDecideExtension(task, actor, projectRole ?? null, request)) continue;
      signals.unshift({
        id: `extension-${request.id}`,
        severity: 'high',
        category: 'extension',
        projectId: task.projectId,
        projectKey: task.projectKey,
        projectName: task.projectName,
        taskId: task.id,
        phaseId: task.phaseId,
        roleSlotId: task.responsibleRoleId,
        count: 1,
        message: `${task.key}: ${request.requesterName} requested a deadline extension to ${request.proposedDueDate}.`,
        actionLabel: 'Review request',
        href: null,
        actionableForActor: true,
        focusSection: 'extensions',
      });
    }


    return {
      workspace,
      totals: {
        projectCount: projects.length,
        openTaskCount: openTasks.length,
        doneTaskCount: enriched.length - openTasks.length,
        blockedTaskCount: blockers.length,
        overdueTaskCount: overdueTasks.length,
        reviewQueueCount: reviewQueue.length,
        qaQueueCount: qaQueue.length,
        agingTaskCount: agingTasks.length,
        memberCount: capacity.length,
      },
      projects,
      blockers,
      overdueTasks,
      upcomingDeadlines,
      reviewQueue,
      qaQueue,
      agingTasks,
      dependencyRisks,
      capacity,
      recentActivity,
      signals,
      ...(includeTeamData ? { teamContext: {
        members,
        tasks: enriched,
        membershipRoles: pmRows.map(pm => ({ projectId: String(pm.project_id), memberId: String(pm.member_id), role: String(pm.project_role) as ProjectRole })),
        roleAssignments: projects.flatMap(project => (roleSlotsByProject.get(project.id) ?? []).flatMap(slot =>
          slot.assignees.map(member => ({ memberId: member.id, projectId: project.id, projectKey: project.key, projectName: project.name, slotId: slot.id, slotName: slot.name })))),
      }} : {}),
    };
  }

  public async getInboxWork(actor: WorkspaceMember): Promise<InboxWorkData> {
    // Inbox needs only basic task state and eligible extension decisions, not enriched cards or capacity.
    const [tasksRes, projectsRes, memberships, extensions] = await Promise.all([
      readAllRows(this.client.from('tasks').select('*').eq('workspace_id', actor.workspaceId).order('id')),
      this.client.from('projects').select('id, key').eq('workspace_id', actor.workspaceId),
      this.client.from('project_members').select('project_id, project_role').eq('member_id', actor.id),
      this.client.from('task_extension_requests').select('*').eq('status', 'pending').order('created_at'),
    ]);
    this.throwOnError(tasksRes.error);
    this.throwOnError(projectsRes.error);
    this.throwOnError(memberships.error);
    if (extensions.error && !['42P01', 'PGRST205'].includes(extensions.error.code)) this.throwOnError(extensions.error);
    const tasks = (tasksRes.data ?? []).map(row => mapTask(row as Record<string, unknown>));
    const byId = new Map(tasks.map(task => [task.id, task]));
    const projectKeys = new Map((projectsRes.data ?? []).map(p => [String(p.id), String(p.key)]));
    const roles = new Map((memberships.data ?? []).map(pm => [String(pm.project_id), String(pm.project_role) as ProjectRole]));
    const pendingExtensionDecisions: InboxWorkData['pendingExtensionDecisions'] = [];
    for (const req of (extensions.data ?? []).map(mapTaskExtension)) {
      const task = byId.get(req.taskId);
      if (!task || !canDecideExtension(task, actor, roles.get(task.projectId) ?? null, req)) continue;
      pendingExtensionDecisions.push({ taskId: task.id, taskKey: task.key, taskTitle: task.title,
        projectId: task.projectId, projectKey: projectKeys.get(task.projectId) ?? task.key.split('-')[0] ?? 'TASK',
        requesterName: req.requesterName, originalDueDate: req.originalDueDate, proposedDueDate: req.proposedDueDate,
        reason: req.reason, createdAt: req.createdAt });
    }
    return { member: actor, myTasks: tasks.filter(t => t.status !== 'done' && t.primaryOwnerId === actor.id),
      reviewQueue: tasks.filter(t => t.status === 'review' && t.reviewerId === actor.id),
      qaQueue: tasks.filter(t => t.status === 'qa' && t.qaOwnerId === actor.id),
      blockersOwned: tasks.filter(t => t.status !== 'done' && t.isBlocked && t.blockerOwnerId === actor.id),
      pendingExtensionDecisions };
  }

  public async getMyWork(actor: WorkspaceMember): Promise<MyWorkData> {
    const now = new Date();
    const [projectsRes, tasksRes, supRes, pmRes, checkinsRes, roleAssignments, extRes] = await Promise.all([
      this.client.from('projects').select('id, key, name'),
      this.client.from('tasks').select('*').order('due_date'),
      this.client.from('task_supporters').select('task_id, member_id'),
      this.client.from('project_members').select('project_id, member_id, project_role').eq('member_id', actor.id),
      this.client.from('task_checkins').select('*').eq('author_member_id', actor.id).order('created_at', { ascending: false }).limit(10),
      this.listRoleSlotAssignmentsByMember(),
      this.client.from('task_extension_requests').select('*').eq('status', 'pending').order('created_at'),
    ]);
    this.throwOnError(projectsRes.error);
    const projects = (projectsRes.data ?? []).map(p => ({ id: String(p.id), key: String(p.key), name: String(p.name) }));
    this.throwOnError(tasksRes.error);
    this.throwOnError(supRes.error);
    this.throwOnError(pmRes.error);
    this.throwOnError(checkinsRes.error);
    const rawTasks = (tasksRes.data ?? []).map((r) => mapTask(r as Record<string, unknown>));
    const enriched = await this.enrichTasks(rawTasks);
    const taskMap = new Map(enriched.map((t) => [t.id, t]));
    const projectMap = new Map(projects.map((p) => [p.id, p]));

    const supByMember = new Map<string, Set<string>>();
    for (const s of supRes.data ?? []) {
      const mid = String(s.member_id);
      let set = supByMember.get(mid);
      if (!set) {
        set = new Set();
        supByMember.set(mid, set);
      }
      set.add(String(s.task_id));
    }
    const actorSlots = roleAssignments[actor.id] ?? [];
    const roles = (pmRes.data ?? [])
      .map((pm) => {
        const p = projectMap.get(String(pm.project_id));
        if (!p) return null;
        const roleNames = actorSlots.filter((s) => s.projectId === p.id).map((s) => s.slotName);
        return { projectId: p.id, projectKey: p.key, projectName: p.name, role: String(pm.project_role) as ProjectRole, roleNames };
      })
      .filter((x): x is { projectId: string; projectKey: string; projectName: string; role: ProjectRole; roleNames: string[] } => Boolean(x));

    const capacity = calculateMemberCapacity(actor, rawTasks, supByMember, roles, now);
    const supSet = supByMember.get(actor.id) ?? new Set<string>();

    const pendingExtensionDecisions: MyWorkData['pendingExtensionDecisions'] = [];
    const myPendingExtensionTaskIds: string[] = [];
    if (!extRes.error) {
      for (const req of (extRes.data ?? []).map(mapTaskExtension)) {
        const task = taskMap.get(req.taskId);
        if (!task) continue;
        if (req.requesterId === actor.id || task.primaryOwnerId === actor.id) {
          myPendingExtensionTaskIds.push(task.id);
        }
        const pr = (pmRes.data ?? []).find((pm) => String(pm.project_id) === task.projectId)?.project_role as ProjectRole | undefined;
        if (canDecideExtension(task, actor, pr ?? null, req)) {
          pendingExtensionDecisions.push({
            taskId: task.id,
            taskKey: task.key,
            taskTitle: task.title,
            projectId: task.projectId,
            projectKey: task.projectKey,
            requesterName: req.requesterName,
            originalDueDate: req.originalDueDate,
            proposedDueDate: req.proposedDueDate,
            reason: req.reason,
            createdAt: req.createdAt,
          });
        }
      }
    }

    const blockersOwned = enriched.filter((t) => t.status !== 'done' && t.isBlocked && t.blockerOwnerId === actor.id);
    const waitingFor = enriched.filter((t) => {
      if (t.status === 'done') return false;
      const isMine = t.primaryOwnerId === actor.id || supSet.has(t.id);
      if (!isMine) return false;
      if (t.status === 'review' || t.status === 'qa') return true;
      if (t.isBlocked && t.blockerOwnerId !== actor.id) return true;
      return t.unresolvedDependencyCount > 0;
    });

    return {
      member: actor,
      capacity,
      myTasks: enriched.filter((t) => t.status !== 'done' && (t.primaryOwnerId === actor.id || supSet.has(t.id))),
      reviewQueue: enriched.filter((t) => t.status === 'review' && t.reviewerId === actor.id),
      qaQueue: enriched.filter((t) => t.status === 'qa' && t.qaOwnerId === actor.id),
      blockersOwned,
      waitingFor,
      upcomingDeadlines: enriched.filter(
        (t) =>
          t.status !== 'done' &&
          (isDueSoon(t.dueDate, now, 7) || isTaskOverdue(t, now)) &&
          (t.primaryOwnerId === actor.id || t.reviewerId === actor.id || t.qaOwnerId === actor.id || supSet.has(t.id))
      ),
      pendingExtensionDecisions,
      myPendingExtensionTaskIds,
      dependencyContext: enriched.filter((t) =>
        t.workspaceId === actor.workspaceId && projectMap.has(t.projectId) && t.status !== 'done'),
      recentCompletedTasks: enriched.filter((t) =>
        t.workspaceId === actor.workspaceId && projectMap.has(t.projectId) && t.status === 'done' &&
        (t.primaryOwnerId === actor.id || supSet.has(t.id) || t.reviewerId === actor.id || t.qaOwnerId === actor.id))
        .sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt)).slice(0, 10),
      recentCheckins: (checkinsRes.data ?? []).map((c) => {
        const task = taskMap.get(String(c.task_id));
        return {
          id: String(c.id),
          taskId: String(c.task_id),
          authorMemberId: String(c.author_member_id),
          authorName: actor.displayName,
          summary: String(c.summary),
          nextAction: String(c.next_action),
          evidenceUrl: c.evidence_url ? String(c.evidence_url) : null,
          flaggedBlocker: Boolean(c.flagged_blocker),
          createdAt: String(c.created_at),
          taskKey: task?.key ?? 'TASK',
          taskTitle: task?.title ?? 'Task',
        };
      }),
    };
  }

  public async getProjectWorkspace(projectId: string, actor: WorkspaceMember): Promise<ProjectWorkspaceData | null> {
    const [portfolio, actRes] = await Promise.all([
      this.loadProjectPortfolio(actor, projectId),
      this.client.from('activity_events').select('*').eq('project_id', projectId).order('created_at', { ascending: false }).limit(30),
    ]);
    const project = portfolio.projects.find(p => p.id === projectId);
    if (!project) return null;
    this.throwOnError(actRes.error);
    const { members: allWorkspaceMembers, rawTasks } = portfolio;
    const memberMap = new Map(allWorkspaceMembers.map((m) => [m.id, m]));
    const tasks = await this.enrichTasks(rawTasks);
    const taskMap = new Map(tasks.map((t) => [t.id, t]));

    const roleSlots = portfolio.roleSlotsByProject.get(projectId) ?? [];
    const phases = portfolio.phasesByProject.get(projectId) ?? [];
    const members: ProjectMember[] = portfolio.pmRows
      .map((pm) => {
        const member = memberMap.get(String(pm.member_id));
        if (!member) return null;
        const memberSlots = roleSlots
          .filter((s) => s.assignees.some((a) => a.id === member.id))
          .map((s) => ({ id: s.id, name: s.name }));
        return {
          projectId,
          memberId: member.id,
          projectRole: String(pm.project_role) as ProjectRole,
          roleSlots: memberSlots,
          createdAt: String(pm.created_at),
          member,
        };
      })
      .filter((x): x is ProjectMember => Boolean(x));

    const milestones = portfolio.milestones.map((ms) => {
      const mTasks = rawTasks.filter((t) => t.milestoneId === ms.id);
      return {
        ...ms,
        totalTasks: mTasks.length,
        doneTasks: mTasks.filter((t) => t.status === 'done').length,
        blockedCount: mTasks.filter((t) => t.status !== 'done' && t.isBlocked).length,
      };
    });

    const activity: ActivityEvent[] = (actRes.data ?? []).map((a) => ({
      id: String(a.id),
      workspaceId: String(a.workspace_id),
      projectId: a.project_id ? String(a.project_id) : null,
      taskId: a.task_id ? String(a.task_id) : null,
      projectKey: project.key,
      taskKey: a.task_id ? (taskMap.get(String(a.task_id))?.key ?? null) : null,
      actorMemberId: String(a.actor_member_id),
      actorName: memberMap.get(String(a.actor_member_id))?.displayName ?? 'Member',
      action: String(a.action) as ActivityEvent['action'],
      summary: String(a.summary),
      metadata: (a.metadata as Record<string, string | number | boolean | null>) ?? {},
      createdAt: String(a.created_at),
    }));

    return {
      project,
      members,
      roleSlots,
      phases,
      milestones,
      tasks,
      allWorkspaceMembers,
      activity,
      permissions: {
        canManageProject: canManageProject(actor, project.actorProjectRole),
        canMutateTasks: canMutateProjectTasks(actor, project.actorProjectRole !== null),
        canDeleteTask: canDeleteTask(actor, project.actorProjectRole),
      },
    };
  }

  public async createProject(input: CreateProjectInput, actor: WorkspaceMember): Promise<Project> {
    if (!canCreateProject(actor)) throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can create projects.');
    const { data, error } = await this.client.rpc('cadence_create_project', {
      p_key: input.key.toUpperCase(),
      p_name: input.name,
      p_summary: input.summary,
      p_target_date: input.targetDate ?? null,
    });
    this.throwOnError(error, 400);
    if (!data) throw new AppError(500, 'PROJECT_CREATE_FAILED', 'Project creation returned no record.');
    return mapProject(data as Record<string, unknown>);
  }

  public async updateProject(projectId: string, input: UpdateProjectInput, actor: WorkspaceMember): Promise<Project> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const current = await this.client.from('projects').select('*').eq('id', projectId).maybeSingle();
    this.throwOnError(current.error);
    if (!current.data) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(current.data as Record<string, unknown>);
    const nextStatus = input.status ?? project.status;
    const nextLifecycleStage: ProjectLifecycleStage = nextStatus === 'completed'
      ? 'completed'
      : input.completeSetup
        ? 'active'
        : input.lifecycleStage ?? (project.lifecycleStage === 'completed' ? 'active' : project.lifecycleStage);
    const wasLaunched = project.lifecycleStage === 'active' || project.lifecycleStage === 'completed';
    const willBeLaunched = nextLifecycleStage === 'active' || nextLifecycleStage === 'completed';
    if (wasLaunched && !willBeLaunched) {
      throw new AppError(409, 'PROJECT_ALREADY_LAUNCHED', 'A launched project cannot return to Planning.');
    }
    if (nextLifecycleStage === 'completed' && nextStatus !== 'completed') {
      throw new AppError(409, 'PROJECT_INCOMPLETE', 'Set the project status to Completed to complete its lifecycle.');
    }
    const isLaunching = !wasLaunched && willBeLaunched;
    if (!wasLaunched && (isLaunching || input.lifecycleStage === 'ready_to_launch')) {
      const [phases, roleSlots, taskRows] = await Promise.all([
        this.listProjectPhases(projectId),
        this.listProjectRoleSlots(projectId),
        this.client.from('tasks').select('*').eq('project_id', projectId),
      ]);
      this.throwOnError(taskRows.error);
      const readiness = buildProjectReadiness(
        { ...project, name: input.name ?? project.name, summary: input.summary ?? project.summary },
        phases,
        roleSlots,
        (taskRows.data ?? []).map((r) => mapTask(r as Record<string, unknown>)),
      );
      if (!readiness.readyToLaunch) {
        throw new AppError(409, 'PROJECT_NOT_READY', `Cannot launch project: ${readiness.missingSummary ?? 'required readiness checks remain incomplete.'}`);
      }
    }
    const now = new Date().toISOString();
    const { data, error } = await this.client
      .from('projects')
      .update({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.targetDate !== undefined ? { target_date: input.targetDate } : {}),
        ...(nextLifecycleStage !== project.lifecycleStage ? { lifecycle_stage: nextLifecycleStage } : {}),
        ...(input.setupStep !== undefined ? { setup_step: input.setupStep } : {}),
        ...(input.requireReviewEvidence !== undefined ? { require_review_evidence: input.requireReviewEvidence } : {}),
        ...(isLaunching ? { setup_step: 'launch', setup_completed_at: now } : {}),
        updated_at: now,
      })
      .eq('id', projectId)
      .select('*')
      .single();
    if (error?.code === '23514' && error.message.startsWith('Cannot launch project:')) {
      throw new AppError(409, 'PROJECT_NOT_READY', error.message);
    }
    this.throwOnError(error, 400);
    return mapProject(data as Record<string, unknown>);
  }

  public async upsertProjectMember(projectId: string, memberId: string, projectRole: ProjectRole, actor: WorkspaceMember): Promise<ProjectMember> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const existingRes = await this.client
      .from('project_members')
      .select('project_role')
      .eq('project_id', projectId)
      .eq('member_id', memberId)
      .maybeSingle();
    this.throwOnError(existingRes.error);
    const prevRole = existingRes.data ? String(existingRes.data.project_role) : null;
    const targetMember = await this.getMemberById(memberId);
    if (!targetMember) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    if (targetMember.workspaceRole === 'viewer' && projectRole !== 'stakeholder') throw new AppError(400, 'INVALID_ASSIGNEE', 'Read-only viewers must be Stakeholders.');

    const { error } = await this.client
      .from('project_members')
      .upsert({ project_id: projectId, member_id: memberId, project_role: projectRole });
    this.throwOnError(error, 400);

    const slots = await this.listProjectRoleSlots(projectId);
    if (prevRole && prevRole !== projectRole) {
      const oldDefaultSlot = slots.find((s) => s.slug === prevRole && s.isDefaultSlot);
      if (oldDefaultSlot && oldDefaultSlot.assignees.some((a) => a.id === memberId)) {
        const delRes = await this.client
          .from('project_role_assignments')
          .delete()
          .eq('role_slot_id', oldDefaultSlot.id)
          .eq('member_id', memberId);
        this.throwOnError(delRes.error, 400);
      }
    }
    const matchingSlot = slots.find((s) => s.slug === projectRole);
    if (matchingSlot && !matchingSlot.assignees.some((a) => a.id === memberId)) {
      const insRes = await this.client
        .from('project_role_assignments')
        .insert({ role_slot_id: matchingSlot.id, project_id: projectId, member_id: memberId });
      if (insRes.error && insRes.error.code !== '23505') {
        this.throwOnError(insRes.error, 400);
      }
    }

    const member = await this.getMemberById(memberId);
    if (!member) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    const refreshedSlots = await this.listProjectRoleSlots(projectId);
    const roleSlots = refreshedSlots
      .filter((s) => s.assignees.some((a) => a.id === memberId))
      .map((s) => ({ id: s.id, name: s.name }));
    return { projectId, memberId, projectRole, roleSlots, createdAt: new Date().toISOString(), member };
  }

  public async removeProjectMember(projectId: string, memberId: string, actor: WorkspaceMember): Promise<void> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { error } = await this.client.from('project_members').delete().eq('project_id', projectId).eq('member_id', memberId);
    this.throwOnError(error, 400);
  }

  public async listProjectRoleSlots(projectId: string): Promise<ProjectRoleSlot[]> {
    return this.loadProjectRoleSlots(projectId);
  }

  private async loadProjectRoleSlots(projectId?: string, membersPromise = this.listMembers()): Promise<ProjectRoleSlot[]> {
    let slots = this.client.from('project_role_slots').select('*').order('display_order').order('id');
    let assignments = this.client.from('project_role_assignments').select('role_slot_id, member_id').order('role_slot_id').order('member_id');
    let tasks = this.client.from('tasks').select('id, key, title, responsible_role_id, primary_owner_id, phase_id, status').not('responsible_role_id', 'is', null).order('id');
    let phases = this.client.from('project_phases').select('id, title').order('id');
    if (projectId) {
      slots = slots.eq('project_id', projectId);
      assignments = assignments.eq('project_id', projectId);
      tasks = tasks.eq('project_id', projectId);
      phases = phases.eq('project_id', projectId);
    }
    const [slotsRes, assignRes, tasksRes, phasesRes, members] = await Promise.all([readAllRows(slots), readAllRows(assignments), readAllRows(tasks), readAllRows(phases), membersPromise]);
    this.throwOnError(slotsRes.error);
    this.throwOnError(assignRes.error);
    this.throwOnError(tasksRes.error);
    this.throwOnError(phasesRes.error);

    const memberMap = new Map(members.map((m) => [m.id, m]));
    const phaseMap = new Map((phasesRes.data ?? []).map((p) => [String(p.id), String(p.title)]));
    const assignBySlot = new Map<string, ProjectRoleSlot['assignees']>();
    for (const a of assignRes.data ?? []) {
      const sid = String(a.role_slot_id);
      const m = memberMap.get(String(a.member_id));
      if (!m) continue;
      const list = assignBySlot.get(sid) ?? [];
      list.push({
        id: m.id,
        displayName: m.displayName,
        title: m.title,
        workspaceRole: m.workspaceRole,
        availabilityStatus: m.availabilityStatus,
      });
      assignBySlot.set(sid, list);
    }

    const counts = new Map<string, { total: number; open: number }>();
    const waitingBySlot = new Map<string, ProjectRoleSlot['waitingTasks']>();
    for (const t of tasksRes.data ?? []) {
      const sid = String(t.responsible_role_id);
      const status = String(t.status) as TaskStatus;
      const cur = counts.get(sid) ?? { total: 0, open: 0 };
      cur.total += 1;
      if (status !== 'done') cur.open += 1;
      counts.set(sid, cur);

      if (status !== 'done' && !t.primary_owner_id) {
        const list = waitingBySlot.get(sid) ?? [];
        list.push({
          id: String(t.id),
          key: String(t.key),
          title: String(t.title),
          status,
          phaseTitle: t.phase_id ? (phaseMap.get(String(t.phase_id)) ?? null) : null,
        });
        waitingBySlot.set(sid, list);
      }
    }

    return (slotsRes.data ?? []).map((r) => {
      const sid = String(r.id);
      const cnt = counts.get(sid) ?? { total: 0, open: 0 };
      return {
        id: sid,
        workspaceId: String(r.workspace_id),
        projectId: String(r.project_id),
        name: String(r.name),
        slug: String(r.slug),
        description: String(r.description ?? ''),
        displayOrder: Number(r.display_order ?? 0),
        isDefaultSlot: Boolean(r.is_default_slot),
        assignees: assignBySlot.get(sid) ?? [],
        waitingTasks: waitingBySlot.get(sid) ?? [],
        taskCount: cnt.total,
        openTaskCount: cnt.open,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      };
    });
  }

  public async createProjectRoleSlot(
    projectId: string,
    input: { name: string; description?: string },
    actor: WorkspaceMember
  ): Promise<ProjectRoleSlot> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const existing = await this.listProjectRoleSlots(projectId);
    const baseSlug = slugifyRoleName(input.name);
    let slug = baseSlug;
    let suffix = 2;
    while (existing.some((s) => s.slug === slug)) slug = `${baseSlug}_${suffix++}`;
    const maxOrder = existing.reduce((mx, s) => Math.max(mx, s.displayOrder), -1);
    const workspace = await this.getWorkspace();
    const { data, error } = await this.client
      .from('project_role_slots')
      .insert({
        workspace_id: workspace.id,
        project_id: projectId,
        name: input.name.trim(),
        slug,
        description: (input.description ?? '').trim(),
        display_order: maxOrder + 1,
        is_default_slot: false,
      })
      .select('id')
      .single();
    this.throwOnError(error, 400);
    return (await this.listProjectRoleSlots(projectId)).find((s) => s.id === String(data!.id))!;
  }

  public async updateProjectRoleSlot(
    projectId: string,
    slotId: string,
    input: { name?: string; description?: string; displayOrder?: number },
    actor: WorkspaceMember
  ): Promise<ProjectRoleSlot> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { error } = await this.client
      .from('project_role_slots')
      .update({
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.description !== undefined ? { description: input.description.trim() } : {}),
        ...(input.displayOrder !== undefined ? { display_order: input.displayOrder } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('id', slotId)
      .eq('project_id', projectId);
    this.throwOnError(error, 400);
    const updated = (await this.listProjectRoleSlots(projectId)).find((s) => s.id === slotId);
    if (!updated) throw new AppError(404, 'ROLE_SLOT_NOT_FOUND', 'Role slot not found.');
    return updated;
  }

  public async deleteProjectRoleSlot(projectId: string, slotId: string, actor: WorkspaceMember): Promise<void> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const slot = (await this.listProjectRoleSlots(projectId)).find((s) => s.id === slotId);
    if (!slot) throw new AppError(404, 'ROLE_SLOT_NOT_FOUND', 'Role slot not found.');
    if (slot.assignees.length > 0 || slot.taskCount > 0) {
      throw new AppError(409, 'ROLE_SLOT_IN_USE', 'Unassign teammates and reassign tasks before removing this role.');
    }
    const { error } = await this.client.from('project_role_slots').delete().eq('id', slotId).eq('project_id', projectId);
    this.throwOnError(error, 400);
  }

  public async assignMemberToRoleSlot(
    projectId: string,
    slotId: string,
    memberId: string,
    actor: WorkspaceMember
  ): Promise<ProjectRoleSlot> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const slot = (await this.listProjectRoleSlots(projectId)).find((s) => s.id === slotId);
    if (!slot) throw new AppError(404, 'ROLE_SLOT_NOT_FOUND', 'Role slot not found.');
    const member = await this.getMemberById(memberId);
    if (!member) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    if (!canAssignRoleSlotMember(slot, member.workspaceRole)) throw new AppError(400, 'INVALID_ASSIGNEE', 'Read-only viewers can only be assigned to Stakeholder or Observer roles.');
    const { error } = await this.client.rpc('cadence_assign_member_to_role_slot', {
      p_project_id: projectId,
      p_slot_id: slotId,
      p_member_id: memberId,
    });
    this.throwOnError(error, 400);
    const updated = (await this.listProjectRoleSlots(projectId)).find((s) => s.id === slotId);
    if (!updated) throw new AppError(404, 'ROLE_SLOT_NOT_FOUND', 'Role slot not found.');
    return updated;
  }

  public async assignRoleSlotTasks(
    projectId: string,
    slotId: string,
    memberId: string,
    taskIds: string[],
    actor: WorkspaceMember
  ): Promise<{ assignedCount: number; roleSlot: ProjectRoleSlot }> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { data, error } = await this.client.rpc('cadence_assign_role_slot_tasks', {
      p_project_id: projectId,
      p_slot_id: slotId,
      p_member_id: memberId,
      p_task_ids: taskIds,
    });
    this.throwOnError(error, 400);
    const updated = (await this.listProjectRoleSlots(projectId)).find((s) => s.id === slotId);
    if (!updated) throw new AppError(404, 'ROLE_SLOT_NOT_FOUND', 'Role slot not found.');
    return { assignedCount: Number(data ?? 0), roleSlot: updated };
  }

  public async unassignMemberFromRoleSlot(
    projectId: string,
    slotId: string,
    memberId: string,
    actor: WorkspaceMember
  ): Promise<ProjectRoleSlot> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { error } = await this.client
      .from('project_role_assignments')
      .delete()
      .eq('role_slot_id', slotId)
      .eq('project_id', projectId)
      .eq('member_id', memberId);
    this.throwOnError(error, 400);
    return (await this.listProjectRoleSlots(projectId)).find((s) => s.id === slotId)!;
  }

  public async listProjectPhases(projectId: string): Promise<ProjectPhaseSummary[]> {
    return this.loadProjectPhases(projectId);
  }

  private async loadProjectPhases(projectId?: string): Promise<ProjectPhaseSummary[]> {
    let phases = this.client.from('project_phases').select('*').order('display_order').order('id');
    let tasks = this.client.from('tasks').select('phase_id, status, is_blocked, primary_owner_id').not('phase_id', 'is', null).order('id');
    if (projectId) {
      phases = phases.eq('project_id', projectId);
      tasks = tasks.eq('project_id', projectId);
    }
    const [phasesRes, tasksRes, depsRes] = await Promise.all([
      readAllRows(phases), readAllRows(tasks), readAllRows(this.client.from('project_phase_dependencies').select('phase_id, depends_on_phase_id').order('phase_id').order('depends_on_phase_id')),
    ]);
    this.throwOnError(phasesRes.error);
    this.throwOnError(tasksRes.error);
    this.throwOnError(depsRes.error);

    const rows = phasesRes.data ?? [];
    const titleById = new Map(rows.map((r) => [String(r.id), String(r.title)]));
    const depsByPhase = new Map<string, string[]>();
    for (const d of depsRes.data ?? []) {
      const pid = String(d.phase_id);
      if (!titleById.has(pid)) continue;
      const list = depsByPhase.get(pid) ?? [];
      list.push(String(d.depends_on_phase_id));
      depsByPhase.set(pid, list);
    }

    return rows.map((r) => {
      const id = String(r.id);
      const pTasks = (tasksRes.data ?? []).filter((t) => String(t.phase_id) === id);
      const depIds = depsByPhase.get(id) ?? [];
      return {
        id,
        workspaceId: String(r.workspace_id),
        projectId: String(r.project_id),
        title: String(r.title),
        objective: String(r.objective ?? ''),
        estimatedTimespan: String(r.estimated_timespan ?? ''),
        startDate: r.start_date ? String(r.start_date) : null,
        targetDate: r.target_date ? String(r.target_date) : null,
        priority: String(r.priority) as TaskPriority,
        status: String(r.status) as PhaseStatus,
        displayOrder: Number(r.display_order ?? 0),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
        totalTasks: pTasks.length,
        doneTasks: pTasks.filter((t) => String(t.status) === 'done').length,
        blockedCount: pTasks.filter((t) => String(t.status) !== 'done' && Boolean(t.is_blocked)).length,
        inProgressCount: pTasks.filter((t) => String(t.status) === 'in_progress').length,
        unownedTaskCount: pTasks.filter((t) => String(t.status) !== 'done' && !t.primary_owner_id).length,
        reviewCount: pTasks.filter((t) => String(t.status) === 'review').length,
        qaCount: pTasks.filter((t) => String(t.status) === 'qa').length,
        dependsOnPhaseIds: depIds,
        dependsOnPhaseTitles: depIds.map((did) => titleById.get(did) ?? 'Phase'),
      };
    });
  }

  public async createProjectPhase(
    projectId: string,
    input: CreatePhaseInput,
    actor: WorkspaceMember
  ): Promise<ProjectPhaseSummary> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { data, error } = await this.client.rpc('cadence_save_project_phase', {
      p_project_id: projectId,
      p_phase_id: null,
      p_title: input.title.trim(),
      p_objective: (input.objective ?? '').trim(),
      p_estimated_timespan: (input.estimatedTimespan ?? '').trim(),
      p_start_date: input.startDate ?? null,
      p_target_date: input.targetDate ?? null,
      p_priority: input.priority ?? 'medium',
      p_status: input.status ?? 'planned',
      p_depends_on_phase_ids: [...new Set(input.dependsOnPhaseIds ?? [])],
    });
    this.throwOnError(error, 400);
    const phaseId = String(data);
    const created = (await this.listProjectPhases(projectId)).find((ph) => ph.id === phaseId);
    if (!created) throw new AppError(500, 'PHASE_READ_FAILED', 'Unable to load newly created phase.');
    return created;
  }

  public async updateProjectPhase(
    projectId: string,
    phaseId: string,
    input: UpdatePhaseInput,
    actor: WorkspaceMember
  ): Promise<ProjectPhaseSummary> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const phases = await this.listProjectPhases(projectId);
    const existing = phases.find((ph) => ph.id === phaseId);
    if (!existing) throw new AppError(404, 'PHASE_NOT_FOUND', 'Phase not found.');
    if (input.dependsOnPhaseIds !== undefined) {
      const otherEdges = phases
        .filter((ph) => ph.id !== phaseId)
        .flatMap((ph) => ph.dependsOnPhaseIds.map((did) => ({ phaseId: ph.id, dependsOnPhaseId: did })));
      const tempEdges = [...otherEdges];
      for (const did of new Set(input.dependsOnPhaseIds)) {
        if (wouldCreatePhaseDependencyCycle(tempEdges, phaseId, did)) {
          throw new AppError(409, 'PHASE_DEPENDENCY_CYCLE', 'Adding this phase dependency would create a cycle.');
        }
        tempEdges.push({ phaseId, dependsOnPhaseId: did });
      }
    }
    const { error } = await this.client.rpc('cadence_save_project_phase', {
      p_project_id: projectId,
      p_phase_id: phaseId,
      p_title: input.title !== undefined ? input.title.trim() : existing.title,
      p_objective: input.objective !== undefined ? input.objective.trim() : existing.objective,
      p_estimated_timespan:
        input.estimatedTimespan !== undefined ? input.estimatedTimespan.trim() : existing.estimatedTimespan,
      p_start_date: input.startDate !== undefined ? input.startDate : existing.startDate,
      p_target_date: input.targetDate !== undefined ? input.targetDate : existing.targetDate,
      p_priority: input.priority ?? existing.priority,
      p_status: input.status ?? existing.status,
      p_depends_on_phase_ids:
        input.dependsOnPhaseIds !== undefined ? [...new Set(input.dependsOnPhaseIds)] : null,
    });
    this.throwOnError(error, 400);
    const updated = (await this.listProjectPhases(projectId)).find((ph) => ph.id === phaseId);
    if (!updated) throw new AppError(404, 'PHASE_NOT_FOUND', 'Phase not found.');
    return updated;
  }

  public async deleteProjectPhase(projectId: string, phaseId: string, actor: WorkspaceMember): Promise<void> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { error } = await this.client.from('project_phases').delete().eq('id', phaseId).eq('project_id', projectId);
    this.throwOnError(error, 400);
  }

  public async reorderProjectPhases(
    projectId: string,
    phaseIds: string[],
    actor: WorkspaceMember
  ): Promise<ProjectPhaseSummary[]> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { error } = await this.client.rpc('cadence_reorder_project_phases', {
      p_project_id: projectId,
      p_phase_ids: phaseIds,
    });
    this.throwOnError(error, 400);
    return this.listProjectPhases(projectId);
  }

  public async createMilestone(input: CreateMilestoneInput, actor: WorkspaceMember): Promise<Milestone> {
    const role = await this.getProjectRole(input.projectId, actor.id);
    if (!canManageProject(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { data, error } = await this.client
      .from('milestones')
      .insert({
        project_id: input.projectId,
        title: input.title,
        description: input.description ?? '',
        target_date: input.targetDate,
        status: input.status ?? 'planned',
      })
      .select('*')
      .single();
    this.throwOnError(error, 400);
    return mapMilestone(data as Record<string, unknown>);
  }

  public async listTasks(filters?: {
    projectId?: string;
    status?: TaskStatus;
    priority?: TaskPriority;
    ownerId?: string;
    primaryOwnerOnly?: boolean;
    milestoneId?: string;
    phaseId?: string;
    responsibleRoleId?: string;
    blockedOnly?: boolean;
    search?: string;
    role?: ProjectRole;
  }): Promise<TaskListItem[]> {
    let query = this.client.from('tasks').select('*').order('due_date');
    if (filters?.projectId) query = query.eq('project_id', filters.projectId);
    if (filters?.status) query = query.eq('status', filters.status);
    if (filters?.priority) query = query.eq('priority', filters.priority);
    if (filters?.milestoneId) query = query.eq('milestone_id', filters.milestoneId);
    if (filters?.phaseId) query = query.eq('phase_id', filters.phaseId);
    if (filters?.responsibleRoleId) query = query.eq('responsible_role_id', filters.responsibleRoleId);
    if (filters?.blockedOnly) query = query.eq('is_blocked', true);
    const { data, error } = await query;
    this.throwOnError(error);
    let enriched = await this.enrichTasks((data ?? []).map((r) => mapTask(r as Record<string, unknown>)));
    if (filters?.ownerId) {
      if (filters.primaryOwnerOnly) {
        enriched = enriched.filter((t) => t.primaryOwnerId === filters.ownerId);
      } else {
        enriched = enriched.filter(
          (t) =>
            t.primaryOwnerId === filters.ownerId ||
            t.reviewerId === filters.ownerId ||
            t.qaOwnerId === filters.ownerId ||
            t.supporters.some((s) => s.id === filters.ownerId)
        );
      }
    }
    if (filters?.role) enriched = enriched.filter((t) => t.primaryOwnerProjectRole === filters.role);
    if (filters?.search?.trim()) {
      const q = filters.search.trim().toLowerCase();
      enriched = enriched.filter(
        (t) => t.key.toLowerCase().includes(q) || t.title.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)
      );
    }
    return enriched;
  }

  public async getTaskExtensionState(taskId: string, actor: WorkspaceMember): Promise<TaskExtensionState> {
    const task = await this.getTaskById(taskId);
    if (!task || task.workspaceId !== actor.workspaceId) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    const { data, error } = await this.client.from('task_extension_requests').select('*').eq('task_id', taskId).order('created_at', { ascending: false });
    if (error?.code === '42P01' || error?.code === 'PGRST205') throw new AppError(503, 'MIGRATION_REQUIRED', 'Apply Cadence database migration 009 to enable deadline extensions.');
    this.throwOnError(error);
    const requests = (data ?? []).map(mapTaskExtension);
    const pending = requests.find((r) => r.status === 'pending');
    return {
      requests,
      canRequest: !pending && canRequestExtension(task, actor),
      canDecide: canDecideExtension(task, actor, await this.getProjectRole(task.projectId, actor.id), pending),
    };
  }

  public async requestTaskExtension(taskId: string, input: CreateExtensionInput, actor: WorkspaceMember): Promise<void> {
    if (actor.workspaceRole === 'viewer') throw new AppError(403, 'FORBIDDEN', 'Read-only viewers cannot request an extension.');
    // The authenticated RPC locks the task and validates the actor at the database boundary.
    const { error } = await this.client.rpc('cadence_request_task_extension', {
      p_task_id: taskId, p_proposed_due_date: input.proposedDueDate, p_reason: input.reason,
    });
    if (error?.code === 'PGRST202') throw new AppError(503, 'MIGRATION_REQUIRED', 'Apply Cadence database migration 009 to enable deadline extensions.');
    this.throwOnError(error, 400);
  }

  public async decideTaskExtension(taskId: string, input: DecideExtensionInput, actor: WorkspaceMember): Promise<void> {
    if (actor.workspaceRole === 'viewer') throw new AppError(403, 'FORBIDDEN', 'Read-only viewers cannot decide an extension.');
    const { error } = await this.client.rpc('cadence_decide_task_extension', {
      p_task_id: taskId, p_request_id: input.requestId, p_decision: input.decision, p_reason: input.reason,
    });
    if (error?.code === 'PGRST202') throw new AppError(503, 'MIGRATION_REQUIRED', 'Apply Cadence database migration 009 to enable deadline extensions.');
    this.throwOnError(error, 400);
  }

  public async getTaskById(taskId: string): Promise<Task | null> {
    const { data, error } = await this.client.from('tasks').select('*').eq('id', taskId).maybeSingle();
    this.throwOnError(error);
    return data ? mapTask(data as Record<string, unknown>) : null;
  }

  public async getTaskDetail(taskId: string, actor: WorkspaceMember): Promise<TaskDetail | null> {
    const raw = await this.getTaskById(taskId);
    if (!raw) return null;
    const [baseList, depsRes, revDepsRes, linksRes, checkinsRes, actRes, workflowRes, members, projectsRes, pmMembersResponse, projRes, roleSlots] = await Promise.all([
      this.enrichTasks([raw]),
      this.client.from('task_dependencies').select('depends_on_task_id').eq('task_id', taskId),
      this.client.from('task_dependencies').select('task_id').eq('depends_on_task_id', taskId),
      this.client.from('task_links').select('*').eq('task_id', taskId).order('created_at', { ascending: false }),
      this.client.from('task_checkins').select('*').eq('task_id', taskId).order('created_at', { ascending: false }),
      this.client.from('activity_events').select('*').eq('task_id', taskId).order('created_at', { ascending: false }).limit(40),
      this.client.from('activity_events').select('*').eq('task_id', taskId).in('action', ['status_changed', 'review_approved', 'review_changes_requested', 'qa_passed', 'qa_rejected']).order('created_at', { ascending: false }).limit(50),
      this.listMembers(),
      this.client.from('projects').select('id, name, key'),
      this.client.from('project_members').select('member_id, project_role').eq('project_id', raw.projectId),
      this.client.from('projects').select('require_review_evidence').eq('id', raw.projectId).maybeSingle(),
      this.listProjectRoleSlots(raw.projectId),
    ]);
    const [base] = baseList;
    if (!base) return null;
    this.throwOnError(depsRes.error);
    this.throwOnError(revDepsRes.error);
    this.throwOnError(linksRes.error);
    this.throwOnError(checkinsRes.error);
    this.throwOnError(actRes.error);
    this.throwOnError(workflowRes.error);
    this.throwOnError(projectsRes.error);
    const memberMap = new Map(members.map((m) => [m.id, m]));
    const projectMap = new Map((projectsRes.data ?? []).map((p) => [String(p.id), { name: String(p.name), key: String(p.key) }]));

    const depIds = (depsRes.data ?? []).map((d) => String(d.depends_on_task_id));
    const revIds = (revDepsRes.data ?? []).map((d) => String(d.task_id));
    const refIds = [...new Set([...depIds, ...revIds])];
    let refTasks: Array<Record<string, unknown>> = [];
    if (refIds.length > 0) {
      const refRes = await this.client.from('tasks').select('id, key, title, status, project_id, is_blocked, primary_owner_id').in('id', refIds);
      this.throwOnError(refRes.error);
      refTasks = (refRes.data ?? []) as Array<Record<string, unknown>>;
    }
    const refMap = new Map<string, TaskDependencyRef>(
      refTasks.map((t) => [
        String(t.id),
        {
          taskId: String(t.id),
          key: String(t.key),
          title: String(t.title),
          status: String(t.status) as TaskStatus,
          projectId: String(t.project_id),
          projectName: projectMap.get(String(t.project_id))?.name ?? 'Project',
          isBlocked: Boolean(t.is_blocked),
          primaryOwnerName: t.primary_owner_id ? (memberMap.get(String(t.primary_owner_id))?.displayName ?? null) : null,
        },
      ])
    );

    const dependencies = depIds.map((id) => refMap.get(id)).filter((x): x is TaskDependencyRef => Boolean(x));
    const dependents = revIds.map((id) => refMap.get(id)).filter((x): x is TaskDependencyRef => Boolean(x));
    const { data: pmMembersRes, error: pmMembersErr } = pmMembersResponse;
    this.throwOnError(pmMembersErr);
    this.throwOnError(projRes.error);
    const roleRow = (pmMembersRes ?? []).find(pm => String(pm.member_id) === actor.id);
    const role = roleRow ? String(roleRow.project_role) as ProjectRole : null;
    const supporterIds = base.supporters.map((s) => s.id);
    const canEdit = canMutateProjectTasks(actor, role !== null);
    const projectRequireReviewEvidence = Boolean((projRes.data as Record<string, unknown> | null)?.require_review_evidence);
    const projectMembers = (pmMembersRes ?? [])
      .map((pm) => {
        const m = memberMap.get(String(pm.member_id));
        if (!m) return null;
        const memberSlots = roleSlots.filter((s) => s.assignees.some((a) => a.id === m.id));
        return {
          id: m.id,
          displayName: m.displayName,
          title: m.title,
          workspaceRole: m.workspaceRole,
          projectRole: String(pm.project_role) as ProjectRole,
          roleSlotIds: memberSlots.map((s) => s.id),
          roleSlotNames: memberSlots.map((s) => s.name),
        };
      })
      .filter(
        (
          x
        ): x is {
          id: string;
          displayName: string;
          title: string;
          workspaceRole: WorkspaceRole;
          projectRole: ProjectRole;
          roleSlotIds: string[];
          roleSlotNames: string[];
        } => Boolean(x)
      );

    return {
      ...base,
      dependencies,
      dependents,
      projectRequireReviewEvidence,
      projectMembers,
      links: (linksRes.data ?? []).map((l) => ({
        id: String(l.id),
        taskId,
        kind: String(l.kind) as EvidenceKind,
        label: String(l.label),
        url: String(l.url),
        addedByMemberId: String(l.added_by_member_id),
        addedByName: memberMap.get(String(l.added_by_member_id))?.displayName ?? 'Member',
        createdAt: String(l.created_at),
      })),
      checkins: (checkinsRes.data ?? []).map((c) => ({
        id: String(c.id),
        taskId,
        authorMemberId: String(c.author_member_id),
        authorName: memberMap.get(String(c.author_member_id))?.displayName ?? 'Member',
        summary: String(c.summary),
        nextAction: String(c.next_action),
        evidenceUrl: c.evidence_url ? String(c.evidence_url) : null,
        flaggedBlocker: Boolean(c.flagged_blocker),
        createdAt: String(c.created_at),
      })),
      activity: (actRes.data ?? []).map((a) => ({
        id: String(a.id),
        workspaceId: String(a.workspace_id),
        projectId: a.project_id ? String(a.project_id) : null,
        taskId,
        projectKey: projectMap.get(raw.projectId)?.key ?? null,
        taskKey: raw.key,
        actorMemberId: String(a.actor_member_id),
        actorName: memberMap.get(String(a.actor_member_id))?.displayName ?? 'Member',
        action: String(a.action) as ActivityEvent['action'],
        summary: String(a.summary),
        metadata: (a.metadata as Record<string, string | number | boolean | null>) ?? {},
        createdAt: String(a.created_at),
      })),
      workflowActivity: (workflowRes.data ?? []).map((a) => ({
        id: String(a.id),
        workspaceId: String(a.workspace_id),
        projectId: a.project_id ? String(a.project_id) : null,
        taskId,
        projectKey: projectMap.get(raw.projectId)?.key ?? null,
        taskKey: raw.key,
        actorMemberId: String(a.actor_member_id),
        actorName: memberMap.get(String(a.actor_member_id))?.displayName ?? 'Member',
        action: String(a.action) as ActivityEvent['action'],
        summary: String(a.summary),
        metadata: (a.metadata as Record<string, string | number | boolean | null>) ?? {},
        createdAt: String(a.created_at),
      })),
      allowedTransitions: getTransitionOptionsForActor(
        actor,
        role,
        role !== null,
        raw,
        dependencies.filter((d) => d.status !== 'done'),
        supporterIds
      ),
      permissions: {
        canEdit,
        canDelete: canDeleteTask(actor, role),
        canReview: canReviewTask(actor, raw, role, supporterIds),
        canQa: canQaTask(actor, raw, role, supporterIds),
        canManageBlocker: canEdit,
        canAssignApprovalGates: canAssignApprovalGates(actor, role),
      },
    };
  }

  private async loadApprovalAssigneesMap(projectId: string): Promise<Map<string, ApprovalAssigneeInfo>> {
    const [members, pmRes] = await Promise.all([
      this.listMembers(),
      this.client.from('project_members').select('member_id, project_role').eq('project_id', projectId),
    ]);
    this.throwOnError(pmRes.error);
    const roleMap = new Map((pmRes.data ?? []).map((r) => [String(r.member_id), String(r.project_role) as ProjectRole]));
    return new Map(
      members.map((m) => [
        m.id,
        { id: m.id, displayName: m.displayName, workspaceRole: m.workspaceRole, projectRole: roleMap.get(m.id) ?? null },
      ])
    );
  }

  public async createTask(input: CreateTaskInput, actor: WorkspaceMember): Promise<TaskDetail> {
    const role = await this.getProjectRole(input.projectId, actor.id);
    if (!canMutateProjectTasks(actor, role !== null)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    if ((input.status ?? 'backlog') === 'in_progress' && !input.primaryOwnerId) {
      throw new AppError(400, 'PREREQUISITE_MISSING', 'Assign a primary owner before creating a task in In Progress.');
    }
    if (input.status === 'in_progress' && input.primaryOwnerId !== actor.id) {
      throw new AppError(403, 'FORBIDDEN', 'Only the assigned owner can start work. Create this task in Ready instead.');
    }


    const assignees = await this.loadApprovalAssigneesMap(input.projectId);
    const nextSupporters = (input.supporterIds ?? []).filter((s) => s !== (input.primaryOwnerId ?? null));
    const approvalCheck = validateApprovalAssignments({
      actor,
      actorProjectRole: role,
      isUpdate: false,
      existingReviewerId: null,
      existingQaOwnerId: null,
      nextPrimaryOwnerId: input.primaryOwnerId ?? null,
      nextSupporterIds: nextSupporters,
      nextReviewerId: input.reviewerId ?? null,
      nextQaOwnerId: input.qaOwnerId ?? null,
      resolveAssignee: (memberId) => assignees.get(memberId) ?? null,
    });
    if (!approvalCheck.ok) {
      throw new AppError(approvalCheck.status, approvalCheck.code, approvalCheck.message);
    }
    const { data: projectRow, error: pErr } = await this.client
      .from('projects')
      .select('id, workspace_id, key')
      .eq('id', input.projectId)
      .single();
    this.throwOnError(pErr, 404);
    const { data: existingKeys, error: keysErr } = await this.client.from('tasks').select('key').eq('project_id', input.projectId);
    this.throwOnError(keysErr);
    let maxNum = 100;
    for (const r of existingKeys ?? []) {
      const m = String(r.key).match(/-(\d+)$/);
      if (m?.[1]) maxNum = Math.max(maxNum, Number.parseInt(m[1], 10));
    }
    const key = `${String(projectRow!.key)}-${maxNum + 1}`;
    const { data, error } = await this.client
      .from('tasks')
      .insert({
        workspace_id: projectRow!.workspace_id,
        project_id: input.projectId,
        key,
        milestone_id: input.milestoneId ?? null,
        phase_id: input.phaseId ?? null,
        responsible_role_id: input.responsibleRoleId ?? null,
        title: input.title,
        description: input.description ?? '',
        acceptance_criteria: input.acceptanceCriteria ?? '',
        status: input.status ?? 'backlog',
        priority: input.priority ?? 'medium',
        primary_owner_id: input.primaryOwnerId ?? null,
        reviewer_id: input.reviewerId ?? null,
        qa_owner_id: input.qaOwnerId ?? null,
        estimated_hours: input.estimatedHours ?? null,
        estimate_unit: input.estimateUnit ?? 'hours',
        due_date: input.dueDate ?? null,
        is_demo: false,
      })
      .select('id')
      .single();
    this.throwOnError(error, 400);
    const taskId = String(data!.id);
    if (input.supporterIds?.length) {
      const { error: supErr } = await this.client
        .from('task_supporters')
        .insert(input.supporterIds.filter((s) => s !== input.primaryOwnerId).map((s) => ({ task_id: taskId, member_id: s })));
      this.throwOnError(supErr, 400);
    }
    if (input.supportingRoleIds?.length) {
      const { error: supRoleErr } = await this.client
        .from('task_supporting_roles')
        .insert(
          input.supportingRoleIds
            .filter((rsid) => rsid !== input.responsibleRoleId)
            .map((rsid) => ({ task_id: taskId, role_slot_id: rsid }))
        );
      this.throwOnError(supRoleErr, 400);
    }
    if (input.dependsOnTaskIds?.length) {
      for (const depId of new Set(input.dependsOnTaskIds)) {
        const { error: depErr } = await this.client.from('task_dependencies').insert({ task_id: taskId, depends_on_task_id: depId });
        this.throwOnError(depErr, 400);
      }
    }
    if (input.initialLink?.label && input.initialLink?.url) {
      await this.addLink(taskId, input.initialLink, actor);
    }
    await this.logActivity({
      workspaceId: String(projectRow!.workspace_id),
      projectId: input.projectId,
      taskId,
      actorMemberId: actor.id,
      action: 'task_created',
      summary: `Created ${key}: ${input.title}.`,
    });
    return (await this.getTaskDetail(taskId, actor))!;
  }

  public async updateTask(taskId: string, input: UpdateTaskInput, actor: WorkspaceMember): Promise<TaskDetail> {
    const existing = await this.getTaskById(taskId);
    if (!existing) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    if (input.expectedUpdatedAt !== undefined && existing.updatedAt !== input.expectedUpdatedAt) {
      throw new AppError(409, 'STALE_ASSIGNMENT', 'Task changed after the preview. Refresh and try again.');
    }
    const role = await this.getProjectRole(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, role !== null)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');

    if (!canManageProject(actor, role) &&
        ((input.primaryOwnerId !== undefined && input.primaryOwnerId !== existing.primaryOwnerId) ||
         (input.dueDate !== undefined && input.dueDate !== existing.dueDate))) {
      throw new AppError(403, 'FORBIDDEN', 'Only project managers can change the task owner or due date. Request an extension to propose a new deadline.');
    }
    const [assignees, supRes] = await Promise.all([
      this.loadApprovalAssigneesMap(existing.projectId),
      this.client.from('task_supporters').select('member_id').eq('task_id', taskId),
    ]);
    this.throwOnError(supRes.error);
    const currentSupporters = (supRes.data ?? []).map((r) => String(r.member_id));
    const nextPrimary = input.primaryOwnerId !== undefined ? input.primaryOwnerId : existing.primaryOwnerId;
    const nextReviewer = input.reviewerId !== undefined ? input.reviewerId : existing.reviewerId;
    const nextQaOwner = input.qaOwnerId !== undefined ? input.qaOwnerId : existing.qaOwnerId;
    const nextSupporters = (input.supporterIds !== undefined ? input.supporterIds : currentSupporters).filter(
      (s) => s !== nextPrimary
    );

    const approvalCheck = validateApprovalAssignments({
      actor,
      actorProjectRole: role,
      isUpdate: true,
      existingReviewerId: existing.reviewerId,
      existingQaOwnerId: existing.qaOwnerId,
      nextPrimaryOwnerId: nextPrimary,
      nextSupporterIds: nextSupporters,
      nextReviewerId: nextReviewer,
      nextQaOwnerId: nextQaOwner,
      resolveAssignee: (memberId) => assignees.get(memberId) ?? null,
    });
    if (!approvalCheck.ok) {
      throw new AppError(approvalCheck.status, approvalCheck.code, approvalCheck.message);
    }

    let updateQuery = this.client
      .from('tasks')
      .update({
        ...(input.milestoneId !== undefined ? { milestone_id: input.milestoneId } : {}),
        ...(input.phaseId !== undefined ? { phase_id: input.phaseId } : {}),
        ...(input.responsibleRoleId !== undefined ? { responsible_role_id: input.responsibleRoleId } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.acceptanceCriteria !== undefined ? { acceptance_criteria: input.acceptanceCriteria } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.primaryOwnerId !== undefined ? { primary_owner_id: input.primaryOwnerId } : {}),
        ...(input.reviewerId !== undefined ? { reviewer_id: input.reviewerId } : {}),
        ...(input.qaOwnerId !== undefined ? { qa_owner_id: input.qaOwnerId } : {}),
        ...(input.estimatedHours !== undefined ? { estimated_hours: input.estimatedHours } : {}),
        ...(input.estimateUnit !== undefined ? { estimate_unit: input.estimateUnit } : {}),
        ...(input.dueDate !== undefined ? { due_date: input.dueDate } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('id', taskId);
    if (input.expectedUpdatedAt !== undefined) {
      updateQuery = updateQuery.eq('updated_at', input.expectedUpdatedAt);
      if (input.primaryOwnerId !== undefined) updateQuery = updateQuery.is('primary_owner_id', null);
      if (input.reviewerId !== undefined) updateQuery = updateQuery.is('reviewer_id', null);
      if (input.qaOwnerId !== undefined) updateQuery = updateQuery.is('qa_owner_id', null);
    }
    const { data: updatedRows, error } = await updateQuery.select('id');
    this.throwOnError(error, 400);
    if (!updatedRows?.length) {
      throw new AppError(409, 'STALE_ASSIGNMENT', 'Task changed after the preview. Refresh and try again.');
    }
    if (input.supporterIds !== undefined) {
      const { error: delSupErr } = await this.client.from('task_supporters').delete().eq('task_id', taskId);
      this.throwOnError(delSupErr, 400);
      const rows = nextSupporters.map((s) => ({ task_id: taskId, member_id: s }));
      if (rows.length) {
        const { error: insSupErr } = await this.client.from('task_supporters').insert(rows);
        this.throwOnError(insSupErr, 400);
      }
    }
    if (input.supportingRoleIds !== undefined) {
      const { error: delRoleErr } = await this.client.from('task_supporting_roles').delete().eq('task_id', taskId);
      this.throwOnError(delRoleErr, 400);
      const nextRole = input.responsibleRoleId !== undefined ? input.responsibleRoleId : existing.responsibleRoleId;
      const rows = input.supportingRoleIds
        .filter((rsid) => rsid !== nextRole)
        .map((rsid) => ({ task_id: taskId, role_slot_id: rsid }));
      if (rows.length) {
        const { error: insRoleErr } = await this.client.from('task_supporting_roles').insert(rows);
        this.throwOnError(insRoleErr, 400);
      }
    }

    const labelFor = (id: string | null) => (id ? (assignees.get(id)?.displayName ?? id) : 'Unassigned');
    if (nextReviewer !== existing.reviewerId) {
      await this.logActivity({
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        taskId,
        actorMemberId: actor.id,
        action: 'approval_gate_reassigned',
        summary: `Reassigned Reviewer on ${existing.key} from ${labelFor(existing.reviewerId)} to ${labelFor(nextReviewer)}.`,
        metadata: { field: 'reviewerId', fromMemberId: existing.reviewerId, toMemberId: nextReviewer },
      });
    }
    if (nextQaOwner !== existing.qaOwnerId) {
      await this.logActivity({
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        taskId,
        actorMemberId: actor.id,
        action: 'approval_gate_reassigned',
        summary: `Reassigned QA Owner on ${existing.key} from ${labelFor(existing.qaOwnerId)} to ${labelFor(nextQaOwner)}.`,
        metadata: { field: 'qaOwnerId', fromMemberId: existing.qaOwnerId, toMemberId: nextQaOwner },
      });
    }
    await this.logActivity({
      workspaceId: existing.workspaceId,
      projectId: existing.projectId,
      taskId,
      actorMemberId: actor.id,
      action: 'task_updated',
      summary: `Updated ${existing.key}.`,
    });
    return (await this.getTaskDetail(taskId, actor))!;
  }

  public async deleteTask(taskId: string, actor: WorkspaceMember): Promise<void> {
    const existing = await this.getTaskById(taskId);
    if (!existing) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    const role = await this.getProjectRole(existing.projectId, actor.id);
    if (!canDeleteTask(actor, role)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { error } = await this.client.from('tasks').delete().eq('id', taskId);
    this.throwOnError(error, 400);
  }

  public async transitionTask(
    taskId: string,
    targetStatus: TaskStatus,
    note: string,
    actor: WorkspaceMember,
    options?: TransitionTaskOptions
  ): Promise<TaskDetail> {
    const detail = await this.getTaskDetail(taskId, actor);
    if (!detail) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    const role = await this.getProjectRole(detail.projectId, actor.id);
    const evidenceLink = parseReviewEvidence(options?.evidenceLink, detail.status, targetStatus);
    const hasIncomingLink = evidenceLink !== null;
    const submissionSummary = (options?.submissionSummary ?? '').trim() || note.trim();
    const check = validateTaskTransition({
      actor,
      projectRole: role,
      isProjectMember: role !== null,
      task: detail,
      supporterIds: detail.supporters.map((s) => s.id),
      targetStatus,
      note,
      unresolvedDependencies: detail.dependencies.filter((d) => d.status !== 'done'),
      allowDependencyOverride: Boolean(options?.allowDependencyOverride),
      submissionSummary,
      requireReviewEvidence: detail.projectRequireReviewEvidence,
      linkCount: detail.linkCount + (hasIncomingLink ? 1 : 0),
    });
    if (!check.ok) {
      throw new AppError(
        check.code === 'FORBIDDEN' ? 403 : check.code === 'BLOCKED' || check.code === 'UNRESOLVED_DEPENDENCIES' ? 409 : 400,
        check.code,
        check.message
      );
    }
    const { error } = await this.client.rpc('cadence_transition_task', {
      p_task_id: taskId,
      p_target_status: targetStatus,
      p_note: note.trim(),
      p_allow_dependency_override: Boolean(options?.allowDependencyOverride),
      p_submission_summary: submissionSummary || null,
      p_evidence_label: evidenceLink?.label ?? null,
      p_evidence_url: evidenceLink?.url ?? null,
    });
    this.throwOnError(error, 400);
    return (await this.getTaskDetail(taskId, actor))!;
  }

  public async requestTaskCoverage(
    taskId: string,
    gate: 'reviewer' | 'qa' | 'both',
    note: string,
    actor: WorkspaceMember
  ): Promise<void> {
    const task = await this.getTaskById(taskId);
    if (!task) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    const role = await this.getProjectRole(task.projectId, actor.id);
    if (!canMutateProjectTasks(actor, role !== null)) {
      throw new AppError(403, 'FORBIDDEN', 'Only eligible project members can request approval coverage.');
    }
    const label = gate === 'both' ? 'reviewer and QA owner' : gate === 'reviewer' ? 'reviewer' : 'QA owner';
    const trimmed = note.trim();
    await this.logActivity({
      workspaceId: task.workspaceId,
      projectId: task.projectId,
      taskId,
      actorMemberId: actor.id,
      action: 'coverage_requested',
      summary: `${actor.displayName} requested ${label} coverage${trimmed ? `: ${trimmed}` : '.'}`,
      metadata: { gate, note: trimmed || null },
    });
  }

  public async updateBlocker(taskId: string, input: UpdateBlockerInput, actor: WorkspaceMember): Promise<TaskDetail> {
    const existing = await this.getTaskById(taskId);
    if (!existing) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    const role = await this.getProjectRole(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, role !== null)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const now = new Date().toISOString();
    const payload = input.isBlocked
      ? {
          is_blocked: true,
          blocker_reason: input.reason,
          blocker_owner_id: input.ownerId,
          blocker_next_action: input.nextAction,
          blocked_since: existing.blockedSince ?? now,
          updated_at: now,
        }
      : {
          is_blocked: false,
          blocker_reason: null,
          blocker_owner_id: null,
          blocker_next_action: null,
          blocked_since: null,
          updated_at: now,
        };
    const { error } = await this.client.from('tasks').update(payload).eq('id', taskId);
    this.throwOnError(error, 400);
    await this.logActivity({
      workspaceId: existing.workspaceId,
      projectId: existing.projectId,
      taskId,
      actorMemberId: actor.id,
      action: input.isBlocked ? 'blocker_flagged' : 'blocker_cleared',
      summary: input.isBlocked ? `Flagged ${existing.key} as blocked: ${input.reason}` : `Cleared blocker on ${existing.key}.`,
    });
    return (await this.getTaskDetail(taskId, actor))!;
  }

  public async addDependency(taskId: string, dependsOnTaskId: string, actor: WorkspaceMember): Promise<TaskDetail> {
    const existing = await this.getTaskById(taskId);
    if (!existing) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    const role = await this.getProjectRole(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, role !== null)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { data: edgesData, error: edgesErr } = await this.client.from('task_dependencies').select('task_id, depends_on_task_id');
    this.throwOnError(edgesErr);
    const edges = (edgesData ?? []).map((e) => ({ taskId: String(e.task_id), dependsOnTaskId: String(e.depends_on_task_id) }));
    if (wouldCreateDependencyCycle(edges, taskId, dependsOnTaskId)) {
      throw new AppError(409, 'DEPENDENCY_CYCLE', 'Adding this prerequisite would create a circular dependency.');
    }
    const { error } = await this.client.from('task_dependencies').insert({ task_id: taskId, depends_on_task_id: dependsOnTaskId });
    this.throwOnError(error, 400);
    return (await this.getTaskDetail(taskId, actor))!;
  }

  public async removeDependency(taskId: string, dependsOnTaskId: string, actor: WorkspaceMember): Promise<TaskDetail> {
    const existing = await this.getTaskById(taskId);
    if (!existing) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    const role = await this.getProjectRole(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, role !== null)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { error } = await this.client
      .from('task_dependencies')
      .delete()
      .eq('task_id', taskId)
      .eq('depends_on_task_id', dependsOnTaskId);
    this.throwOnError(error, 400);
    return (await this.getTaskDetail(taskId, actor))!;
  }

  public async addLink(taskId: string, input: AddLinkInput, actor: WorkspaceMember): Promise<TaskLink> {
    const existing = await this.getTaskById(taskId);
    if (!existing) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    const role = await this.getProjectRole(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, role !== null)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const kind = input.kind ?? detectEvidenceKind(input.url);
    const { data, error } = await this.client
      .from('task_links')
      .insert({ task_id: taskId, kind, label: input.label, url: input.url, added_by_member_id: actor.id })
      .select('*')
      .single();
    this.throwOnError(error, 400);
    return {
      id: String(data!.id),
      taskId,
      kind,
      label: input.label,
      url: input.url,
      addedByMemberId: actor.id,
      addedByName: actor.displayName,
      createdAt: String(data!.created_at),
    };
  }

  public async removeLink(taskId: string, linkId: string, actor: WorkspaceMember): Promise<void> {
    const existing = await this.getTaskById(taskId);
    if (!existing) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    const role = await this.getProjectRole(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, role !== null)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { error } = await this.client.from('task_links').delete().eq('id', linkId).eq('task_id', taskId);
    this.throwOnError(error, 400);
  }

  public async createCheckin(taskId: string, input: CreateCheckinInput, actor: WorkspaceMember): Promise<TaskCheckin> {
    const existing = await this.getTaskById(taskId);
    if (!existing) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    const role = await this.getProjectRole(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, role !== null)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { data, error } = await this.client
      .from('task_checkins')
      .insert({
        task_id: taskId,
        author_member_id: actor.id,
        summary: input.summary,
        next_action: input.nextAction,
        evidence_url: input.evidenceUrl?.trim() || null,
        flagged_blocker: Boolean(input.blocker),
      })
      .select('*')
      .single();
    this.throwOnError(error, 400);
    if (input.blocker) {
      await this.updateBlocker(taskId, { isBlocked: true, ...input.blocker }, actor);
    }
    return {
      id: String(data!.id),
      taskId,
      authorMemberId: actor.id,
      authorName: actor.displayName,
      summary: input.summary,
      nextAction: input.nextAction,
      evidenceUrl: data!.evidence_url ? String(data!.evidence_url) : null,
      flaggedBlocker: Boolean(data!.flagged_blocker),
      createdAt: String(data!.created_at),
    };
  }

  public async updateMemberAvailability(targetMemberId: string, input: UpdateAvailabilityInput, actor: WorkspaceMember): Promise<WorkspaceMember> {
    if (!canUpdateMemberAvailability(actor, targetMemberId)) throw new AppError(403, 'FORBIDDEN', 'Forbidden.');
    const { data, error } = await this.client
      .from('workspace_members')
      .update({
        availability_status: input.availabilityStatus,
        weekly_capacity_hours: input.weeklyCapacityHours,
        availability_note: input.availabilityNote ?? '',
        updated_at: new Date().toISOString(),
      })
      .eq('id', targetMemberId)
      .select('*')
      .single();
    this.throwOnError(error, 400);
    return mapMember(data as Record<string, unknown>);
  }

  public async listInvitations(): Promise<WorkspaceInvitation[]> {
    const [invRes, members] = await Promise.all([
      this.client.from('workspace_invitations').select('*').order('created_at', { ascending: false }),
      this.listMembers(),
    ]);
    this.throwOnError(invRes.error);
    const memberMap = new Map(members.map((m) => [m.id, m.displayName]));
    return (invRes.data ?? []).map((r) => ({
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      email: String(r.email),
      workspaceRole: String(r.workspace_role) as WorkspaceRole,
      status: String(r.status) as InvitationStatus,
      deliveryStatus: 'recorded_no_email' as const,
      invitedByMemberId: String(r.invited_by_member_id),
      invitedByName: memberMap.get(String(r.invited_by_member_id)) ?? 'Admin',
      isDemo: Boolean(r.is_demo),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  public async createInvitation(input: CreateInvitationInput, actor: WorkspaceMember): Promise<WorkspaceInvitation> {
    if (!canManageInvitations(actor)) throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can issue invitations.');
    if (!canManageWorkspaceRole(actor, input.workspaceRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins can grant Admin or Lead access.');
    }
    const workspace = await this.getWorkspace();
    const email = input.email.trim().toLowerCase();
    const profile = await this.client.from('workspace_members').select('workspace_role, auth_user_id')
      .eq('workspace_id', workspace.id).eq('email', email).maybeSingle();
    this.throwOnError(profile.error, 400);
    if (profile.data) {
      if (!canManageWorkspaceRole(actor, String(profile.data.workspace_role) as WorkspaceRole)) {
        throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins can manage Admin or Lead profiles.');
      }
      if (profile.data.auth_user_id) {
        throw new AppError(409, 'ALREADY_MEMBER', 'This email is already linked to a workspace account.');
      }
    }
    const { data, error } = await this.client
      .from('workspace_invitations')
      .insert({
        workspace_id: workspace.id,
        email,
        workspace_role: input.workspaceRole,
        status: 'pending',
        invited_by_member_id: actor.id,
        is_demo: false,
      })
      .select('*')
      .single();
    this.throwOnError(error, 400);
    return {
      id: String(data!.id),
      workspaceId: workspace.id,
      email: String(data!.email),
      workspaceRole: String(data!.workspace_role) as WorkspaceRole,
      status: 'pending',
      deliveryStatus: 'recorded_no_email',
      invitedByMemberId: actor.id,
      invitedByName: actor.displayName,
      isDemo: false,
      createdAt: String(data!.created_at),
      updatedAt: String(data!.updated_at),
    };
  }

  public async revokeInvitation(invitationId: string, actor: WorkspaceMember): Promise<WorkspaceInvitation> {
    if (!canManageInvitations(actor)) throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can revoke invitations.');
    const target = await this.client.from('workspace_invitations').select('workspace_role, status').eq('id', invitationId).maybeSingle();
    this.throwOnError(target.error, 400);
    if (!target.data) throw new AppError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
    if (!canManageWorkspaceRole(actor, String(target.data.workspace_role) as WorkspaceRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins can revoke Admin or Lead invitations.');
    }
    if (target.data.status !== 'pending') {
      throw new AppError(409, 'INVITATION_NOT_PENDING', 'Only pending invitations can be revoked.');
    }
    const { data, error } = await this.client
      .from('workspace_invitations')
      .update({ status: 'revoked', updated_at: new Date().toISOString() })
      .eq('id', invitationId)
      .eq('status', 'pending')
      .select('*')
      .single();
    this.throwOnError(error, 400);
    return {
      id: String(data!.id),
      workspaceId: String(data!.workspace_id),
      email: String(data!.email),
      workspaceRole: String(data!.workspace_role) as WorkspaceRole,
      status: 'revoked',
      deliveryStatus: 'recorded_no_email',
      invitedByMemberId: String(data!.invited_by_member_id),
      invitedByName: actor.displayName,
      isDemo: false,
      createdAt: String(data!.created_at),
      updatedAt: String(data!.updated_at),
    };
  }

  public async listActivity(limit = 30): Promise<ActivityEvent[]> {
    const [actRes, members, projectsRes, tasksRes] = await Promise.all([
      this.client.from('activity_events').select('*').order('created_at', { ascending: false }).limit(limit),
      this.listMembers(),
      this.client.from('projects').select('id, key'),
      this.client.from('tasks').select('id, key'),
    ]);
    this.throwOnError(actRes.error);
    const memberMap = new Map(members.map((m) => [m.id, m.displayName]));
    const projectMap = new Map((projectsRes.data ?? []).map((p) => [String(p.id), String(p.key)]));
    const taskMap = new Map((tasksRes.data ?? []).map((t) => [String(t.id), String(t.key)]));
    return (actRes.data ?? []).map((a) => ({
      id: String(a.id),
      workspaceId: String(a.workspace_id),
      projectId: a.project_id ? String(a.project_id) : null,
      taskId: a.task_id ? String(a.task_id) : null,
      projectKey: a.project_id ? (projectMap.get(String(a.project_id)) ?? null) : null,
      taskKey: a.task_id ? (taskMap.get(String(a.task_id)) ?? null) : null,
      actorMemberId: String(a.actor_member_id),
      actorName: memberMap.get(String(a.actor_member_id)) ?? 'Member',
      action: String(a.action) as ActivityEvent['action'],
      summary: String(a.summary),
      metadata: (a.metadata as Record<string, string | number | boolean | null>) ?? {},
      createdAt: String(a.created_at),
    }));
  }

  public async listRoleSlotAssignmentsByMember(): Promise<
    Record<string, Array<{ projectId: string; projectKey: string; projectName: string; slotId: string; slotName: string }>>
  > {
    const [assignRes, slotsRes, projectsRes] = await Promise.all([
      this.client.from('project_role_assignments').select('member_id, project_id, role_slot_id'),
      this.client.from('project_role_slots').select('id, name, display_order'),
      this.client.from('projects').select('id, key, name'),
    ]);
    this.throwOnError(assignRes.error);
    this.throwOnError(slotsRes.error);
    this.throwOnError(projectsRes.error);
    const slotMap = new Map((slotsRes.data ?? []).map((s) => [String(s.id), { name: String(s.name), order: Number(s.display_order ?? 0) }]));
    const projectMap = new Map((projectsRes.data ?? []).map((p) => [String(p.id), { key: String(p.key), name: String(p.name) }]));
    const out: Record<
      string,
      Array<{ projectId: string; projectKey: string; projectName: string; slotId: string; slotName: string }>
    > = {};
    for (const a of assignRes.data ?? []) {
      const mid = String(a.member_id);
      const pid = String(a.project_id);
      const sid = String(a.role_slot_id);
      const proj = projectMap.get(pid);
      const slot = slotMap.get(sid);
      if (!proj || !slot) continue;
      if (!out[mid]) out[mid] = [];
      out[mid]!.push({ projectId: pid, projectKey: proj.key, projectName: proj.name, slotId: sid, slotName: slot.name });
    }
    return out;
  }

  public async listTemplates(): Promise<ProjectTemplate[]> {
    const { data, error } = await this.client.from('project_templates').select('*').order('created_at', { ascending: false });
    if (error && ['42P01', 'PGRST205'].includes(error.code)) return [];
    this.throwOnError(error);
    return (data ?? []).map((r) => ({
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      name: String(r.name),
      description: String(r.description ?? ''),
      sourceProjectId: r.source_project_id ? String(r.source_project_id) : null,
      plan: (r.plan_json as ProjectPlanPayload) ?? { roles: [], phases: [], tasks: [] },
      createdByMemberId: r.created_by_member_id ? String(r.created_by_member_id) : null,
      isDemo: Boolean(r.is_demo),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  public async createTemplate(
    input: { name: string; description?: string; sourceProjectId?: string; plan?: ProjectPlanPayload },
    actor: WorkspaceMember
  ): Promise<ProjectTemplate> {
    if (actor.workspaceRole !== 'admin' && actor.workspaceRole !== 'lead') {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can save project templates.');
    }
    const workspace = await this.getWorkspace();
    let plan: ProjectPlanPayload;
    if (input.sourceProjectId) {
      const ws = await this.getProjectWorkspace(input.sourceProjectId, actor);
      if (!ws) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Source project not found.');
      const taskTitleById = new Map(ws.tasks.map((t) => [t.id, t.title]));
      plan = {
        roles: ws.roleSlots.map((s) => ({ name: s.name, description: s.description })),
        phases: ws.phases.map((p) => ({
          title: p.title,
          objective: p.objective,
          estimatedTimespan: p.estimatedTimespan,
          priority: p.priority,
          dependsOn: p.dependsOnPhaseTitles,
        })),
        tasks: ws.tasks.map((t) => ({
          title: t.title,
          phaseRef: t.phaseTitle ?? undefined,
          responsibleRole: t.responsibleRoleName ?? undefined,
          supportingRoles: t.supportingRoles.map((sr) => sr.name),
          priority: t.priority,
          description: t.description,
          acceptanceCriteria: t.acceptanceCriteria,
          estimatedHours: t.estimatedHours,
          estimateUnit: t.estimateUnit,
          dependsOn: [] as string[],
        })),
      };
      const depRes = await this.client.from('task_dependencies').select('task_id, depends_on_task_id');
      if (!depRes.error) {
        const depMap = new Map<string, string[]>();
        for (const d of depRes.data ?? []) {
          const title = taskTitleById.get(String(d.depends_on_task_id));
          if (!title) continue;
          const list = depMap.get(String(d.task_id)) ?? [];
          list.push(title);
          depMap.set(String(d.task_id), list);
        }
        plan.tasks = ws.tasks.map((t, i) => ({ ...plan.tasks[i]!, dependsOn: depMap.get(t.id) ?? [] }));
      }
    } else if (input.plan) {
      plan = input.plan;
    } else {
      throw new AppError(400, 'INVALID_TEMPLATE', 'Provide either a source project or a plan payload.');
    }
    const validation = validateProjectPlan(plan);
    if (validation.errors.length > 0) {
      throw new AppError(400, 'INVALID_TEMPLATE', validation.errors[0]!);
    }
    const { data, error } = await this.client
      .from('project_templates')
      .insert({
        workspace_id: workspace.id,
        name: input.name.trim(),
        description: (input.description ?? '').trim(),
        source_project_id: input.sourceProjectId ?? null,
        plan_json: plan,
        created_by_member_id: actor.id,
        is_demo: false,
      })
      .select('*')
      .single();
    this.throwOnError(error, 400);
    return {
      id: String(data.id),
      workspaceId: String(data.workspace_id),
      name: String(data.name),
      description: String(data.description ?? ''),
      sourceProjectId: data.source_project_id ? String(data.source_project_id) : null,
      plan,
      createdByMemberId: data.created_by_member_id ? String(data.created_by_member_id) : null,
      isDemo: Boolean(data.is_demo),
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
  }

  public async deleteTemplate(templateId: string, actor: WorkspaceMember): Promise<void> {
    if (actor.workspaceRole !== 'admin' && actor.workspaceRole !== 'lead') {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can delete project templates.');
    }
    const { error } = await this.client.from('project_templates').delete().eq('id', templateId);
    this.throwOnError(error, 400);
  }

  public async applyProjectPlan(
    projectId: string,
    input: { templateId?: string; plan?: ProjectPlanPayload; dryRun?: boolean },
    actor: WorkspaceMember
  ): Promise<ProjectPlanApplyResult> {
    const role = await this.getProjectRole(projectId, actor.id);
    if (!canManageProject(actor, role)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can apply a plan or template.');
    }
    let plan = input.plan;
    if (input.templateId) {
      const { data, error } = await this.client.from('project_templates').select('plan_json').eq('id', input.templateId).single();
      this.throwOnError(error, 404);
      if (!data) throw new AppError(404, 'TEMPLATE_NOT_FOUND', 'Template not found.');
      plan = data.plan_json as ProjectPlanPayload;
    }
    if (!plan) throw new AppError(400, 'INVALID_PLAN', 'Provide either a saved template or a plan payload.');
    const validation = validateProjectPlan(plan);
    if (input.dryRun || validation.errors.length > 0) {
      const existingSlots = await this.listProjectRoleSlots(projectId);
      const roleSet = new Set(existingSlots.map((s) => s.name.trim().toLowerCase()));
      return {
        dryRun: true,
        ...previewPlanOwners(plan, existingSlots),
        rolesCreated: plan.roles.filter((r) => r.name.trim().length >= 2 && !roleSet.has(r.name.trim().toLowerCase())).length,
        phasesCreated: plan.phases.filter((p) => p.title.trim().length >= 2).length,
        tasksCreated: plan.tasks.filter((t) => t.title.trim().length >= 3).length,
        dependenciesLinked: plan.tasks.reduce((sum, t) => sum + (t.dependsOn?.length ?? 0), 0),
        warnings: validation.warnings,
        errors: validation.errors,
      };
    }
    const { data, error } = await this.client.rpc('cadence_apply_project_plan', {
      p_project_id: projectId,
      p_plan: plan,
      p_auto_assign_owners: true,
    });
    this.throwOnError(error, 400);
    const out = (data ?? {}) as Record<string, unknown>;
    return {
      dryRun: false,
      rolesCreated: Number(out.rolesCreated ?? 0),
      phasesCreated: Number(out.phasesCreated ?? 0),
      tasksCreated: Number(out.tasksCreated ?? 0),
      autoAssignedTasks: Number(out.autoAssignedTasks ?? 0),
      dependenciesLinked: Number(out.dependenciesLinked ?? 0),
      warnings: validation.warnings,
      errors: [],
    };
  }

  public async getDemoDataStatus(): Promise<DemoDataStatus> {
    throw new AppError(403, 'DEMO_MODE_DISABLED', 'Demo data controls are unavailable when connected to Supabase.');
  }

  public async loadSampleData(): Promise<DemoLoadResult> {
    throw new AppError(403, 'DEMO_MODE_DISABLED', 'Demo data controls are unavailable when connected to Supabase.');
  }

  public async clearSampleData(): Promise<DemoClearResult> {
    throw new AppError(403, 'DEMO_MODE_DISABLED', 'Demo data controls are unavailable when connected to Supabase.');
  }
}
