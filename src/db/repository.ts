import type { CanvasStore } from './canvas-store';
import type { TaskExtensionState, CreateExtensionInput, DecideExtensionInput } from '@/domain/extensions';
import type { InboxWorkData } from '@/domain/inbox';
import type {
  ActivityEvent,
  AvailabilityStatus,
  DemoClearResult,
  DemoDataStatus,
  DemoLoadResult,
  EstimateUnit,
  EvidenceKind,
  ExecutiveDashboardData,
  Milestone,
  MyWorkData,
  OnboardingStep,
  PhaseStatus,
  Project,
  ProjectLifecycleStage,
  ProjectMember,
  ProjectPhaseSummary,
  ProjectPlanApplyResult,
  ProjectPlanPayload,
  ProjectRole,
  ProjectRoleSlot,
  ProjectSetupStep,
  ProjectStatus,
  ProjectSummary,
  ProjectTemplate,
  ProjectWorkspaceData,
  Task,
  TaskCheckin,
  TaskDetail,
  TaskLink,
  TaskPriority,
  TaskStatus,
  Workspace,
  WorkspaceInvitation,
  WorkspaceMember,
  WorkspaceRole,
} from '@/domain/types';

export interface CreateProjectInput {
  key: string;
  name: string;
  summary: string;
  targetDate?: string | null;
}

export interface UpdateProjectInput {
  name?: string;
  summary?: string;
  status?: ProjectStatus;
  targetDate?: string | null;
  lifecycleStage?: ProjectLifecycleStage;
  setupStep?: ProjectSetupStep;
  completeSetup?: boolean;
  requireReviewEvidence?: boolean;
}

export interface TransitionTaskOptions {
  allowDependencyOverride?: boolean;
  submissionSummary?: string | null;
  evidenceLink?: { label: string; url: string } | null;
}

export interface CreateMilestoneInput {
  projectId: string;
  title: string;
  description?: string;
  targetDate: string;
  status?: 'planned' | 'active' | 'completed';
}

export interface CreatePhaseInput {
  title: string;
  objective?: string;
  estimatedTimespan?: string;
  startDate?: string | null;
  targetDate?: string | null;
  priority?: TaskPriority;
  status?: PhaseStatus;
  dependsOnPhaseIds?: string[];
}

export interface UpdatePhaseInput {
  title?: string;
  objective?: string;
  estimatedTimespan?: string;
  startDate?: string | null;
  targetDate?: string | null;
  priority?: TaskPriority;
  status?: PhaseStatus;
  dependsOnPhaseIds?: string[];
}

export interface UpdateOnboardingInput {
  step: OnboardingStep;
  projectId?: string | null;
  complete?: boolean;
}

export interface UpdatePlanningMemberInput {
  displayName?: string;
  title?: string;
  workspaceRole?: WorkspaceRole;
}

export interface CreateTaskInput {
  projectId: string;
  milestoneId?: string | null;
  phaseId?: string | null;
  responsibleRoleId?: string | null;
  supportingRoleIds?: string[];
  title: string;
  description?: string;
  acceptanceCriteria?: string;
  status?: 'backlog' | 'ready' | 'in_progress';
  priority?: TaskPriority;
  primaryOwnerId?: string | null;
  supporterIds?: string[];
  reviewerId?: string | null;
  qaOwnerId?: string | null;
  estimatedHours?: number | null;
  estimateUnit?: EstimateUnit;
  dueDate?: string | null;
  dependsOnTaskIds?: string[];
  initialLink?: { label: string; url: string } | null;
}

export interface UpdateTaskInput {
  expectedUpdatedAt?: string;
  milestoneId?: string | null;
  phaseId?: string | null;
  responsibleRoleId?: string | null;
  supportingRoleIds?: string[];
  title?: string;
  description?: string;
  acceptanceCriteria?: string;
  priority?: TaskPriority;
  primaryOwnerId?: string | null;
  supporterIds?: string[];
  reviewerId?: string | null;
  qaOwnerId?: string | null;
  estimatedHours?: number | null;
  estimateUnit?: EstimateUnit;
  dueDate?: string | null;
}

export type UpdateBlockerInput =
  | { isBlocked: true; reason: string; ownerId: string; nextAction: string }
  | { isBlocked: false; resolutionNote?: string };

export interface AddLinkInput {
  label: string;
  url: string;
  kind?: EvidenceKind;
}

export interface CreateCheckinInput {
  summary: string;
  nextAction: string;
  evidenceUrl?: string | null;
  blocker?: {
    reason: string;
    ownerId: string;
    nextAction: string;
  } | null;
}

export interface UpdateAvailabilityInput {
  availabilityStatus: AvailabilityStatus;
  weeklyCapacityHours: number;
  availabilityNote?: string;
}

export interface CreateInvitationInput {
  email: string;
  workspaceRole: WorkspaceRole;
}

export interface CreateMemberInput {
  displayName: string;
  email: string;
  title?: string;
  workspaceRole: WorkspaceRole;
  availabilityStatus?: AvailabilityStatus;
  weeklyCapacityHours?: number;
  availabilityNote?: string;
}

export interface CadenceRepository {
  readonly canvas?: CanvasStore;
  getWorkspace(): Promise<Workspace>;
  updateOnboarding(input: UpdateOnboardingInput, actor: WorkspaceMember): Promise<Workspace>;
  listMembers(): Promise<WorkspaceMember[]>;
  getMemberById(memberId: string): Promise<WorkspaceMember | null>;
  getMemberByAuthUserId(authUserId: string): Promise<WorkspaceMember | null>;
  createMember(input: CreateMemberInput, actor: WorkspaceMember): Promise<WorkspaceMember>;
  updatePlanningMember(memberId: string, input: UpdatePlanningMemberInput, actor: WorkspaceMember): Promise<WorkspaceMember>;
  deletePlanningMember(memberId: string, actor: WorkspaceMember): Promise<void>;
  getProjectRolesForMember(memberId: string): Promise<Record<string, ProjectRole>>;
  getProjectRole(projectId: string, memberId: string): Promise<ProjectRole | null>;

  getExecutiveDashboard(actor: WorkspaceMember, includeTeamData?: boolean): Promise<ExecutiveDashboardData>;
  getMyWork(actor: WorkspaceMember): Promise<MyWorkData>;
  getInboxWork?(actor: WorkspaceMember): Promise<InboxWorkData>;

  listProjects(actor: WorkspaceMember): Promise<ProjectSummary[]>;
  getProjectWorkspace(projectId: string, actor: WorkspaceMember): Promise<ProjectWorkspaceData | null>;
  createProject(input: CreateProjectInput, actor: WorkspaceMember): Promise<Project>;
  updateProject(projectId: string, input: UpdateProjectInput, actor: WorkspaceMember): Promise<Project>;

  upsertProjectMember(
    projectId: string,
    memberId: string,
    projectRole: ProjectRole,
    actor: WorkspaceMember
  ): Promise<ProjectMember>;
  removeProjectMember(projectId: string, memberId: string, actor: WorkspaceMember): Promise<void>;

  listProjectRoleSlots(projectId: string): Promise<ProjectRoleSlot[]>;
  createProjectRoleSlot(projectId: string, input: { name: string; description?: string }, actor: WorkspaceMember): Promise<ProjectRoleSlot>;
  updateProjectRoleSlot(
    projectId: string,
    slotId: string,
    input: { name?: string; description?: string; displayOrder?: number },
    actor: WorkspaceMember
  ): Promise<ProjectRoleSlot>;
  deleteProjectRoleSlot(projectId: string, slotId: string, actor: WorkspaceMember): Promise<void>;
  assignMemberToRoleSlot(projectId: string, slotId: string, memberId: string, actor: WorkspaceMember): Promise<ProjectRoleSlot>;
  assignRoleSlotTasks(
    projectId: string,
    slotId: string,
    memberId: string,
    taskIds: string[],
    actor: WorkspaceMember
  ): Promise<{ assignedCount: number; roleSlot: ProjectRoleSlot }>;
  unassignMemberFromRoleSlot(projectId: string, slotId: string, memberId: string, actor: WorkspaceMember): Promise<ProjectRoleSlot>;

  listProjectPhases(projectId: string): Promise<ProjectPhaseSummary[]>;
  createProjectPhase(projectId: string, input: CreatePhaseInput, actor: WorkspaceMember): Promise<ProjectPhaseSummary>;
  updateProjectPhase(projectId: string, phaseId: string, input: UpdatePhaseInput, actor: WorkspaceMember): Promise<ProjectPhaseSummary>;
  deleteProjectPhase(projectId: string, phaseId: string, actor: WorkspaceMember): Promise<void>;
  reorderProjectPhases(projectId: string, phaseIds: string[], actor: WorkspaceMember): Promise<ProjectPhaseSummary[]>;

  createMilestone(input: CreateMilestoneInput, actor: WorkspaceMember): Promise<Milestone>;

  listTasks(filters?: {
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
  }): Promise<ReturnType<typeof Array.prototype.slice> & unknown[]>;
  getTaskExtensionState(taskId: string, actor: WorkspaceMember): Promise<TaskExtensionState>;
  requestTaskExtension(taskId: string, input: CreateExtensionInput, actor: WorkspaceMember): Promise<void>;
  decideTaskExtension(taskId: string, input: DecideExtensionInput, actor: WorkspaceMember): Promise<void>;
  getTaskById(taskId: string): Promise<Task | null>;
  getTaskDetail(taskId: string, actor: WorkspaceMember): Promise<TaskDetail | null>;
  createTask(input: CreateTaskInput, actor: WorkspaceMember): Promise<TaskDetail>;
  updateTask(taskId: string, input: UpdateTaskInput, actor: WorkspaceMember): Promise<TaskDetail>;
  deleteTask(taskId: string, actor: WorkspaceMember): Promise<void>;

  transitionTask(
    taskId: string,
    targetStatus: TaskStatus,
    note: string,
    actor: WorkspaceMember,
    options?: TransitionTaskOptions
  ): Promise<TaskDetail>;
  requestTaskCoverage(
    taskId: string,
    gate: 'reviewer' | 'qa' | 'both',
    note: string,
    actor: WorkspaceMember
  ): Promise<void>;
  updateBlocker(taskId: string, input: UpdateBlockerInput, actor: WorkspaceMember): Promise<TaskDetail>;

  addDependency(taskId: string, dependsOnTaskId: string, actor: WorkspaceMember): Promise<TaskDetail>;
  removeDependency(taskId: string, dependsOnTaskId: string, actor: WorkspaceMember): Promise<TaskDetail>;

  addLink(taskId: string, input: AddLinkInput, actor: WorkspaceMember): Promise<TaskLink>;
  removeLink(taskId: string, linkId: string, actor: WorkspaceMember): Promise<void>;

  createCheckin(taskId: string, input: CreateCheckinInput, actor: WorkspaceMember): Promise<TaskCheckin>;

  updateMemberAvailability(
    targetMemberId: string,
    input: UpdateAvailabilityInput,
    actor: WorkspaceMember
  ): Promise<WorkspaceMember>;

  listInvitations(): Promise<WorkspaceInvitation[]>;
  createInvitation(input: CreateInvitationInput, actor: WorkspaceMember): Promise<WorkspaceInvitation>;
  revokeInvitation(invitationId: string, actor: WorkspaceMember): Promise<WorkspaceInvitation>;

  listTemplates(): Promise<ProjectTemplate[]>;
  createTemplate(
    input: { name: string; description?: string; sourceProjectId?: string; plan?: ProjectPlanPayload },
    actor: WorkspaceMember
  ): Promise<ProjectTemplate>;
  deleteTemplate(templateId: string, actor: WorkspaceMember): Promise<void>;
  applyProjectPlan(
    projectId: string,
    input: { templateId?: string; plan?: ProjectPlanPayload; dryRun?: boolean },
    actor: WorkspaceMember
  ): Promise<ProjectPlanApplyResult>;
  listRoleSlotAssignmentsByMember(): Promise<
    Record<string, Array<{ projectId: string; projectKey: string; projectName: string; slotId: string; slotName: string }>>
  >;
  listActivity(limit?: number): Promise<ActivityEvent[]>;
  getDemoDataStatus(): Promise<DemoDataStatus>;
  loadSampleData(actor: WorkspaceMember): Promise<DemoLoadResult>;
  clearSampleData(actor: WorkspaceMember): Promise<DemoClearResult>;
}
