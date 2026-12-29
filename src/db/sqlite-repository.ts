import { SqliteCanvasStore } from './canvas-store';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { calculateMemberCapacity } from '@/domain/capacity';
import { deriveProjectHealth, getTaskAgeDays, isDueSoon, isTaskAging, isTaskOverdue } from '@/domain/metrics';
import { slugifyRoleName, wouldCreatePhaseDependencyCycle } from '@/domain/phases';
import { buildDashboardSignals, buildProjectReadiness } from '@/domain/readiness';
import { previewPlanOwners, resolvePlanRoleOwners, validateProjectPlan } from '@/domain/templates';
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
  DEFAULT_ROLE_SLOTS,
  type ActivityAction,
  type ActivityEvent,
  type AvailabilityStatus,
  type DemoClearConflicts,
  type DemoClearResult,
  type DemoDataCounts,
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
import { canDecideExtension, canRequestExtension, mapTaskExtension, type TaskExtensionState, type CreateExtensionInput, type DecideExtensionInput, validExtensionDate } from '@/domain/extensions';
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
import { DEMO_IDS, buildDemoSeedDataset } from './seed-data';

type SqliteStatement = {
  run: (...params: unknown[]) => unknown;
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
};

type SqliteDatabase = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
};

type SqliteModule = {
  DatabaseSync: new (location: string) => SqliteDatabase;
};

function loadNodeSqlite(): SqliteModule {
  const builtin = (process as unknown as { getBuiltinModule?: (name: string) => SqliteModule | undefined }).getBuiltinModule;
  if (typeof builtin === 'function') {
    const mod = builtin('node:sqlite');
    if (mod?.DatabaseSync) return mod;
  }
  const req = createRequire(import.meta.url);
  return req('node:sqlite') as SqliteModule;
}

const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  is_demo INTEGER NOT NULL DEFAULT 0,
  onboarding_step TEXT NOT NULL DEFAULT 'team' CHECK (onboarding_step IN ('workspace','team','project','responsibilities','completed')),
  onboarding_completed_at TEXT,
  onboarding_project_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_members (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  auth_user_id TEXT UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  workspace_role TEXT NOT NULL CHECK (workspace_role IN ('admin','lead','member','viewer')),
  availability_status TEXT NOT NULL DEFAULT 'available' CHECK (availability_status IN ('available','focused','limited','out_of_office')),
  weekly_capacity_hours REAL NOT NULL DEFAULT 32 CHECK (weekly_capacity_hours >= 0 AND weekly_capacity_hours <= 60),
  availability_note TEXT NOT NULL DEFAULT '',
  is_demo INTEGER NOT NULL DEFAULT 0,
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (workspace_id, email)
);

CREATE TABLE IF NOT EXISTS workspace_invitations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  workspace_role TEXT NOT NULL CHECK (workspace_role IN ('admin','lead','member','viewer')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked')),
  invited_by_member_id TEXT NOT NULL REFERENCES workspace_members(id),
  is_demo INTEGER NOT NULL DEFAULT 0,
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','on_hold','completed','archived')),
  target_date TEXT,
  lifecycle_stage TEXT NOT NULL DEFAULT 'planning' CHECK (lifecycle_stage IN ('planning','ready_to_launch','active','completed')),
  setup_step TEXT NOT NULL DEFAULT 'details' CHECK (setup_step IN ('details','responsibilities','phases','tasks','readiness','launch')),
  setup_completed_at TEXT,
  require_review_evidence INTEGER NOT NULL DEFAULT 1,
  is_demo INTEGER NOT NULL DEFAULT 0,
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (workspace_id, key)
);

CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
  project_role TEXT NOT NULL CHECK (project_role IN ('project_lead','backend','frontend','database','qa','designer','flexible','developer','intern','qa_lead','reviewer','stakeholder')),
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, member_id)
);

CREATE TABLE IF NOT EXISTS milestones (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  target_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','completed')),
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  milestone_id TEXT REFERENCES milestones(id) ON DELETE SET NULL,
  phase_id TEXT,
  responsible_role_id TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  acceptance_criteria TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'backlog' CHECK (status IN ('backlog','ready','in_progress','review','qa','done')),
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('urgent','high','medium','low')),
  primary_owner_id TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
  reviewer_id TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
  qa_owner_id TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
  estimated_hours REAL CHECK (estimated_hours IS NULL OR (estimated_hours >= 0.5 AND estimated_hours <= 160)),
  estimate_unit TEXT NOT NULL DEFAULT 'hours' CHECK (estimate_unit IN ('hours','days','weeks')),
  due_date TEXT,
  is_blocked INTEGER NOT NULL DEFAULT 0,
  blocker_reason TEXT,
  blocker_owner_id TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
  blocker_next_action TEXT,
  blocked_since TEXT,
  status_changed_at TEXT NOT NULL,
  completed_at TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (workspace_id, key)
);

CREATE TABLE IF NOT EXISTS task_supporters (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (task_id, member_id)
);

CREATE TABLE IF NOT EXISTS task_dependencies (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (task_id, depends_on_task_id),
  CHECK (task_id <> depends_on_task_id)
);

CREATE TABLE IF NOT EXISTS task_links (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('github_pr','github_issue','figma','google_doc','url')),
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  added_by_member_id TEXT NOT NULL REFERENCES workspace_members(id),
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_checkins (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  author_member_id TEXT NOT NULL REFERENCES workspace_members(id),
  summary TEXT NOT NULL,
  next_action TEXT NOT NULL,
  evidence_url TEXT,
  flagged_blocker INTEGER NOT NULL DEFAULT 0,
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  actor_member_id TEXT NOT NULL REFERENCES workspace_members(id),
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  metadata TEXT NOT NULL DEFAULT '{}',
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_role_slots (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  display_order INTEGER NOT NULL DEFAULT 0,
  is_default_slot INTEGER NOT NULL DEFAULT 0,
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, slug)
);

CREATE TABLE IF NOT EXISTS project_role_assignments (
  role_slot_id TEXT NOT NULL REFERENCES project_role_slots(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (role_slot_id, member_id)
);

CREATE TABLE IF NOT EXISTS project_phases (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  objective TEXT NOT NULL DEFAULT '',
  estimated_timespan TEXT NOT NULL DEFAULT '',
  start_date TEXT,
  target_date TEXT,
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('urgent','high','medium','low')),
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','blocked','completed')),
  display_order INTEGER NOT NULL DEFAULT 0,
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_phase_dependencies (
  phase_id TEXT NOT NULL REFERENCES project_phases(id) ON DELETE CASCADE,
  depends_on_phase_id TEXT NOT NULL REFERENCES project_phases(id) ON DELETE CASCADE,
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (phase_id, depends_on_phase_id),
  CHECK (phase_id <> depends_on_phase_id)
);

CREATE TABLE IF NOT EXISTS task_supporting_roles (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  role_slot_id TEXT NOT NULL REFERENCES project_role_slots(id) ON DELETE CASCADE,
  is_sample_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (task_id, role_slot_id)
);

CREATE TABLE IF NOT EXISTS demo_seed_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  initialized_at TEXT NOT NULL,
  last_loaded_at TEXT,
  last_cleared_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_owner ON tasks(primary_owner_id);
CREATE INDEX IF NOT EXISTS idx_tasks_reviewer ON tasks(reviewer_id);
CREATE INDEX IF NOT EXISTS idx_tasks_qa ON tasks(qa_owner_id);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_task ON activity_events(task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deps_prereq ON task_dependencies(depends_on_task_id);
`;

function str(v: unknown): string {
  return String(v ?? '');
}
function optStr(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}
function num(v: unknown): number {
  return Number(v ?? 0);
}
function bool(v: unknown): boolean {
  return Number(v) === 1 || v === true;
}

function mapWorkspace(row: Record<string, unknown>): Workspace {
  const stepRaw = optStr(row.onboarding_step);
  const onboardingStep: OnboardingStep =
    stepRaw === 'workspace' ||
    stepRaw === 'team' ||
    stepRaw === 'project' ||
    stepRaw === 'responsibilities' ||
    stepRaw === 'completed'
      ? stepRaw
      : 'team';
  return {
    id: str(row.id),
    name: str(row.name),
    slug: str(row.slug),
    isDemo: bool(row.is_demo),
    onboardingStep,
    onboardingCompletedAt: optStr(row.onboarding_completed_at),
    onboardingProjectId: optStr(row.onboarding_project_id),
    createdAt: str(row.created_at),
  };
}

function mapMember(row: Record<string, unknown>): WorkspaceMember {
  return {
    id: str(row.id),
    workspaceId: str(row.workspace_id),
    authUserId: optStr(row.auth_user_id),
    email: str(row.email),
    displayName: str(row.display_name),
    title: str(row.title),
    workspaceRole: str(row.workspace_role) as WorkspaceRole,
    availabilityStatus: str(row.availability_status) as AvailabilityStatus,
    weeklyCapacityHours: num(row.weekly_capacity_hours),
    availabilityNote: str(row.availability_note),
    isDemo: bool(row.is_demo),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

function mapProject(row: Record<string, unknown>): Project {
  return {
    id: str(row.id),
    workspaceId: str(row.workspace_id),
    key: str(row.key),
    name: str(row.name),
    summary: str(row.summary),
    status: str(row.status) as ProjectStatus,
    targetDate: optStr(row.target_date),
    lifecycleStage: (optStr(row.lifecycle_stage) ?? 'planning') as ProjectLifecycleStage,
    setupStep: (optStr(row.setup_step) ?? 'details') as ProjectSetupStep,
    setupCompletedAt: optStr(row.setup_completed_at),
    requireReviewEvidence: bool(row.require_review_evidence),
    isDemo: bool(row.is_demo),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

function mapMilestone(row: Record<string, unknown>): Milestone {
  return {
    id: str(row.id),
    projectId: str(row.project_id),
    title: str(row.title),
    description: str(row.description),
    targetDate: str(row.target_date),
    status: str(row.status) as 'planned' | 'active' | 'completed',
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

function mapTask(row: Record<string, unknown>): Task {
  return {
    id: str(row.id),
    workspaceId: str(row.workspace_id),
    projectId: str(row.project_id),
    key: str(row.key),
    milestoneId: optStr(row.milestone_id),
    phaseId: optStr(row.phase_id),
    responsibleRoleId: optStr(row.responsible_role_id),
    title: str(row.title),
    description: str(row.description),
    acceptanceCriteria: str(row.acceptance_criteria),
    status: str(row.status) as TaskStatus,
    priority: str(row.priority) as TaskPriority,
    primaryOwnerId: optStr(row.primary_owner_id),
    reviewerId: optStr(row.reviewer_id),
    qaOwnerId: optStr(row.qa_owner_id),
    estimatedHours:
      row.estimated_hours === null || row.estimated_hours === undefined ? null : num(row.estimated_hours),
    estimateUnit: (optStr(row.estimate_unit) ?? 'hours') as EstimateUnit,
    dueDate: optStr(row.due_date),
    isBlocked: bool(row.is_blocked),
    blockerReason: optStr(row.blocker_reason),
    blockerOwnerId: optStr(row.blocker_owner_id),
    blockerNextAction: optStr(row.blocker_next_action),
    blockedSince: optStr(row.blocked_since),
    statusChangedAt: str(row.status_changed_at),
    completedAt: optStr(row.completed_at),
    isDemo: bool(row.is_demo),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

export class SqliteCadenceRepository implements CadenceRepository {
  private readonly db: SqliteDatabase;
  readonly canvas: SqliteCanvasStore;
  private readonly isMemory: boolean;

  constructor(dbPath: string, options?: { seedIfEmpty?: boolean }) {
    this.isMemory = dbPath === ':memory:';
    if (!this.isMemory) {
      const resolved = path.resolve(dbPath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      const { DatabaseSync } = loadNodeSqlite();
      this.db = new DatabaseSync(resolved);
    } else {
      const { DatabaseSync } = loadNodeSqlite();
      this.db = new DatabaseSync(':memory:');
    }

    this.db.exec(SCHEMA_SQL);
    this.ensureSampleSeedColumns();
    this.ensureRedesignSchemaMigrations();
    this.ensureGuidedWorkflowSchemaMigrations();
    this.ensureGuidedExecutionSchemaMigrations();
    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS task_dependencies_graph_insert
      BEFORE INSERT ON task_dependencies
      BEGIN
        SELECT RAISE(ABORT, 'Task cannot depend on itself.')
          WHERE NEW.task_id = NEW.depends_on_task_id;
        SELECT RAISE(ABORT, 'Task dependency crosses its workspace.')
          WHERE (SELECT workspace_id FROM tasks WHERE id = NEW.task_id)
            IS NOT (SELECT workspace_id FROM tasks WHERE id = NEW.depends_on_task_id);
        SELECT RAISE(ABORT, 'Circular task dependency is not allowed.')
          WHERE EXISTS (
            WITH RECURSIVE reachable(id) AS (
              SELECT NEW.depends_on_task_id
              UNION
              SELECT d.depends_on_task_id
              FROM task_dependencies d JOIN reachable r ON d.task_id = r.id
              
            )
            SELECT 1 FROM reachable WHERE id = NEW.task_id
          );
      END;

      CREATE TRIGGER IF NOT EXISTS task_dependencies_graph_update
      BEFORE UPDATE OF task_id, depends_on_task_id ON task_dependencies
      BEGIN
        SELECT RAISE(ABORT, 'Task cannot depend on itself.')
          WHERE NEW.task_id = NEW.depends_on_task_id;
        SELECT RAISE(ABORT, 'Task dependency crosses its workspace.')
          WHERE (SELECT workspace_id FROM tasks WHERE id = NEW.task_id)
            IS NOT (SELECT workspace_id FROM tasks WHERE id = NEW.depends_on_task_id);
        SELECT RAISE(ABORT, 'Circular task dependency is not allowed.')
          WHERE EXISTS (
            WITH RECURSIVE reachable(id) AS (
              SELECT NEW.depends_on_task_id
              UNION
              SELECT d.depends_on_task_id
              FROM task_dependencies d JOIN reachable r ON d.task_id = r.id
              WHERE NOT (d.task_id = OLD.task_id AND d.depends_on_task_id = OLD.depends_on_task_id)
            )
            SELECT 1 FROM reachable WHERE id = NEW.task_id
          );
      END;

      CREATE TRIGGER IF NOT EXISTS project_phase_dependencies_graph_insert
      BEFORE INSERT ON project_phase_dependencies
      BEGIN
        SELECT RAISE(ABORT, 'Phase cannot depend on itself.')
          WHERE NEW.phase_id = NEW.depends_on_phase_id;
        SELECT RAISE(ABORT, 'Phase dependency crosses its project.')
          WHERE (SELECT project_id FROM project_phases WHERE id = NEW.phase_id)
            IS NOT (SELECT project_id FROM project_phases WHERE id = NEW.depends_on_phase_id);
        SELECT RAISE(ABORT, 'Circular phase dependency is not allowed.')
          WHERE EXISTS (
            WITH RECURSIVE reachable(id) AS (
              SELECT NEW.depends_on_phase_id
              UNION
              SELECT d.depends_on_phase_id
              FROM project_phase_dependencies d JOIN reachable r ON d.phase_id = r.id
              
            )
            SELECT 1 FROM reachable WHERE id = NEW.phase_id
          );
      END;

      CREATE TRIGGER IF NOT EXISTS project_phase_dependencies_graph_update
      BEFORE UPDATE OF phase_id, depends_on_phase_id ON project_phase_dependencies
      BEGIN
        SELECT RAISE(ABORT, 'Phase cannot depend on itself.')
          WHERE NEW.phase_id = NEW.depends_on_phase_id;
        SELECT RAISE(ABORT, 'Phase dependency crosses its project.')
          WHERE (SELECT project_id FROM project_phases WHERE id = NEW.phase_id)
            IS NOT (SELECT project_id FROM project_phases WHERE id = NEW.depends_on_phase_id);
        SELECT RAISE(ABORT, 'Circular phase dependency is not allowed.')
          WHERE EXISTS (
            WITH RECURSIVE reachable(id) AS (
              SELECT NEW.depends_on_phase_id
              UNION
              SELECT d.depends_on_phase_id
              FROM project_phase_dependencies d JOIN reachable r ON d.phase_id = r.id
              WHERE NOT (d.phase_id = OLD.phase_id AND d.depends_on_phase_id = OLD.depends_on_phase_id)
            )
            SELECT 1 FROM reachable WHERE id = NEW.phase_id
          );
      END;
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS task_extension_requests (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        requester_id TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
        requester_name TEXT NOT NULL,
        original_due_date TEXT NOT NULL,
        proposed_due_date TEXT NOT NULL CHECK (proposed_due_date > original_due_date),
        reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 4 AND 1000),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        created_at TEXT NOT NULL,
        decided_by_id TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
        decided_by_name TEXT,
        decision_reason TEXT,
        decided_at TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS task_extensions_one_pending_idx ON task_extension_requests(task_id) WHERE status = 'pending';
      CREATE INDEX IF NOT EXISTS task_extensions_task_idx ON task_extension_requests(task_id, created_at DESC);
    `);


    this.canvas = new SqliteCanvasStore(this.db);
    const workspaceCountRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM workspaces').get();
    const stateRow = this.db.prepare('SELECT id FROM demo_seed_state WHERE id = 1').get();
    const isFreshDb = !workspaceCountRow || num(workspaceCountRow.cnt) === 0;

    if (isFreshDb) {
      this.ensureBaseWorkspaceAndAccount();
      if (options?.seedIfEmpty !== false) {
        this.insertSampleSeedRows();
      }
    } else if (!stateRow) {
      // Upgraded existing local database: record initialized state without re-seeding anything.
      const now = new Date().toISOString();
      const hasSamples = this.countSampleRows().tasks > 0 || this.countSampleRows().projects > 0;
      this.db
        .prepare('INSERT OR IGNORE INTO demo_seed_state (id, initialized_at, last_loaded_at, last_cleared_at) VALUES (1, ?, ?, NULL)')
        .run(now, hasSamples ? now : null);
    }
  }

  public close(): void {
    this.db.close();
  }

  private ensureSampleSeedColumns(): void {
    const tables = [
      'workspace_members',
      'workspace_invitations',
      'projects',
      'project_members',
      'milestones',
      'tasks',
      'task_supporters',
      'task_dependencies',
      'task_links',
      'task_checkins',
      'activity_events',
    ];
    let addedAny = false;
    for (const table of tables) {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all();
      if (!cols.some((c) => str(c.name) === 'is_sample_seed')) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN is_sample_seed INTEGER NOT NULL DEFAULT 0`);
        addedAny = true;
      }
    }

    if (addedAny) {
      // Backfill sample ownership for existing pre-migration demo DBs without touching user-created records.
      const seed = buildDemoSeedDataset();
      this.runInTransaction(() => {
        for (const m of seed.members) {
          if (m.id !== DEMO_IDS.leadDev) {
            this.db.prepare('UPDATE workspace_members SET is_sample_seed = 1 WHERE id = ?').run(m.id);
          } else {
            this.db.prepare('UPDATE workspace_members SET is_sample_seed = 0 WHERE id = ?').run(m.id);
          }
        }
        for (const inv of seed.invitations) {
          this.db.prepare('UPDATE workspace_invitations SET is_sample_seed = 1 WHERE id = ?').run(inv.id);
        }
        for (const p of seed.projects) {
          this.db.prepare('UPDATE projects SET is_sample_seed = 1 WHERE id = ?').run(p.id);
        }
        for (const pm of seed.projectMembers) {
          this.db
            .prepare('UPDATE project_members SET is_sample_seed = 1 WHERE project_id = ? AND member_id = ?')
            .run(pm.projectId, pm.memberId);
        }
        for (const ms of seed.milestones) {
          this.db.prepare('UPDATE milestones SET is_sample_seed = 1 WHERE id = ?').run(ms.id);
        }
        for (const t of seed.tasks) {
          this.db.prepare('UPDATE tasks SET is_sample_seed = 1 WHERE id = ?').run(t.id);
        }
        for (const s of seed.supporters) {
          this.db
            .prepare('UPDATE task_supporters SET is_sample_seed = 1 WHERE task_id = ? AND member_id = ?')
            .run(s.taskId, s.memberId);
        }
        for (const d of seed.dependencies) {
          this.db
            .prepare('UPDATE task_dependencies SET is_sample_seed = 1 WHERE task_id = ? AND depends_on_task_id = ?')
            .run(d.taskId, d.dependsOnTaskId);
        }
        for (const l of seed.links) {
          this.db.prepare('UPDATE task_links SET is_sample_seed = 1 WHERE id = ?').run(l.id);
        }
        for (const c of seed.checkins) {
          this.db.prepare('UPDATE task_checkins SET is_sample_seed = 1 WHERE id = ?').run(c.id);
        }
        for (const a of seed.activity) {
          this.db.prepare('UPDATE activity_events SET is_sample_seed = 1 WHERE id = ?').run(a.id);
        }
      });
    }
  }

  private ensureRedesignSchemaMigrations(): void {
    const pmRow = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'project_members'")
      .get();
    const pmSql = pmRow ? str(pmRow.sql) : '';
    if (pmSql && !pmSql.includes("'backend'")) {
      this.db.exec('PRAGMA foreign_keys = OFF');
      try {
        this.runInTransaction(() => {
          this.db.exec(`
            CREATE TABLE project_members_new (
              project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
              member_id TEXT NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
              project_role TEXT NOT NULL CHECK (project_role IN ('project_lead','backend','frontend','database','qa','designer','flexible','developer','intern','qa_lead','reviewer','stakeholder')),
              is_sample_seed INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL,
              PRIMARY KEY (project_id, member_id)
            );
            INSERT INTO project_members_new (project_id, member_id, project_role, is_sample_seed, created_at)
            SELECT project_id, member_id, project_role, is_sample_seed, created_at FROM project_members;
            DROP TABLE project_members;
            ALTER TABLE project_members_new RENAME TO project_members;
          `);
        });
      } finally {
        this.db.exec('PRAGMA foreign_keys = ON');
      }
    }

    const taskCols = this.db.prepare('PRAGMA table_info(tasks)').all();
    const estCol = taskCols.find((c) => str(c.name) === 'estimated_hours');
    if (estCol && Number(estCol.notnull) === 1) {
      this.db.exec('PRAGMA foreign_keys = OFF');
      try {
        this.runInTransaction(() => {
          this.db.exec(`
            CREATE TABLE tasks_new (
              id TEXT PRIMARY KEY,
              workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
              project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
              key TEXT NOT NULL,
              milestone_id TEXT REFERENCES milestones(id) ON DELETE SET NULL,
              title TEXT NOT NULL,
              description TEXT NOT NULL DEFAULT '',
              acceptance_criteria TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL DEFAULT 'backlog' CHECK (status IN ('backlog','ready','in_progress','review','qa','done')),
              priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('urgent','high','medium','low')),
              primary_owner_id TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
              reviewer_id TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
              qa_owner_id TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
              estimated_hours REAL CHECK (estimated_hours IS NULL OR (estimated_hours >= 0.5 AND estimated_hours <= 160)),
              due_date TEXT,
              is_blocked INTEGER NOT NULL DEFAULT 0,
              blocker_reason TEXT,
              blocker_owner_id TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
              blocker_next_action TEXT,
              blocked_since TEXT,
              status_changed_at TEXT NOT NULL,
              completed_at TEXT,
              is_demo INTEGER NOT NULL DEFAULT 0,
              is_sample_seed INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              UNIQUE (workspace_id, key)
            );
            INSERT INTO tasks_new (
              id, workspace_id, project_id, key, milestone_id, title, description,
              acceptance_criteria, status, priority, primary_owner_id, reviewer_id, qa_owner_id,
              estimated_hours, due_date, is_blocked, blocker_reason, blocker_owner_id,
              blocker_next_action, blocked_since, status_changed_at, completed_at, is_demo,
              is_sample_seed, created_at, updated_at
            )
            SELECT
              id, workspace_id, project_id, key, milestone_id, title, description,
              acceptance_criteria, status, priority, primary_owner_id, reviewer_id, qa_owner_id,
              estimated_hours, due_date, is_blocked, blocker_reason, blocker_owner_id,
              blocker_next_action, blocked_since, status_changed_at, completed_at, is_demo,
              is_sample_seed, created_at, updated_at
            FROM tasks;
            DROP TABLE tasks;
            ALTER TABLE tasks_new RENAME TO tasks;
            CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id, status);
            CREATE INDEX IF NOT EXISTS idx_tasks_owner ON tasks(primary_owner_id);
            CREATE INDEX IF NOT EXISTS idx_tasks_reviewer ON tasks(reviewer_id);
            CREATE INDEX IF NOT EXISTS idx_tasks_qa ON tasks(qa_owner_id);
          `);
        });
      } finally {
        this.db.exec('PRAGMA foreign_keys = ON');
      }
    }
  }

  private ensureGuidedWorkflowSchemaMigrations(): void {
    const wsCols = this.db.prepare('PRAGMA table_info(workspaces)').all();
    if (!wsCols.some((c) => str(c.name) === 'onboarding_step')) {
      this.db.exec(
        "ALTER TABLE workspaces ADD COLUMN onboarding_step TEXT NOT NULL DEFAULT 'team' CHECK (onboarding_step IN ('workspace','team','project','responsibilities','completed'))"
      );
    }
    if (!wsCols.some((c) => str(c.name) === 'onboarding_completed_at')) {
      this.db.exec('ALTER TABLE workspaces ADD COLUMN onboarding_completed_at TEXT');
    }
    if (!wsCols.some((c) => str(c.name) === 'onboarding_project_id')) {
      this.db.exec('ALTER TABLE workspaces ADD COLUMN onboarding_project_id TEXT');
    }

    const taskCols = this.db.prepare('PRAGMA table_info(tasks)').all();
    if (!taskCols.some((c) => str(c.name) === 'phase_id')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN phase_id TEXT');
    }
    if (!taskCols.some((c) => str(c.name) === 'responsible_role_id')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN responsible_role_id TEXT');
    }
    if (!taskCols.some((c) => str(c.name) === 'estimate_unit')) {
      this.db.exec(
        "ALTER TABLE tasks ADD COLUMN estimate_unit TEXT NOT NULL DEFAULT 'hours' CHECK (estimate_unit IN ('hours','days','weeks'))"
      );
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS project_role_slots (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        slug TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        display_order INTEGER NOT NULL DEFAULT 0,
        is_default_slot INTEGER NOT NULL DEFAULT 0,
        is_sample_seed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (project_id, slug)
      );
      CREATE TABLE IF NOT EXISTS project_role_assignments (
        role_slot_id TEXT NOT NULL REFERENCES project_role_slots(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        member_id TEXT NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE,
        is_sample_seed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (role_slot_id, member_id)
      );
      CREATE TABLE IF NOT EXISTS project_phases (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        objective TEXT NOT NULL DEFAULT '',
        estimated_timespan TEXT NOT NULL DEFAULT '',
        start_date TEXT,
        target_date TEXT,
        priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('urgent','high','medium','low')),
        status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','blocked','completed')),
        display_order INTEGER NOT NULL DEFAULT 0,
        is_sample_seed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_phase_dependencies (
        phase_id TEXT NOT NULL REFERENCES project_phases(id) ON DELETE CASCADE,
        depends_on_phase_id TEXT NOT NULL REFERENCES project_phases(id) ON DELETE CASCADE,
        is_sample_seed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (phase_id, depends_on_phase_id),
        CHECK (phase_id <> depends_on_phase_id)
      );
      CREATE TABLE IF NOT EXISTS task_supporting_roles (
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        role_slot_id TEXT NOT NULL REFERENCES project_role_slots(id) ON DELETE CASCADE,
        is_sample_seed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (task_id, role_slot_id)
      );
      CREATE INDEX IF NOT EXISTS idx_role_slots_project ON project_role_slots(project_id, display_order);
      CREATE INDEX IF NOT EXISTS idx_role_assignments_project ON project_role_assignments(project_id);
      CREATE INDEX IF NOT EXISTS idx_role_assignments_member ON project_role_assignments(member_id);
      CREATE INDEX IF NOT EXISTS idx_phases_project ON project_phases(project_id, display_order);
      CREATE INDEX IF NOT EXISTS idx_tasks_phase ON tasks(phase_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_role_slot ON tasks(responsible_role_id);
    `);

    const now = new Date().toISOString();
    this.runInTransaction(() => {
      // Backfill onboarding state for existing workspaces without forcing repeat setup
      const workspaces = this.db.prepare('SELECT id, onboarding_completed_at FROM workspaces').all();
      for (const ws of workspaces) {
        const wsId = str(ws.id);
        const firstProj = this.db
          .prepare('SELECT id FROM projects WHERE workspace_id = ? ORDER BY created_at ASC LIMIT 1')
          .get(wsId);
        if (firstProj && !ws.onboarding_completed_at) {
          this.db
            .prepare(
              "UPDATE workspaces SET onboarding_step = 'completed', onboarding_completed_at = ?, onboarding_project_id = COALESCE(onboarding_project_id, ?) WHERE id = ?"
            )
            .run(now, str(firstProj.id), wsId);
        }
      }

      // Backfill default role slots and legacy role assignments for every existing project
      const projects = this.db.prepare('SELECT id, workspace_id, is_sample_seed FROM projects').all();
      for (const proj of projects) {
        const pid = str(proj.id);
        const wsId = str(proj.workspace_id);
        const isSample = Number(proj.is_sample_seed) === 1 ? 1 : 0;
        this.seedDefaultRoleSlotsSync(pid, wsId, isSample, now);

        const pms = this.db
          .prepare('SELECT pm.member_id, pm.project_role, pm.is_sample_seed, pm.created_at, wm.workspace_role FROM project_members pm JOIN workspace_members wm ON wm.id = pm.member_id WHERE pm.project_id = ?')
          .all(pid);
        for (const pm of pms) {
          const roleSlug = str(pm.project_role);
          // Preserve previously persisted assignments, but do not recreate delivery slots for viewers on startup.
          if (str(pm.workspace_role) === 'viewer' && roleSlug !== 'stakeholder') continue;
          const roleLabel =
            roleSlug === 'developer'
              ? 'Developer'
              : roleSlug === 'intern'
                ? 'Intern'
                : roleSlug === 'qa_lead'
                  ? 'QA Lead'
                  : roleSlug === 'reviewer'
                    ? 'Reviewer'
                    : roleSlug === 'stakeholder'
                      ? 'Stakeholder'
                      : roleSlug.replace(/_/g, ' ');
          let slot = this.db
            .prepare('SELECT id FROM project_role_slots WHERE project_id = ? AND slug = ?')
            .get(pid, roleSlug);
          if (!slot) {
            const slotId = crypto.randomUUID();
            this.db
              .prepare(`
                INSERT OR IGNORE INTO project_role_slots (
                  id, workspace_id, project_id, name, slug, description, display_order, is_default_slot, is_sample_seed, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, '', 10, 0, ?, ?, ?)
              `)
              .run(slotId, wsId, pid, roleLabel, roleSlug, Number(pm.is_sample_seed) === 1 ? 1 : 0, now, now);
            slot = this.db
              .prepare('SELECT id FROM project_role_slots WHERE project_id = ? AND slug = ?')
              .get(pid, roleSlug);
          }
          if (slot) {
            const slotName = str(this.db.prepare('SELECT name FROM project_role_slots WHERE id = ?').get(str(slot.id))?.name);
            if (!canAssignRoleSlotMember({ name: slotName }, str(pm.workspace_role) as WorkspaceRole)) continue;
            this.db
              .prepare(`
                INSERT OR IGNORE INTO project_role_assignments (role_slot_id, project_id, member_id, is_sample_seed, created_at)
                VALUES (?, ?, ?, ?, ?)
              `)
              .run(str(slot.id), pid, str(pm.member_id), Number(pm.is_sample_seed) === 1 ? 1 : 0, str(pm.created_at));
          }
        }
      }
    });
  }

  private seedDefaultRoleSlotsSync(projectId: string, workspaceId: string, isSampleSeed: number, now: string): void {
    const ins = this.db.prepare(`
      INSERT OR IGNORE INTO project_role_slots (
        id, workspace_id, project_id, name, slug, description, display_order, is_default_slot, is_sample_seed, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, '', ?, 1, ?, ?, ?)
    `);
    DEFAULT_ROLE_SLOTS.forEach((slot, idx) => {
      ins.run(crypto.randomUUID(), workspaceId, projectId, slot.name, slot.slug, idx, isSampleSeed, now, now);
    });
  }

  private ensureBaseWorkspaceAndAccount(): void {
    const seed = buildDemoSeedDataset();
    const baseAdmin = seed.members.find((m) => m.id === DEMO_IDS.leadDev) ?? seed.members[0]!;
    const now = new Date().toISOString();

    this.runInTransaction(() => {
      this.db
        .prepare('INSERT OR IGNORE INTO workspaces (id, name, slug, is_demo, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(
          seed.workspace.id,
          seed.workspace.name,
          seed.workspace.slug,
          seed.workspace.isDemo ? 1 : 0,
          seed.workspace.createdAt
        );

      this.db
        .prepare(`
          INSERT OR IGNORE INTO workspace_members (
            id, workspace_id, auth_user_id, email, display_name, title,
            workspace_role, availability_status, weekly_capacity_hours, availability_note,
            is_demo, is_sample_seed, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        `)
        .run(
          baseAdmin.id,
          baseAdmin.workspaceId,
          baseAdmin.authUserId,
          baseAdmin.email,
          baseAdmin.displayName,
          baseAdmin.title,
          baseAdmin.workspaceRole,
          baseAdmin.availabilityStatus,
          baseAdmin.weeklyCapacityHours,
          baseAdmin.availabilityNote,
          1,
          baseAdmin.createdAt,
          baseAdmin.updatedAt
        );

      this.db
        .prepare(
          'INSERT OR IGNORE INTO demo_seed_state (id, initialized_at, last_loaded_at, last_cleared_at) VALUES (1, ?, NULL, NULL)'
        )
        .run(now);
    });
  }

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private getChangeCount(result: unknown): number {
    if (result && typeof result === 'object' && 'changes' in result) {
      return Number((result as { changes?: number }).changes ?? 0);
    }
    return 0;
  }

  private countSampleRows(): DemoDataCounts {
    const count = (sql: string, ...params: unknown[]) => num(this.db.prepare(sql).get(...params)?.cnt);
    return {
      projects: count('SELECT COUNT(*) AS cnt FROM projects WHERE is_sample_seed = 1'),
      milestones: count('SELECT COUNT(*) AS cnt FROM milestones WHERE is_sample_seed = 1'),
      members: count('SELECT COUNT(*) AS cnt FROM workspace_members WHERE is_sample_seed = 1 AND id <> ?', DEMO_IDS.leadDev),
      projectMembers: count('SELECT COUNT(*) AS cnt FROM project_members WHERE is_sample_seed = 1'),
      tasks: count('SELECT COUNT(*) AS cnt FROM tasks WHERE is_sample_seed = 1'),
      dependencies: count('SELECT COUNT(*) AS cnt FROM task_dependencies WHERE is_sample_seed = 1'),
      links: count('SELECT COUNT(*) AS cnt FROM task_links WHERE is_sample_seed = 1'),
      checkins: count('SELECT COUNT(*) AS cnt FROM task_checkins WHERE is_sample_seed = 1'),
      activity: count('SELECT COUNT(*) AS cnt FROM activity_events WHERE is_sample_seed = 1'),
      invitations: count('SELECT COUNT(*) AS cnt FROM workspace_invitations WHERE is_sample_seed = 1'),
    };
  }

  private detectClearConflicts(fallbackAdminId: string): DemoClearConflicts {
    const count = (sql: string, ...params: unknown[]) => num(this.db.prepare(sql).get(...params)?.cnt);
    const sampleProjects = 'SELECT id FROM projects WHERE is_sample_seed = 1';
    const sampleTasks = 'SELECT id FROM tasks WHERE is_sample_seed = 1';
    const sampleMembers = 'SELECT id FROM workspace_members WHERE is_sample_seed = 1 AND id <> ?';
    const sampleRoles = 'SELECT id FROM project_role_slots WHERE is_sample_seed = 1';
    const samplePhases = 'SELECT id FROM project_phases WHERE is_sample_seed = 1';
    const sampleMilestones = 'SELECT id FROM milestones WHERE is_sample_seed = 1';

    const tasksInSampleProjects = count(
      `SELECT COUNT(*) AS cnt FROM tasks WHERE is_sample_seed = 0 AND project_id IN (${sampleProjects})`
    );
    const milestonesInSampleProjects = count(
      `SELECT COUNT(*) AS cnt FROM milestones WHERE is_sample_seed = 0 AND project_id IN (${sampleProjects})`
    );
    const membershipsInSampleProjects = count(
      `SELECT COUNT(*) AS cnt FROM project_members WHERE is_sample_seed = 0 AND project_id IN (${sampleProjects})`
    );
    const customRolesInSampleProjects = count(
      `SELECT COUNT(*) AS cnt FROM project_role_slots WHERE is_sample_seed = 0 AND project_id IN (${sampleProjects})`
    );
    const customPhasesInSampleProjects = count(
      `SELECT COUNT(*) AS cnt FROM project_phases WHERE is_sample_seed = 0 AND project_id IN (${sampleProjects})`
    );
    // Newer project structures and audit-bearing records also reference sample rows.
    // Every such record is protected from cascades and SET NULL attribution changes.
    const roleAssignmentsWithSampleRecords = count(
      `SELECT COUNT(*) AS cnt FROM project_role_assignments WHERE is_sample_seed = 0
        AND (project_id IN (${sampleProjects}) OR role_slot_id IN (${sampleRoles}) OR member_id IN (${sampleMembers}))`,
      fallbackAdminId
    );
    const phaseDependenciesWithSamplePhases = count(
      `SELECT COUNT(*) AS cnt FROM project_phase_dependencies WHERE is_sample_seed = 0
        AND (phase_id IN (${samplePhases}) OR depends_on_phase_id IN (${samplePhases}))`
    );
    const supportingRolesWithSampleRecords = count(
      `SELECT COUNT(*) AS cnt FROM task_supporting_roles WHERE is_sample_seed = 0
        AND (task_id IN (${sampleTasks}) OR role_slot_id IN (${sampleRoles}))`
    );
    const tasksWithSamplePlanningReferences = count(
      `SELECT COUNT(*) AS cnt FROM tasks WHERE is_sample_seed = 0
        AND (milestone_id IN (${sampleMilestones}) OR phase_id IN (${samplePhases}) OR responsible_role_id IN (${sampleRoles}))`
    );
    // Extension records are always user-created; there are no seeded extension requests.
    const extensionsWithSampleRecords = count(
      `SELECT COUNT(*) AS cnt FROM task_extension_requests
        WHERE task_id IN (${sampleTasks}) OR requester_id IN (${sampleMembers}) OR decided_by_id IN (${sampleMembers})`,
      fallbackAdminId, fallbackAdminId
    );
    const templatesWithSampleRecords = count(
      `SELECT COUNT(*) AS cnt FROM project_templates WHERE is_sample_seed = 0
        AND (source_project_id IN (${sampleProjects}) OR created_by_member_id IN (${sampleMembers}))`,
      fallbackAdminId
    );
    const canvasBoardsWithSampleRecords = count(
      `SELECT COUNT(*) AS cnt FROM canvas_boards WHERE
        task_id IN (${sampleTasks}) OR created_by IN (${sampleMembers}) OR updated_by IN (${sampleMembers})`,
      fallbackAdminId, fallbackAdminId
    );
    const canvasCommentsBySampleMembers = count(
      `SELECT COUNT(*) AS cnt FROM canvas_comments WHERE author_id IN (${sampleMembers})`,
      fallbackAdminId
    );
    const affectedCanvases = this.db.prepare(`
      SELECT b.id, b.title FROM canvas_boards b WHERE
        b.task_id IN (${sampleTasks}) OR b.created_by IN (${sampleMembers}) OR b.updated_by IN (${sampleMembers})
        OR b.id IN (SELECT board_id FROM canvas_comments WHERE author_id IN (${sampleMembers}))
      ORDER BY b.title LIMIT 8
    `).all(fallbackAdminId, fallbackAdminId, fallbackAdminId).map(r => ({ id: str(r.id), title: str(r.title) }));
    const linksOnSampleTasks = count(
      `SELECT COUNT(*) AS cnt FROM task_links WHERE is_sample_seed = 0 AND task_id IN (${sampleTasks})`
    );
    const checkinsOnSampleTasks = count(
      `SELECT COUNT(*) AS cnt FROM task_checkins WHERE is_sample_seed = 0 AND task_id IN (${sampleTasks})`
    );
    const dependenciesWithSampleTasks = count(
      `SELECT COUNT(*) AS cnt FROM task_dependencies
       WHERE is_sample_seed = 0
         AND (task_id IN (${sampleTasks}) OR depends_on_task_id IN (${sampleTasks}))`
    );
    const supportersOnSampleTasks = count(
      `SELECT COUNT(*) AS cnt FROM task_supporters WHERE is_sample_seed = 0 AND task_id IN (${sampleTasks})`
    );
    const activityOnSampleRecords = count(
      `SELECT COUNT(*) AS cnt FROM activity_events
       WHERE is_sample_seed = 0
         AND (project_id IN (${sampleProjects}) OR task_id IN (${sampleTasks}))`
    );

    const authoredActivity = count(
      `SELECT COUNT(*) AS cnt FROM activity_events WHERE is_sample_seed = 0 AND actor_member_id IN (${sampleMembers})`,
      fallbackAdminId
    );
    const authoredLinks = count(
      `SELECT COUNT(*) AS cnt FROM task_links WHERE is_sample_seed = 0 AND added_by_member_id IN (${sampleMembers})`,
      fallbackAdminId
    );
    const authoredCheckins = count(
      `SELECT COUNT(*) AS cnt FROM task_checkins WHERE is_sample_seed = 0 AND author_member_id IN (${sampleMembers})`,
      fallbackAdminId
    );
    const authoredInvites = count(
      `SELECT COUNT(*) AS cnt FROM workspace_invitations WHERE is_sample_seed = 0 AND invited_by_member_id IN (${sampleMembers})`,
      fallbackAdminId
    );
    const authoredBySampleMembers = authoredActivity + authoredLinks + authoredCheckins + authoredInvites;

    const assignedUserTasks = count(
      `SELECT COUNT(*) AS cnt FROM tasks
       WHERE is_sample_seed = 0
         AND (
           primary_owner_id IN (${sampleMembers})
           OR reviewer_id IN (${sampleMembers})
           OR qa_owner_id IN (${sampleMembers})
           OR blocker_owner_id IN (${sampleMembers})
         )`,
      fallbackAdminId,
      fallbackAdminId,
      fallbackAdminId,
      fallbackAdminId
    );
    const assignedUserMemberships = count(
      `SELECT COUNT(*) AS cnt FROM project_members
       WHERE is_sample_seed = 0
         AND project_id NOT IN (${sampleProjects})
         AND member_id IN (${sampleMembers})`,
      fallbackAdminId
    );
    const assignedUserSupporters = count(
      `SELECT COUNT(*) AS cnt FROM task_supporters
       WHERE is_sample_seed = 0
         AND task_id NOT IN (${sampleTasks})
         AND member_id IN (${sampleMembers})`,
      fallbackAdminId
    );
    const assignedToSampleMembers = assignedUserTasks + assignedUserMemberships + assignedUserSupporters;

    const affectedTasks = this.db.prepare(`
      SELECT t.id, t.project_id, t.key FROM tasks t
      WHERE (t.is_sample_seed = 0 AND (
          t.project_id IN (${sampleProjects}) OR
          t.primary_owner_id IN (${sampleMembers}) OR t.reviewer_id IN (${sampleMembers}) OR
          t.qa_owner_id IN (${sampleMembers}) OR t.blocker_owner_id IN (${sampleMembers}) OR
          t.milestone_id IN (${sampleMilestones}) OR t.phase_id IN (${samplePhases}) OR
          t.responsible_role_id IN (${sampleRoles})
        )) OR t.id IN (
          SELECT task_id FROM task_supporters WHERE is_sample_seed = 0
            AND (task_id IN (${sampleTasks}) OR member_id IN (${sampleMembers}))
          UNION SELECT task_id FROM task_dependencies WHERE is_sample_seed = 0
            AND (task_id IN (${sampleTasks}) OR depends_on_task_id IN (${sampleTasks}))
          UNION SELECT task_id FROM task_supporting_roles WHERE is_sample_seed = 0
            AND (task_id IN (${sampleTasks}) OR role_slot_id IN (${sampleRoles}))
          UNION SELECT task_id FROM task_links WHERE is_sample_seed = 0 AND task_id IN (${sampleTasks})
          UNION SELECT task_id FROM task_checkins WHERE is_sample_seed = 0 AND task_id IN (${sampleTasks})
          UNION SELECT task_id FROM task_extension_requests WHERE
            task_id IN (${sampleTasks}) OR requester_id IN (${sampleMembers}) OR decided_by_id IN (${sampleMembers})
        )
      ORDER BY t.key LIMIT 8
    `).all(fallbackAdminId, fallbackAdminId, fallbackAdminId, fallbackAdminId, fallbackAdminId, fallbackAdminId, fallbackAdminId)
      .map(r => ({ id: str(r.id), projectId: str(r.project_id), key: str(r.key) }));
    const affectedProjects = this.db.prepare(`
      SELECT p.id, p.key, p.name FROM projects p WHERE p.id IN (
        SELECT project_id FROM tasks WHERE is_sample_seed = 0 AND project_id IN (${sampleProjects})
        UNION SELECT project_id FROM milestones WHERE is_sample_seed = 0 AND project_id IN (${sampleProjects})
        UNION SELECT project_id FROM project_phases WHERE is_sample_seed = 0 AND project_id IN (${sampleProjects})
        UNION SELECT project_id FROM project_role_slots WHERE is_sample_seed = 0 AND project_id IN (${sampleProjects})
        UNION SELECT project_id FROM project_members WHERE is_sample_seed = 0
          AND (project_id IN (${sampleProjects}) OR member_id IN (${sampleMembers}))
        UNION SELECT project_id FROM project_role_assignments WHERE is_sample_seed = 0
          AND (project_id IN (${sampleProjects}) OR role_slot_id IN (${sampleRoles}) OR member_id IN (${sampleMembers}))
      ) ORDER BY p.key LIMIT 8
    `).all(fallbackAdminId, fallbackAdminId).map(r => ({ id: str(r.id), key: str(r.key), name: str(r.name) }));

    const examples: string[] = [];
    const pushExample = (text: string) => {
      if (examples.length < 8) examples.push(text);
    };

    if (tasksInSampleProjects > 0) {
      const rows = this.db
        .prepare(
          `SELECT t.key, p.key AS project_key FROM tasks t JOIN projects p ON p.id = t.project_id
           WHERE t.is_sample_seed = 0 AND t.project_id IN (${sampleProjects}) LIMIT 3`
        )
        .all();
      for (const r of rows) pushExample(`Task ${str(r.key)} belongs to sample project ${str(r.project_key)}`);
    }
    if (milestonesInSampleProjects > 0) {
      const rows = this.db
        .prepare(
          `SELECT m.title, p.key AS project_key FROM milestones m JOIN projects p ON p.id = m.project_id
           WHERE m.is_sample_seed = 0 AND m.project_id IN (${sampleProjects}) LIMIT 2`
        )
        .all();
      for (const r of rows) pushExample(`Milestone "${str(r.title)}" belongs to sample project ${str(r.project_key)}`);
    }
    if (linksOnSampleTasks > 0) pushExample(`${linksOnSampleTasks} user-created evidence link(s) on sample task(s)`);
    if (checkinsOnSampleTasks > 0) pushExample(`${checkinsOnSampleTasks} user-created progress check-in(s) on sample task(s)`);
    if (dependenciesWithSampleTasks > 0) pushExample(`${dependenciesWithSampleTasks} user-created dependency edge(s) reference sample task(s)`);
    if (membershipsInSampleProjects > 0) pushExample(`${membershipsInSampleProjects} user-created member assignment(s) in sample project(s)`);
    if (customRolesInSampleProjects > 0) pushExample(`${customRolesInSampleProjects} user-created custom role slot(s) in sample project(s)`);
    if (customPhasesInSampleProjects > 0) pushExample(`${customPhasesInSampleProjects} user-created roadmap phase(s) in sample project(s)`);
    if (supportersOnSampleTasks > 0) pushExample(`${supportersOnSampleTasks} user-created supporter assignment(s) on sample task(s)`);
    if (activityOnSampleRecords > 0) pushExample(`${activityOnSampleRecords} user-created activity event(s) on sample project(s) or task(s)`);
    if (authoredBySampleMembers > 0) {
      pushExample(`${authoredBySampleMembers} user-created record(s) authored by sample member(s) (history is preserved, never rewritten)`);
    }
    if (assignedToSampleMembers > 0) {
      pushExample(`${assignedToSampleMembers} user-created task or project assignment(s) reference sample member(s)`);
    }

    const hasConflicts =
      tasksInSampleProjects > 0 ||
      milestonesInSampleProjects > 0 ||
      membershipsInSampleProjects > 0 ||
      customRolesInSampleProjects > 0 ||
      customPhasesInSampleProjects > 0 ||
      linksOnSampleTasks > 0 ||
      checkinsOnSampleTasks > 0 ||
      dependenciesWithSampleTasks > 0 ||
      supportersOnSampleTasks > 0 ||
      activityOnSampleRecords > 0 ||
      authoredBySampleMembers > 0 ||
      assignedToSampleMembers > 0 ||
      roleAssignmentsWithSampleRecords > 0 || phaseDependenciesWithSamplePhases > 0 ||
      supportingRolesWithSampleRecords > 0 || tasksWithSamplePlanningReferences > 0 ||
      extensionsWithSampleRecords > 0 || templatesWithSampleRecords > 0 ||
      canvasBoardsWithSampleRecords > 0 || canvasCommentsBySampleMembers > 0;

    return {
      hasConflicts,
      tasksInSampleProjects,
      milestonesInSampleProjects,
      membershipsInSampleProjects,
      customRolesInSampleProjects,
      customPhasesInSampleProjects,
      roleAssignmentsWithSampleRecords,
      phaseDependenciesWithSamplePhases,
      supportingRolesWithSampleRecords,
      tasksWithSamplePlanningReferences,
      extensionsWithSampleRecords,
      templatesWithSampleRecords,
      canvasBoardsWithSampleRecords,
      canvasCommentsBySampleMembers,
      affectedCanvases,
      affectedTasks,
      affectedProjects,
      linksOnSampleTasks,
      checkinsOnSampleTasks,
      dependenciesWithSampleTasks,
      supportersOnSampleTasks,
      activityOnSampleRecords,
      authoredBySampleMembers,
      assignedToSampleMembers,
      examples,
    };
  }

  private resolveApprovalAssigneeSync(projectId: string, memberId: string): ApprovalAssigneeInfo | null {
    const row = this.db
      .prepare('SELECT id, display_name, workspace_role FROM workspace_members WHERE id = ?')
      .get(memberId);
    if (!row) return null;
    const projectRole = this.getProjectRoleSync(projectId, memberId);
    return {
      id: str(row.id),
      displayName: str(row.display_name),
      workspaceRole: str(row.workspace_role) as WorkspaceRole,
      projectRole,
    };
  }

  private getTaskSupporterIdsSync(taskId: string): string[] {
    return this.db
      .prepare('SELECT member_id FROM task_supporters WHERE task_id = ?')
      .all(taskId)
      .map((r) => str(r.member_id));
  }

  private exists(table: string, id: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id));
  }

  private insertSampleSeedRows(): DemoDataCounts {
    const seed = buildDemoSeedDataset();
    const inserted: DemoDataCounts = {
      projects: 0,
      milestones: 0,
      members: 0,
      projectMembers: 0,
      tasks: 0,
      dependencies: 0,
      links: 0,
      checkins: 0,
      activity: 0,
      invitations: 0,
    };

    const now = new Date().toISOString();
    this.runInTransaction(() => {
      this.db
        .prepare('INSERT OR IGNORE INTO workspaces (id, name, slug, is_demo, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(
          seed.workspace.id,
          seed.workspace.name,
          seed.workspace.slug,
          seed.workspace.isDemo ? 1 : 0,
          seed.workspace.createdAt
        );

      const insMember = this.db.prepare(`
        INSERT OR IGNORE INTO workspace_members (
          id, workspace_id, auth_user_id, email, display_name, title,
          workspace_role, availability_status, weekly_capacity_hours, availability_note,
          is_demo, is_sample_seed, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const m of seed.members) {
        const isBase = m.id === DEMO_IDS.leadDev;
        const res = insMember.run(
          m.id,
          m.workspaceId,
          m.authUserId,
          m.email,
          m.displayName,
          m.title,
          m.workspaceRole,
          m.availabilityStatus,
          m.weeklyCapacityHours,
          m.availabilityNote,
          m.isDemo ? 1 : 0,
          isBase ? 0 : 1,
          m.createdAt,
          m.updatedAt
        );
        if (!isBase) inserted.members += this.getChangeCount(res);
      }

      const insInvite = this.db.prepare(`
        INSERT OR IGNORE INTO workspace_invitations (
          id, workspace_id, email, workspace_role, status, invited_by_member_id,
          is_demo, is_sample_seed, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `);
      for (const inv of seed.invitations) {
        const invitedBy = this.exists('workspace_members', inv.invitedByMemberId)
          ? inv.invitedByMemberId
          : DEMO_IDS.leadDev;
        const emailAlreadyMember = this.db
          .prepare('SELECT 1 FROM workspace_members WHERE workspace_id = ? AND email = ?')
          .get(inv.workspaceId, inv.email);
        if (!emailAlreadyMember) {
          inserted.invitations += this.getChangeCount(
            insInvite.run(
              inv.id,
              inv.workspaceId,
              inv.email,
              inv.workspaceRole,
              inv.status,
              invitedBy,
              inv.isDemo ? 1 : 0,
              inv.createdAt,
              inv.updatedAt
            )
          );
        }
      }

      const insProject = this.db.prepare(`
        INSERT OR IGNORE INTO projects (
          id, workspace_id, key, name, summary, status, target_date,
          lifecycle_stage, setup_step, setup_completed_at, require_review_evidence,
          is_demo, is_sample_seed, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'launch', ?, 0, ?, 1, ?, ?)
      `);
      for (const p of seed.projects) {
        const seededStage: ProjectLifecycleStage = p.status === 'completed' ? 'completed' : 'active';
        inserted.projects += this.getChangeCount(
          insProject.run(
            p.id,
            p.workspaceId,
            p.key,
            p.name,
            p.summary,
            p.status,
            p.targetDate,
            seededStage,
            p.updatedAt,
            p.isDemo ? 1 : 0,
            p.createdAt,
            p.updatedAt
          )
        );
      }

      const insPM = this.db.prepare(`
        INSERT OR IGNORE INTO project_members (project_id, member_id, project_role, is_sample_seed, created_at)
        VALUES (?, ?, ?, 1, ?)
      `);
      for (const pm of seed.projectMembers) {
        if (this.exists('projects', pm.projectId) && this.exists('workspace_members', pm.memberId)) {
          const currentRole = str(this.db.prepare('SELECT workspace_role FROM workspace_members WHERE id = ?').get(pm.memberId)?.workspace_role);
          if (currentRole === 'viewer' && pm.projectRole !== 'stakeholder') continue;
          inserted.projectMembers += this.getChangeCount(
            insPM.run(pm.projectId, pm.memberId, pm.projectRole, pm.createdAt)
          );
        }
      }

      const insMilestone = this.db.prepare(`
        INSERT OR IGNORE INTO milestones (id, project_id, title, description, target_date, status, is_sample_seed, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
      `);
      for (const ms of seed.milestones) {
        if (this.exists('projects', ms.projectId)) {
          inserted.milestones += this.getChangeCount(
            insMilestone.run(ms.id, ms.projectId, ms.title, ms.description, ms.targetDate, ms.status, ms.createdAt, ms.updatedAt)
          );
        }
      }

      const insTask = this.db.prepare(`
        INSERT OR IGNORE INTO tasks (
          id, workspace_id, project_id, key, milestone_id, title, description,
          acceptance_criteria, status, priority, primary_owner_id, reviewer_id, qa_owner_id,
          estimated_hours, due_date, is_blocked, blocker_reason, blocker_owner_id,
          blocker_next_action, blocked_since, status_changed_at, completed_at, is_demo,
          is_sample_seed, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `);
      for (const t of seed.tasks) {
        if (!this.exists('projects', t.projectId)) continue;
        const msId = t.milestoneId && this.exists('milestones', t.milestoneId) ? t.milestoneId : null;
        const ownerId = t.primaryOwnerId && this.exists('workspace_members', t.primaryOwnerId) ? t.primaryOwnerId : null;
        const revId = t.reviewerId && this.exists('workspace_members', t.reviewerId) ? t.reviewerId : null;
        const qaId = t.qaOwnerId && this.exists('workspace_members', t.qaOwnerId) ? t.qaOwnerId : null;
        const blkOwnerId = t.blockerOwnerId && this.exists('workspace_members', t.blockerOwnerId) ? t.blockerOwnerId : null;

        inserted.tasks += this.getChangeCount(
          insTask.run(
            t.id,
            t.workspaceId,
            t.projectId,
            t.key,
            msId,
            t.title,
            t.description,
            t.acceptanceCriteria,
            t.status,
            t.priority,
            ownerId,
            revId,
            qaId,
            t.estimatedHours,
            t.dueDate,
            t.isBlocked ? 1 : 0,
            t.blockerReason,
            blkOwnerId,
            t.blockerNextAction,
            t.blockedSince,
            t.statusChangedAt,
            t.completedAt,
            t.isDemo ? 1 : 0,
            t.createdAt,
            t.updatedAt
          )
        );
      }

      const insSup = this.db.prepare(
        'INSERT OR IGNORE INTO task_supporters (task_id, member_id, is_sample_seed, created_at) VALUES (?, ?, 1, ?)'
      );
      for (const s of seed.supporters) {
        if (this.exists('tasks', s.taskId) && this.exists('workspace_members', s.memberId)) {
          insSup.run(s.taskId, s.memberId, s.createdAt);
        }
      }

      const insDep = this.db.prepare(
        'INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_task_id, is_sample_seed, created_at) VALUES (?, ?, 1, ?)'
      );
      for (const d of seed.dependencies) {
        if (this.exists('tasks', d.taskId) && this.exists('tasks', d.dependsOnTaskId)) {
          inserted.dependencies += this.getChangeCount(insDep.run(d.taskId, d.dependsOnTaskId, d.createdAt));
        }
      }

      const insLink = this.db.prepare(`
        INSERT OR IGNORE INTO task_links (id, task_id, kind, label, url, added_by_member_id, is_sample_seed, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      `);
      for (const l of seed.links) {
        if (this.exists('tasks', l.taskId)) {
          const addedBy = this.exists('workspace_members', l.addedByMemberId) ? l.addedByMemberId : DEMO_IDS.leadDev;
          inserted.links += this.getChangeCount(insLink.run(l.id, l.taskId, l.kind, l.label, l.url, addedBy, l.createdAt));
        }
      }

      const insCheckin = this.db.prepare(`
        INSERT OR IGNORE INTO task_checkins (id, task_id, author_member_id, summary, next_action, evidence_url, flagged_blocker, is_sample_seed, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
      `);
      for (const c of seed.checkins) {
        if (this.exists('tasks', c.taskId)) {
          const authorId = this.exists('workspace_members', c.authorMemberId) ? c.authorMemberId : DEMO_IDS.leadDev;
          inserted.checkins += this.getChangeCount(
            insCheckin.run(
              c.id,
              c.taskId,
              authorId,
              c.summary,
              c.nextAction,
              c.evidenceUrl,
              c.flaggedBlocker ? 1 : 0,
              c.createdAt
            )
          );
        }
      }

      const insAct = this.db.prepare(`
        INSERT OR IGNORE INTO activity_events (id, workspace_id, project_id, task_id, actor_member_id, action, summary, metadata, is_sample_seed, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      `);
      for (const a of seed.activity) {
        const actorId = this.exists('workspace_members', a.actorMemberId) ? a.actorMemberId : DEMO_IDS.leadDev;
        const projId = a.projectId && this.exists('projects', a.projectId) ? a.projectId : null;
        const taskId = a.taskId && this.exists('tasks', a.taskId) ? a.taskId : null;
        inserted.activity += this.getChangeCount(
          insAct.run(
            a.id,
            a.workspaceId,
            projId,
            taskId,
            actorId,
            a.action,
            a.summary,
            JSON.stringify(a.metadata),
            a.createdAt
          )
        );
      }

      this.db
        .prepare(
          'INSERT INTO demo_seed_state (id, initialized_at, last_loaded_at, last_cleared_at) VALUES (1, ?, ?, NULL) ON CONFLICT(id) DO UPDATE SET last_loaded_at = excluded.last_loaded_at'
        )
        .run(now, now);

      // Seed default role slots and legacy assignments for sample projects
      for (const p of seed.projects) {
        if (!this.exists('projects', p.id)) continue;
        this.seedDefaultRoleSlotsSync(p.id, p.workspaceId, 1, now);
        const pms = seed.projectMembers.filter((pm) => pm.projectId === p.id);
        for (const pm of pms) {
          if (!this.exists('workspace_members', pm.memberId)) continue;
          let slot = this.db
            .prepare('SELECT id FROM project_role_slots WHERE project_id = ? AND slug = ?')
            .get(p.id, pm.projectRole);
          if (!slot) {
            const label =
              pm.projectRole === 'developer'
                ? 'Developer'
                : pm.projectRole === 'intern'
                  ? 'Intern'
                  : pm.projectRole === 'qa_lead'
                    ? 'QA Lead'
                    : pm.projectRole === 'reviewer'
                      ? 'Reviewer'
                      : pm.projectRole === 'stakeholder'
                        ? 'Stakeholder'
                        : pm.projectRole.replace(/_/g, ' ');
            this.db
              .prepare(`
                INSERT OR IGNORE INTO project_role_slots (
                  id, workspace_id, project_id, name, slug, description, display_order, is_default_slot, is_sample_seed, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, '', 10, 0, 1, ?, ?)
              `)
              .run(crypto.randomUUID(), p.workspaceId, p.id, label, pm.projectRole, now, now);
            slot = this.db
              .prepare('SELECT id FROM project_role_slots WHERE project_id = ? AND slug = ?')
              .get(p.id, pm.projectRole);
          }
          if (slot) {
            const roleName = str(this.db.prepare('SELECT name FROM project_role_slots WHERE id = ?').get(str(slot.id))?.name);
            const currentRole = str(this.db.prepare('SELECT workspace_role FROM workspace_members WHERE id = ?').get(pm.memberId)?.workspace_role) as WorkspaceRole;
            if (!canAssignRoleSlotMember({ name: roleName }, currentRole)) continue;
            this.db
              .prepare(`
                INSERT OR IGNORE INTO project_role_assignments (role_slot_id, project_id, member_id, is_sample_seed, created_at)
                VALUES (?, ?, ?, 1, ?)
              `)
              .run(str(slot.id), p.id, pm.memberId, pm.createdAt);
          }
        }
      }

      // Mark workspace setup complete when sample projects exist
      const firstProj = seed.projects[0];
      if (firstProj && this.exists('projects', firstProj.id)) {
        this.db
          .prepare(
            "UPDATE workspaces SET onboarding_step = 'completed', onboarding_completed_at = COALESCE(onboarding_completed_at, ?), onboarding_project_id = COALESCE(onboarding_project_id, ?) WHERE id = ?"
          )
          .run(now, firstProj.id, seed.workspace.id);
      }
    });

    return inserted;
  }

  private recordActivity(params: {
    workspaceId: string;
    projectId?: string | null;
    taskId?: string | null;
    actorMemberId: string;
    action: ActivityAction;
    summary: string;
    metadata?: Record<string, string | number | boolean | null>;
  }): void {
    this.db
      .prepare(`
        INSERT INTO activity_events (id, workspace_id, project_id, task_id, actor_member_id, action, summary, metadata, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        crypto.randomUUID(),
        params.workspaceId,
        params.projectId ?? null,
        params.taskId ?? null,
        params.actorMemberId,
        params.action,
        params.summary,
        JSON.stringify(params.metadata ?? {}),
        new Date().toISOString()
      );
  }

  private requireWorkspaceSync(): Workspace {
    const row = this.db.prepare('SELECT * FROM workspaces LIMIT 1').get();
    if (!row) {
      throw new AppError(500, 'WORKSPACE_MISSING', 'No workspace record found in local database.');
    }
    return mapWorkspace(row);
  }

  private loadProjectMembersMap(): Map<string, Map<string, ProjectRole>> {
    const rows = this.db.prepare('SELECT project_id, member_id, project_role FROM project_members').all();
    const map = new Map<string, Map<string, ProjectRole>>();
    for (const r of rows) {
      const pid = str(r.project_id);
      let inner = map.get(pid);
      if (!inner) {
        inner = new Map<string, ProjectRole>();
        map.set(pid, inner);
      }
      inner.set(str(r.member_id), str(r.project_role) as ProjectRole);
    }
    return map;
  }

  private loadSupportersMap(): {
    byTask: Map<string, string[]>;
    byMember: Map<string, Set<string>>;
  } {
    const rows = this.db.prepare('SELECT task_id, member_id FROM task_supporters').all();
    const byTask = new Map<string, string[]>();
    const byMember = new Map<string, Set<string>>();
    for (const r of rows) {
      const tid = str(r.task_id);
      const mid = str(r.member_id);
      const list = byTask.get(tid) ?? [];
      list.push(mid);
      byTask.set(tid, list);
      let set = byMember.get(mid);
      if (!set) {
        set = new Set<string>();
        byMember.set(mid, set);
      }
      set.add(tid);
    }
    return { byTask, byMember };
  }

  private loadDependencies(): Array<{ taskId: string; dependsOnTaskId: string }> {
    return this.db
      .prepare('SELECT task_id, depends_on_task_id FROM task_dependencies')
      .all()
      .map((r) => ({ taskId: str(r.task_id), dependsOnTaskId: str(r.depends_on_task_id) }));
  }

  private loadLinkCounts(): Map<string, number> {
    const rows = this.db.prepare('SELECT task_id, COUNT(*) AS cnt FROM task_links GROUP BY task_id').all();
    const map = new Map<string, number>();
    for (const r of rows) map.set(str(r.task_id), num(r.cnt));
    return map;
  }

  private ensureGuidedExecutionSchemaMigrations(): void {
    const pCols = this.db.prepare('PRAGMA table_info(projects)').all();
    const isLegacyLifecycleSchema = !pCols.some((c) => str(c.name) === 'lifecycle_stage');
    if (isLegacyLifecycleSchema) {
      this.db.exec(
        "ALTER TABLE projects ADD COLUMN lifecycle_stage TEXT NOT NULL DEFAULT 'planning' CHECK (lifecycle_stage IN ('planning','ready_to_launch','active','completed'))"
      );
    }
    if (!pCols.some((c) => str(c.name) === 'setup_step')) {
      this.db.exec(
        "ALTER TABLE projects ADD COLUMN setup_step TEXT NOT NULL DEFAULT 'details' CHECK (setup_step IN ('details','responsibilities','phases','tasks','readiness','launch'))"
      );
    }
    if (!pCols.some((c) => str(c.name) === 'setup_completed_at')) {
      this.db.exec('ALTER TABLE projects ADD COLUMN setup_completed_at TEXT');
    }
    if (!pCols.some((c) => str(c.name) === 'require_review_evidence')) {
      this.db.exec('ALTER TABLE projects ADD COLUMN require_review_evidence INTEGER NOT NULL DEFAULT 0');
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS project_templates (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        source_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        plan_json TEXT NOT NULL,
        created_by_member_id TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        is_sample_seed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_project_templates_workspace ON project_templates(workspace_id, created_at DESC);
    `);

    // Safe backfill for existing projects that already contain tasks or are completed/archived
    const now = new Date().toISOString();
    const projects = isLegacyLifecycleSchema
      ? this.db.prepare('SELECT id, status, setup_completed_at, updated_at, created_at FROM projects').all()
      : [];
    for (const p of projects) {
      if (optStr(p.setup_completed_at)) continue;
      const pid = str(p.id);
      const st = str(p.status);
      const taskCnt = num(this.db.prepare('SELECT COUNT(*) AS cnt FROM tasks WHERE project_id = ?').get(pid)?.cnt);
      if (taskCnt > 0 || st === 'completed' || st === 'archived') {
        const stage: ProjectLifecycleStage = st === 'completed' ? 'completed' : 'active';
        const doneAt = optStr(p.updated_at) ?? optStr(p.created_at) ?? now;
        this.db
          .prepare("UPDATE projects SET lifecycle_stage = ?, setup_step = 'launch', setup_completed_at = ? WHERE id = ?")
          .run(stage, doneAt, pid);
      }
    }

    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS projects_launch_insert_integrity
      BEFORE INSERT ON projects
      WHEN NEW.is_sample_seed = 0 AND (
        NEW.lifecycle_stage <> 'planning' OR NEW.setup_completed_at IS NOT NULL OR NEW.status = 'completed'
      )
      BEGIN
        SELECT RAISE(ABORT, 'New projects must start in Planning.');
      END;

      DROP TRIGGER IF EXISTS projects_launch_update_integrity;
      CREATE TRIGGER projects_launch_update_integrity
      BEFORE UPDATE OF lifecycle_stage, setup_completed_at, status ON projects
      WHEN OLD.lifecycle_stage IN ('planning', 'ready_to_launch')
        AND (NEW.lifecycle_stage <> 'planning' OR NEW.setup_completed_at IS NOT NULL OR NEW.status = 'completed')
        AND (NEW.lifecycle_stage <> OLD.lifecycle_stage OR NEW.setup_completed_at IS NOT OLD.setup_completed_at OR NEW.status = 'completed')
      BEGIN
        SELECT CASE WHEN NEW.lifecycle_stage IN ('active', 'completed')
          AND (NEW.setup_completed_at IS NULL OR NEW.setup_step <> 'launch')
          THEN RAISE(ABORT, 'Launch must record completed setup.') END;
        SELECT CASE WHEN NEW.lifecycle_stage IN ('planning', 'ready_to_launch') AND NEW.setup_completed_at IS NOT NULL
          THEN RAISE(ABORT, 'Planning projects cannot have a completed setup.') END;
        SELECT CASE WHEN (NEW.status = 'completed') <> (NEW.lifecycle_stage = 'completed')
          THEN RAISE(ABORT, 'Project completion requires completed lifecycle and status.') END;
        SELECT CASE WHEN length(trim(NEW.name)) < 2 OR length(trim(NEW.summary)) < 4
          THEN RAISE(ABORT, 'Define project name and objective before launching.') END;
        SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM tasks WHERE project_id = NEW.id)
          THEN RAISE(ABORT, 'Plan at least one task before launching.') END;
        SELECT CASE WHEN NOT EXISTS (
          SELECT 1 FROM project_role_assignments a JOIN project_role_slots s ON s.id = a.role_slot_id JOIN workspace_members m ON m.id = a.member_id
          WHERE a.project_id = NEW.id AND s.project_id = NEW.id AND m.workspace_role <> 'viewer' AND lower(trim(s.name)) NOT IN ('stakeholder','observer','read-only observer','read only observer','readonly observer','read_only_observer','readonly_observer')
        ) OR EXISTS (
          SELECT 1 FROM tasks t WHERE t.project_id = NEW.id AND t.status <> 'done' AND t.responsible_role_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM project_role_assignments a JOIN project_role_slots s ON s.id = a.role_slot_id JOIN workspace_members m ON m.id = a.member_id WHERE a.project_id = NEW.id AND a.role_slot_id = t.responsible_role_id AND m.workspace_role <> 'viewer' AND lower(trim(s.name)) NOT IN ('stakeholder','observer','read-only observer','read only observer','readonly observer','read_only_observer','readonly_observer'))
        ) THEN RAISE(ABORT, 'Staff project roles before launching.') END;
        SELECT CASE WHEN EXISTS (
          SELECT 1 FROM tasks WHERE project_id = NEW.id AND status <> 'done' AND primary_owner_id IS NULL
        ) THEN RAISE(ABORT, 'Assign all open task owners before launching.') END;
        SELECT CASE WHEN EXISTS (
          SELECT 1 FROM tasks WHERE project_id = NEW.id AND status <> 'done'
          AND (reviewer_id IS NULL OR qa_owner_id IS NULL OR reviewer_id = qa_owner_id
            OR primary_owner_id = reviewer_id OR primary_owner_id = qa_owner_id)
        ) THEN RAISE(ABORT, 'Assign independent Review and QA owners before launching.') END;
      END;

      CREATE TRIGGER IF NOT EXISTS project_role_assignments_eligible_insert
      BEFORE INSERT ON project_role_assignments
      WHEN EXISTS (SELECT 1 FROM workspace_members m JOIN project_role_slots s ON s.id = NEW.role_slot_id WHERE m.id = NEW.member_id AND m.workspace_role = 'viewer' AND lower(trim(s.name)) NOT IN ('stakeholder','observer','read-only observer','read only observer','readonly observer','read_only_observer','readonly_observer'))
      BEGIN
        SELECT RAISE(ABORT, 'Read-only viewers can only be assigned to Stakeholder or Observer roles.');
      END;
      CREATE TRIGGER IF NOT EXISTS project_role_assignments_eligible_update
      BEFORE UPDATE OF member_id, role_slot_id, project_id ON project_role_assignments
      WHEN (NEW.member_id <> OLD.member_id OR NEW.role_slot_id <> OLD.role_slot_id OR NEW.project_id <> OLD.project_id) AND EXISTS (SELECT 1 FROM workspace_members m JOIN project_role_slots s ON s.id = NEW.role_slot_id WHERE m.id = NEW.member_id AND m.workspace_role = 'viewer' AND lower(trim(s.name)) NOT IN ('stakeholder','observer','read-only observer','read only observer','readonly observer','read_only_observer','readonly_observer'))
      BEGIN
        SELECT RAISE(ABORT, 'Read-only viewers can only be assigned to Stakeholder or Observer roles.');
      END;
      CREATE TRIGGER IF NOT EXISTS project_members_eligible_insert
      BEFORE INSERT ON project_members
      WHEN NEW.project_role <> 'stakeholder' AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.id = NEW.member_id AND m.workspace_role = 'viewer')
      BEGIN
        SELECT RAISE(ABORT, 'Read-only viewers must be Stakeholders.');
      END;
      CREATE TRIGGER IF NOT EXISTS project_members_eligible_update
      BEFORE UPDATE OF member_id, project_role, project_id ON project_members
      WHEN (NEW.member_id <> OLD.member_id OR NEW.project_role <> OLD.project_role OR NEW.project_id <> OLD.project_id) AND NEW.project_role <> 'stakeholder' AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.id = NEW.member_id AND m.workspace_role = 'viewer')
      BEGIN
        SELECT RAISE(ABORT, 'Read-only viewers must be Stakeholders.');
      END;
      CREATE TRIGGER IF NOT EXISTS project_role_slots_eligible_rename
      BEFORE UPDATE OF name ON project_role_slots
      WHEN lower(trim(OLD.name)) IN ('stakeholder','observer','read-only observer','read only observer','readonly observer','read_only_observer','readonly_observer') AND lower(trim(NEW.name)) NOT IN ('stakeholder','observer','read-only observer','read only observer','readonly observer','read_only_observer','readonly_observer') AND EXISTS (SELECT 1 FROM project_role_assignments a JOIN workspace_members m ON m.id = a.member_id WHERE a.role_slot_id = NEW.id AND m.workspace_role = 'viewer')
      BEGIN
        SELECT RAISE(ABORT, 'Remove read-only viewers before renaming this observer role to a delivery role.');
      END;

      CREATE TRIGGER IF NOT EXISTS projects_launched_lifecycle_integrity
      BEFORE UPDATE OF lifecycle_stage, setup_completed_at ON projects
      WHEN OLD.lifecycle_stage IN ('active', 'completed')
      BEGIN
        SELECT CASE WHEN NEW.lifecycle_stage IN ('planning', 'ready_to_launch')
          THEN RAISE(ABORT, 'A launched project cannot return to Planning.') END;
        SELECT CASE WHEN OLD.setup_completed_at IS NOT NULL AND NEW.setup_completed_at IS NOT OLD.setup_completed_at
          THEN RAISE(ABORT, 'The original project launch timestamp is immutable.') END;
      END;
    `);
  }

  private loadRoleSlotsByProjectMember(): Map<string, Map<string, Array<{ id: string; name: string }>>> {
    const rows = this.db
      .prepare(`
        SELECT pra.project_id, pra.member_id, prs.id AS slot_id, prs.name AS slot_name
        FROM project_role_assignments pra
        JOIN project_role_slots prs ON prs.id = pra.role_slot_id
        ORDER BY prs.display_order ASC, prs.name ASC
      `)
      .all();
    const map = new Map<string, Map<string, Array<{ id: string; name: string }>>>();
    for (const r of rows) {
      const pid = str(r.project_id);
      const mid = str(r.member_id);
      let inner = map.get(pid);
      if (!inner) {
        inner = new Map();
        map.set(pid, inner);
      }
      const list = inner.get(mid) ?? [];
      list.push({ id: str(r.slot_id), name: str(r.slot_name) });
      inner.set(mid, list);
    }
    return map;
  }

  private enrichTasks(rawTasks: Task[], now: Date = new Date()): TaskListItem[] {
    const membersById = new Map(
      this.db
        .prepare('SELECT * FROM workspace_members')
        .all()
        .map((r) => {
          const m = mapMember(r);
          return [m.id, m] as const;
        })
    );
    const projectsById = new Map(
      this.db
        .prepare('SELECT * FROM projects')
        .all()
        .map((r) => {
          const p = mapProject(r);
          return [p.id, p] as const;
        })
    );
    const milestonesById = new Map(
      this.db
        .prepare('SELECT * FROM milestones')
        .all()
        .map((r) => {
          const ms = mapMilestone(r);
          return [ms.id, ms] as const;
        })
    );
    const allTasksById = new Map(
      this.db
        .prepare('SELECT id, key, title, status, project_id, is_blocked, primary_owner_id FROM tasks')
        .all()
        .map((r) => [
          str(r.id),
          {
            id: str(r.id),
            key: str(r.key),
            title: str(r.title),
            status: str(r.status) as TaskStatus,
            projectId: str(r.project_id),
            isBlocked: bool(r.is_blocked),
            primaryOwnerId: optStr(r.primary_owner_id),
          },
        ] as const)
    );
    const pmMap = this.loadProjectMembersMap();
    const supporters = this.loadSupportersMap();
    const deps = this.loadDependencies();
    const linkCounts = this.loadLinkCounts();
    const phaseTitleById = new Map(
      this.db
        .prepare('SELECT id, title FROM project_phases')
        .all()
        .map((r) => [str(r.id), str(r.title)] as const)
    );
    const slotRows = this.db.prepare('SELECT id, name FROM project_role_slots').all();
    const slotNameById = new Map(slotRows.map((r) => [str(r.id), str(r.name)] as const));
    const slotAssignedCount = new Map(
      this.db
        .prepare("SELECT a.role_slot_id, COUNT(*) AS cnt FROM project_role_assignments a JOIN workspace_members m ON m.id = a.member_id WHERE m.workspace_role <> 'viewer' GROUP BY a.role_slot_id")
        .all()
        .map((r) => [str(r.role_slot_id), num(r.cnt)] as const)
    );
    const supRoleRows = this.db
      .prepare(`
        SELECT tsr.task_id, tsr.role_slot_id, prs.name
        FROM task_supporting_roles tsr
        JOIN project_role_slots prs ON prs.id = tsr.role_slot_id
      `)
      .all();
    const supRolesByTask = new Map<string, Array<{ id: string; name: string }>>();
    for (const r of supRoleRows) {
      const tid = str(r.task_id);
      const list = supRolesByTask.get(tid) ?? [];
      list.push({ id: str(r.role_slot_id), name: str(r.name) });
      supRolesByTask.set(tid, list);
    }

    const depsByTask = new Map<string, string[]>();
    for (const d of deps) {
      const list = depsByTask.get(d.taskId) ?? [];
      list.push(d.dependsOnTaskId);
      depsByTask.set(d.taskId, list);
    }

    const pickMember = (id: string | null) => {
      if (!id) return null;
      const m = membersById.get(id);
      return m ? { id: m.id, displayName: m.displayName, title: m.title } : null;
    };

    return rawTasks.map((t) => {
      const project = projectsById.get(t.projectId);
      const milestone = t.milestoneId ? milestonesById.get(t.milestoneId) : null;
      const taskDeps = depsByTask.get(t.id) ?? [];
      const blockingDependencies: TaskDependencyRef[] = taskDeps
        .map((depId) => allTasksById.get(depId))
        .filter((d): d is NonNullable<typeof d> => Boolean(d && d.status !== 'done'))
        .map((d) => ({
          taskId: d.id,
          key: d.key,
          title: d.title,
          status: d.status,
          projectId: d.projectId,
          projectName: projectsById.get(d.projectId)?.name ?? 'Unknown project',
          isBlocked: d.isBlocked,
          primaryOwnerName: d.primaryOwnerId ? (membersById.get(d.primaryOwnerId)?.displayName ?? null) : null,
        }));
      const unresolvedDependencyCount = blockingDependencies.length;
      const supporterIds = supporters.byTask.get(t.id) ?? [];
      const supMembers = supporterIds
        .map((mid) => pickMember(mid))
        .filter((x): x is { id: string; displayName: string; title: string } => x !== null);
      const primaryRole = t.primaryOwnerId ? (pmMap.get(t.projectId)?.get(t.primaryOwnerId) ?? null) : null;

      return {
        ...t,
        projectKey: project?.key ?? 'TASK',
        projectName: project?.name ?? 'Unknown project',
        milestoneTitle: milestone?.title ?? null,
        phaseTitle: t.phaseId ? (phaseTitleById.get(t.phaseId) ?? null) : null,
        responsibleRoleName: t.responsibleRoleId ? (slotNameById.get(t.responsibleRoleId) ?? null) : null,
        responsibleRoleVacant: t.responsibleRoleId ? (isObserverRoleSlot({ name: slotNameById.get(t.responsibleRoleId) ?? '' }) || (slotAssignedCount.get(t.responsibleRoleId) ?? 0) === 0) : false,
        supportingRoles: supRolesByTask.get(t.id) ?? [],
        primaryOwner: pickMember(t.primaryOwnerId),
        primaryOwnerProjectRole: primaryRole,
        reviewer: pickMember(t.reviewerId),
        qaOwner: pickMember(t.qaOwnerId),
        blockerOwner: pickMember(t.blockerOwnerId),
        supporters: supMembers,
        unresolvedDependencyCount,
        dependencyCount: taskDeps.length,
        blockingDependencies,
        linkCount: linkCounts.get(t.id) ?? 0,
        ageDays: getTaskAgeDays(t, now),
      };
    });
  }

  private getProjectRoleSync(projectId: string, memberId: string): ProjectRole | null {
    const row = this.db
      .prepare('SELECT project_role FROM project_members WHERE project_id = ? AND member_id = ?')
      .get(projectId, memberId);
    return row ? (str(row.project_role) as ProjectRole) : null;
  }

  private requireMemberExists(memberId: string | null | undefined, label: string): void {
    if (!memberId) return;
    const row = this.db.prepare('SELECT id FROM workspace_members WHERE id = ?').get(memberId);
    if (!row) {
      throw new AppError(400, 'INVALID_MEMBER', `${label} does not exist in this workspace.`);
    }
  }

  private requireTaskSync(taskId: string): Task {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
    if (!row) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    }
    return mapTask(row);
  }

  private getNextTaskKey(projectId: string, projectKey: string): string {
    const rows = this.db.prepare('SELECT key FROM tasks WHERE project_id = ?').all(projectId);
    let maxNum = 100;
    for (const r of rows) {
      const k = str(r.key);
      const match = k.match(/-(\d+)$/);
      if (match?.[1]) {
        const parsed = Number.parseInt(match[1], 10);
        if (parsed > maxNum) maxNum = parsed;
      }
    }
    return `${projectKey}-${maxNum + 1}`;
  }

  public async getWorkspace(): Promise<Workspace> {
    return this.requireWorkspaceSync();
  }

  public async updateOnboarding(input: UpdateOnboardingInput, actor: WorkspaceMember): Promise<Workspace> {
    if (!canManageInvitations(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can update setup progress.');
    }
    const workspace = this.requireWorkspaceSync();
    if (input.projectId) {
      const proj = this.db
        .prepare('SELECT id FROM projects WHERE id = ? AND workspace_id = ?')
        .get(input.projectId, workspace.id);
      if (!proj) {
        throw new AppError(400, 'INVALID_PROJECT', 'Selected onboarding project does not belong to this workspace.');
      }
    }
    const nextStep: OnboardingStep = input.complete ? 'completed' : input.step;
    const completedAt = input.complete
      ? (workspace.onboardingCompletedAt ?? new Date().toISOString())
      : workspace.onboardingCompletedAt;
    const nextProjectId = input.projectId !== undefined ? input.projectId : workspace.onboardingProjectId;

    this.runInTransaction(() => {
      this.db
        .prepare(
          'UPDATE workspaces SET onboarding_step = ?, onboarding_completed_at = ?, onboarding_project_id = ? WHERE id = ?'
        )
        .run(nextStep, completedAt, nextProjectId, workspace.id);
      this.recordActivity({
        workspaceId: workspace.id,
        projectId: nextProjectId,
        actorMemberId: actor.id,
        action: 'onboarding_updated',
        summary: input.complete ? 'Completed guided workspace setup.' : `Saved workspace setup step: ${nextStep}.`,
      });
    });

    return this.requireWorkspaceSync();
  }

  public async listMembers(): Promise<WorkspaceMember[]> {
    return this.db
      .prepare('SELECT * FROM workspace_members ORDER BY created_at ASC, display_name ASC')
      .all()
      .map(mapMember);
  }

  public async getMemberById(memberId: string): Promise<WorkspaceMember | null> {
    const row = this.db.prepare('SELECT * FROM workspace_members WHERE id = ?').get(memberId);
    return row ? mapMember(row) : null;
  }

  public async getMemberByAuthUserId(authUserId: string): Promise<WorkspaceMember | null> {
    const row = this.db.prepare('SELECT * FROM workspace_members WHERE auth_user_id = ?').get(authUserId);
    return row ? mapMember(row) : null;
  }

  public async createMember(input: CreateMemberInput, actor: WorkspaceMember): Promise<WorkspaceMember> {
    if (!canManageInvitations(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can add workspace members.');
    }
    if (!canManageWorkspaceRole(actor, input.workspaceRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins can grant Admin or Lead access.');
    }

    const workspace = this.requireWorkspaceSync();
    const email = input.email.trim().toLowerCase();
    const existing = this.db
      .prepare('SELECT id FROM workspace_members WHERE workspace_id = ? AND email = ?')
      .get(workspace.id, email);
    if (existing) {
      throw new AppError(409, 'ALREADY_MEMBER', `${email} already belongs to this workspace.`);
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.runInTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO workspace_members (
            id, workspace_id, auth_user_id, email, display_name, title,
            workspace_role, availability_status, weekly_capacity_hours, availability_note,
            is_demo, is_sample_seed, created_at, updated_at
          ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
        `)
        .run(
          id,
          workspace.id,
          email,
          input.displayName.trim(),
          (input.title ?? '').trim(),
          input.workspaceRole,
          input.availabilityStatus ?? 'available',
          input.weeklyCapacityHours ?? 32,
          (input.availabilityNote ?? '').trim(),
          now,
          now
        );

      this.recordActivity({
        workspaceId: workspace.id,
        actorMemberId: actor.id,
        action: 'member_created',
        summary: `Added workspace member ${input.displayName.trim()} (${input.workspaceRole}).`,
        metadata: { memberId: id, email },
      });
    });

    return mapMember(this.db.prepare('SELECT * FROM workspace_members WHERE id = ?').get(id)!);
  }

  public async updatePlanningMember(
    memberId: string,
    input: UpdatePlanningMemberInput,
    actor: WorkspaceMember
  ): Promise<WorkspaceMember> {
    if (!canManageInvitations(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can edit member profiles.');
    }
    const row = this.db.prepare('SELECT * FROM workspace_members WHERE id = ?').get(memberId);
    if (!row) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    const target = mapMember(row);
    if (target.authUserId) {
      throw new AppError(403, 'LINKED_ACCOUNT', 'Linked user accounts cannot be modified through planning-profile editing.');
    }
    const nextName = input.displayName?.trim() || target.displayName;
    const nextTitle = input.title !== undefined ? input.title.trim() : target.title;
    const nextRole = input.workspaceRole ?? target.workspaceRole;
    if (!canManageWorkspaceRole(actor, target.workspaceRole) || !canManageWorkspaceRole(actor, nextRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins can manage Admin or Lead profiles.');
    }
    const now = new Date().toISOString();

    this.runInTransaction(() => {
      this.db
        .prepare('UPDATE workspace_members SET display_name = ?, title = ?, workspace_role = ?, updated_at = ? WHERE id = ?')
        .run(nextName, nextTitle, nextRole, now, memberId);
      this.recordActivity({
        workspaceId: target.workspaceId,
        actorMemberId: actor.id,
        action: 'member_updated',
        summary: `Updated planning profile for ${nextName}.`,
      });
    });

    return mapMember(this.db.prepare('SELECT * FROM workspace_members WHERE id = ?').get(memberId)!);
  }

  public async deletePlanningMember(memberId: string, actor: WorkspaceMember): Promise<void> {
    if (!canManageInvitations(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can remove planning profiles.');
    }
    const row = this.db.prepare('SELECT * FROM workspace_members WHERE id = ?').get(memberId);
    if (!row) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    const target = mapMember(row);
    if (!canManageWorkspaceRole(actor, target.workspaceRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins can manage Admin or Lead profiles.');
    }
    if (target.authUserId || memberId === DEMO_IDS.leadDev || memberId === actor.id) {
      throw new AppError(409, 'CANNOT_DELETE_MEMBER', 'This account cannot be removed.');
    }
    const refCount =
      num(this.db.prepare('SELECT COUNT(*) AS cnt FROM activity_events WHERE actor_member_id = ?').get(memberId)?.cnt) +
      num(this.db.prepare('SELECT COUNT(*) AS cnt FROM task_links WHERE added_by_member_id = ?').get(memberId)?.cnt) +
      num(this.db.prepare('SELECT COUNT(*) AS cnt FROM task_checkins WHERE author_member_id = ?').get(memberId)?.cnt) +
      num(this.db.prepare('SELECT COUNT(*) AS cnt FROM workspace_invitations WHERE invited_by_member_id = ?').get(memberId)?.cnt);
    if (refCount > 0) {
      throw new AppError(
        409,
        'MEMBER_IN_USE',
        'This teammate already has recorded history, links, updates, or invitations and cannot be deleted.'
      );
    }
    this.runInTransaction(() => {
      this.db.prepare('DELETE FROM project_role_assignments WHERE member_id = ?').run(memberId);
      this.db.prepare('DELETE FROM project_members WHERE member_id = ?').run(memberId);
      this.db.prepare('DELETE FROM workspace_members WHERE id = ?').run(memberId);
      this.recordActivity({
        workspaceId: target.workspaceId,
        actorMemberId: actor.id,
        action: 'member_deleted',
        summary: `Removed planning profile ${target.displayName}.`,
      });
    });
  }

  public async getProjectRolesForMember(memberId: string): Promise<Record<string, ProjectRole>> {
    const rows = this.db
      .prepare('SELECT project_id, project_role FROM project_members WHERE member_id = ?')
      .all(memberId);
    const result: Record<string, ProjectRole> = {};
    for (const r of rows) {
      result[str(r.project_id)] = str(r.project_role) as ProjectRole;
    }
    return result;
  }

  public async getProjectRole(projectId: string, memberId: string): Promise<ProjectRole | null> {
    return this.getProjectRoleSync(projectId, memberId);
  }

  public async listProjects(actor: WorkspaceMember): Promise<ProjectSummary[]> {
    const now = new Date();
    const projects = this.db.prepare('SELECT * FROM projects ORDER BY created_at ASC').all().map(mapProject);
    const allTasks = this.db.prepare('SELECT * FROM tasks').all().map(mapTask);
    const allMilestones = this.db
      .prepare('SELECT * FROM milestones ORDER BY target_date ASC')
      .all()
      .map(mapMilestone);
    const pmMap = this.loadProjectMembersMap();
    const slotAssignmentsMap = this.loadRoleSlotsByProjectMember();

    return projects.map((project) => {
      const pTasks = allTasks.filter((t) => t.projectId === project.id);
      const pMilestones = allMilestones.filter((m) => m.projectId === project.id);
      const phases = this.listProjectPhasesSync(project.id);
      const incompletePhaseCount = phases.filter((ph) => ph.status !== 'completed').length;
      const healthSummary = deriveProjectHealth(project, pTasks, pMilestones, now, incompletePhaseCount);
      const nextMilestone = pMilestones.find((m) => m.status !== 'completed') ?? pMilestones[0] ?? null;
      const roleSlots = this.listProjectRoleSlotsSync(project.id);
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
      const readiness = buildProjectReadiness(project, phases, roleSlots, pTasks);
      const actorRoleNames = (slotAssignmentsMap.get(project.id)?.get(actor.id) ?? []).map((s) => s.name);

      return {
        ...project,
        healthSummary,
        memberCount: pmMap.get(project.id)?.size ?? 0,
        milestoneCount: pMilestones.length,
        completedMilestoneCount: pMilestones.filter((m) => m.status === 'completed').length,
        nextMilestone,
        actorProjectRole: pmMap.get(project.id)?.get(actor.id) ?? null,
        actorRoleNames,
        activePhases,
        vacantRoles,
        unownedTaskCount,
        readiness,
      };
    });
  }

  public async getExecutiveDashboard(actor: WorkspaceMember): Promise<ExecutiveDashboardData> {
    const now = new Date();
    const workspace = this.requireWorkspaceSync();
    const projects = await this.listProjects(actor);
    const allRawTasks = this.db.prepare('SELECT * FROM tasks ORDER BY due_date ASC, key ASC').all().map(mapTask);
    const enriched = this.enrichTasks(allRawTasks, now);
    const members = await this.listMembers();
    const pmMap = this.loadProjectMembersMap();
    const supporters = this.loadSupportersMap();
    const deps = this.loadDependencies();

    const projectsById = new Map(projects.map((p) => [p.id, p]));
    const taskById = new Map(enriched.map((t) => [t.id, t]));

    const openTasks = enriched.filter((t) => t.status !== 'done');
    const blockers = openTasks.filter((t) => t.isBlocked);
    const overdueTasks = openTasks.filter((t) => isTaskOverdue(t, now));
    const upcomingDeadlines = openTasks
      .filter((t) => isDueSoon(t.dueDate, now, 7))
      .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
    const reviewQueue = enriched.filter((t) => t.status === 'review');
    const qaQueue = enriched.filter((t) => t.status === 'qa');
    const agingTasks = openTasks
      .filter((t) => isTaskAging(t, now))
      .sort((a, b) => b.ageDays - a.ageDays);

    const dependencyRisks: ExecutiveDashboardData['dependencyRisks'] = [];
    for (const task of openTasks) {
      const waitingOn: TaskDependencyRef[] = deps
        .filter((d) => d.taskId === task.id)
        .map((d) => taskById.get(d.dependsOnTaskId))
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
      if (waitingOn.length > 0) {
        dependencyRisks.push({ task, waitingOn });
      }
    }

    const slotAssignmentsMap = this.loadRoleSlotsByProjectMember();
    // Include delivery members (exclude pure viewer accounts with 0 capacity unless assigned tasks)
    const capacity = members
      .filter((m) => m.workspaceRole !== 'viewer')
      .map((member) => {
        const projectRoles: Array<{
          projectId: string;
          projectKey: string;
          projectName: string;
          role: ProjectRole;
          roleNames: string[];
        }> = [];
        for (const [pid, inner] of pmMap.entries()) {
          const role = inner.get(member.id);
          const proj = projectsById.get(pid);
          if (role && proj) {
            const roleNames = (slotAssignmentsMap.get(pid)?.get(member.id) ?? []).map((s) => s.name);
            projectRoles.push({ projectId: pid, projectKey: proj.key, projectName: proj.name, role, roleNames });
          }
        }
        return calculateMemberCapacity(member, allRawTasks, supporters.byMember, projectRoles, now);
      });

    const recentActivity = await this.listActivity(20);
    const phasesByProject = new Map<string, ProjectPhaseSummary[]>();
    const roleSlotsByProject = new Map<string, ProjectRoleSlot[]>();
    for (const p of projects) {
      phasesByProject.set(p.id, this.listProjectPhasesSync(p.id));
      roleSlotsByProject.set(p.id, this.listProjectRoleSlotsSync(p.id));
    }
    const signals = buildDashboardSignals(projects, phasesByProject, roleSlotsByProject, {
      blockers,
      overdueTasks,
      reviewQueue,
      qaQueue,
      actorId: actor.id,
      actorCanManageWorkspace: actor.workspaceRole === 'admin' || actor.workspaceRole === 'lead',
    });

    // Coverage requests on open tasks still missing reviewer/QA
    const coverageRows = this.db
      .prepare(`
        SELECT task_id, summary, metadata, created_at
        FROM activity_events
        WHERE action = 'coverage_requested' AND task_id IS NOT NULL
        ORDER BY created_at DESC
      `)
      .all();
    const seenCoverageTaskIds = new Set<string>();
    for (const row of coverageRows) {
      const tid = str(row.task_id);
      if (seenCoverageTaskIds.has(tid)) continue;
      seenCoverageTaskIds.add(tid);
      const task = taskById.get(tid);
      if (!task || task.status === 'done') continue;
      if (task.reviewerId && task.qaOwnerId) continue;
      const canAct = canManageProject(actor, pmMap.get(task.projectId)?.get(actor.id) ?? null);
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
        message: `${task.key}: ${str(row.summary)}`,
        actionLabel: 'Assign coverage',
        href: null,
        actionableForActor: canAct,
        focusSection: 'gates',
      });
    }

    const pendingExtensions = this.db
      .prepare("SELECT * FROM task_extension_requests WHERE status = 'pending' ORDER BY created_at")
      .all()
      .map(mapTaskExtension);
    for (const request of pendingExtensions) {
      const task = taskById.get(request.taskId);
      if (!task || !canDecideExtension(task, actor, pmMap.get(task.projectId)?.get(actor.id) ?? null, request)) continue;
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
    };
  }

  public async getMyWork(actor: WorkspaceMember): Promise<MyWorkData> {
    const now = new Date();
    const allRawTasks = this.db.prepare('SELECT * FROM tasks ORDER BY due_date ASC, key ASC').all().map(mapTask);
    const enriched = this.enrichTasks(allRawTasks, now);
    const projects = await this.listProjects(actor);
    const projectsById = new Map(projects.map((p) => [p.id, p]));
    const pmMap = this.loadProjectMembersMap();
    const supporters = this.loadSupportersMap();

    const slotAssignmentsMap = this.loadRoleSlotsByProjectMember();
    const projectRoles: Array<{
      projectId: string;
      projectKey: string;
      projectName: string;
      role: ProjectRole;
      roleNames: string[];
    }> = [];
    for (const [pid, inner] of pmMap.entries()) {
      const role = inner.get(actor.id);
      const proj = projectsById.get(pid);
      if (role && proj) {
        const roleNames = (slotAssignmentsMap.get(pid)?.get(actor.id) ?? []).map((s) => s.name);
        projectRoles.push({ projectId: pid, projectKey: proj.key, projectName: proj.name, role, roleNames });
      }
    }

    const capacity = calculateMemberCapacity(actor, allRawTasks, supporters.byMember, projectRoles, now);
    const supportingSet = supporters.byMember.get(actor.id) ?? new Set<string>();

    const myTasks = enriched.filter(
      (t) => t.status !== 'done' && (t.primaryOwnerId === actor.id || supportingSet.has(t.id))
    );
    const reviewQueue = enriched.filter((t) => t.status === 'review' && t.reviewerId === actor.id);
    const qaQueue = enriched.filter((t) => t.status === 'qa' && t.qaOwnerId === actor.id);
    const blockersOwned = enriched.filter((t) => t.status !== 'done' && t.isBlocked && t.blockerOwnerId === actor.id);
    const waitingFor = enriched.filter((t) => {
      if (t.status === 'done') return false;
      const isMine = t.primaryOwnerId === actor.id || supportingSet.has(t.id);
      if (!isMine) return false;
      if (t.status === 'review' || t.status === 'qa') return true;
      if (t.isBlocked && t.blockerOwnerId !== actor.id) return true;
      return t.unresolvedDependencyCount > 0;
    });
    const upcomingDeadlines = enriched.filter(
      (t) =>
        t.status !== 'done' &&
        (isDueSoon(t.dueDate, now, 7) || isTaskOverdue(t, now)) &&
        (t.primaryOwnerId === actor.id || t.reviewerId === actor.id || t.qaOwnerId === actor.id || supportingSet.has(t.id))
    );

    const checkinRows = this.db
      .prepare(`
        SELECT c.*, wm.display_name AS author_name, t.key AS task_key, t.title AS task_title
        FROM task_checkins c
        JOIN workspace_members wm ON wm.id = c.author_member_id
        JOIN tasks t ON t.id = c.task_id
        WHERE c.author_member_id = ?
        ORDER BY c.created_at DESC
        LIMIT 10
      `)
      .all(actor.id);

    const recentCheckins = checkinRows.map((r) => ({
      id: str(r.id),
      taskId: str(r.task_id),
      authorMemberId: str(r.author_member_id),
      authorName: str(r.author_name),
      summary: str(r.summary),
      nextAction: str(r.next_action),
      evidenceUrl: optStr(r.evidence_url),
      flaggedBlocker: bool(r.flagged_blocker),
      createdAt: str(r.created_at),
      taskKey: str(r.task_key),
      taskTitle: str(r.task_title),
    }));

    const taskById = new Map(enriched.map((t) => [t.id, t]));
    const pendingExtensionRows = this.db
      .prepare("SELECT * FROM task_extension_requests WHERE status = 'pending' ORDER BY created_at")
      .all()
      .map(mapTaskExtension);
    const pendingExtensionDecisions: MyWorkData['pendingExtensionDecisions'] = [];
    const myPendingExtensionTaskIds: string[] = [];
    for (const req of pendingExtensionRows) {
      const task = taskById.get(req.taskId);
      if (!task) continue;
      if (req.requesterId === actor.id || task.primaryOwnerId === actor.id) {
        myPendingExtensionTaskIds.push(task.id);
      }
      if (canDecideExtension(task, actor, pmMap.get(task.projectId)?.get(actor.id) ?? null, req)) {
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

    return {
      member: actor,
      capacity,
      myTasks,
      reviewQueue,
      qaQueue,
      blockersOwned,
      waitingFor,
      upcomingDeadlines,
      pendingExtensionDecisions,
      myPendingExtensionTaskIds,
      dependencyContext: enriched.filter((t) =>
        t.workspaceId === actor.workspaceId && projectsById.has(t.projectId) && t.status !== 'done'),
      recentCompletedTasks: enriched.filter((t) =>
        t.workspaceId === actor.workspaceId && projectsById.has(t.projectId) && t.status === 'done' &&
        (t.primaryOwnerId === actor.id || supportingSet.has(t.id) || t.reviewerId === actor.id || t.qaOwnerId === actor.id))
        .sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt)).slice(0, 10),
      recentCheckins,
    };
  }

  public async getProjectWorkspace(projectId: string, actor: WorkspaceMember): Promise<ProjectWorkspaceData | null> {
    const projectSummary = (await this.listProjects(actor)).find((p) => p.id === projectId);
    if (!projectSummary) return null;

    const pmRows = this.db
      .prepare(`
        SELECT pm.project_id, pm.member_id, pm.project_role, pm.created_at, wm.*
        FROM project_members pm
        JOIN workspace_members wm ON wm.id = pm.member_id
        WHERE pm.project_id = ?
        ORDER BY wm.display_name ASC
      `)
      .all(projectId);

    const slotAssignmentsMap = this.loadRoleSlotsByProjectMember();
    const projectSlotMap = slotAssignmentsMap.get(projectId) ?? new Map<string, Array<{ id: string; name: string }>>();
    const members: ProjectMember[] = pmRows.map((r) => {
      const mid = str(r.member_id);
      return {
        projectId: str(r.project_id),
        memberId: mid,
        projectRole: str(r.project_role) as ProjectRole,
        roleSlots: projectSlotMap.get(mid) ?? [],
        createdAt: str(r.created_at),
        member: mapMember(r),
      };
    });

    const rawMilestones = this.db
      .prepare('SELECT * FROM milestones WHERE project_id = ? ORDER BY target_date ASC')
      .all(projectId)
      .map(mapMilestone);

    const rawTasks = this.db
      .prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY due_date ASC, key ASC')
      .all(projectId)
      .map(mapTask);
    const tasks = this.enrichTasks(rawTasks);

    const milestones = rawMilestones.map((ms) => {
      const mTasks = rawTasks.filter((t) => t.milestoneId === ms.id);
      return {
        ...ms,
        totalTasks: mTasks.length,
        doneTasks: mTasks.filter((t) => t.status === 'done').length,
        blockedCount: mTasks.filter((t) => t.status !== 'done' && t.isBlocked).length,
      };
    });

    const allWorkspaceMembers = await this.listMembers();
    const actorProjectRole = projectSummary.actorProjectRole;
    const isProjectMember = actorProjectRole !== null;

    const activity = this.mapActivityRows(
      this.db
        .prepare(`
          SELECT a.*, wm.display_name AS actor_name, p.key AS project_key, t.key AS task_key
          FROM activity_events a
          JOIN workspace_members wm ON wm.id = a.actor_member_id
          LEFT JOIN projects p ON p.id = a.project_id
          LEFT JOIN tasks t ON t.id = a.task_id
          WHERE a.project_id = ?
          ORDER BY a.created_at DESC
          LIMIT 30
        `)
        .all(projectId)
    );

    return {
      project: projectSummary,
      members,
      roleSlots: this.listProjectRoleSlotsSync(projectId),
      phases: this.listProjectPhasesSync(projectId),
      milestones,
      tasks,
      allWorkspaceMembers,
      activity,
      permissions: {
        canManageProject: canManageProject(actor, actorProjectRole),
        canMutateTasks: canMutateProjectTasks(actor, isProjectMember),
        canDeleteTask: canDeleteTask(actor, actorProjectRole),
      },
    };
  }

  public async createProject(input: CreateProjectInput, actor: WorkspaceMember): Promise<Project> {
    if (!canCreateProject(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can create projects.');
    }

    const workspace = this.requireWorkspaceSync();
    const key = input.key.toUpperCase();
    const existing = this.db
      .prepare('SELECT id FROM projects WHERE workspace_id = ? AND key = ?')
      .get(workspace.id, key);
    if (existing) {
      throw new AppError(409, 'DUPLICATE_KEY', `A project with key "${key}" already exists.`);
    }

    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    return this.runInTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO projects (
            id, workspace_id, key, name, summary, status, target_date,
            lifecycle_stage, setup_step, setup_completed_at, require_review_evidence,
            is_demo, created_at, updated_at
          )
          VALUES (?, ?, ?, ?, ?, 'active', ?, 'planning', 'details', NULL, 1, ?, ?, ?)
        `)
        .run(
          id,
          workspace.id,
          key,
          input.name,
          input.summary,
          input.targetDate ?? null,
          0,
          now,
          now
        );

      this.db
        .prepare('INSERT INTO project_members (project_id, member_id, project_role, created_at) VALUES (?, ?, ?, ?)')
        .run(id, actor.id, 'project_lead', now);

      this.seedDefaultRoleSlotsSync(id, workspace.id, 0, now);
      const leadSlot = this.db
        .prepare("SELECT id FROM project_role_slots WHERE project_id = ? AND slug = 'project_lead'")
        .get(id);
      if (leadSlot) {
        this.db
          .prepare('INSERT OR IGNORE INTO project_role_assignments (role_slot_id, project_id, member_id, created_at) VALUES (?, ?, ?, ?)')
          .run(str(leadSlot.id), id, actor.id, now);
      }

      this.recordActivity({
        workspaceId: workspace.id,
        projectId: id,
        actorMemberId: actor.id,
        action: 'project_created',
        summary: `Created project ${key}: ${input.name}.`,
      });

      const created = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
      return mapProject(created!);
    });
  }

  public async updateProject(projectId: string, input: UpdateProjectInput, actor: WorkspaceMember): Promise<Project> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const projectRole = this.getProjectRoleSync(projectId, actor.id);

    if (!canManageProject(actor, projectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can update this project.');
    }

    const nextStatus = input.status ?? project.status;
    if (nextStatus === 'completed') {
      const totalTasks = num(this.db.prepare('SELECT COUNT(*) AS cnt FROM tasks WHERE project_id = ?').get(projectId)?.cnt);
      const openTasks = num(this.db.prepare("SELECT COUNT(*) AS cnt FROM tasks WHERE project_id = ? AND status <> 'done'").get(projectId)?.cnt);
      const openPhases = num(this.db.prepare("SELECT COUNT(*) AS cnt FROM project_phases WHERE project_id = ? AND status <> 'completed'").get(projectId)?.cnt);
      if (openTasks > 0) {
        throw new AppError(409, 'PROJECT_INCOMPLETE', 'Cannot mark project Completed while open tasks remain.');
      }
      if (openPhases > 0) {
        throw new AppError(409, 'PROJECT_INCOMPLETE', 'Cannot mark project Completed while phases remain incomplete.');
      }
      if (totalTasks === 0) {
        throw new AppError(400, 'PROJECT_INCOMPLETE', 'Add and complete at least one task before marking a project Completed.');
      }
    }

    const now = new Date().toISOString();
    const nextLifecycleStage: ProjectLifecycleStage =
      nextStatus === 'completed'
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
    const nextSetupStep: ProjectSetupStep = isLaunching || input.completeSetup
      ? 'launch'
      : input.setupStep ?? project.setupStep;
    const nextSetupCompletedAt = willBeLaunched
      ? project.setupCompletedAt ?? now
      : project.setupCompletedAt;
    const nextRequireEvidence =
      input.requireReviewEvidence !== undefined
        ? (input.requireReviewEvidence ? 1 : 0)
        : (project.requireReviewEvidence ? 1 : 0);

    this.runInTransaction(() => {
      if (!wasLaunched && nextLifecycleStage !== 'planning' && (isLaunching || input.lifecycleStage === 'ready_to_launch')) {
        const readiness = buildProjectReadiness(
          { ...project, name: input.name ?? project.name, summary: input.summary ?? project.summary },
          this.listProjectPhasesSync(projectId),
          this.listProjectRoleSlotsSync(projectId),
          this.db.prepare('SELECT * FROM tasks WHERE project_id = ?').all(projectId).map(mapTask),
        );
        if (!readiness.readyToLaunch) {
          throw new AppError(409, 'PROJECT_NOT_READY', `Cannot launch project: ${readiness.missingSummary ?? 'required readiness checks remain incomplete.'}`);
        }
      }
      this.db
        .prepare(`
          UPDATE projects
          SET name = ?, summary = ?, status = ?, target_date = ?,
              lifecycle_stage = ?, setup_step = ?, setup_completed_at = ?, require_review_evidence = ?,
              updated_at = ?
          WHERE id = ?
        `)
        .run(
          input.name ?? project.name,
          input.summary ?? project.summary,
          nextStatus,
          input.targetDate !== undefined ? input.targetDate : project.targetDate,
          nextLifecycleStage,
          nextSetupStep,
          nextSetupCompletedAt,
          nextRequireEvidence,
          now,
          projectId
        );

      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId,
        actorMemberId: actor.id,
        action: 'project_updated',
        summary: isLaunching
          ? `Launched project ${project.key}.`
          : `Updated project settings for ${project.key}.`,
      });
    });

    return mapProject(this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId)!);
  }

  public async upsertProjectMember(
    projectId: string,
    memberId: string,
    projectRole: ProjectRole,
    actor: WorkspaceMember
  ): Promise<ProjectMember> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);

    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can manage project members.');
    }

    const memberRow = this.db.prepare('SELECT * FROM workspace_members WHERE id = ?').get(memberId);
    if (!memberRow) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found.');
    const member = mapMember(memberRow);
    if (member.workspaceRole === 'viewer' && projectRole !== 'stakeholder') throw new AppError(400, 'INVALID_ASSIGNEE', 'Read-only viewers must be Stakeholders.');

    const existing = this.db
      .prepare('SELECT project_role FROM project_members WHERE project_id = ? AND member_id = ?')
      .get(projectId, memberId);
    const now = new Date().toISOString();

    this.runInTransaction(() => {
      if (existing) {
        const prevRole = str(existing.project_role);
        this.db
          .prepare('UPDATE project_members SET project_role = ? WHERE project_id = ? AND member_id = ?')
          .run(projectRole, projectId, memberId);
        if (prevRole !== projectRole) {
          const oldDefaultSlot = this.db
            .prepare('SELECT id FROM project_role_slots WHERE project_id = ? AND slug = ? AND is_default_slot = 1')
            .get(projectId, prevRole);
          if (oldDefaultSlot) {
            this.db
              .prepare('DELETE FROM project_role_assignments WHERE role_slot_id = ? AND member_id = ?')
              .run(str(oldDefaultSlot.id), memberId);
          }
        }
        this.recordActivity({
          workspaceId: project.workspaceId,
          projectId,
          actorMemberId: actor.id,
          action: 'member_role_updated',
          summary: `Changed ${member.displayName} role on ${project.key} to ${projectRole}.`,
          metadata: { memberId, role: projectRole },
        });
      } else {
        this.db
          .prepare('INSERT INTO project_members (project_id, member_id, project_role, created_at) VALUES (?, ?, ?, ?)')
          .run(projectId, memberId, projectRole, now);
        this.recordActivity({
          workspaceId: project.workspaceId,
          projectId,
          actorMemberId: actor.id,
          action: 'member_added',
          summary: `Added ${member.displayName} to ${project.key} as ${projectRole}.`,
          metadata: { memberId, role: projectRole },
        });
      }

      const matchingSlot = this.db
        .prepare('SELECT id FROM project_role_slots WHERE project_id = ? AND slug = ?')
        .get(projectId, projectRole);
      if (matchingSlot) {
        this.db
          .prepare('INSERT OR IGNORE INTO project_role_assignments (role_slot_id, project_id, member_id, created_at) VALUES (?, ?, ?, ?)')
          .run(str(matchingSlot.id), projectId, memberId, now);
      }
    });

    const assignedSlots = this.loadRoleSlotsByProjectMember().get(projectId)?.get(memberId) ?? [];
    return { projectId, memberId, projectRole, roleSlots: assignedSlots, createdAt: now, member };
  }

  public async removeProjectMember(projectId: string, memberId: string, actor: WorkspaceMember): Promise<void> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);

    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can remove project members.');
    }

    const memberRow = this.db.prepare('SELECT * FROM workspace_members WHERE id = ?').get(memberId);
    this.runInTransaction(() => {
      this.db
        .prepare('DELETE FROM project_members WHERE project_id = ? AND member_id = ?')
        .run(projectId, memberId);
      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId,
        actorMemberId: actor.id,
        action: 'member_removed',
        summary: `Removed ${memberRow ? str(memberRow.display_name) : memberId} from ${project.key}.`,
      });
    });
  }

  private listProjectRoleSlotsSync(projectId: string): ProjectRoleSlot[] {
    const slotRows = this.db
      .prepare('SELECT * FROM project_role_slots WHERE project_id = ? ORDER BY display_order ASC, created_at ASC')
      .all(projectId);
    const assignRows = this.db
      .prepare(`
        SELECT pra.role_slot_id, wm.id, wm.display_name, wm.title, wm.workspace_role, wm.availability_status
        FROM project_role_assignments pra
        JOIN workspace_members wm ON wm.id = pra.member_id
        WHERE pra.project_id = ?
        ORDER BY wm.display_name ASC
      `)
      .all(projectId);
    const taskCounts = this.db
      .prepare(`
        SELECT responsible_role_id, COUNT(*) AS total,
               SUM(CASE WHEN status <> 'done' THEN 1 ELSE 0 END) AS open_cnt
        FROM tasks
        WHERE project_id = ? AND responsible_role_id IS NOT NULL
        GROUP BY responsible_role_id
      `)
      .all(projectId);

    const assignBySlot = new Map<string, ProjectRoleSlot['assignees']>();
    for (const r of assignRows) {
      const sid = str(r.role_slot_id);
      const list = assignBySlot.get(sid) ?? [];
      list.push({
        id: str(r.id),
        displayName: str(r.display_name),
        title: str(r.title),
        workspaceRole: str(r.workspace_role) as WorkspaceRole,
        availabilityStatus: str(r.availability_status) as AvailabilityStatus,
      });
      assignBySlot.set(sid, list);
    }
    const countsBySlot = new Map<string, { total: number; open: number }>();
    for (const r of taskCounts) {
      countsBySlot.set(str(r.responsible_role_id), { total: num(r.total), open: num(r.open_cnt) });
    }

    const waitingTaskRows = this.db
      .prepare(`
        SELECT t.id, t.key, t.title, t.status, t.responsible_role_id, ph.title AS phase_title
        FROM tasks t
        LEFT JOIN project_phases ph ON ph.id = t.phase_id
        WHERE t.project_id = ?
          AND t.responsible_role_id IS NOT NULL
          AND t.primary_owner_id IS NULL
          AND t.status <> 'done'
        ORDER BY t.created_at ASC, t.key ASC
      `)
      .all(projectId);

    const waitingBySlot = new Map<string, ProjectRoleSlot['waitingTasks']>();
    for (const r of waitingTaskRows) {
      const sid = str(r.responsible_role_id);
      const list = waitingBySlot.get(sid) ?? [];
      list.push({
        id: str(r.id),
        key: str(r.key),
        title: str(r.title),
        status: str(r.status) as TaskStatus,
        phaseTitle: optStr(r.phase_title),
      });
      waitingBySlot.set(sid, list);
    }

    return slotRows.map((r) => {
      const sid = str(r.id);
      const cnt = countsBySlot.get(sid) ?? { total: 0, open: 0 };
      return {
        id: sid,
        workspaceId: str(r.workspace_id),
        projectId: str(r.project_id),
        name: str(r.name),
        slug: str(r.slug),
        description: str(r.description),
        displayOrder: num(r.display_order),
        isDefaultSlot: bool(r.is_default_slot),
        assignees: assignBySlot.get(sid) ?? [],
        waitingTasks: waitingBySlot.get(sid) ?? [],
        taskCount: cnt.total,
        openTaskCount: cnt.open,
        createdAt: str(r.created_at),
        updatedAt: str(r.updated_at),
      };
    });
  }

  public async listProjectRoleSlots(projectId: string): Promise<ProjectRoleSlot[]> {
    return this.listProjectRoleSlotsSync(projectId);
  }

  public async createProjectRoleSlot(
    projectId: string,
    input: { name: string; description?: string },
    actor: WorkspaceMember
  ): Promise<ProjectRoleSlot> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);
    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can manage project roles.');
    }

    const baseSlug = slugifyRoleName(input.name);
    let slug = baseSlug;
    let suffix = 2;
    while (this.db.prepare('SELECT 1 FROM project_role_slots WHERE project_id = ? AND slug = ?').get(projectId, slug)) {
      slug = `${baseSlug}_${suffix++}`;
    }
    const maxOrder = num(
      this.db.prepare('SELECT COALESCE(MAX(display_order), -1) AS mx FROM project_role_slots WHERE project_id = ?').get(projectId)?.mx
    );
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    this.runInTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO project_role_slots (
            id, workspace_id, project_id, name, slug, description, display_order, is_default_slot, is_sample_seed, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
        `)
        .run(id, project.workspaceId, projectId, input.name.trim(), slug, (input.description ?? '').trim(), maxOrder + 1, now, now);

      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId,
        actorMemberId: actor.id,
        action: 'role_slot_created',
        summary: `Added role "${input.name.trim()}" to ${project.key}.`,
      });
    });

    return this.listProjectRoleSlotsSync(projectId).find((s) => s.id === id)!;
  }

  public async updateProjectRoleSlot(
    projectId: string,
    slotId: string,
    input: { name?: string; description?: string; displayOrder?: number },
    actor: WorkspaceMember
  ): Promise<ProjectRoleSlot> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);
    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can manage project roles.');
    }
    const slotRow = this.db
      .prepare('SELECT * FROM project_role_slots WHERE id = ? AND project_id = ?')
      .get(slotId, projectId);
    if (!slotRow) throw new AppError(404, 'ROLE_SLOT_NOT_FOUND', 'Project role slot not found.');

    const nextName = input.name?.trim() || str(slotRow.name);
    if (isObserverRoleSlot({ name: str(slotRow.name) }) && !isObserverRoleSlot({ name: nextName }) && this.listProjectRoleSlotsSync(projectId).find((s) => s.id === slotId)?.assignees.some((m) => m.workspaceRole === 'viewer')) {
      throw new AppError(409, 'ROLE_SLOT_IN_USE', 'Remove read-only viewers before renaming this observer role to a delivery role.');
    }
    const nextDesc = input.description !== undefined ? input.description.trim() : str(slotRow.description);
    const nextOrder = input.displayOrder !== undefined ? input.displayOrder : num(slotRow.display_order);
    const now = new Date().toISOString();

    this.runInTransaction(() => {
      this.db
        .prepare('UPDATE project_role_slots SET name = ?, description = ?, display_order = ?, updated_at = ? WHERE id = ?')
        .run(nextName, nextDesc, nextOrder, now, slotId);

      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId,
        actorMemberId: actor.id,
        action: 'role_slot_updated',
        summary: `Updated project role "${nextName}" on ${project.key}.`,
      });
    });

    return this.listProjectRoleSlotsSync(projectId).find((s) => s.id === slotId)!;
  }

  public async deleteProjectRoleSlot(projectId: string, slotId: string, actor: WorkspaceMember): Promise<void> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);
    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can remove project roles.');
    }
    const slotRow = this.db
      .prepare('SELECT * FROM project_role_slots WHERE id = ? AND project_id = ?')
      .get(slotId, projectId);
    if (!slotRow) throw new AppError(404, 'ROLE_SLOT_NOT_FOUND', 'Project role slot not found.');

    const assignedCount = num(
      this.db.prepare('SELECT COUNT(*) AS cnt FROM project_role_assignments WHERE role_slot_id = ?').get(slotId)?.cnt
    );
    const taskCount = num(
      this.db.prepare('SELECT COUNT(*) AS cnt FROM tasks WHERE responsible_role_id = ?').get(slotId)?.cnt
    );
    if (assignedCount > 0 || taskCount > 0) {
      throw new AppError(
        409,
        'ROLE_SLOT_IN_USE',
        'Unassign teammates and reassign tasks before removing this role.'
      );
    }

    this.runInTransaction(() => {
      this.db.prepare('DELETE FROM task_supporting_roles WHERE role_slot_id = ?').run(slotId);
      this.db.prepare('DELETE FROM project_role_slots WHERE id = ?').run(slotId);
      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId,
        actorMemberId: actor.id,
        action: 'role_slot_deleted',
        summary: `Removed unused role "${str(slotRow.name)}" from ${project.key}.`,
      });
    });
  }

  public async assignMemberToRoleSlot(
    projectId: string,
    slotId: string,
    memberId: string,
    actor: WorkspaceMember
  ): Promise<ProjectRoleSlot> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);
    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can assign project roles.');
    }
    const slotRow = this.db
      .prepare('SELECT * FROM project_role_slots WHERE id = ? AND project_id = ?')
      .get(slotId, projectId);
    if (!slotRow) throw new AppError(404, 'ROLE_SLOT_NOT_FOUND', 'Project role slot not found.');
    const memberRow = this.db
      .prepare('SELECT * FROM workspace_members WHERE id = ? AND workspace_id = ?')
      .get(memberId, project.workspaceId);
    if (!memberRow) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found in this workspace.');
    const member = mapMember(memberRow);
    if (!canAssignRoleSlotMember({ name: str(slotRow.name) }, member.workspaceRole)) {
      throw new AppError(400, 'INVALID_ASSIGNEE', 'Read-only viewers can only be assigned to Stakeholder or Observer roles.');
    }
    const now = new Date().toISOString();

    this.runInTransaction(() => {
      this.db
        .prepare('INSERT OR IGNORE INTO project_role_assignments (role_slot_id, project_id, member_id, is_sample_seed, created_at) VALUES (?, ?, ?, 0, ?)')
        .run(slotId, projectId, memberId, now);

      // Ensure non-escalated project membership exists so delivery members can work on project tasks.
      // Never auto-grant project_lead from a custom/renamed responsibility slot.
      const existingPm = this.db
        .prepare('SELECT project_role FROM project_members WHERE project_id = ? AND member_id = ?')
        .get(projectId, memberId);
      if (!existingPm) {
        const safeRole: ProjectRole = member.workspaceRole === 'viewer' ? 'stakeholder' : 'flexible';
        this.db
          .prepare('INSERT INTO project_members (project_id, member_id, project_role, is_sample_seed, created_at) VALUES (?, ?, ?, 0, ?)')
          .run(projectId, memberId, safeRole, now);
      }

      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId,
        actorMemberId: actor.id,
        action: 'role_assigned',
        summary: `Assigned ${member.displayName} to ${str(slotRow.name)} on ${project.key}.`,
      });
    });

    return this.listProjectRoleSlotsSync(projectId).find((s) => s.id === slotId)!;
  }

  public async assignRoleSlotTasks(
    projectId: string,
    slotId: string,
    memberId: string,
    taskIds: string[],
    actor: WorkspaceMember
  ): Promise<{ assignedCount: number; roleSlot: ProjectRoleSlot }> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);
    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can assign tasks for a role.');
    }
    const slotRow = this.db
      .prepare('SELECT * FROM project_role_slots WHERE id = ? AND project_id = ?')
      .get(slotId, projectId);
    if (!slotRow) throw new AppError(404, 'ROLE_SLOT_NOT_FOUND', 'Project role slot not found.');
    const memberRow = this.db
      .prepare('SELECT * FROM workspace_members WHERE id = ? AND workspace_id = ?')
      .get(memberId, project.workspaceId);
    if (!memberRow) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found in this workspace.');
    const member = mapMember(memberRow);
    if (member.workspaceRole === 'viewer') {
      throw new AppError(400, 'INVALID_ASSIGNEE', 'Read-only viewers cannot own tasks.');
    }

    const uniqueTaskIds = [...new Set(taskIds)];
    if (uniqueTaskIds.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Select at least one waiting task to assign.');
    }

    const now = new Date().toISOString();
    let assignedCount = 0;

    this.runInTransaction(() => {
      const existingPm = this.db
        .prepare('SELECT project_role FROM project_members WHERE project_id = ? AND member_id = ?')
        .get(projectId, memberId);
      if (!existingPm) {
        this.db
          .prepare('INSERT INTO project_members (project_id, member_id, project_role, is_sample_seed, created_at) VALUES (?, ?, ?, 0, ?)')
          .run(projectId, memberId, 'flexible', now);
      }

      const stmtSelect = this.db.prepare(
        `SELECT id, key, reviewer_id, qa_owner_id FROM tasks
         WHERE id = ? AND project_id = ? AND responsible_role_id = ? AND primary_owner_id IS NULL AND status <> 'done'`
      );
      const stmtUpdate = this.db.prepare(
        'UPDATE tasks SET primary_owner_id = ?, updated_at = ? WHERE id = ?'
      );

      for (const tid of uniqueTaskIds) {
        const taskRow = stmtSelect.get(tid, projectId, slotId);
        if (!taskRow) continue;
        if (optStr(taskRow.reviewer_id) === memberId || optStr(taskRow.qa_owner_id) === memberId) {
          throw new AppError(
            409,
            'APPROVAL_CONFLICT',
            `Cannot assign ${str(taskRow.key)} to ${member.displayName} because they are already assigned as Reviewer or QA Owner. Reassign that gate first.`
          );
        }
        stmtUpdate.run(memberId, now, tid);
        assignedCount += 1;
      }

      if (assignedCount > 0) {
        this.recordActivity({
          workspaceId: project.workspaceId,
          projectId,
          actorMemberId: actor.id,
          action: 'task_updated',
          summary: `Assigned ${assignedCount} waiting ${str(slotRow.name)} task(s) to ${member.displayName}.`,
          metadata: { roleSlotId: slotId, memberId, assignedCount },
        });
      }
    });

    return {
      assignedCount,
      roleSlot: this.listProjectRoleSlotsSync(projectId).find((s) => s.id === slotId)!,
    };
  }

  public async unassignMemberFromRoleSlot(
    projectId: string,
    slotId: string,
    memberId: string,
    actor: WorkspaceMember
  ): Promise<ProjectRoleSlot> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);
    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can unassign project roles.');
    }
    const slotRow = this.db
      .prepare('SELECT * FROM project_role_slots WHERE id = ? AND project_id = ?')
      .get(slotId, projectId);
    if (!slotRow) throw new AppError(404, 'ROLE_SLOT_NOT_FOUND', 'Project role slot not found.');
    const memberRow = this.db.prepare('SELECT display_name FROM workspace_members WHERE id = ?').get(memberId);

    this.runInTransaction(() => {
      this.db
        .prepare('DELETE FROM project_role_assignments WHERE role_slot_id = ? AND member_id = ?')
        .run(slotId, memberId);
      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId,
        actorMemberId: actor.id,
        action: 'role_unassigned',
        summary: `Unassigned ${memberRow ? str(memberRow.display_name) : memberId} from ${str(slotRow.name)} on ${project.key}.`,
      });
    });

    return this.listProjectRoleSlotsSync(projectId).find((s) => s.id === slotId)!;
  }

  private listProjectPhasesSync(projectId: string): ProjectPhaseSummary[] {
    const phaseRows = this.db
      .prepare('SELECT * FROM project_phases WHERE project_id = ? ORDER BY display_order ASC, created_at ASC')
      .all(projectId);
    const titleById = new Map(phaseRows.map((r) => [str(r.id), str(r.title)] as const));
    const depRows = this.db
      .prepare(`
        SELECT d.phase_id, d.depends_on_phase_id
        FROM project_phase_dependencies d
        JOIN project_phases ph ON ph.id = d.phase_id
        WHERE ph.project_id = ?
      `)
      .all(projectId);
    const depsByPhase = new Map<string, string[]>();
    for (const r of depRows) {
      const pid = str(r.phase_id);
      const list = depsByPhase.get(pid) ?? [];
      list.push(str(r.depends_on_phase_id));
      depsByPhase.set(pid, list);
    }

    const taskRows = this.db
      .prepare('SELECT phase_id, status, is_blocked, primary_owner_id FROM tasks WHERE project_id = ? AND phase_id IS NOT NULL')
      .all(projectId);

    return phaseRows.map((r): ProjectPhaseSummary => {
      const id = str(r.id);
      const pTasks = taskRows.filter((t) => str(t.phase_id) === id);
      const depIds = depsByPhase.get(id) ?? [];
      return {
        id,
        workspaceId: str(r.workspace_id),
        projectId: str(r.project_id),
        title: str(r.title),
        objective: str(r.objective),
        estimatedTimespan: str(r.estimated_timespan),
        startDate: optStr(r.start_date),
        targetDate: optStr(r.target_date),
        priority: str(r.priority) as TaskPriority,
        status: str(r.status) as PhaseStatus,
        displayOrder: num(r.display_order),
        createdAt: str(r.created_at),
        updatedAt: str(r.updated_at),
        totalTasks: pTasks.length,
        doneTasks: pTasks.filter((t) => str(t.status) === 'done').length,
        blockedCount: pTasks.filter((t) => str(t.status) !== 'done' && bool(t.is_blocked)).length,
        inProgressCount: pTasks.filter((t) => str(t.status) === 'in_progress').length,
        unownedTaskCount: pTasks.filter((t) => str(t.status) !== 'done' && !t.primary_owner_id).length,
        reviewCount: pTasks.filter((t) => str(t.status) === 'review').length,
        qaCount: pTasks.filter((t) => str(t.status) === 'qa').length,
        dependsOnPhaseIds: depIds,
        dependsOnPhaseTitles: depIds.map((did) => titleById.get(did) ?? 'Phase'),
      };
    });
  }

  public async listProjectPhases(projectId: string): Promise<ProjectPhaseSummary[]> {
    return this.listProjectPhasesSync(projectId);
  }

  public async createProjectPhase(
    projectId: string,
    input: CreatePhaseInput,
    actor: WorkspaceMember
  ): Promise<ProjectPhaseSummary> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);
    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can manage project phases.');
    }

    const requestedStatus = input.status ?? 'planned';
    if (requestedStatus === 'completed') {
      throw new AppError(
        400,
        'PHASE_INCOMPLETE',
        'Add and complete at least one task before marking a phase Completed.'
      );
    }

    const depIds = [...new Set(input.dependsOnPhaseIds ?? [])];
    for (const did of depIds) {
      const depRow = this.db
        .prepare('SELECT id FROM project_phases WHERE id = ? AND project_id = ?')
        .get(did, projectId);
      if (!depRow) {
        throw new AppError(400, 'INVALID_PHASE', 'Prerequisite phase must belong to the same project.');
      }
    }

    const maxOrder = num(
      this.db.prepare('SELECT COALESCE(MAX(display_order), -1) AS mx FROM project_phases WHERE project_id = ?').get(projectId)?.mx
    );
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    this.runInTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO project_phases (
            id, workspace_id, project_id, title, objective, estimated_timespan, start_date, target_date,
            priority, status, display_order, is_sample_seed, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        `)
        .run(
          id,
          project.workspaceId,
          projectId,
          input.title.trim(),
          (input.objective ?? '').trim(),
          (input.estimatedTimespan ?? '').trim(),
          input.startDate ?? null,
          input.targetDate ?? null,
          input.priority ?? 'medium',
          input.status ?? 'planned',
          maxOrder + 1,
          now,
          now
        );

      const insDep = this.db.prepare(
        'INSERT OR IGNORE INTO project_phase_dependencies (phase_id, depends_on_phase_id, is_sample_seed, created_at) VALUES (?, ?, 0, ?)'
      );
      for (const did of depIds) {
        if (did !== id) insDep.run(id, did, now);
      }

      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId,
        actorMemberId: actor.id,
        action: 'phase_created',
        summary: `Created phase "${input.title.trim()}" on ${project.key}.`,
      });
    });

    return this.listProjectPhasesSync(projectId).find((ph) => ph.id === id)!;
  }

  public async updateProjectPhase(
    projectId: string,
    phaseId: string,
    input: UpdatePhaseInput,
    actor: WorkspaceMember
  ): Promise<ProjectPhaseSummary> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);
    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can update project phases.');
    }
    const existing = this.db
      .prepare('SELECT * FROM project_phases WHERE id = ? AND project_id = ?')
      .get(phaseId, projectId);
    if (!existing) throw new AppError(404, 'PHASE_NOT_FOUND', 'Project phase not found.');

    if (input.dependsOnPhaseIds !== undefined) {
      const otherEdges = this.db
        .prepare(`
          SELECT d.phase_id, d.depends_on_phase_id
          FROM project_phase_dependencies d
          JOIN project_phases ph ON ph.id = d.phase_id
          WHERE ph.project_id = ? AND d.phase_id <> ?
        `)
        .all(projectId, phaseId)
        .map((r) => ({ phaseId: str(r.phase_id), dependsOnPhaseId: str(r.depends_on_phase_id) }));

      const tempEdges = [...otherEdges];
      for (const did of new Set(input.dependsOnPhaseIds)) {
        const valid = this.db
          .prepare('SELECT id FROM project_phases WHERE id = ? AND project_id = ?')
          .get(did, projectId);
        if (!valid) {
          throw new AppError(400, 'INVALID_PHASE', 'Prerequisite phase must belong to the same project.');
        }
        if (wouldCreatePhaseDependencyCycle(tempEdges, phaseId, did)) {
          throw new AppError(409, 'PHASE_DEPENDENCY_CYCLE', 'Adding this phase dependency would create a cycle.');
        }
        tempEdges.push({ phaseId, dependsOnPhaseId: did });
      }
    }

    const nextStatus = input.status ?? (str(existing.status) as PhaseStatus);
    const effectiveDepIds =
      input.dependsOnPhaseIds !== undefined
        ? [...new Set(input.dependsOnPhaseIds)]
        : this.db
            .prepare('SELECT depends_on_phase_id FROM project_phase_dependencies WHERE phase_id = ?')
            .all(phaseId)
            .map((r) => str(r.depends_on_phase_id));

    if (nextStatus === 'completed') {
      const totalTasks = num(this.db.prepare('SELECT COUNT(*) AS cnt FROM tasks WHERE phase_id = ?').get(phaseId)?.cnt);
      const openTasks = num(
        this.db.prepare("SELECT COUNT(*) AS cnt FROM tasks WHERE phase_id = ? AND status <> 'done'").get(phaseId)?.cnt
      );
      if (openTasks > 0) {
        throw new AppError(
          409,
          'PHASE_INCOMPLETE',
          'Cannot mark phase Completed while tasks in this phase remain unfinished.'
        );
      }
      if (totalTasks === 0) {
        throw new AppError(
          400,
          'PHASE_INCOMPLETE',
          'Add and complete at least one task before marking a phase Completed.'
        );
      }
      for (const did of effectiveDepIds) {
        const prereq = this.db.prepare('SELECT status, title FROM project_phases WHERE id = ?').get(did);
        if (prereq && str(prereq.status) !== 'completed') {
          throw new AppError(
            409,
            'PHASE_INCOMPLETE',
            `Cannot mark phase Completed while prerequisite phase "${str(prereq.title)}" remains incomplete.`
          );
        }
      }
    }

    const now = new Date().toISOString();
    const nextTitle = input.title?.trim() || str(existing.title);
    this.runInTransaction(() => {
      this.db
        .prepare(`
          UPDATE project_phases
          SET title = ?, objective = ?, estimated_timespan = ?, start_date = ?, target_date = ?,
              priority = ?, status = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(
          nextTitle,
          input.objective !== undefined ? input.objective.trim() : str(existing.objective),
          input.estimatedTimespan !== undefined ? input.estimatedTimespan.trim() : str(existing.estimated_timespan),
          input.startDate !== undefined ? input.startDate : optStr(existing.start_date),
          input.targetDate !== undefined ? input.targetDate : optStr(existing.target_date),
          input.priority ?? (str(existing.priority) as TaskPriority),
          nextStatus,
          now,
          phaseId
        );

      if (input.dependsOnPhaseIds !== undefined) {
        this.db.prepare('DELETE FROM project_phase_dependencies WHERE phase_id = ?').run(phaseId);
        const insDep = this.db.prepare(
          'INSERT OR IGNORE INTO project_phase_dependencies (phase_id, depends_on_phase_id, is_sample_seed, created_at) VALUES (?, ?, 0, ?)'
        );
        for (const did of new Set(input.dependsOnPhaseIds)) {
          insDep.run(phaseId, did, now);
        }
      }

      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId,
        actorMemberId: actor.id,
        action: 'phase_updated',
        summary: `Updated phase "${nextTitle}" on ${project.key}.`,
      });
    });

    return this.listProjectPhasesSync(projectId).find((ph) => ph.id === phaseId)!;
  }

  public async deleteProjectPhase(projectId: string, phaseId: string, actor: WorkspaceMember): Promise<void> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);
    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can delete project phases.');
    }
    const existing = this.db
      .prepare('SELECT title FROM project_phases WHERE id = ? AND project_id = ?')
      .get(phaseId, projectId);
    if (!existing) throw new AppError(404, 'PHASE_NOT_FOUND', 'Project phase not found.');

    this.runInTransaction(() => {
      // Preserve tasks by moving them to Unplanned (phase_id = NULL)
      this.db.prepare('UPDATE tasks SET phase_id = NULL WHERE phase_id = ?').run(phaseId);
      this.db.prepare('DELETE FROM project_phase_dependencies WHERE phase_id = ? OR depends_on_phase_id = ?').run(phaseId, phaseId);
      this.db.prepare('DELETE FROM project_phases WHERE id = ?').run(phaseId);
      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId,
        actorMemberId: actor.id,
        action: 'phase_deleted',
        summary: `Deleted phase "${str(existing.title)}" on ${project.key}. Its tasks moved to Unplanned.`,
      });
    });
  }

  public async reorderProjectPhases(
    projectId: string,
    phaseIds: string[],
    actor: WorkspaceMember
  ): Promise<ProjectPhaseSummary[]> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);
    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can reorder project phases.');
    }
    const existingRows = this.db
      .prepare('SELECT id FROM project_phases WHERE project_id = ?')
      .all(projectId);
    const existingSet = new Set(existingRows.map((r) => str(r.id)));
    for (const pid of phaseIds) {
      if (!existingSet.has(pid)) {
        throw new AppError(400, 'INVALID_PHASE', 'All phases in reorder list must belong to this project.');
      }
    }

    const now = new Date().toISOString();
    this.runInTransaction(() => {
      const upd = this.db.prepare('UPDATE project_phases SET display_order = ?, updated_at = ? WHERE id = ? AND project_id = ?');
      phaseIds.forEach((pid, idx) => upd.run(idx, now, pid, projectId));
      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId,
        actorMemberId: actor.id,
        action: 'phases_reordered',
        summary: `Reordered roadmap phases on ${project.key}.`,
      });
    });

    return this.listProjectPhasesSync(projectId);
  }

  public async createMilestone(input: CreateMilestoneInput, actor: WorkspaceMember): Promise<Milestone> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(input.projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(input.projectId, actor.id);

    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can create milestones.');
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.runInTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO milestones (id, project_id, title, description, target_date, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(id, input.projectId, input.title, input.description ?? '', input.targetDate, input.status ?? 'planned', now, now);

      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId: input.projectId,
        actorMemberId: actor.id,
        action: 'milestone_created',
        summary: `Created milestone "${input.title}" on ${project.key} (target ${input.targetDate}).`,
      });
    });

    return mapMilestone(this.db.prepare('SELECT * FROM milestones WHERE id = ?').get(id)!);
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
    const allRaw = this.db.prepare('SELECT * FROM tasks ORDER BY due_date ASC, key ASC').all().map(mapTask);
    let enriched = this.enrichTasks(allRaw);

    if (filters?.projectId) enriched = enriched.filter((t) => t.projectId === filters.projectId);
    if (filters?.status) enriched = enriched.filter((t) => t.status === filters.status);
    if (filters?.priority) enriched = enriched.filter((t) => t.priority === filters.priority);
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
    if (filters?.milestoneId) enriched = enriched.filter((t) => t.milestoneId === filters.milestoneId);
    if (filters?.phaseId) enriched = enriched.filter((t) => t.phaseId === filters.phaseId);
    if (filters?.responsibleRoleId) enriched = enriched.filter((t) => t.responsibleRoleId === filters.responsibleRoleId);
    if (filters?.blockedOnly) enriched = enriched.filter((t) => t.isBlocked && t.status !== 'done');
    if (filters?.role) enriched = enriched.filter((t) => t.primaryOwnerProjectRole === filters.role);
    if (filters?.search?.trim()) {
      const q = filters.search.trim().toLowerCase();
      enriched = enriched.filter(
        (t) =>
          t.key.toLowerCase().includes(q) ||
          t.title.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q) ||
          (t.primaryOwner?.displayName.toLowerCase().includes(q) ?? false)
      );
    }

    return enriched;
  }

  public async getTaskExtensionState(taskId: string, actor: WorkspaceMember): Promise<TaskExtensionState> {
    const task = this.requireTaskSync(taskId);
    if (task.workspaceId !== actor.workspaceId) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    const requests = this.db.prepare('SELECT * FROM task_extension_requests WHERE task_id = ? ORDER BY created_at DESC').all(taskId).map(mapTaskExtension);
    const pending = requests.find((r) => r.status === 'pending');
    return {
      requests,
      canRequest: !pending && canRequestExtension(task, actor),
      canDecide: canDecideExtension(task, actor, this.getProjectRoleSync(task.projectId, actor.id), pending),
    };
  }

  public async requestTaskExtension(taskId: string, input: CreateExtensionInput, actor: WorkspaceMember): Promise<void> {
    this.runInTransaction(() => {
      const task = this.requireTaskSync(taskId);
      if (task.workspaceId !== actor.workspaceId || task.primaryOwnerId !== actor.id || actor.workspaceRole === 'viewer') {
        throw new AppError(403, 'FORBIDDEN', 'Only the assigned owner can request an extension.');
      }
      const reason = input.reason.trim();
      if (!canRequestExtension(task, actor)) throw new AppError(400, 'INVALID_EXTENSION', 'Extension requests require an open task with a due date.');
      if (!validExtensionDate(input.proposedDueDate) || input.proposedDueDate <= task.dueDate! || reason.length < 4 || reason.length > 1000) {
        throw new AppError(400, 'INVALID_EXTENSION', 'Choose a date later than the current due date and provide a reason (4–1000 characters).');
      }
      if (this.db.prepare("SELECT 1 FROM task_extension_requests WHERE task_id = ? AND status = 'pending'").get(taskId)) {
        throw new AppError(409, 'EXTENSION_PENDING', 'An extension request is already pending.');
      }
      const id = crypto.randomUUID();
      this.db.prepare('INSERT INTO task_extension_requests (id, task_id, requester_id, requester_name, original_due_date, proposed_due_date, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, taskId, actor.id, actor.displayName, task.dueDate, input.proposedDueDate, reason, new Date().toISOString());
      this.recordActivity({ workspaceId: task.workspaceId, projectId: task.projectId, taskId, actorMemberId: actor.id,
        action: 'task_updated', summary: `Requested due date extension to ${input.proposedDueDate}.`,
        metadata: { extensionRequestId: id, extensionStatus: 'pending', originalDueDate: task.dueDate, proposedDueDate: input.proposedDueDate, reason } });
    });
  }

  public async decideTaskExtension(taskId: string, input: DecideExtensionInput, actor: WorkspaceMember): Promise<void> {
    this.runInTransaction(() => {
      const task = this.requireTaskSync(taskId);
      if (task.workspaceId !== actor.workspaceId || !canManageProject(actor, this.getProjectRoleSync(task.projectId, actor.id))) {
        throw new AppError(403, 'FORBIDDEN', 'Only a project manager can decide an extension request.');
      }
      const row = this.db.prepare('SELECT * FROM task_extension_requests WHERE id = ? AND task_id = ?').get(input.requestId, taskId);
      if (!row) throw new AppError(404, 'EXTENSION_NOT_FOUND', 'Extension request not found.');
      const request = mapTaskExtension(row);
      if (request.status !== 'pending') throw new AppError(409, 'EXTENSION_DECIDED', 'This extension request was already decided.');
      if (!canDecideExtension(task, actor, this.getProjectRoleSync(task.projectId, actor.id), request)) {
        throw new AppError(403, 'FORBIDDEN', 'Extension decisions require an independent manager.');
      }
      const reason = input.reason.trim();
      if (!['approved', 'rejected'].includes(input.decision) || reason.length > 1000 || (input.decision === 'rejected' && reason.length < 4)) {
        throw new AppError(400, 'INVALID_EXTENSION', 'Provide a valid decision and a reason when rejecting.');
      }
      const now = new Date().toISOString();
      if (input.decision === 'approved') {
        if (task.status === 'done' || task.dueDate !== request.originalDueDate || task.primaryOwnerId !== request.requesterId) {
          throw new AppError(409, 'EXTENSION_STALE', 'Task owner, status, or due date changed. Reject this stale request and ask for a new one.');
        }
        this.db.prepare('UPDATE tasks SET due_date = ?, updated_at = ? WHERE id = ?').run(request.proposedDueDate, now, taskId);
      }
      this.db.prepare('UPDATE task_extension_requests SET status = ?, decided_by_id = ?, decided_by_name = ?, decision_reason = ?, decided_at = ? WHERE id = ?')
        .run(input.decision, actor.id, actor.displayName, reason || null, now, request.id);
      this.recordActivity({ workspaceId: task.workspaceId, projectId: task.projectId, taskId, actorMemberId: actor.id,
        action: 'task_updated', summary: input.decision === 'approved' ? `Approved due date extension to ${request.proposedDueDate}.` : 'Rejected due date extension request.',
        metadata: { extensionRequestId: request.id, extensionStatus: input.decision, originalDueDate: request.originalDueDate, proposedDueDate: request.proposedDueDate, reason } });
    });
  }

  public async getTaskById(taskId: string): Promise<Task | null> {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
    return row ? mapTask(row) : null;
  }

  public async getTaskDetail(taskId: string, actor: WorkspaceMember): Promise<TaskDetail | null> {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
    if (!row) return null;
    const raw = mapTask(row);
    const [base] = this.enrichTasks([raw]);
    if (!base) return null;

    const depRows = this.db
      .prepare(`
        SELECT t.id, t.key, t.title, t.status, t.project_id, p.name AS project_name, t.is_blocked,
               wm.display_name AS primary_owner_name
        FROM task_dependencies d
        JOIN tasks t ON t.id = d.depends_on_task_id
        JOIN projects p ON p.id = t.project_id
        LEFT JOIN workspace_members wm ON wm.id = t.primary_owner_id
        WHERE d.task_id = ?
        ORDER BY t.key ASC
      `)
      .all(taskId);
    const dependencies: TaskDependencyRef[] = depRows.map((r) => ({
      taskId: str(r.id),
      key: str(r.key),
      title: str(r.title),
      status: str(r.status) as TaskStatus,
      projectId: str(r.project_id),
      projectName: str(r.project_name),
      isBlocked: bool(r.is_blocked),
      primaryOwnerName: optStr(r.primary_owner_name),
    }));

    const dependentRows = this.db
      .prepare(`
        SELECT t.id, t.key, t.title, t.status, t.project_id, p.name AS project_name, t.is_blocked,
               wm.display_name AS primary_owner_name
        FROM task_dependencies d
        JOIN tasks t ON t.id = d.task_id
        JOIN projects p ON p.id = t.project_id
        LEFT JOIN workspace_members wm ON wm.id = t.primary_owner_id
        WHERE d.depends_on_task_id = ?
        ORDER BY t.key ASC
      `)
      .all(taskId);
    const dependents: TaskDependencyRef[] = dependentRows.map((r) => ({
      taskId: str(r.id),
      key: str(r.key),
      title: str(r.title),
      status: str(r.status) as TaskStatus,
      projectId: str(r.project_id),
      projectName: str(r.project_name),
      isBlocked: bool(r.is_blocked),
      primaryOwnerName: optStr(r.primary_owner_name),
    }));

    const links: TaskLink[] = this.db
      .prepare(`
        SELECT l.*, wm.display_name AS added_by_name
        FROM task_links l
        JOIN workspace_members wm ON wm.id = l.added_by_member_id
        WHERE l.task_id = ?
        ORDER BY l.created_at DESC
      `)
      .all(taskId)
      .map((r) => ({
        id: str(r.id),
        taskId: str(r.task_id),
        kind: str(r.kind) as EvidenceKind,
        label: str(r.label),
        url: str(r.url),
        addedByMemberId: str(r.added_by_member_id),
        addedByName: str(r.added_by_name),
        createdAt: str(r.created_at),
      }));

    const checkins: TaskCheckin[] = this.db
      .prepare(`
        SELECT c.*, wm.display_name AS author_name
        FROM task_checkins c
        JOIN workspace_members wm ON wm.id = c.author_member_id
        WHERE c.task_id = ?
        ORDER BY c.created_at DESC
      `)
      .all(taskId)
      .map((r) => ({
        id: str(r.id),
        taskId: str(r.task_id),
        authorMemberId: str(r.author_member_id),
        authorName: str(r.author_name),
        summary: str(r.summary),
        nextAction: str(r.next_action),
        evidenceUrl: optStr(r.evidence_url),
        flaggedBlocker: bool(r.flagged_blocker),
        createdAt: str(r.created_at),
      }));

    const activity = this.mapActivityRows(
      this.db
        .prepare(`
          SELECT a.*, wm.display_name AS actor_name, p.key AS project_key, t.key AS task_key
          FROM activity_events a
          JOIN workspace_members wm ON wm.id = a.actor_member_id
          LEFT JOIN projects p ON p.id = a.project_id
          LEFT JOIN tasks t ON t.id = a.task_id
          WHERE a.task_id = ?
          ORDER BY a.created_at DESC
          LIMIT 40
        `)
        .all(taskId)
    );

    const workflowActivity = this.mapActivityRows(
      this.db.prepare(`
        SELECT a.*, wm.display_name AS actor_name, p.key AS project_key, t.key AS task_key
        FROM activity_events a
        JOIN workspace_members wm ON wm.id = a.actor_member_id
        LEFT JOIN projects p ON p.id = a.project_id
        LEFT JOIN tasks t ON t.id = a.task_id
        WHERE a.task_id = ?
          AND a.action IN ('status_changed', 'review_approved', 'review_changes_requested', 'qa_passed', 'qa_rejected')
        ORDER BY a.created_at DESC, a.rowid DESC
        LIMIT 50
      `).all(taskId)
    );

    const projectRole = this.getProjectRoleSync(raw.projectId, actor.id);
    const isProjectMember = projectRole !== null;
    const unresolvedDeps = dependencies.filter((d) => d.status !== 'done');
    const supporterIds = base.supporters.map((s) => s.id);
    const canEdit = canMutateProjectTasks(actor, isProjectMember);

    const projectRow = this.db.prepare('SELECT require_review_evidence FROM projects WHERE id = ?').get(raw.projectId);
    const projectRequireReviewEvidence = bool(projectRow?.require_review_evidence);
    const projectSlotMap = this.loadRoleSlotsByProjectMember().get(raw.projectId) ?? new Map<string, Array<{ id: string; name: string }>>();

    const projectMembers = this.db
      .prepare(`
        SELECT wm.id, wm.display_name, wm.title, wm.workspace_role, pm.project_role
        FROM project_members pm
        JOIN workspace_members wm ON wm.id = pm.member_id
        WHERE pm.project_id = ?
        ORDER BY wm.display_name ASC
      `)
      .all(raw.projectId)
      .map((r) => {
        const mid = str(r.id);
        const slots = projectSlotMap.get(mid) ?? [];
        return {
          id: mid,
          displayName: str(r.display_name),
          title: str(r.title),
          workspaceRole: str(r.workspace_role) as WorkspaceRole,
          projectRole: str(r.project_role) as ProjectRole,
          roleSlotIds: slots.map((s) => s.id),
          roleSlotNames: slots.map((s) => s.name),
        };
      });

    return {
      ...base,
      dependencies,
      dependents,
      links,
      checkins,
      activity,
      workflowActivity,
      projectRequireReviewEvidence,
      projectMembers,
      allowedTransitions: getTransitionOptionsForActor(
        actor,
        projectRole,
        isProjectMember,
        raw,
        unresolvedDeps,
        supporterIds
      ),
      permissions: {
        canEdit,
        canDelete: canDeleteTask(actor, projectRole),
        canReview: canReviewTask(actor, raw, projectRole, supporterIds),
        canQa: canQaTask(actor, raw, projectRole, supporterIds),
        canManageBlocker: canEdit,
        canAssignApprovalGates: canAssignApprovalGates(actor, projectRole),
      },
    };
  }

  public async createTask(input: CreateTaskInput, actor: WorkspaceMember): Promise<TaskDetail> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(input.projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(input.projectId, actor.id);

    if (!canMutateProjectTasks(actor, actorProjectRole !== null)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to create tasks in this project.');
    }

    this.requireMemberExists(input.primaryOwnerId, 'Primary owner');
    this.requireMemberExists(input.reviewerId, 'Reviewer');
    this.requireMemberExists(input.qaOwnerId, 'QA owner');
    for (const sid of input.supporterIds ?? []) {
      this.requireMemberExists(sid, 'Supporting member');
    }

    const nextSupporters = (input.supporterIds ?? []).filter((sid) => sid !== (input.primaryOwnerId ?? null));
    const approvalCheck = validateApprovalAssignments({
      actor,
      actorProjectRole,
      isUpdate: false,
      existingReviewerId: null,
      existingQaOwnerId: null,
      nextPrimaryOwnerId: input.primaryOwnerId ?? null,
      nextSupporterIds: nextSupporters,
      nextReviewerId: input.reviewerId ?? null,
      nextQaOwnerId: input.qaOwnerId ?? null,
      resolveAssignee: (memberId) => this.resolveApprovalAssigneeSync(input.projectId, memberId),
    });
    if (!approvalCheck.ok) {
      throw new AppError(approvalCheck.status, approvalCheck.code, approvalCheck.message);
    }

    if (input.milestoneId) {
      const ms = this.db
        .prepare('SELECT id FROM milestones WHERE id = ? AND project_id = ?')
        .get(input.milestoneId, input.projectId);
      if (!ms) throw new AppError(400, 'INVALID_MILESTONE', 'Selected milestone does not belong to this project.');
    }
    if (input.phaseId) {
      const ph = this.db
        .prepare('SELECT id FROM project_phases WHERE id = ? AND project_id = ?')
        .get(input.phaseId, input.projectId);
      if (!ph) throw new AppError(400, 'INVALID_PHASE', 'Selected phase does not belong to this project.');
    }
    if (input.responsibleRoleId) {
      const rs = this.db
        .prepare('SELECT id FROM project_role_slots WHERE id = ? AND project_id = ?')
        .get(input.responsibleRoleId, input.projectId);
      if (!rs) throw new AppError(400, 'INVALID_ROLE_SLOT', 'Selected responsible role does not belong to this project.');
    }
    for (const rsid of input.supportingRoleIds ?? []) {
      const rs = this.db
        .prepare('SELECT id FROM project_role_slots WHERE id = ? AND project_id = ?')
        .get(rsid, input.projectId);
      if (!rs) throw new AppError(400, 'INVALID_ROLE_SLOT', 'Supporting role must belong to this project.');
    }
    if ((input.status ?? 'backlog') === 'in_progress' && !input.primaryOwnerId) {
      throw new AppError(400, 'PREREQUISITE_MISSING', 'Assign a primary owner before creating a task in In Progress.');
    }
    if (input.status === 'in_progress' && input.primaryOwnerId !== actor.id) {
      throw new AppError(403, 'FORBIDDEN', 'Only the assigned owner can start work. Create this task in Ready instead.');
    }


    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const key = this.getNextTaskKey(project.id, project.key);

    this.runInTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO tasks (
            id, workspace_id, project_id, key, milestone_id, phase_id, responsible_role_id, title, description,
            acceptance_criteria, status, priority, primary_owner_id, reviewer_id, qa_owner_id,
            estimated_hours, estimate_unit, due_date, is_blocked, status_changed_at, completed_at, is_demo,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?, ?)
        `)
        .run(
          id,
          project.workspaceId,
          project.id,
          key,
          input.milestoneId ?? null,
          input.phaseId ?? null,
          input.responsibleRoleId ?? null,
          input.title,
          input.description ?? '',
          input.acceptanceCriteria ?? '',
          input.status ?? 'backlog',
          input.priority ?? 'medium',
          input.primaryOwnerId ?? null,
          input.reviewerId ?? null,
          input.qaOwnerId ?? null,
          input.estimatedHours ?? null,
          input.estimateUnit ?? 'hours',
          input.dueDate ?? null,
          now,
          0,
          now,
          now
        );

      const insSup = this.db.prepare('INSERT OR IGNORE INTO task_supporters (task_id, member_id, created_at) VALUES (?, ?, ?)');
      for (const sid of input.supporterIds ?? []) {
        if (sid !== input.primaryOwnerId) {
          insSup.run(id, sid, now);
        }
      }

      const insSupRole = this.db.prepare(
        'INSERT OR IGNORE INTO task_supporting_roles (task_id, role_slot_id, is_sample_seed, created_at) VALUES (?, ?, 0, ?)'
      );
      for (const rsid of input.supportingRoleIds ?? []) {
        if (rsid !== input.responsibleRoleId) {
          insSupRole.run(id, rsid, now);
        }
      }

      if (input.dependsOnTaskIds?.length) {
        const edges = this.loadDependencies();
        const insDep = this.db.prepare(
          'INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_task_id, is_sample_seed, created_at) VALUES (?, ?, 0, ?)'
        );
        for (const depId of new Set(input.dependsOnTaskIds)) {
          const depRow = this.db.prepare('SELECT id, workspace_id FROM tasks WHERE id = ?').get(depId);
          if (!depRow || str(depRow.workspace_id) !== project.workspaceId) continue;
          if (!wouldCreateDependencyCycle(edges, id, depId)) {
            insDep.run(id, depId, now);
            edges.push({ taskId: id, dependsOnTaskId: depId });
          }
        }
      }

      if (input.initialLink?.label && input.initialLink?.url) {
        this.db
          .prepare(`
            INSERT INTO task_links (id, task_id, kind, label, url, added_by_member_id, is_sample_seed, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 0, ?)
          `)
          .run(
            crypto.randomUUID(),
            id,
            detectEvidenceKind(input.initialLink.url),
            input.initialLink.label,
            input.initialLink.url,
            actor.id,
            now
          );
      }

      if (input.phaseId) {
        const ph = this.db.prepare('SELECT id, title, status FROM project_phases WHERE id = ?').get(input.phaseId);
        if (ph && str(ph.status) === 'completed') {
          this.db.prepare("UPDATE project_phases SET status = 'active', updated_at = ? WHERE id = ?").run(now, input.phaseId);
          this.recordActivity({
            workspaceId: project.workspaceId,
            projectId: project.id,
            actorMemberId: actor.id,
            action: 'phase_updated',
            summary: `Reopened phase "${str(ph.title)}" because incomplete task ${key} was added.`,
          });
        }
      }
      if (project.status === 'completed') {
        this.db.prepare("UPDATE projects SET status = 'active', updated_at = ? WHERE id = ?").run(now, project.id);
        this.recordActivity({
          workspaceId: project.workspaceId,
          projectId: project.id,
          actorMemberId: actor.id,
          action: 'project_updated',
          summary: `Reopened project ${project.key} because incomplete task ${key} was added.`,
        });
      }

      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId: project.id,
        taskId: id,
        actorMemberId: actor.id,
        action: 'task_created',
        summary: `Created ${key}: ${input.title}.`,
        metadata: { status: input.status ?? 'backlog', priority: input.priority ?? 'medium' },
      });
    });

    const detail = await this.getTaskDetail(id, actor);
    if (!detail) throw new AppError(500, 'TASK_READ_FAILED', 'Unable to load newly created task.');
    return detail;
  }

  public async updateTask(taskId: string, input: UpdateTaskInput, actor: WorkspaceMember): Promise<TaskDetail> {
    const existing = this.requireTaskSync(taskId);
    if (input.expectedUpdatedAt !== undefined && existing.updatedAt !== input.expectedUpdatedAt) {
      throw new AppError(409, 'STALE_ASSIGNMENT', 'Task changed after the preview. Refresh and try again.');
    }
    const projectRole = this.getProjectRoleSync(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, projectRole !== null)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to edit tasks in this project.');
    }

    if (!canManageProject(actor, projectRole) &&
        ((input.primaryOwnerId !== undefined && input.primaryOwnerId !== existing.primaryOwnerId) ||
         (input.dueDate !== undefined && input.dueDate !== existing.dueDate))) {
      throw new AppError(403, 'FORBIDDEN', 'Only project managers can change the task owner or due date. Request an extension to propose a new deadline.');
    }
    if (input.primaryOwnerId !== undefined) this.requireMemberExists(input.primaryOwnerId, 'Primary owner');
    if (input.reviewerId !== undefined) this.requireMemberExists(input.reviewerId, 'Reviewer');
    if (input.qaOwnerId !== undefined) this.requireMemberExists(input.qaOwnerId, 'QA owner');
    if (input.supporterIds) {
      for (const sid of input.supporterIds) this.requireMemberExists(sid, 'Supporting member');
    }

    if (input.milestoneId) {
      const ms = this.db
        .prepare('SELECT id FROM milestones WHERE id = ? AND project_id = ?')
        .get(input.milestoneId, existing.projectId);
      if (!ms) throw new AppError(400, 'INVALID_MILESTONE', 'Selected milestone does not belong to this project.');
    }
    if (input.phaseId) {
      const ph = this.db
        .prepare('SELECT id FROM project_phases WHERE id = ? AND project_id = ?')
        .get(input.phaseId, existing.projectId);
      if (!ph) throw new AppError(400, 'INVALID_PHASE', 'Selected phase does not belong to this project.');
    }
    if (input.responsibleRoleId) {
      const rs = this.db
        .prepare('SELECT id FROM project_role_slots WHERE id = ? AND project_id = ?')
        .get(input.responsibleRoleId, existing.projectId);
      if (!rs) throw new AppError(400, 'INVALID_ROLE_SLOT', 'Selected responsible role does not belong to this project.');
    }
    if (input.supportingRoleIds) {
      for (const rsid of input.supportingRoleIds) {
        const rs = this.db
          .prepare('SELECT id FROM project_role_slots WHERE id = ? AND project_id = ?')
          .get(rsid, existing.projectId);
        if (!rs) throw new AppError(400, 'INVALID_ROLE_SLOT', 'Supporting role must belong to this project.');
      }
    }

    const nextPrimary = input.primaryOwnerId !== undefined ? input.primaryOwnerId : existing.primaryOwnerId;
    const nextReviewer = input.reviewerId !== undefined ? input.reviewerId : existing.reviewerId;
    const nextQaOwner = input.qaOwnerId !== undefined ? input.qaOwnerId : existing.qaOwnerId;
    const currentSupporters = this.getTaskSupporterIdsSync(taskId);
    const nextSupporters = (input.supporterIds !== undefined ? input.supporterIds : currentSupporters).filter(
      (sid) => sid !== nextPrimary
    );

    const approvalCheck = validateApprovalAssignments({
      actor,
      actorProjectRole: projectRole,
      isUpdate: true,
      existingReviewerId: existing.reviewerId,
      existingQaOwnerId: existing.qaOwnerId,
      nextPrimaryOwnerId: nextPrimary,
      nextSupporterIds: nextSupporters,
      nextReviewerId: nextReviewer,
      nextQaOwnerId: nextQaOwner,
      resolveAssignee: (memberId) => this.resolveApprovalAssigneeSync(existing.projectId, memberId),
    });
    if (!approvalCheck.ok) {
      throw new AppError(approvalCheck.status, approvalCheck.code, approvalCheck.message);
    }

    const memberLabel = (memberId: string | null) => {
      if (!memberId) return 'Unassigned';
      const row = this.db.prepare('SELECT display_name FROM workspace_members WHERE id = ?').get(memberId);
      return row ? str(row.display_name) : memberId;
    };

    const now = new Date().toISOString();
    this.runInTransaction(() => {
      const result = this.db
        .prepare(`
          UPDATE tasks
          SET milestone_id = ?, phase_id = ?, responsible_role_id = ?,
              title = ?, description = ?, acceptance_criteria = ?,
              priority = ?, primary_owner_id = ?, reviewer_id = ?, qa_owner_id = ?,
              estimated_hours = ?, estimate_unit = ?, due_date = ?, updated_at = ?
          WHERE id = ? AND (? IS NULL OR updated_at = ?)
            AND (? = 0 OR primary_owner_id IS NULL)
            AND (? = 0 OR reviewer_id IS NULL)
            AND (? = 0 OR qa_owner_id IS NULL)
        `)
        .run(
          input.milestoneId !== undefined ? input.milestoneId : existing.milestoneId,
          input.phaseId !== undefined ? input.phaseId : existing.phaseId,
          input.responsibleRoleId !== undefined ? input.responsibleRoleId : existing.responsibleRoleId,
          input.title ?? existing.title,
          input.description ?? existing.description,
          input.acceptanceCriteria ?? existing.acceptanceCriteria,
          input.priority ?? existing.priority,
          nextPrimary,
          nextReviewer,
          nextQaOwner,
          input.estimatedHours !== undefined ? input.estimatedHours : existing.estimatedHours,
          input.estimateUnit ?? existing.estimateUnit,
          input.dueDate !== undefined ? input.dueDate : existing.dueDate,
          now,
          taskId,
          input.expectedUpdatedAt ?? null,
          input.expectedUpdatedAt ?? null,
          input.expectedUpdatedAt !== undefined && input.primaryOwnerId !== undefined ? 1 : 0,
          input.expectedUpdatedAt !== undefined && input.reviewerId !== undefined ? 1 : 0,
          input.expectedUpdatedAt !== undefined && input.qaOwnerId !== undefined ? 1 : 0
        );
      if (Number((result as { changes: number | bigint }).changes) !== 1) {
        throw new AppError(409, 'STALE_ASSIGNMENT', 'Task changed after the preview. Refresh and try again.');
      }

      if (input.supportingRoleIds !== undefined) {
        this.db.prepare('DELETE FROM task_supporting_roles WHERE task_id = ?').run(taskId);
        const insSupRole = this.db.prepare(
          'INSERT OR IGNORE INTO task_supporting_roles (task_id, role_slot_id, is_sample_seed, created_at) VALUES (?, ?, 0, ?)'
        );
        const nextRole = input.responsibleRoleId !== undefined ? input.responsibleRoleId : existing.responsibleRoleId;
        for (const rsid of input.supportingRoleIds) {
          if (rsid !== nextRole) insSupRole.run(taskId, rsid, now);
        }
      }

      if (input.supporterIds !== undefined) {
        this.db.prepare('DELETE FROM task_supporters WHERE task_id = ?').run(taskId);
        const insSup = this.db.prepare('INSERT OR IGNORE INTO task_supporters (task_id, member_id, created_at) VALUES (?, ?, ?)');
        for (const sid of nextSupporters) {
          insSup.run(taskId, sid, now);
        }
      }

      if (nextReviewer !== existing.reviewerId) {
        this.recordActivity({
          workspaceId: existing.workspaceId,
          projectId: existing.projectId,
          taskId,
          actorMemberId: actor.id,
          action: 'approval_gate_reassigned',
          summary: `Reassigned Reviewer on ${existing.key} from ${memberLabel(existing.reviewerId)} to ${memberLabel(nextReviewer)}.`,
          metadata: { field: 'reviewerId', fromMemberId: existing.reviewerId, toMemberId: nextReviewer },
        });
      }

      if (nextQaOwner !== existing.qaOwnerId) {
        this.recordActivity({
          workspaceId: existing.workspaceId,
          projectId: existing.projectId,
          taskId,
          actorMemberId: actor.id,
          action: 'approval_gate_reassigned',
          summary: `Reassigned QA Owner on ${existing.key} from ${memberLabel(existing.qaOwnerId)} to ${memberLabel(nextQaOwner)}.`,
          metadata: { field: 'qaOwnerId', fromMemberId: existing.qaOwnerId, toMemberId: nextQaOwner },
        });
      }

      if (existing.status !== 'done' && input.phaseId !== undefined && input.phaseId !== existing.phaseId && input.phaseId) {
        const targetPhase = this.db.prepare('SELECT id, title, status FROM project_phases WHERE id = ?').get(input.phaseId);
        if (targetPhase && str(targetPhase.status) === 'completed') {
          this.db.prepare("UPDATE project_phases SET status = 'active', updated_at = ? WHERE id = ?").run(now, input.phaseId);
          this.recordActivity({
            workspaceId: existing.workspaceId,
            projectId: existing.projectId,
            taskId,
            actorMemberId: actor.id,
            action: 'phase_updated',
            summary: `Reopened phase "${str(targetPhase.title)}" because open task ${existing.key} moved into it.`,
          });
        }
      }

      const changedFields = Object.keys(input).filter((field) => field !== 'expectedUpdatedAt');
      this.recordActivity({
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        taskId,
        actorMemberId: actor.id,
        action: 'task_updated',
        summary: `Updated ${existing.key} (${changedFields.join(', ')}).`,
      });
    });

    return (await this.getTaskDetail(taskId, actor))!;
  }

  public async deleteTask(taskId: string, actor: WorkspaceMember): Promise<void> {
    const existing = this.requireTaskSync(taskId);
    const projectRole = this.getProjectRoleSync(existing.projectId, actor.id);
    if (!canDeleteTask(actor, projectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can delete tasks.');
    }

    this.runInTransaction(() => {
      this.recordActivity({
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        taskId: null,
        actorMemberId: actor.id,
        action: 'task_deleted',
        summary: `Deleted ${existing.key}: ${existing.title}.`,
      });
      this.db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
    });
  }

  public async transitionTask(
    taskId: string,
    targetStatus: TaskStatus,
    note: string,
    actor: WorkspaceMember,
    options?: TransitionTaskOptions
  ): Promise<TaskDetail> {
    const existing = this.requireTaskSync(taskId);
    const projectRole = this.getProjectRoleSync(existing.projectId, actor.id);
    const projectRow = this.db.prepare('SELECT require_review_evidence FROM projects WHERE id = ?').get(existing.projectId);
    const requireReviewEvidence = bool(projectRow?.require_review_evidence);

    const unresolvedDeps = this.db
      .prepare(`
        SELECT t.id, t.key, t.title, t.status, t.project_id, p.name AS project_name, t.is_blocked,
               wm.display_name AS primary_owner_name
        FROM task_dependencies d
        JOIN tasks t ON t.id = d.depends_on_task_id
        JOIN projects p ON p.id = t.project_id
        LEFT JOIN workspace_members wm ON wm.id = t.primary_owner_id
        WHERE d.task_id = ? AND t.status <> 'done'
      `)
      .all(taskId)
      .map((r) => ({
        taskId: str(r.id),
        key: str(r.key),
        title: str(r.title),
        status: str(r.status) as TaskStatus,
        projectId: str(r.project_id),
        projectName: str(r.project_name),
        isBlocked: bool(r.is_blocked),
        primaryOwnerName: optStr(r.primary_owner_name),
      }));

    const existingLinkCount = num(this.db.prepare('SELECT COUNT(*) AS cnt FROM task_links WHERE task_id = ?').get(taskId)?.cnt);
    const evidenceLink = parseReviewEvidence(options?.evidenceLink, existing.status, targetStatus);
    const hasIncomingLink = evidenceLink !== null;
    const supporterIds = this.getTaskSupporterIdsSync(taskId);
    const submissionSummary = (options?.submissionSummary ?? '').trim() || note.trim();

    const result = validateTaskTransition({
      actor,
      projectRole,
      isProjectMember: projectRole !== null,
      task: existing,
      supporterIds,
      targetStatus,
      note,
      unresolvedDependencies: unresolvedDeps,
      allowDependencyOverride: Boolean(options?.allowDependencyOverride),
      submissionSummary,
      requireReviewEvidence,
      linkCount: existingLinkCount + (hasIncomingLink ? 1 : 0),
    });

    if (!result.ok) {
      const status =
        result.code === 'FORBIDDEN'
          ? 403
          : result.code === 'BLOCKED' || result.code === 'UNRESOLVED_DEPENDENCIES'
            ? 409
            : 400;
      throw new AppError(status, result.code, result.message);
    }

    const now = new Date().toISOString();
    const trimmedNote = note.trim();
    const completedAt = targetStatus === 'done' ? now : existing.status === 'done' ? null : existing.completedAt;

    const isOverride = Boolean(
      existing.primaryOwnerId &&
        existing.primaryOwnerId !== actor.id &&
        existing.status !== 'review' &&
        existing.status !== 'qa' &&
        !(existing.status === 'done' && targetStatus === 'qa')
    );
    const isDepOverride = result.isDependencyOverride;
    let summary = `Moved ${existing.key} from ${existing.status} to ${targetStatus}.`;
    if (result.action === 'review_changes_requested') {
      summary = `Requested changes on ${existing.key} (returned to ${targetStatus}): ${trimmedNote}`;
    } else if (result.action === 'review_approved') {
      summary = `Approved ${existing.key} from Review to QA${trimmedNote ? `: ${trimmedNote}` : '.'}`;
    } else if (result.action === 'qa_rejected') {
      summary = `Rejected ${existing.key} from QA back to ${targetStatus}: ${trimmedNote}`;
    } else if (result.action === 'qa_passed') {
      summary = `Passed QA on ${existing.key} and marked Done${trimmedNote ? `: ${trimmedNote}` : '.'}`;
    } else if (trimmedNote) {
      summary = `Moved ${existing.key} from ${existing.status} to ${targetStatus}: ${trimmedNote}`;
    }

    if (isDepOverride) {
      const blockingKeys = unresolvedDeps.map((d) => d.key).join(', ');
      summary = `Dependency override (open: ${blockingKeys}): ${summary}`;
    } else if (isOverride) {
      summary = 'Lead override on behalf of assigned owner: ' + summary;
    }

    this.runInTransaction(() => {
      if (evidenceLink) {
        const kind = detectEvidenceKind(evidenceLink.url);
        this.db
          .prepare(`
            INSERT INTO task_links (id, task_id, kind, label, url, added_by_member_id, is_sample_seed, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 0, ?)
          `)
          .run(crypto.randomUUID(), taskId, kind, evidenceLink.label, evidenceLink.url, actor.id, now);
      }

      this.db
        .prepare(`
          UPDATE tasks
          SET status = ?, status_changed_at = ?, completed_at = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(targetStatus, now, completedAt, now, taskId);

      if (existing.status === 'in_progress' && targetStatus === 'review' && submissionSummary.length >= 4) {
        this.db
          .prepare(`
            INSERT INTO task_checkins (id, task_id, author_member_id, summary, next_action, evidence_url, flagged_blocker, is_sample_seed, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)
          `)
          .run(
            crypto.randomUUID(),
            taskId,
            actor.id,
            submissionSummary.slice(0, 800),
            'Review submitted work.',
            evidenceLink?.url ?? null,
            now
          );
      }

      // Automatically reopen a completed phase or project when a completed task is reopened.
      if (existing.status === 'done' && targetStatus !== 'done') {
        if (existing.phaseId) {
          const phRow = this.db.prepare('SELECT title, status FROM project_phases WHERE id = ?').get(existing.phaseId);
          if (phRow && str(phRow.status) === 'completed') {
            this.db.prepare("UPDATE project_phases SET status = 'active', updated_at = ? WHERE id = ?").run(now, existing.phaseId);
            this.recordActivity({
              workspaceId: existing.workspaceId,
              projectId: existing.projectId,
              taskId,
              actorMemberId: actor.id,
              action: 'phase_updated',
              summary: `Reopened phase "${str(phRow.title)}" because task ${existing.key} was reopened.`,
            });
          }
        }
        const projRow = this.db.prepare('SELECT key, status FROM projects WHERE id = ?').get(existing.projectId);
        if (projRow && str(projRow.status) === 'completed') {
          this.db.prepare("UPDATE projects SET status = 'active', updated_at = ? WHERE id = ?").run(now, existing.projectId);
          this.recordActivity({
            workspaceId: existing.workspaceId,
            projectId: existing.projectId,
            taskId,
            actorMemberId: actor.id,
            action: 'project_updated',
            summary: `Reopened project ${str(projRow.key)} because task ${existing.key} was reopened.`,
          });
        }
      }

      this.recordActivity({
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        taskId,
        actorMemberId: actor.id,
        action: result.action,
        summary,
        metadata: {
          from: existing.status,
          to: targetStatus,
          note: trimmedNote || null,
          submission_summary: existing.status === 'in_progress' && targetStatus === 'review' ? submissionSummary : null,
          is_override: isOverride,
          dependency_override: isDepOverride,
          blocking_keys: isDepOverride ? unresolvedDeps.map((d) => d.key).join(', ') : null,
          assigned_owner_id: existing.primaryOwnerId,
        },
      });
    });

    return (await this.getTaskDetail(taskId, actor))!;
  }

  public async requestTaskCoverage(
    taskId: string,
    gate: 'reviewer' | 'qa' | 'both',
    note: string,
    actor: WorkspaceMember
  ): Promise<void> {
    const existing = this.requireTaskSync(taskId);
    const projectRole = this.getProjectRoleSync(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, projectRole !== null)) {
      throw new AppError(403, 'FORBIDDEN', 'Only eligible project members can request approval coverage.');
    }
    const label = gate === 'both' ? 'reviewer and QA owner' : gate === 'reviewer' ? 'reviewer' : 'QA owner';
    const trimmed = note.trim();
    this.recordActivity({
      workspaceId: existing.workspaceId,
      projectId: existing.projectId,
      taskId,
      actorMemberId: actor.id,
      action: 'coverage_requested',
      summary: `${actor.displayName} requested ${label} coverage${trimmed ? `: ${trimmed}` : '.'}`,
      metadata: { gate, note: trimmed || null },
    });
  }

  public async updateBlocker(taskId: string, input: UpdateBlockerInput, actor: WorkspaceMember): Promise<TaskDetail> {
    const existing = this.requireTaskSync(taskId);
    const projectRole = this.getProjectRoleSync(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, projectRole !== null)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to update blocker state on this task.');
    }

    const now = new Date().toISOString();
    if (input.isBlocked) {
      this.requireMemberExists(input.ownerId, 'Blocker owner');
      this.runInTransaction(() => {
        this.db
          .prepare(`
            UPDATE tasks
            SET is_blocked = 1, blocker_reason = ?, blocker_owner_id = ?, blocker_next_action = ?,
                blocked_since = ?, updated_at = ?
            WHERE id = ?
          `)
          .run(input.reason, input.ownerId, input.nextAction, existing.blockedSince ?? now, now, taskId);

        this.recordActivity({
          workspaceId: existing.workspaceId,
          projectId: existing.projectId,
          taskId,
          actorMemberId: actor.id,
          action: 'blocker_flagged',
          summary: `Flagged ${existing.key} as blocked: ${input.reason}`,
          metadata: { blockerOwnerId: input.ownerId },
        });
      });
    } else {
      this.runInTransaction(() => {
        this.db
          .prepare(`
            UPDATE tasks
            SET is_blocked = 0, blocker_reason = NULL, blocker_owner_id = NULL, blocker_next_action = NULL,
                blocked_since = NULL, updated_at = ?
            WHERE id = ?
          `)
          .run(now, taskId);

        const note = input.resolutionNote?.trim();
        this.recordActivity({
          workspaceId: existing.workspaceId,
          projectId: existing.projectId,
          taskId,
          actorMemberId: actor.id,
          action: 'blocker_cleared',
          summary: `Cleared blocker on ${existing.key}${note ? `: ${note}` : '.'}`,
        });
      });
    }

    return (await this.getTaskDetail(taskId, actor))!;
  }

  public async addDependency(taskId: string, dependsOnTaskId: string, actor: WorkspaceMember): Promise<TaskDetail> {
    const existing = this.requireTaskSync(taskId);
    const prereq = this.requireTaskSync(dependsOnTaskId);
    const projectRole = this.getProjectRoleSync(existing.projectId, actor.id);

    if (!canMutateProjectTasks(actor, projectRole !== null)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to edit dependencies on this task.');
    }

    if (taskId === dependsOnTaskId) {
      throw new AppError(400, 'SELF_DEPENDENCY', 'A task cannot depend on itself.');
    }

    const already = this.db
      .prepare('SELECT 1 FROM task_dependencies WHERE task_id = ? AND depends_on_task_id = ?')
      .get(taskId, dependsOnTaskId);
    if (already) {
      throw new AppError(409, 'DUPLICATE_DEPENDENCY', `${existing.key} already depends on ${prereq.key}.`);
    }

    const edges = this.loadDependencies();
    if (wouldCreateDependencyCycle(edges, taskId, dependsOnTaskId)) {
      throw new AppError(
        409,
        'DEPENDENCY_CYCLE',
        `Adding dependency ${existing.key} -> ${prereq.key} would create a circular dependency.`
      );
    }

    const now = new Date().toISOString();
    this.runInTransaction(() => {
      this.db
        .prepare('INSERT INTO task_dependencies (task_id, depends_on_task_id, created_at) VALUES (?, ?, ?)')
        .run(taskId, dependsOnTaskId, now);

      this.recordActivity({
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        taskId,
        actorMemberId: actor.id,
        action: 'dependency_added',
        summary: `Added prerequisite ${prereq.key} to ${existing.key}.`,
      });
    });

    return (await this.getTaskDetail(taskId, actor))!;
  }

  public async removeDependency(taskId: string, dependsOnTaskId: string, actor: WorkspaceMember): Promise<TaskDetail> {
    const existing = this.requireTaskSync(taskId);
    const projectRole = this.getProjectRoleSync(existing.projectId, actor.id);

    if (!canMutateProjectTasks(actor, projectRole !== null)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to remove dependencies on this task.');
    }

    const prereqRow = this.db.prepare('SELECT key FROM tasks WHERE id = ?').get(dependsOnTaskId);
    this.runInTransaction(() => {
      this.db
        .prepare('DELETE FROM task_dependencies WHERE task_id = ? AND depends_on_task_id = ?')
        .run(taskId, dependsOnTaskId);

      this.recordActivity({
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        taskId,
        actorMemberId: actor.id,
        action: 'dependency_removed',
        summary: `Removed prerequisite ${prereqRow ? str(prereqRow.key) : dependsOnTaskId} from ${existing.key}.`,
      });
    });

    return (await this.getTaskDetail(taskId, actor))!;
  }

  public async addLink(taskId: string, input: AddLinkInput, actor: WorkspaceMember): Promise<TaskLink> {
    const existing = this.requireTaskSync(taskId);
    const projectRole = this.getProjectRoleSync(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, projectRole !== null)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to add links to this task.');
    }

    const id = crypto.randomUUID();
    const kind = input.kind ?? detectEvidenceKind(input.url);
    const now = new Date().toISOString();

    this.runInTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO task_links (id, task_id, kind, label, url, added_by_member_id, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .run(id, taskId, kind, input.label, input.url, actor.id, now);

      this.recordActivity({
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        taskId,
        actorMemberId: actor.id,
        action: 'link_added',
        summary: `Linked evidence "${input.label}" on ${existing.key}.`,
        metadata: { kind },
      });
    });

    return {
      id,
      taskId,
      kind,
      label: input.label,
      url: input.url,
      addedByMemberId: actor.id,
      addedByName: actor.displayName,
      createdAt: now,
    };
  }

  public async removeLink(taskId: string, linkId: string, actor: WorkspaceMember): Promise<void> {
    const existing = this.requireTaskSync(taskId);
    const projectRole = this.getProjectRoleSync(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, projectRole !== null)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to remove links from this task.');
    }

    const linkRow = this.db.prepare('SELECT label FROM task_links WHERE id = ? AND task_id = ?').get(linkId, taskId);
    if (!linkRow) throw new AppError(404, 'LINK_NOT_FOUND', 'Evidence link not found.');

    this.runInTransaction(() => {
      this.db.prepare('DELETE FROM task_links WHERE id = ? AND task_id = ?').run(linkId, taskId);
      this.recordActivity({
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        taskId,
        actorMemberId: actor.id,
        action: 'link_removed',
        summary: `Removed evidence link "${str(linkRow.label)}" from ${existing.key}.`,
      });
    });
  }

  public async createCheckin(taskId: string, input: CreateCheckinInput, actor: WorkspaceMember): Promise<TaskCheckin> {
    const existing = this.requireTaskSync(taskId);
    const projectRole = this.getProjectRoleSync(existing.projectId, actor.id);
    if (!canMutateProjectTasks(actor, projectRole !== null)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to post progress updates on this task.');
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const evidenceUrl = input.evidenceUrl?.trim() ? input.evidenceUrl.trim() : null;
    const flaggedBlocker = Boolean(input.blocker);

    if (input.blocker) {
      this.requireMemberExists(input.blocker.ownerId, 'Blocker owner');
    }

    this.runInTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO task_checkins (id, task_id, author_member_id, summary, next_action, evidence_url, flagged_blocker, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(id, taskId, actor.id, input.summary, input.nextAction, evidenceUrl, flaggedBlocker ? 1 : 0, now);

      if (evidenceUrl) {
        const kind = detectEvidenceKind(evidenceUrl);
        this.db
          .prepare(`
            INSERT INTO task_links (id, task_id, kind, label, url, added_by_member_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `)
          .run(crypto.randomUUID(), taskId, kind, `Check-in evidence (${existing.key})`, evidenceUrl, actor.id, now);
      }

      if (input.blocker) {
        this.db
          .prepare(`
            UPDATE tasks
            SET is_blocked = 1, blocker_reason = ?, blocker_owner_id = ?, blocker_next_action = ?,
                blocked_since = ?, updated_at = ?
            WHERE id = ?
          `)
          .run(input.blocker.reason, input.blocker.ownerId, input.blocker.nextAction, existing.blockedSince ?? now, now, taskId);
      }

      this.recordActivity({
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        taskId,
        actorMemberId: actor.id,
        action: 'checkin_posted',
        summary: `Posted progress update on ${existing.key}${flaggedBlocker ? ' and flagged blocker' : ''}: ${input.summary}`,
        metadata: { flaggedBlocker },
      });
    });

    return {
      id,
      taskId,
      authorMemberId: actor.id,
      authorName: actor.displayName,
      summary: input.summary,
      nextAction: input.nextAction,
      evidenceUrl,
      flaggedBlocker,
      createdAt: now,
    };
  }

  public async updateMemberAvailability(
    targetMemberId: string,
    input: UpdateAvailabilityInput,
    actor: WorkspaceMember
  ): Promise<WorkspaceMember> {
    if (!canUpdateMemberAvailability(actor, targetMemberId)) {
      throw new AppError(403, 'FORBIDDEN', 'You can only update your own availability.');
    }

    const targetRow = this.db.prepare('SELECT * FROM workspace_members WHERE id = ?').get(targetMemberId);
    if (!targetRow) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    const target = mapMember(targetRow);
    const now = new Date().toISOString();

    this.runInTransaction(() => {
      this.db
        .prepare(`
          UPDATE workspace_members
          SET availability_status = ?, weekly_capacity_hours = ?, availability_note = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(input.availabilityStatus, input.weeklyCapacityHours, input.availabilityNote ?? '', now, targetMemberId);

      this.recordActivity({
        workspaceId: target.workspaceId,
        actorMemberId: actor.id,
        action: 'availability_updated',
        summary: `Updated availability for ${target.displayName} to ${input.availabilityStatus} (${input.weeklyCapacityHours}h/week).`,
      });
    });

    return mapMember(this.db.prepare('SELECT * FROM workspace_members WHERE id = ?').get(targetMemberId)!);
  }

  public async listInvitations(): Promise<WorkspaceInvitation[]> {
    return this.db
      .prepare(`
        SELECT i.*, wm.display_name AS invited_by_name
        FROM workspace_invitations i
        JOIN workspace_members wm ON wm.id = i.invited_by_member_id
        ORDER BY i.created_at DESC
      `)
      .all()
      .map((r) => ({
        id: str(r.id),
        workspaceId: str(r.workspace_id),
        email: str(r.email),
        workspaceRole: str(r.workspace_role) as WorkspaceRole,
        status: str(r.status) as InvitationStatus,
        deliveryStatus: 'recorded_no_email' as const,
        invitedByMemberId: str(r.invited_by_member_id),
        invitedByName: str(r.invited_by_name),
        isDemo: bool(r.is_demo),
        createdAt: str(r.created_at),
        updatedAt: str(r.updated_at),
      }));
  }

  public async createInvitation(input: CreateInvitationInput, actor: WorkspaceMember): Promise<WorkspaceInvitation> {
    if (!canManageInvitations(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can issue invitations.');
    }

    if (!canManageWorkspaceRole(actor, input.workspaceRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins can grant Admin or Lead access.');
    }
    const workspace = this.requireWorkspaceSync();
    const email = input.email.trim().toLowerCase();

    const existingMember = this.db
      .prepare('SELECT * FROM workspace_members WHERE workspace_id = ? AND lower(trim(email)) = ?')
      .get(workspace.id, email);
    if (existingMember) {
      const target = mapMember(existingMember);
      if (!canManageWorkspaceRole(actor, target.workspaceRole)) {
        throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins can manage Admin or Lead profiles.');
      }
      if (target.authUserId) {
        throw new AppError(409, 'ALREADY_MEMBER', 'This email is already linked to a workspace account.');
      }
    }

    const existingInvite = this.db
      .prepare("SELECT id FROM workspace_invitations WHERE workspace_id = ? AND email = ? AND status = 'pending'")
      .get(workspace.id, email);
    if (existingInvite) {
      throw new AppError(409, 'INVITATION_EXISTS', `A pending invitation for ${email} already exists.`);
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.runInTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO workspace_invitations (id, workspace_id, email, workspace_role, status, invited_by_member_id, is_demo, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)
        `)
        .run(id, workspace.id, email, input.workspaceRole, actor.id, 0, now, now);

      this.recordActivity({
        workspaceId: workspace.id,
        actorMemberId: actor.id,
        action: 'invitation_created',
        summary: `Recorded ${input.workspaceRole} invitation for ${email} (no email sent automatically).`,
      });
    });

    return {
      id,
      workspaceId: workspace.id,
      email,
      workspaceRole: input.workspaceRole,
      status: 'pending',
      deliveryStatus: 'recorded_no_email',
      invitedByMemberId: actor.id,
      invitedByName: actor.displayName,
      isDemo: workspace.isDemo,
      createdAt: now,
      updatedAt: now,
    };
  }

  public async revokeInvitation(invitationId: string, actor: WorkspaceMember): Promise<WorkspaceInvitation> {
    if (!canManageInvitations(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can revoke invitations.');
    }

    const row = this.db
      .prepare(`
        SELECT i.*, wm.display_name AS invited_by_name
        FROM workspace_invitations i
        JOIN workspace_members wm ON wm.id = i.invited_by_member_id
        WHERE i.id = ?
      `)
      .get(invitationId);
    if (!row) throw new AppError(404, 'INVITATION_NOT_FOUND', 'Invitation not found.');
    if (!canManageWorkspaceRole(actor, str(row.workspace_role) as WorkspaceRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins can revoke Admin or Lead invitations.');
    }
    if (str(row.status) !== 'pending') {
      throw new AppError(409, 'INVITATION_NOT_PENDING', 'Only pending invitations can be revoked.');
    }

    const now = new Date().toISOString();
    this.runInTransaction(() => {
      this.db
        .prepare("UPDATE workspace_invitations SET status = 'revoked', updated_at = ? WHERE id = ?")
        .run(now, invitationId);

      this.recordActivity({
        workspaceId: str(row.workspace_id),
        actorMemberId: actor.id,
        action: 'invitation_revoked',
        summary: `Revoked invitation for ${str(row.email)}.`,
      });
    });

    return {
      id: str(row.id),
      workspaceId: str(row.workspace_id),
      email: str(row.email),
      workspaceRole: str(row.workspace_role) as WorkspaceRole,
      status: 'revoked',
      deliveryStatus: 'recorded_no_email',
      invitedByMemberId: str(row.invited_by_member_id),
      invitedByName: str(row.invited_by_name),
      isDemo: bool(row.is_demo),
      createdAt: str(row.created_at),
      updatedAt: now,
    };
  }

  private mapActivityRows(rows: Array<Record<string, unknown>>): ActivityEvent[] {
    return rows.map((r) => {
      let metadata: Record<string, string | number | boolean | null> = {};
      try {
        metadata = JSON.parse(str(r.metadata) || '{}');
      } catch {
        metadata = {};
      }
      return {
        id: str(r.id),
        workspaceId: str(r.workspace_id),
        projectId: optStr(r.project_id),
        taskId: optStr(r.task_id),
        projectKey: optStr(r.project_key),
        taskKey: optStr(r.task_key),
        actorMemberId: str(r.actor_member_id),
        actorName: str(r.actor_name),
        action: str(r.action) as ActivityAction,
        summary: str(r.summary),
        metadata,
        createdAt: str(r.created_at),
      };
    });
  }

  public async listActivity(limit: number = 30): Promise<ActivityEvent[]> {
    return this.mapActivityRows(
      this.db
        .prepare(`
          SELECT a.*, wm.display_name AS actor_name, p.key AS project_key, t.key AS task_key
          FROM activity_events a
          JOIN workspace_members wm ON wm.id = a.actor_member_id
          LEFT JOIN projects p ON p.id = a.project_id
          LEFT JOIN tasks t ON t.id = a.task_id
          ORDER BY a.created_at DESC
          LIMIT ?
        `)
        .all(limit)
    );
  }

  public async getDemoDataStatus(): Promise<DemoDataStatus> {
    const sampleCounts = this.countSampleRows();
    const hasSampleData = Object.values(sampleCounts).some((n) => n > 0);

    const baseRow =
      this.db.prepare('SELECT id, display_name, email FROM workspace_members WHERE id = ?').get(DEMO_IDS.leadDev) ??
      this.db.prepare("SELECT id, display_name, email FROM workspace_members WHERE workspace_role = 'admin' ORDER BY created_at ASC LIMIT 1").get();
    const fallbackAdminId = baseRow ? str(baseRow.id) : DEMO_IDS.leadDev;

    const countUser = (sql: string, ...params: unknown[]) => num(this.db.prepare(sql).get(...params)?.cnt);
    const userCounts = {
      projects: countUser('SELECT COUNT(*) AS cnt FROM projects WHERE is_sample_seed = 0'),
      milestones: countUser('SELECT COUNT(*) AS cnt FROM milestones WHERE is_sample_seed = 0'),
      members: countUser('SELECT COUNT(*) AS cnt FROM workspace_members WHERE is_sample_seed = 0 AND id <> ?', fallbackAdminId),
      tasks: countUser('SELECT COUNT(*) AS cnt FROM tasks WHERE is_sample_seed = 0'),
      links: countUser('SELECT COUNT(*) AS cnt FROM task_links WHERE is_sample_seed = 0'),
      checkins: countUser('SELECT COUNT(*) AS cnt FROM task_checkins WHERE is_sample_seed = 0'),
      invitations: countUser('SELECT COUNT(*) AS cnt FROM workspace_invitations WHERE is_sample_seed = 0'),
      activity: countUser('SELECT COUNT(*) AS cnt FROM activity_events WHERE is_sample_seed = 0'),
    };

    const clearConflicts = hasSampleData
      ? this.detectClearConflicts(fallbackAdminId)
      : {
          hasConflicts: false,
          tasksInSampleProjects: 0,
          milestonesInSampleProjects: 0,
          membershipsInSampleProjects: 0,
          customRolesInSampleProjects: 0,
          customPhasesInSampleProjects: 0,
          roleAssignmentsWithSampleRecords: 0,
          phaseDependenciesWithSamplePhases: 0,
          supportingRolesWithSampleRecords: 0,
          tasksWithSamplePlanningReferences: 0,
          extensionsWithSampleRecords: 0,
          templatesWithSampleRecords: 0,
          canvasBoardsWithSampleRecords: 0,
          canvasCommentsBySampleMembers: 0,
          affectedCanvases: [],
          affectedTasks: [],
          affectedProjects: [],
          linksOnSampleTasks: 0,
          checkinsOnSampleTasks: 0,
          dependenciesWithSampleTasks: 0,
          supportersOnSampleTasks: 0,
          activityOnSampleRecords: 0,
          authoredBySampleMembers: 0,
          assignedToSampleMembers: 0,
          examples: [],
        };

    const stateRow = this.db.prepare('SELECT last_loaded_at, last_cleared_at FROM demo_seed_state WHERE id = 1').get();

    return {
      hasSampleData,
      sampleCounts,
      userCounts,
      clearConflicts,
      preservedBaseAccount: {
        id: fallbackAdminId,
        displayName: baseRow ? str(baseRow.display_name) : 'Demo Lead Developer',
        email: baseRow ? str(baseRow.email) : 'lead-dev@demo.cadence.local',
      },
      lastLoadedAt: optStr(stateRow?.last_loaded_at),
      lastClearedAt: optStr(stateRow?.last_cleared_at),
    };
  }

  public async loadSampleData(actor: WorkspaceMember): Promise<DemoLoadResult> {
    if (!canManageInvitations(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only Admin or Lead personas can load sample data.');
    }

    this.ensureBaseWorkspaceAndAccount();
    const inserted = this.insertSampleSeedRows();
    const totalInserted = Object.values(inserted).reduce((acc, n) => acc + n, 0);
    const status = await this.getDemoDataStatus();

    return {
      loaded: totalInserted > 0,
      alreadyLoaded: totalInserted === 0 && status.hasSampleData,
      inserted,
      status,
    };
  }

  public async clearSampleData(actor: WorkspaceMember): Promise<DemoClearResult> {
    if (!canManageInvitations(actor)) {
      throw new AppError(403, 'FORBIDDEN', 'Only Admin or Lead personas can clear sample data.');
    }

    this.ensureBaseWorkspaceAndAccount();
    const now = new Date().toISOString();
    const baseRow = this.db.prepare('SELECT id FROM workspace_members WHERE id = ?').get(DEMO_IDS.leadDev);
    const fallbackAdminId = baseRow ? str(baseRow.id) : DEMO_IDS.leadDev;

    let removed: DemoDataCounts = {
      projects: 0,
      milestones: 0,
      members: 0,
      projectMembers: 0,
      tasks: 0,
      dependencies: 0,
      links: 0,
      checkins: 0,
      activity: 0,
      invitations: 0,
    };
    let deletingCurrentActor = false;

    this.runInTransaction(() => {
      const sampleCounts = this.countSampleRows();
      const totalSample = Object.values(sampleCounts).reduce((acc, n) => acc + n, 0);
      if (totalSample === 0) {
        return;
      }

      const conflicts = this.detectClearConflicts(fallbackAdminId);
      if (conflicts.hasConflicts) {
        throw new AppError(
          409,
          'DEMO_CLEAR_CONFLICT',
          'Clear blocked: user-created records still reference sample data. Review the conflict guidance; records and author attribution have been preserved.',
          { conflicts }
        );
      }

      removed = sampleCounts;
      deletingCurrentActor = Boolean(
        this.db
          .prepare('SELECT 1 FROM workspace_members WHERE id = ? AND is_sample_seed = 1 AND id <> ?')
          .get(actor.id, fallbackAdminId)
      );

      // Delete strictly sample-owned rows in FK-safe order. Never delete user-created rows or rewrite author attribution.
      this.db.prepare('DELETE FROM activity_events WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM task_checkins WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM task_links WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM task_dependencies WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM task_supporting_roles WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM task_supporters WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM tasks WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM project_phase_dependencies WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM project_phases WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM project_role_assignments WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM project_role_slots WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM milestones WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM project_members WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM projects WHERE is_sample_seed = 1').run();
      this.db.prepare('DELETE FROM workspace_invitations WHERE is_sample_seed = 1').run();
      this.db
        .prepare('DELETE FROM workspace_members WHERE is_sample_seed = 1 AND id <> ?')
        .run(fallbackAdminId);

      // If no projects remain after clearing samples, reopen guided setup cleanly at Step 2 (Team).
      const remainingProjects = num(this.db.prepare('SELECT COUNT(*) AS cnt FROM projects').get()?.cnt);
      if (remainingProjects === 0) {
        this.db.prepare(
          "UPDATE workspaces SET onboarding_step = 'team', onboarding_completed_at = NULL, onboarding_project_id = NULL"
        ).run();
      }

      // Record cleared timestamp so refresh/restart never auto-reseeds
      this.db
        .prepare(
          'INSERT INTO demo_seed_state (id, initialized_at, last_loaded_at, last_cleared_at) VALUES (1, ?, NULL, ?) ON CONFLICT(id) DO UPDATE SET last_cleared_at = excluded.last_cleared_at'
        )
        .run(now, now);
    });

    const totalRemoved = Object.values(removed).reduce((acc, n) => acc + n, 0);
    const status = await this.getDemoDataStatus();
    return {
      cleared: totalRemoved > 0,
      removed,
      actorSwitchedToId: deletingCurrentActor ? fallbackAdminId : null,
      status,
    };
  }

  public async listRoleSlotAssignmentsByMember(): Promise<
    Record<string, Array<{ projectId: string; projectKey: string; projectName: string; slotId: string; slotName: string }>>
  > {
    const rows = this.db
      .prepare(`
        SELECT pra.member_id, pra.project_id, p.key AS project_key, p.name AS project_name,
               prs.id AS slot_id, prs.name AS slot_name
        FROM project_role_assignments pra
        JOIN project_role_slots prs ON prs.id = pra.role_slot_id
        JOIN projects p ON p.id = pra.project_id
        ORDER BY p.name ASC, prs.display_order ASC, prs.name ASC
      `)
      .all();
    const out: Record<
      string,
      Array<{ projectId: string; projectKey: string; projectName: string; slotId: string; slotName: string }>
    > = {};
    for (const r of rows) {
      const mid = str(r.member_id);
      if (!out[mid]) out[mid] = [];
      out[mid]!.push({
        projectId: str(r.project_id),
        projectKey: str(r.project_key),
        projectName: str(r.project_name),
        slotId: str(r.slot_id),
        slotName: str(r.slot_name),
      });
    }
    return out;
  }

  public async listTemplates(): Promise<ProjectTemplate[]> {
    const rows = this.db.prepare('SELECT * FROM project_templates ORDER BY created_at DESC').all();
    return rows.map((r) => ({
      id: str(r.id),
      workspaceId: str(r.workspace_id),
      name: str(r.name),
      description: str(r.description),
      sourceProjectId: optStr(r.source_project_id),
      plan: JSON.parse(str(r.plan_json)) as ProjectPlanPayload,
      createdByMemberId: optStr(r.created_by_member_id),
      isDemo: bool(r.is_demo),
      createdAt: str(r.created_at),
      updatedAt: str(r.updated_at),
    }));
  }

  private extractPlanFromProjectSync(projectId: string): ProjectPlanPayload {
    const slotRows = this.db
      .prepare('SELECT id, name, description FROM project_role_slots WHERE project_id = ? ORDER BY display_order ASC')
      .all(projectId);
    const slotNameById = new Map(slotRows.map((s) => [str(s.id), str(s.name)]));
    const phaseRows = this.listProjectPhasesSync(projectId);
    const phaseTitleById = new Map(phaseRows.map((p) => [p.id, p.title]));
    const taskRows = this.db
      .prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY key ASC')
      .all(projectId)
      .map(mapTask);
    const taskTitleById = new Map(taskRows.map((t) => [t.id, t.title]));
    const deps = this.loadDependencies();
    const supRoleRows = this.db
      .prepare('SELECT task_id, role_slot_id FROM task_supporting_roles')
      .all();
    const supByTask = new Map<string, string[]>();
    for (const r of supRoleRows) {
      const name = slotNameById.get(str(r.role_slot_id));
      if (!name) continue;
      const tid = str(r.task_id);
      const list = supByTask.get(tid) ?? [];
      list.push(name);
      supByTask.set(tid, list);
    }

    return {
      roles: slotRows.map((s) => ({ name: str(s.name), description: str(s.description) })),
      phases: phaseRows.map((p) => ({
        title: p.title,
        objective: p.objective,
        estimatedTimespan: p.estimatedTimespan,
        priority: p.priority,
        dependsOn: p.dependsOnPhaseTitles,
      })),
      tasks: taskRows.map((t) => ({
        title: t.title,
        phaseRef: t.phaseId ? phaseTitleById.get(t.phaseId) : undefined,
        responsibleRole: t.responsibleRoleId ? slotNameById.get(t.responsibleRoleId) : undefined,
        supportingRoles: supByTask.get(t.id) ?? [],
        priority: t.priority,
        description: t.description,
        acceptanceCriteria: t.acceptanceCriteria,
        estimatedHours: t.estimatedHours,
        estimateUnit: t.estimateUnit,
        dependsOn: deps
          .filter((d) => d.taskId === t.id)
          .map((d) => taskTitleById.get(d.dependsOnTaskId))
          .filter((x): x is string => Boolean(x)),
      })),
    };
  }

  public async createTemplate(
    input: { name: string; description?: string; sourceProjectId?: string; plan?: ProjectPlanPayload },
    actor: WorkspaceMember
  ): Promise<ProjectTemplate> {
    if (actor.workspaceRole !== 'admin' && actor.workspaceRole !== 'lead') {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can save project templates.');
    }
    const workspace = this.requireWorkspaceSync();
    let plan: ProjectPlanPayload;
    if (input.sourceProjectId) {
      const exists = this.db.prepare('SELECT id FROM projects WHERE id = ?').get(input.sourceProjectId);
      if (!exists) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Source project not found.');
      plan = this.extractPlanFromProjectSync(input.sourceProjectId);
    } else if (input.plan) {
      plan = input.plan;
    } else {
      throw new AppError(400, 'INVALID_TEMPLATE', 'Provide either a source project or a plan payload.');
    }

    const validation = validateProjectPlan(plan);
    if (validation.errors.length > 0) {
      throw new AppError(400, 'INVALID_TEMPLATE', validation.errors[0]!);
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.runInTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO project_templates (
            id, workspace_id, name, description, source_project_id, plan_json, created_by_member_id, is_demo, is_sample_seed, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
        `)
        .run(
          id,
          workspace.id,
          input.name.trim(),
          (input.description ?? '').trim(),
          input.sourceProjectId ?? null,
          JSON.stringify(plan),
          actor.id,
          now,
          now
        );

      this.recordActivity({
        workspaceId: workspace.id,
        projectId: input.sourceProjectId ?? null,
        actorMemberId: actor.id,
        action: 'template_created',
        summary: `Saved project template "${input.name.trim()}".`,
      });
    });

    return {
      id,
      workspaceId: workspace.id,
      name: input.name.trim(),
      description: (input.description ?? '').trim(),
      sourceProjectId: input.sourceProjectId ?? null,
      plan,
      createdByMemberId: actor.id,
      isDemo: false,
      createdAt: now,
      updatedAt: now,
    };
  }

  public async deleteTemplate(templateId: string, actor: WorkspaceMember): Promise<void> {
    if (actor.workspaceRole !== 'admin' && actor.workspaceRole !== 'lead') {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins or Leads can delete project templates.');
    }
    this.db.prepare('DELETE FROM project_templates WHERE id = ?').run(templateId);
  }

  public async applyProjectPlan(
    projectId: string,
    input: { templateId?: string; plan?: ProjectPlanPayload; dryRun?: boolean },
    actor: WorkspaceMember
  ): Promise<ProjectPlanApplyResult> {
    const projectRow = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!projectRow) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    const project = mapProject(projectRow);
    const actorProjectRole = this.getProjectRoleSync(projectId, actor.id);
    if (!canManageProject(actor, actorProjectRole)) {
      throw new AppError(403, 'FORBIDDEN', 'Only workspace Admins/Leads or the Project Lead can apply a plan or template.');
    }

    let plan: ProjectPlanPayload | undefined = input.plan;
    if (input.templateId) {
      const row = this.db.prepare('SELECT plan_json FROM project_templates WHERE id = ?').get(input.templateId);
      if (!row) throw new AppError(404, 'TEMPLATE_NOT_FOUND', 'Template not found.');
      plan = JSON.parse(str(row.plan_json)) as ProjectPlanPayload;
    }
    if (!plan) {
      throw new AppError(400, 'INVALID_PLAN', 'Provide either a saved template or a plan payload.');
    }

    const validation = validateProjectPlan(plan);
    const existingSlots = this.db
      .prepare('SELECT id, name FROM project_role_slots WHERE project_id = ?')
      .all(projectId);
    const roleMap = new Map<string, string>(existingSlots.map((s) => [str(s.name).trim().toLowerCase(), str(s.id)]));

    const newRolesCount = plan.roles.filter((r) => r.name.trim().length >= 2 && !roleMap.has(r.name.trim().toLowerCase())).length;
    if (input.dryRun || validation.errors.length > 0) {
      return {
        dryRun: true,
        ...previewPlanOwners(plan, this.listProjectRoleSlotsSync(projectId)),
        rolesCreated: newRolesCount,
        phasesCreated: plan.phases.filter((p) => p.title.trim().length >= 2).length,
        tasksCreated: plan.tasks.filter((t) => t.title.trim().length >= 3).length,
        dependenciesLinked: plan.tasks.reduce((sum, t) => sum + (t.dependsOn?.length ?? 0), 0),
        warnings: validation.warnings,
        errors: validation.errors,
      };
    }

    const now = new Date().toISOString();
    let rolesCreated = 0;
    let phasesCreated = 0;
    let tasksCreated = 0;
    let dependenciesLinked = 0;
    let autoAssignedTasks = 0;

    this.runInTransaction(() => {
      const roleOwners = resolvePlanRoleOwners(this.listProjectRoleSlotsSync(projectId));
      let nextSlotOrder = num(
        this.db.prepare('SELECT COALESCE(MAX(display_order), -1) + 1 AS nxt FROM project_role_slots WHERE project_id = ?').get(projectId)?.nxt
      );
      for (const role of plan.roles) {
        const name = role.name.trim();
        if (name.length < 2) continue;
        const lower = name.toLowerCase();
        if (roleMap.has(lower)) continue;
        const id = crypto.randomUUID();
        const slug = `${slugifyRoleName(name) || 'role'}_${id.slice(0, 4)}`;
        this.db
          .prepare(`
            INSERT INTO project_role_slots (
              id, workspace_id, project_id, name, slug, description, display_order, is_default_slot, is_sample_seed, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
          `)
          .run(id, project.workspaceId, projectId, name.slice(0, 60), slug, (role.description ?? '').slice(0, 300), nextSlotOrder, now, now);
        roleMap.set(lower, id);
        nextSlotOrder += 1;
        rolesCreated += 1;
      }

      const phaseMap = new Map<string, string>();
      let nextPhaseOrder = num(
        this.db.prepare('SELECT COALESCE(MAX(display_order), -1) + 1 AS nxt FROM project_phases WHERE project_id = ?').get(projectId)?.nxt
      );
      for (const phase of plan.phases) {
        const title = phase.title.trim();
        if (title.length < 2) continue;
        const id = crypto.randomUUID();
        this.db
          .prepare(`
            INSERT INTO project_phases (
              id, workspace_id, project_id, title, objective, estimated_timespan, start_date, target_date, priority, status, display_order, is_sample_seed, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, 'planned', ?, 0, ?, ?)
          `)
          .run(
            id,
            project.workspaceId,
            projectId,
            title.slice(0, 100),
            (phase.objective ?? '').slice(0, 600),
            (phase.estimatedTimespan ?? '').slice(0, 60),
            phase.priority ?? 'medium',
            nextPhaseOrder,
            now,
            now
          );
        phaseMap.set(title.toLowerCase(), id);
        if (phase.refKey?.trim()) phaseMap.set(phase.refKey.trim().toLowerCase(), id);
        nextPhaseOrder += 1;
        phasesCreated += 1;
      }

      for (const phase of plan.phases) {
        const pid = phaseMap.get(phase.title.trim().toLowerCase());
        if (!pid) continue;
        for (const dep of phase.dependsOn ?? []) {
          const depId = phaseMap.get(dep.trim().toLowerCase());
          if (depId && depId !== pid) {
            this.db
              .prepare('INSERT OR IGNORE INTO project_phase_dependencies (phase_id, depends_on_phase_id, is_sample_seed, created_at) VALUES (?, ?, 0, ?)')
              .run(pid, depId, now);
          }
        }
      }

      const taskMap = new Map<string, string>();
      for (const task of plan.tasks) {
        const title = task.title.trim();
        if (title.length < 3) continue;
        const id = crypto.randomUUID();
        const key = this.getNextTaskKey(projectId, project.key);
        const phaseId = task.phaseRef ? (phaseMap.get(task.phaseRef.trim().toLowerCase()) ?? null) : null;
        const slotId = task.responsibleRole ? (roleMap.get(task.responsibleRole.trim().toLowerCase()) ?? null) : null;
        const primaryOwnerId = slotId ? roleOwners.get(task.responsibleRole!.trim().toLowerCase())?.ownerId ?? null : null;
        if (primaryOwnerId) autoAssignedTasks++;

        this.db
          .prepare(`
            INSERT INTO tasks (
              id, workspace_id, project_id, key, milestone_id, phase_id, responsible_role_id,
              title, description, acceptance_criteria, status, priority,
              primary_owner_id, reviewer_id, qa_owner_id, estimated_hours, estimate_unit, due_date,
              is_blocked, status_changed_at, is_demo, is_sample_seed, created_at, updated_at
            ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 'backlog', ?, ?, NULL, NULL, ?, ?, NULL, 0, ?, 0, 0, ?, ?)
          `)
          .run(
            id,
            project.workspaceId,
            projectId,
            key,
            phaseId,
            slotId,
            title.slice(0, 140),
            (task.description ?? '').slice(0, 2000),
            (task.acceptanceCriteria ?? '').slice(0, 2000),
            task.priority ?? 'medium',
            primaryOwnerId,
            task.estimatedHours ?? null,
            task.estimateUnit ?? 'hours',
            now,
            now,
            now
          );

        for (const supName of task.supportingRoles ?? []) {
          const supId = roleMap.get(supName.trim().toLowerCase());
          if (supId && supId !== slotId) {
            this.db
              .prepare('INSERT OR IGNORE INTO task_supporting_roles (task_id, role_slot_id, is_sample_seed, created_at) VALUES (?, ?, 0, ?)')
              .run(id, supId, now);
          }
        }

        taskMap.set(title.toLowerCase(), id);
        if (task.refKey?.trim()) taskMap.set(task.refKey.trim().toLowerCase(), id);
        tasksCreated += 1;
      }

      for (const task of plan.tasks) {
        const tid = taskMap.get((task.refKey?.trim() || task.title.trim()).toLowerCase()) ?? taskMap.get(task.title.trim().toLowerCase());
        if (!tid) continue;
        for (const dep of task.dependsOn ?? []) {
          const depId = taskMap.get(dep.trim().toLowerCase());
          if (depId && depId !== tid) {
            this.db
              .prepare('INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_task_id, is_sample_seed, created_at) VALUES (?, ?, 0, ?)')
              .run(tid, depId, now);
            dependenciesLinked += 1;
          }
        }
      }

      this.recordActivity({
        workspaceId: project.workspaceId,
        projectId,
        actorMemberId: actor.id,
        action: 'plan_applied',
        summary: `Applied plan to ${project.key}: ${rolesCreated} role(s), ${phasesCreated} phase(s), ${tasksCreated} task(s).`,
        metadata: { rolesCreated, phasesCreated, tasksCreated, dependenciesLinked, autoAssignedTasks },
      });
    });

    return {
      dryRun: false,
      rolesCreated,
      phasesCreated,
      tasksCreated,
      autoAssignedTasks,
      dependenciesLinked,
      warnings: validation.warnings,
      errors: [],
    };
  }
}
