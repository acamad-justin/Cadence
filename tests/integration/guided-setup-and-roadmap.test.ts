import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { canManageProject } from '@/domain/permissions';
import { DEMO_IDS } from '@/db/seed-data';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';

const tempPaths: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadence-guided-'));
  const file = path.join(dir, 'cadence.sqlite');
  tempPaths.push(dir);
  return file;
}

afterEach(() => {
  while (tempPaths.length > 0) {
    const dir = tempPaths.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('guided setup, flexible role slots, roadmap phases, and task planning', () => {
  it('persists setup progression, reuses entities, and supports planning profile edits/deletes', async () => {
    const dbPath = createTempDbPath();
    const repo = new SqliteCadenceRepository(dbPath, { seedIfEmpty: false });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;

    let ws = await repo.getWorkspace();
    expect(ws.onboardingCompletedAt).toBeNull();
    expect(ws.onboardingStep).toBe('team');

    // Add, edit, and safely delete a planning profile
    const profile = await repo.createMember(
      { displayName: 'Alex Kim', email: 'alex@team.local', title: 'Backend Dev', workspaceRole: 'member' },
      admin
    );
    const edited = await repo.updatePlanningMember(profile.id, { title: 'API Engineer' }, admin);
    expect(edited.title).toBe('API Engineer');

    // Save Step 2 -> Step 3 project creation
    const proj = await repo.createProject(
      { key: 'ENG', name: 'Engineering Plan', summary: 'Core engineering remediation' },
      admin
    );
    ws = await repo.updateOnboarding({ step: 'responsibilities', projectId: proj.id }, admin);
    expect(ws.onboardingStep).toBe('responsibilities');
    expect(ws.onboardingProjectId).toBe(proj.id);

    // Finish setup and verify persistence across restart
    ws = await repo.updateOnboarding({ step: 'completed', projectId: proj.id, complete: true }, admin);
    expect(ws.onboardingCompletedAt).not.toBeNull();
    repo.close();

    const repo2 = new SqliteCadenceRepository(dbPath, { seedIfEmpty: false });
    const persistedWs = await repo2.getWorkspace();
    expect(persistedWs.onboardingStep).toBe('completed');
    expect(persistedWs.onboardingProjectId).toBe(proj.id);

    // Safe removal of unreferenced planning profile works
    const tempProfile = await repo2.createMember(
      { displayName: 'Temp Intern', email: 'temp@team.local', workspaceRole: 'member' },
      admin
    );
    await repo2.deletePlanningMember(tempProfile.id, admin);
    expect(await repo2.getMemberById(tempProfile.id)).toBeNull();
    repo2.close();
  });

  it('supports vacant role slots, custom roles without permission escalation, and tasks against vacant roles', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const member = await repo.createMember(
      { displayName: 'Sam Patel', email: 'sam@team.local', workspaceRole: 'member' },
      admin
    );
    const project = await repo.createProject(
      { key: 'PILOT', name: 'Pilot Launch', summary: 'School pilot readiness' },
      admin
    );

    const slots = await repo.listProjectRoleSlots(project.id);
    expect(slots.map((s) => s.name)).toEqual([
      'Project Lead',
      'Frontend',
      'Backend',
      'Database',
      'QA',
      'Flexible',
      'Designer',
    ]);
    const backendSlot = slots.find((s) => s.slug === 'backend')!;
    expect(backendSlot.assignees).toHaveLength(0);

    // Create task against vacant Backend role with no individual owner
    const task = await repo.createTask(
      {
        projectId: project.id,
        title: 'Build student attendance API',
        responsibleRoleId: backendSlot.id,
        primaryOwnerId: null,
        status: 'ready',
      },
      admin
    );
    expect(task.responsibleRoleVacant).toBe(true);
    expect(task.primaryOwnerId).toBeNull();

    // Cannot start work without an assigned owner
    await expect(repo.transitionTask(task.id, 'in_progress', '', admin)).rejects.toMatchObject({
      status: 400,
      code: 'PREREQUISITE_MISSING',
    });

    // Cannot remove role slot while a task references it
    await expect(repo.deleteProjectRoleSlot(project.id, backendSlot.id, admin)).rejects.toMatchObject({
      status: 409,
      code: 'ROLE_SLOT_IN_USE',
    });

    // Custom role slot creation, renaming, and unused removal
    const custom = await repo.createProjectRoleSlot(project.id, { name: 'Security Reviewer' }, admin);
    const renamed = await repo.updateProjectRoleSlot(project.id, custom.id, { name: 'Release Captain' }, admin);
    expect(renamed.name).toBe('Release Captain');

    // Assigning ordinary member to custom role never grants project_lead permission
    await repo.assignMemberToRoleSlot(project.id, custom.id, member.id, admin);
    const pmRole = await repo.getProjectRole(project.id, member.id);
    expect(pmRole).toBe('flexible');
    expect(canManageProject(member, pmRole)).toBe(false);

    await repo.unassignMemberFromRoleSlot(project.id, custom.id, member.id, admin);
    await repo.deleteProjectRoleSlot(project.id, custom.id, admin);

    // Assign teammate to Backend role and owner to task -> can now start work
    await repo.assignMemberToRoleSlot(project.id, backendSlot.id, member.id, admin);
    await repo.updateTask(task.id, { primaryOwnerId: member.id }, admin);
    const started = await repo.transitionTask(task.id, 'in_progress', '', member);
    expect(started.status).toBe('in_progress');
    repo.close();
  });

  it('supports custom phases, ordering, cycle protection, derived progress, and Unplanned fallback', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const dev = await repo.createMember(
      { displayName: 'Dev Two', email: 'dev2@team.local', workspaceRole: 'member' },
      admin
    );
    const qa = await repo.createMember(
      { displayName: 'QA One', email: 'qa1@team.local', workspaceRole: 'member' },
      admin
    );
    const project = await repo.createProject(
      { key: 'REM', name: 'Remediation Plan', summary: 'Phased engineering plan' },
      admin
    );
    await repo.upsertProjectMember(project.id, dev.id, 'backend', admin);
    await repo.upsertProjectMember(project.id, qa.id, 'qa', admin);

    const phA = await repo.createProjectPhase(
      project.id,
      { title: 'Phase A: Release blockers', estimatedTimespan: '2-3 weeks', status: 'active', priority: 'high' },
      admin
    );
    const phB = await repo.createProjectPhase(
      project.id,
      {
        title: 'Phase B: Pilot requirements',
        estimatedTimespan: '3-4 weeks',
        status: 'planned',
        dependsOnPhaseIds: [phA.id],
      },
      admin
    );

    // Reject circular phase dependency
    await expect(
      repo.updateProjectPhase(project.id, phA.id, { dependsOnPhaseIds: [phB.id] }, admin)
    ).rejects.toMatchObject({ status: 409, code: 'PHASE_DEPENDENCY_CYCLE' });

    // Reorder phases
    const reordered = await repo.reorderProjectPhases(project.id, [phB.id, phA.id], admin);
    expect(reordered[0]!.id).toBe(phB.id);

    // Create task inside Phase A with estimate in days (2d = 16h)
    const t1 = await repo.createTask(
      {
        projectId: project.id,
        phaseId: phA.id,
        title: 'Patch RLS policies',
        primaryOwnerId: dev.id,
        reviewerId: admin.id,
        qaOwnerId: qa.id,
        estimatedHours: 16,
        estimateUnit: 'days',
        status: 'ready',
      },
      admin
    );
    expect(t1.phaseTitle).toBe('Phase A: Release blockers');
    expect(t1.estimateUnit).toBe('days');

    // Cross-project phase reference is rejected
    const otherProj = await repo.createProject(
      { key: 'OTH', name: 'Other Project', summary: 'Separate project' },
      admin
    );
    await expect(
      repo.createTask({ projectId: otherProj.id, phaseId: phA.id, title: 'Invalid phase ref' }, admin)
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_PHASE' });

    // Deleting a phase moves its tasks safely to Unplanned (phaseId = null)
    await repo.deleteProjectPhase(project.id, phA.id, admin);
    const afterDelete = await repo.getTaskDetail(t1.id, admin);
    expect(afterDelete?.phaseId).toBeNull();
    repo.close();
  });

  it('migrates legacy pre-006 SQLite DB without losing data or forcing setup repeat', async () => {
    const dbPath = createTempDbPath();
    const { DatabaseSync } = (process as unknown as {
      getBuiltinModule: (name: string) => { DatabaseSync: new (p: string) => { exec: (sql: string) => void; close: () => void } };
    }).getBuiltinModule('node:sqlite');
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
      CREATE TABLE workspace_members (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), auth_user_id TEXT UNIQUE, email TEXT NOT NULL, display_name TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', workspace_role TEXT NOT NULL, availability_status TEXT NOT NULL DEFAULT 'available', weekly_capacity_hours REAL NOT NULL DEFAULT 32, availability_note TEXT NOT NULL DEFAULT '', is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE projects (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), key TEXT NOT NULL, name TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', target_date TEXT, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE project_members (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, member_id TEXT NOT NULL REFERENCES workspace_members(id) ON DELETE CASCADE, project_role TEXT NOT NULL CHECK (project_role IN ('project_lead','developer','intern','designer','qa_lead','reviewer','stakeholder')), created_at TEXT NOT NULL, PRIMARY KEY (project_id, member_id));
      CREATE TABLE milestones (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', target_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'planned', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE tasks (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), project_id TEXT NOT NULL REFERENCES projects(id), key TEXT NOT NULL, milestone_id TEXT, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', acceptance_criteria TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'backlog', priority TEXT NOT NULL DEFAULT 'medium', primary_owner_id TEXT, reviewer_id TEXT, qa_owner_id TEXT, estimated_hours REAL NOT NULL DEFAULT 4 CHECK (estimated_hours >= 0.5 AND estimated_hours <= 160), due_date TEXT, is_blocked INTEGER NOT NULL DEFAULT 0, blocker_reason TEXT, blocker_owner_id TEXT, blocker_next_action TEXT, blocked_since TEXT, status_changed_at TEXT NOT NULL, completed_at TEXT, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO workspaces VALUES ('w-old', 'Existing Team', 'existing-team', 0, '2026-12-01T00:00:00Z');
      INSERT INTO workspace_members VALUES ('m-old', 'w-old', NULL, 'owner@example.org', 'Existing Owner', 'Lead', 'admin', 'available', 32, '', 0, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
      INSERT INTO projects VALUES ('p-old', 'w-old', 'OLD', 'Legacy Project', 'Preserved project', 'active', NULL, 0, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
      INSERT INTO project_members VALUES ('p-old', 'm-old', 'project_lead', '2026-12-01T00:00:00Z');
      INSERT INTO tasks VALUES ('t-old', 'w-old', 'p-old', 'OLD-101', NULL, 'Existing Task', '', '', 'ready', 'medium', 'm-old', NULL, NULL, 4, NULL, 0, NULL, NULL, NULL, NULL, '2026-12-01T00:00:00Z', NULL, 0, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
    `);
    legacy.close();

    const migrated = new SqliteCadenceRepository(dbPath);
    const ws = await migrated.getWorkspace();
    expect(ws.onboardingStep).toBe('completed');
    expect(ws.onboardingCompletedAt).not.toBeNull();

    const slots = await migrated.listProjectRoleSlots('p-old');
    expect(slots.length).toBeGreaterThanOrEqual(7);
    const leadSlot = slots.find((s) => s.slug === 'project_lead')!;
    expect(leadSlot.assignees.some((a) => a.id === 'm-old')).toBe(true);

    const owner = (await migrated.getMemberById('m-old'))!;
    const task = await migrated.getTaskDetail('t-old', owner);
    expect(task?.title).toBe('Existing Task');
    migrated.close();
  });
});
