export type WorkspaceRole = 'admin' | 'lead' | 'member' | 'viewer';

export type OnboardingStep = 'workspace' | 'team' | 'project' | 'responsibilities' | 'completed';

export type PhaseStatus = 'planned' | 'active' | 'blocked' | 'completed';

export type EstimateUnit = 'hours' | 'days' | 'weeks';

export const DEFAULT_ROLE_SLOTS: ReadonlyArray<{ name: string; slug: string }> = [
  { name: 'Project Lead', slug: 'project_lead' },
  { name: 'Frontend', slug: 'frontend' },
  { name: 'Backend', slug: 'backend' },
  { name: 'Database', slug: 'database' },
  { name: 'QA', slug: 'qa' },
  { name: 'Flexible', slug: 'flexible' },
  { name: 'Designer', slug: 'designer' },
];

export const PHASE_STATUS_LABELS: Record<PhaseStatus, string> = {
  planned: 'Planned',
  active: 'Active',
  blocked: 'Blocked',
  completed: 'Completed',
};

export const ESTIMATE_UNIT_LABELS: Record<EstimateUnit, string> = {
  hours: 'Hours',
  days: 'Days',
  weeks: 'Weeks',
};

export type ProjectRole =
  | 'project_lead'
  | 'backend'
  | 'frontend'
  | 'database'
  | 'qa'
  | 'designer'
  | 'flexible'
  | 'developer'
  | 'intern'
  | 'qa_lead'
  | 'reviewer'
  | 'stakeholder';

export const PRIMARY_PROJECT_ROLES: readonly ProjectRole[] = [
  'project_lead',
  'backend',
  'frontend',
  'database',
  'qa',
  'designer',
  'flexible',
];

export type TaskStatus = 'backlog' | 'ready' | 'in_progress' | 'review' | 'qa' | 'done';

export type TaskPriority = 'urgent' | 'high' | 'medium' | 'low';

export type AvailabilityStatus = 'available' | 'focused' | 'limited' | 'out_of_office';

export type ProjectStatus = 'active' | 'on_hold' | 'completed' | 'archived';

export type ProjectLifecycleStage = 'planning' | 'ready_to_launch' | 'active' | 'completed';

export type ProjectSetupStep =
  | 'details'
  | 'responsibilities'
  | 'phases'
  | 'tasks'
  | 'readiness'
  | 'launch';

export const PROJECT_LIFECYCLE_LABELS: Record<ProjectLifecycleStage, string> = {
  planning: 'Planning',
  ready_to_launch: 'Ready to launch',
  active: 'Active',
  completed: 'Completed',
};

export const PROJECT_SETUP_STEPS: ReadonlyArray<{ id: ProjectSetupStep; number: string; label: string }> = [
  { id: 'details', number: '01', label: 'Project details' },
  { id: 'responsibilities', number: '02', label: 'Responsibilities' },
  { id: 'phases', number: '03', label: 'Phases (optional)' },
  { id: 'tasks', number: '04', label: 'Tasks & assignments' },
  { id: 'readiness', number: '05', label: 'Readiness check' },
  { id: 'launch', number: '06', label: 'Launch project' },
];

export type ProjectHealth = 'not_started' | 'on_track' | 'at_risk' | 'blocked' | 'completed';

export type EvidenceKind = 'github_pr' | 'github_issue' | 'figma' | 'google_doc' | 'url';

export type LoadBand = 'out_of_office' | 'overloaded' | 'full' | 'balanced' | 'has_bandwidth';

export type InvitationStatus = 'pending' | 'accepted' | 'revoked';

export type ActivityAction =
  | 'workspace_seeded'
  | 'project_created'
  | 'project_updated'
  | 'member_added'
  | 'member_created'
  | 'member_updated'
  | 'member_deleted'
  | 'member_role_updated'
  | 'member_removed'
  | 'role_slot_created'
  | 'role_slot_updated'
  | 'role_slot_deleted'
  | 'role_assigned'
  | 'role_unassigned'
  | 'phase_created'
  | 'phase_updated'
  | 'phase_deleted'
  | 'phases_reordered'
  | 'onboarding_updated'
  | 'milestone_created'
  | 'milestone_updated'
  | 'task_created'
  | 'task_updated'
  | 'task_deleted'
  | 'approval_gate_reassigned'
  | 'status_changed'
  | 'review_approved'
  | 'review_changes_requested'
  | 'qa_passed'
  | 'qa_rejected'
  | 'blocker_flagged'
  | 'blocker_cleared'
  | 'dependency_added'
  | 'dependency_removed'
  | 'link_added'
  | 'link_removed'
  | 'checkin_posted'
  | 'coverage_requested'
  | 'template_created'
  | 'plan_applied'
  | 'availability_updated'
  | 'invitation_created'
  | 'invitation_revoked';

export type RuntimeMode = 'supabase' | 'demo' | 'unconfigured';

export const TASK_STATUS_ORDER: readonly TaskStatus[] = [
  'backlog',
  'ready',
  'in_progress',
  'review',
  'qa',
  'done',
];

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  backlog: 'Backlog',
  ready: 'Ready',
  in_progress: 'In Progress',
  review: 'Review',
  qa: 'QA',
  done: 'Done',
};

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

export const PROJECT_ROLE_LABELS: Record<ProjectRole, string> = {
  project_lead: 'Project Lead',
  backend: 'Backend',
  frontend: 'Frontend',
  database: 'Database',
  qa: 'QA',
  designer: 'Designer',
  flexible: 'Flexible',
  developer: 'Developer',
  intern: 'Intern',
  qa_lead: 'QA Lead',
  reviewer: 'Reviewer',
  stakeholder: 'Stakeholder',
};

export const WORKSPACE_ROLE_LABELS: Record<WorkspaceRole, string> = {
  admin: 'Admin',
  lead: 'Lead',
  member: 'Member',
  viewer: 'Viewer',
};

export const AVAILABILITY_LABELS: Record<AvailabilityStatus, string> = {
  available: 'Available',
  focused: 'Focused',
  limited: 'Limited',
  out_of_office: 'Out of office',
};

export const PROJECT_HEALTH_LABELS: Record<ProjectHealth, string> = {
  not_started: 'Not started',
  on_track: 'On track',
  at_risk: 'At risk',
  blocked: 'Blocked',
  completed: 'Completed',
};

export const LOAD_BAND_LABELS: Record<LoadBand, string> = {
  out_of_office: 'Out of office',
  overloaded: 'Overloaded',
  full: 'At capacity',
  balanced: 'Balanced',
  has_bandwidth: 'Available capacity',
};

export const EVIDENCE_KIND_LABELS: Record<EvidenceKind, string> = {
  github_pr: 'GitHub PR',
  github_issue: 'GitHub Issue',
  figma: 'Figma',
  google_doc: 'Google Doc / Drive',
  url: 'URL',
};

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  isDemo: boolean;
  onboardingStep: OnboardingStep;
  onboardingCompletedAt: string | null;
  onboardingProjectId: string | null;
  createdAt: string;
}

export interface WorkspaceMember {
  id: string;
  workspaceId: string;
  authUserId: string | null;
  email: string;
  displayName: string;
  title: string;
  workspaceRole: WorkspaceRole;
  availabilityStatus: AvailabilityStatus;
  weeklyCapacityHours: number;
  availabilityNote: string;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceInvitation {
  id: string;
  workspaceId: string;
  email: string;
  workspaceRole: WorkspaceRole;
  status: InvitationStatus;
  deliveryStatus?: 'recorded_no_email';
  invitedByMemberId: string;
  invitedByName: string;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Project {
  id: string;
  workspaceId: string;
  key: string;
  name: string;
  summary: string;
  status: ProjectStatus;
  targetDate: string | null;
  lifecycleStage: ProjectLifecycleStage;
  setupStep: ProjectSetupStep;
  setupCompletedAt: string | null;
  requireReviewEvidence: boolean;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectMember {
  projectId: string;
  memberId: string;
  projectRole: ProjectRole;
  roleSlots: Array<{ id: string; name: string }>;
  createdAt: string;
  member: WorkspaceMember;
}

export interface Milestone {
  id: string;
  projectId: string;
  title: string;
  description: string;
  targetDate: string;
  status: 'planned' | 'active' | 'completed';
  createdAt: string;
  updatedAt: string;
}

export interface ProjectRoleSlot {
  id: string;
  workspaceId: string;
  projectId: string;
  name: string;
  slug: string;
  description: string;
  displayOrder: number;
  isDefaultSlot: boolean;
  assignees: Array<Pick<WorkspaceMember, 'id' | 'displayName' | 'title' | 'workspaceRole' | 'availabilityStatus'>>;
  waitingTasks: Array<{ id: string; key: string; title: string; status: TaskStatus; phaseTitle: string | null }>;
  taskCount: number;
  openTaskCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectPhase {
  id: string;
  workspaceId: string;
  projectId: string;
  title: string;
  objective: string;
  estimatedTimespan: string;
  startDate: string | null;
  targetDate: string | null;
  priority: TaskPriority;
  status: PhaseStatus;
  displayOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectPhaseSummary extends ProjectPhase {
  totalTasks: number;
  doneTasks: number;
  blockedCount: number;
  inProgressCount: number;
  unownedTaskCount: number;
  reviewCount: number;
  qaCount: number;
  dependsOnPhaseIds: string[];
  dependsOnPhaseTitles: string[];
}

export interface DashboardSignalAction {
  label: string;
  href: string;
}

export interface DashboardSignal {
  id: string;
  severity: 'high' | 'medium' | 'info';
  category:
    | 'blocker'
    | 'extension'
    | 'coverage_request'
    | 'vacant_role'
    | 'unowned'
    | 'approval'
    | 'overdue'
    | 'readiness';
  projectId: string | null;
  projectKey: string | null;
  projectName: string | null;
  taskId: string | null;
  phaseId: string | null;
  roleSlotId: string | null;
  count: number;
  message: string;
  actionLabel: string;
  href: string | null;
  actionableForActor: boolean;
  focusSection?: 'extensions' | 'review' | 'dependencies' | 'gates' | null;
  secondaryActions?: DashboardSignalAction[];
}

export interface Task {
  id: string;
  workspaceId: string;
  projectId: string;
  key: string;
  milestoneId: string | null;
  phaseId: string | null;
  responsibleRoleId: string | null;
  title: string;
  description: string;
  acceptanceCriteria: string;
  status: TaskStatus;
  priority: TaskPriority;
  primaryOwnerId: string | null;
  reviewerId: string | null;
  qaOwnerId: string | null;
  estimatedHours: number | null;
  estimateUnit: EstimateUnit;
  dueDate: string | null;
  isBlocked: boolean;
  blockerReason: string | null;
  blockerOwnerId: string | null;
  blockerNextAction: string | null;
  blockedSince: string | null;
  statusChangedAt: string;
  completedAt: string | null;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TaskDependency {
  taskId: string;
  dependsOnTaskId: string;
  createdAt: string;
}

export interface TaskDependencyRef {
  taskId: string;
  key: string;
  title: string;
  status: TaskStatus;
  projectId: string;
  projectName: string;
  isBlocked: boolean;
  primaryOwnerName: string | null;
}

export interface TaskLink {
  id: string;
  taskId: string;
  kind: EvidenceKind;
  label: string;
  url: string;
  addedByMemberId: string;
  addedByName: string;
  createdAt: string;
}

export interface TaskCheckin {
  id: string;
  taskId: string;
  authorMemberId: string;
  authorName: string;
  summary: string;
  nextAction: string;
  evidenceUrl: string | null;
  flaggedBlocker: boolean;
  createdAt: string;
}

export interface ActivityEvent {
  id: string;
  workspaceId: string;
  projectId: string | null;
  taskId: string | null;
  taskKey: string | null;
  projectKey: string | null;
  actorMemberId: string;
  actorName: string;
  action: ActivityAction;
  summary: string;
  metadata: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export interface TaskListItem extends Task {
  projectKey: string;
  projectName: string;
  milestoneTitle: string | null;
  phaseTitle: string | null;
  responsibleRoleName: string | null;
  responsibleRoleVacant: boolean;
  supportingRoles: Array<{ id: string; name: string }>;
  primaryOwner: Pick<WorkspaceMember, 'id' | 'displayName' | 'title'> | null;
  primaryOwnerProjectRole: ProjectRole | null;
  reviewer: Pick<WorkspaceMember, 'id' | 'displayName' | 'title'> | null;
  qaOwner: Pick<WorkspaceMember, 'id' | 'displayName' | 'title'> | null;
  blockerOwner: Pick<WorkspaceMember, 'id' | 'displayName' | 'title'> | null;
  supporters: Array<Pick<WorkspaceMember, 'id' | 'displayName' | 'title'>>;
  unresolvedDependencyCount: number;
  dependencyCount: number;
  blockingDependencies: TaskDependencyRef[];
  linkCount: number;
  ageDays: number;
}

export interface TaskDetail extends TaskListItem {
  dependencies: TaskDependencyRef[];
  dependents: TaskDependencyRef[];
  links: TaskLink[];
  checkins: TaskCheckin[];
  activity: ActivityEvent[];
  /** Recent transition events, independent from the general activity feed. */
  workflowActivity?: ActivityEvent[];
  projectRequireReviewEvidence: boolean;
  projectMembers: Array<{
    id: string;
    displayName: string;
    title: string;
    workspaceRole: WorkspaceRole;
    projectRole: ProjectRole;
    roleSlotIds: string[];
    roleSlotNames: string[];
  }>;
  allowedTransitions: Array<{
    targetStatus: TaskStatus;
    label: string;
    requiresNote: boolean;
    permitted: boolean;
    denialReason: string | null;
    isOverride?: boolean;
    isDependencyOverride?: boolean;
    canDependencyOverride?: boolean;
    requiresSubmissionSummary?: boolean;
    blockingDependencies?: TaskDependencyRef[];
  }>;
  permissions: {
    canEdit: boolean;
    canDelete: boolean;
    canReview: boolean;
    canQa: boolean;
    canManageBlocker: boolean;
    canAssignApprovalGates: boolean;
  };
}

export interface ProjectHealthSummary {
  health: ProjectHealth;
  reason: string;
  totalTasks: number;
  doneTasks: number;
  openTasks: number;
  blockedCount: number;
  overdueCount: number;
  unownedCount: number;
  reviewCount: number;
  qaCount: number;
  inProgressCount: number;
  agingCount: number;
}

export interface ProjectReadinessCheck {
  id: 'details' | 'roadmap' | 'staffing' | 'ownership' | 'gates' | 'criteria' | 'blockers';
  label: string;
  met: boolean;
  required: boolean;
  detail: string;
  actionLabel: string;
  href: string;
}

export interface ProjectReadinessSummary {
  met: number;
  total: number;
  readyToLaunch: boolean;
  missingSummary: string | null;
  checks: ProjectReadinessCheck[];
}

export interface ProjectSummary extends Project {
  healthSummary: ProjectHealthSummary;
  memberCount: number;
  milestoneCount: number;
  completedMilestoneCount: number;
  nextMilestone: Milestone | null;
  actorProjectRole: ProjectRole | null;
  actorRoleNames: string[];
  activePhases: Array<{
    id: string;
    title: string;
    status: PhaseStatus;
    estimatedTimespan: string;
    totalTasks: number;
    doneTasks: number;
    blockedCount: number;
  }>;
  vacantRoles: Array<{ id: string; name: string; openTaskCount: number }>;
  unownedTaskCount: number;
  readiness: ProjectReadinessSummary;
}

export interface ProjectWorkspaceData {
  project: ProjectSummary;
  members: ProjectMember[];
  roleSlots: ProjectRoleSlot[];
  phases: ProjectPhaseSummary[];
  milestones: Array<Milestone & { totalTasks: number; doneTasks: number; blockedCount: number }>;
  tasks: TaskListItem[];
  allWorkspaceMembers: WorkspaceMember[];
  activity: ActivityEvent[];
  permissions: {
    canManageProject: boolean;
    canMutateTasks: boolean;
    canDeleteTask: boolean;
  };
}

export interface MemberCapacitySummary {
  member: WorkspaceMember;
  projectRoles: Array<{
    projectId: string;
    projectKey: string;
    projectName: string;
    role: ProjectRole;
    roleNames: string[];
  }>;
  activeInProgressCount: number;
  waitingReviewQaCount: number;
  readyNearTermCount: number;
  reviewQueueCount: number;
  qaQueueCount: number;
  blockedOwnedCount: number;
  unestimatedActiveCount: number;
  activeInProgressHours: number;
  waitingReviewQaReserveHours: number;
  plannedNearTermHours: number;
  reviewQaQueueHours: number;
  supportingHours: number;
  committedHours: number;
  effectiveCapacityHours: number;
  remainingCapacityHours: number;
  upcomingDeadlineCount: number;
  nextDeadline: string | null;
  utilizationRatio: number | null;
  loadBand: LoadBand;
}

export interface ExecutiveDashboardData {
  workspace: Workspace;
  totals: {
    projectCount: number;
    openTaskCount: number;
    doneTaskCount: number;
    blockedTaskCount: number;
    overdueTaskCount: number;
    reviewQueueCount: number;
    qaQueueCount: number;
    agingTaskCount: number;
    memberCount: number;
  };
  projects: ProjectSummary[];
  blockers: TaskListItem[];
  overdueTasks: TaskListItem[];
  upcomingDeadlines: TaskListItem[];
  reviewQueue: TaskListItem[];
  qaQueue: TaskListItem[];
  agingTasks: TaskListItem[];
  dependencyRisks: Array<{
    task: TaskListItem;
    waitingOn: TaskDependencyRef[];
  }>;
  capacity: MemberCapacitySummary[];
  recentActivity: ActivityEvent[];
  signals: DashboardSignal[];
  /** Internal optional context for the team endpoint. Never included on normal dashboard reads. */
  teamContext?: {
    members: WorkspaceMember[];
    tasks: TaskListItem[];
    membershipRoles: Array<{ projectId: string; memberId: string; role: ProjectRole }>;
    roleAssignments: Array<{ memberId: string; projectId: string; projectKey: string; projectName: string; slotId: string; slotName: string }>;
  };
}

export interface MyWorkData {
  member: WorkspaceMember;
  capacity: MemberCapacitySummary;
  myTasks: TaskListItem[];
  reviewQueue: TaskListItem[];
  qaQueue: TaskListItem[];
  blockersOwned: TaskListItem[];
  waitingFor: TaskListItem[];
  upcomingDeadlines: TaskListItem[];
  pendingExtensionDecisions: Array<{
    taskId: string;
    taskKey: string;
    taskTitle: string;
    projectId: string;
    projectKey: string;
    requesterName: string;
    originalDueDate: string;
    proposedDueDate: string;
    reason: string;
    createdAt: string;
  }>;
  myPendingExtensionTaskIds: string[];
  /** Open tasks visible to this actor, used to follow actual prerequisite links. */
  dependencyContext?: TaskListItem[];
  /** Recent completed work this actor participated in. */
  recentCompletedTasks?: TaskListItem[];
  recentCheckins: Array<TaskCheckin & { taskKey: string; taskTitle: string }>;
}

export interface ProjectPlanRole {
  name: string;
  description?: string;
}

export interface ProjectPlanPhase {
  refKey?: string;
  title: string;
  objective?: string;
  estimatedTimespan?: string;
  priority?: TaskPriority;
  dependsOn?: string[];
}

export interface ProjectPlanTask {
  refKey?: string;
  title: string;
  phaseRef?: string;
  responsibleRole?: string;
  supportingRoles?: string[];
  priority?: TaskPriority;
  description?: string;
  acceptanceCriteria?: string;
  estimatedHours?: number | null;
  estimateUnit?: EstimateUnit;
  dependsOn?: string[];
}

export interface ProjectPlanPayload {
  roles: ProjectPlanRole[];
  phases: ProjectPlanPhase[];
  tasks: ProjectPlanTask[];
}

export interface ProjectTemplate {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  sourceProjectId: string | null;
  plan: ProjectPlanPayload;
  createdByMemberId: string | null;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectPlanApplyResult {
  autoAssignedTasks: number;
  suggestedOwners?: Array<{ roleName: string; ownerName: string }>;

  dryRun: boolean;
  rolesCreated: number;
  phasesCreated: number;
  tasksCreated: number;
  dependenciesLinked: number;
  warnings: string[];
  errors: string[];
}

export interface DemoDataCounts {
  projects: number;
  milestones: number;
  members: number;
  projectMembers: number;
  tasks: number;
  dependencies: number;
  links: number;
  checkins: number;
  activity: number;
  invitations: number;
}

export interface DemoClearConflicts {
  hasConflicts: boolean;
  tasksInSampleProjects: number;
  milestonesInSampleProjects: number;
  membershipsInSampleProjects: number;
  customRolesInSampleProjects: number;
  customPhasesInSampleProjects: number;
  roleAssignmentsWithSampleRecords: number;
  phaseDependenciesWithSamplePhases: number;
  supportingRolesWithSampleRecords: number;
  tasksWithSamplePlanningReferences: number;
  extensionsWithSampleRecords: number;
  templatesWithSampleRecords: number;
  canvasBoardsWithSampleRecords: number;
  canvasCommentsBySampleMembers: number;
  affectedCanvases: Array<{ id: string; title: string }>;
  affectedTasks: Array<{ id: string; projectId: string; key: string }>;
  affectedProjects: Array<{ id: string; key: string; name: string }>;
  linksOnSampleTasks: number;
  checkinsOnSampleTasks: number;
  dependenciesWithSampleTasks: number;
  supportersOnSampleTasks: number;
  activityOnSampleRecords: number;
  authoredBySampleMembers: number;
  assignedToSampleMembers: number;
  examples: string[];
}

export interface DemoDataStatus {
  hasSampleData: boolean;
  sampleCounts: DemoDataCounts;
  userCounts: {
    projects: number;
    milestones: number;
    members: number;
    tasks: number;
    links: number;
    checkins: number;
    invitations: number;
    activity: number;
  };
  clearConflicts: DemoClearConflicts;
  preservedBaseAccount: { id: string; displayName: string; email: string };
  lastLoadedAt: string | null;
  lastClearedAt: string | null;
}

export interface DemoLoadResult {
  loaded: boolean;
  alreadyLoaded: boolean;
  inserted: DemoDataCounts;
  status: DemoDataStatus;
}

export interface DemoClearResult {
  cleared: boolean;
  removed: DemoDataCounts;
  actorSwitchedToId: string | null;
  status: DemoDataStatus;
}

export interface SessionPayload {
  mode: RuntimeMode;
  authEmail: string | null;
  authEmailVerified: boolean;
  workspace: Workspace | null;
  actor: WorkspaceMember | null;
  demoActors: Array<Pick<WorkspaceMember, 'id' | 'displayName' | 'title' | 'workspaceRole' | 'email'>>;
  projectRoles: Record<string, ProjectRole>;
  projectRoleNames?: Record<string, string[]>;
  setupMessage: string | null;
}
