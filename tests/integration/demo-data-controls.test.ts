import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it } from 'vitest';

import { DEMO_IDS } from '@/db/seed-data';
import { getDemoClearGuidance } from '@/domain/demo-clear-guidance';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';
import { SupabaseCadenceRepository } from '@/db/supabase-repository';

const tempPaths: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadence-demo-ctl-'));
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

describe('Demo Data controls (conflict protection, idempotent load, persistence, RBAC)', () => {
  it('loads sample data idempotently and allows repeat clear without auto-reseed', async () => {
    const dbPath = createTempDbPath();
    const repo = new SqliteCadenceRepository(dbPath, { seedIfEmpty: false });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;

    const emptyStatus = await repo.getDemoDataStatus();
    expect(emptyStatus.hasSampleData).toBe(false);
    expect(emptyStatus.sampleCounts.projects).toBe(0);
    expect(emptyStatus.sampleCounts.tasks).toBe(0);

    const first = await repo.loadSampleData(admin);
    expect(first.loaded).toBe(true);
    expect(first.alreadyLoaded).toBe(false);
    expect(first.status.sampleCounts.projects).toBe(3);
    expect(first.status.sampleCounts.members).toBe(10); // 11 total - base admin
    expect(first.status.sampleCounts.tasks).toBe(21);
    expect(first.status.sampleCounts.activity).toBe(9);

    const second = await repo.loadSampleData(admin);
    expect(second.loaded).toBe(false);
    expect(second.alreadyLoaded).toBe(true);
    expect(second.status.sampleCounts).toEqual(first.status.sampleCounts);

    const cleared1 = await repo.clearSampleData(admin);
    expect(cleared1.cleared).toBe(true);
    expect(cleared1.status.hasSampleData).toBe(false);

    // Repeat clear is safe and idempotent
    const cleared2 = await repo.clearSampleData(admin);
    expect(cleared2.cleared).toBe(false);
    expect(cleared2.status.hasSampleData).toBe(false);
    repo.close();

    // Reopen from disk: never auto-reseeds
    const reopened = new SqliteCadenceRepository(dbPath, { seedIfEmpty: true });
    expect((await reopened.getDemoDataStatus()).hasSampleData).toBe(false);
    reopened.close();
  });

  it('refuses clear with actionable conflict preview when user records reference sample projects, tasks, or members', async () => {
    const dbPath = createTempDbPath();
    const repo = new SqliteCadenceRepository(dbPath, { seedIfEmpty: true });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const sampleLead = (await repo.getMemberById(DEMO_IDS.dev1))!;

    // User creates a task inside a sample project (API)
    const userTaskInSample = await repo.createTask(
      {
        projectId: DEMO_IDS.projApi,
        title: 'Manually created task in sample API project',
        estimatedHours: 4,
      },
      admin
    );
    await repo.addLink(
      userTaskInSample.id,
      { label: 'User spec', url: 'https://example.org/spec' },
      admin
    );

    const status = await repo.getDemoDataStatus();
    // Counts must accurately separate seeded vs user-created rows
    expect(status.sampleCounts.tasks).toBe(21);
    expect(status.userCounts.tasks).toBe(1);
    expect(status.userCounts.links).toBe(1);
    expect(status.clearConflicts.hasConflicts).toBe(true);
    expect(status.clearConflicts.tasksInSampleProjects).toBe(1);
    expect(status.clearConflicts.examples.some((e) => e.includes(userTaskInSample.key))).toBe(true);

    // Clear MUST be refused (409 DEMO_CLEAR_CONFLICT) with zero silent deletion
    await expect(repo.clearSampleData(admin)).rejects.toMatchObject({
      status: 409,
      code: 'DEMO_CLEAR_CONFLICT',
    });

    // Verify zero user or sample data was deleted
    expect((await repo.getTaskDetail(userTaskInSample.id, admin))?.links).toHaveLength(1);
    expect((await repo.getDemoDataStatus()).sampleCounts.projects).toBe(3);

    // Remove the conflict in sample project, then create user record authored by a sample member
    await repo.deleteTask(userTaskInSample.id, admin);
    const userProjectBySampleLead = await repo.createProject(
      { key: 'CUST', name: 'Custom Project', summary: 'Authored by sample lead' },
      sampleLead
    );

    await expect(repo.clearSampleData(admin)).rejects.toMatchObject({
      status: 409,
      code: 'DEMO_CLEAR_CONFLICT',
    });

    // Author attribution MUST remain intact (never rewritten as base admin)
    const activity = await repo.listActivity(50);
    const projCreated = activity.find((a) => a.action === 'project_created' && a.projectId === userProjectBySampleLead.id);
    expect(projCreated?.actorMemberId).toBe(sampleLead.id);
    repo.close();
  });

  it('surfaces editable staffing separately from immutable history, including direct record links', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: true });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const project = await repo.createProject({ key: 'TEAM', name: 'Custom team', summary: 'Retained project' }, admin);
    const backend = (await repo.listProjectRoleSlots(project.id)).find(slot => slot.name === 'Backend')!;
    await repo.assignMemberToRoleSlot(project.id, backend.id, DEMO_IDS.dev2, admin);
    const task = await repo.createTask({ projectId: project.id, title: 'Assigned to sample', primaryOwnerId: DEMO_IDS.dev2 }, admin);
    const status = await repo.getDemoDataStatus();
    expect(status.clearConflicts.assignedToSampleMembers).toBeGreaterThan(0);
    expect(status.clearConflicts.roleAssignmentsWithSampleRecords).toBeGreaterThan(0);
    expect(status.clearConflicts.affectedTasks).toContainEqual({ id: task.id, projectId: project.id, key: task.key });
    const groups = getDemoClearGuidance(status.clearConflicts);
    expect(groups.find(g => g.id === 'assignments')?.preserveHistory).toBe(false);
    await expect(repo.clearSampleData(admin)).rejects.toMatchObject({ status: 409, code: 'DEMO_CLEAR_CONFLICT' });
    expect((await repo.getTaskDetail(task.id, admin))?.primaryOwnerId).toBe(DEMO_IDS.dev2);
    repo.close();
  });

  it('protects Canvas links, creator/editor metadata, and comments from sample clearing', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: true });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const sampleLead = (await repo.getMemberById(DEMO_IDS.dev1))!;
    const sampleTask = (await repo.listTasks())[0]!;
    const linked = (await repo.canvas.create(admin, 'Linked sample task canvas', sampleTask.id)).board;
    const bySample = (await repo.canvas.create(sampleLead, 'Sample creator canvas')).board;
    const byAdmin = (await repo.canvas.create(admin, 'Independent canvas')).board;
    await repo.canvas.comment(sampleLead, byAdmin.id, { body: 'Preserve this attribution' });
    const updated = await repo.canvas.save(sampleLead, byAdmin.id, { title: byAdmin.title, elements: [], revision: byAdmin.revision });
    const status = await repo.getDemoDataStatus();
    expect(status.clearConflicts.canvasBoardsWithSampleRecords).toBe(3);
    expect(status.clearConflicts.canvasCommentsBySampleMembers).toBe(1);
    expect(status.clearConflicts.affectedCanvases.map(c => c.id)).toEqual(expect.arrayContaining([linked.id, bySample.id, byAdmin.id]));
    expect(getDemoClearGuidance(status.clearConflicts).find(g => g.id === 'canvas')?.preserveHistory).toBe(true);
    await expect(repo.clearSampleData(admin)).rejects.toMatchObject({ status: 409, code: 'DEMO_CLEAR_CONFLICT' });
    expect((await repo.canvas.get(admin, linked.id)).board.taskId).toBe(sampleTask.id);
    const retained = await repo.canvas.get(admin, byAdmin.id);
    expect(retained.board.updatedByName).toBe(updated.board.updatedByName);
    expect(retained.comments[0]?.authorName).toBe(sampleLead.displayName);
    repo.close();
  });

  it('preserves an independent base-admin canvas when clearing untouched samples', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: true });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const board = (await repo.canvas.create(admin, 'Independent canvas')).board;
    await repo.canvas.comment(admin, board.id, { body: 'Safe comment' });
    expect((await repo.getDemoDataStatus()).clearConflicts.hasConflicts).toBe(false);
    expect((await repo.clearSampleData(admin)).cleared).toBe(true);
    expect((await repo.canvas.get(admin, board.id)).comments[0]?.body).toBe('Safe comment');
    repo.close();
  });

  it('clears sample records cleanly while preserving independent user-created records and base admin attribution', async () => {
    const dbPath = createTempDbPath();
    const repo1 = new SqliteCadenceRepository(dbPath, { seedIfEmpty: true });
    const admin = (await repo1.getMemberById(DEMO_IDS.leadDev))!;

    const userMember = await repo1.createMember(
      {
        displayName: 'Custom Engineer',
        email: 'custom-eng@workspace.local',
        title: 'Engineer',
        workspaceRole: 'member',
        weeklyCapacityHours: 32,
      },
      admin
    );
    const userProject = await repo1.createProject(
      { key: 'OWN', name: 'Owned Project', summary: 'Independent user project' },
      admin
    );
    await repo1.upsertProjectMember(userProject.id, userMember.id, 'developer', admin);
    const userTask = await repo1.createTask(
      {
        projectId: userProject.id,
        title: 'Independent user task',
        estimatedHours: 5,
        primaryOwnerId: userMember.id,
      },
      admin
    );
    await repo1.addLink(userTask.id, { label: 'Doc', url: 'https://example.org/doc' }, admin);
    await repo1.createCheckin(userTask.id, { summary: 'Started work', nextAction: 'Complete PR' }, admin);
    const userInvite = await repo1.createInvitation(
      { email: 'custom-invite@workspace.local', workspaceRole: 'viewer' },
      admin
    );

    const cleared = await repo1.clearSampleData(admin);
    expect(cleared.cleared).toBe(true);
    expect(cleared.actorSwitchedToId).toBeNull();
    expect(cleared.status.hasSampleData).toBe(false);
    expect(cleared.status.userCounts.projects).toBe(1);
    expect(cleared.status.userCounts.members).toBe(1);
    expect(cleared.status.userCounts.tasks).toBe(1);
    expect(cleared.status.userCounts.links).toBe(1);
    expect(cleared.status.userCounts.checkins).toBe(1);
    expect(cleared.status.userCounts.invitations).toBe(1);
    repo1.close();

    // Reopen from disk: NEVER auto-reseeds, user records remain intact
    const repo2 = new SqliteCadenceRepository(dbPath, { seedIfEmpty: true });
    expect((await repo2.getDemoDataStatus()).hasSampleData).toBe(false);
    expect((await repo2.listProjects(admin)).map((p) => p.key)).toEqual(['OWN']);
    expect((await repo2.getTaskDetail(userTask.id, admin))?.links).toHaveLength(1);
    expect((await repo2.listInvitations()).map((i) => i.id)).toEqual([userInvite.id]);

    // Repeat load restores samples alongside preserved user data
    const reloaded = await repo2.loadSampleData(admin);
    expect(reloaded.loaded).toBe(true);
    expect(reloaded.status.sampleCounts.projects).toBe(3);
    expect(reloaded.status.userCounts.projects).toBe(1);
    repo2.close();
  });

  it('migrates legacy schema without is_sample_seed columns and preserves manual records', async () => {
    const dbPath = createTempDbPath();
    const { DatabaseSync } = (process as unknown as { getBuiltinModule: (n: string) => { DatabaseSync: new (p: string) => { exec: (s: string) => void; prepare: (s: string) => { run: (...a: unknown[]) => unknown }; close: () => void } } }).getBuiltinModule('node:sqlite');
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
      CREATE TABLE workspace_members (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, auth_user_id TEXT UNIQUE, email TEXT NOT NULL, display_name TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', workspace_role TEXT NOT NULL, availability_status TEXT NOT NULL DEFAULT 'available', weekly_capacity_hours REAL NOT NULL DEFAULT 32, availability_note TEXT NOT NULL DEFAULT '', is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE workspace_invitations (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, email TEXT NOT NULL, workspace_role TEXT NOT NULL, status TEXT NOT NULL, invited_by_member_id TEXT NOT NULL, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE projects (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active', target_date TEXT, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE project_members (project_id TEXT NOT NULL, member_id TEXT NOT NULL, project_role TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (project_id, member_id));
      CREATE TABLE milestones (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', target_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'planned', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE tasks (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, project_id TEXT NOT NULL, key TEXT NOT NULL, milestone_id TEXT, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', acceptance_criteria TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'backlog', priority TEXT NOT NULL DEFAULT 'medium', primary_owner_id TEXT, reviewer_id TEXT, qa_owner_id TEXT, estimated_hours REAL NOT NULL DEFAULT 4, due_date TEXT, is_blocked INTEGER NOT NULL DEFAULT 0, blocker_reason TEXT, blocker_owner_id TEXT, blocker_next_action TEXT, blocked_since TEXT, status_changed_at TEXT NOT NULL, completed_at TEXT, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE task_supporters (task_id TEXT NOT NULL, member_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (task_id, member_id));
      CREATE TABLE task_dependencies (task_id TEXT NOT NULL, depends_on_task_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (task_id, depends_on_task_id));
      CREATE TABLE task_links (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, url TEXT NOT NULL, added_by_member_id TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE task_checkins (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, author_member_id TEXT NOT NULL, summary TEXT NOT NULL, next_action TEXT NOT NULL, evidence_url TEXT, flagged_blocker INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
      CREATE TABLE activity_events (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, project_id TEXT, task_id TEXT, actor_member_id TEXT NOT NULL, action TEXT NOT NULL, summary TEXT NOT NULL, metadata TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
    `);
    const now = new Date().toISOString();
    legacy.prepare('INSERT INTO workspaces VALUES (?, ?, ?, 1, ?)').run(DEMO_IDS.workspace, 'Cadence Demo Workspace', 'cadence-demo', now);
    legacy.prepare('INSERT INTO workspace_members VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)').run(DEMO_IDS.leadDev, DEMO_IDS.workspace, 'lead-dev@demo.cadence.local', 'Demo Lead Developer', 'Lead Developer', 'admin', 'available', 32, '', now, now);
    legacy.prepare('INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)').run(DEMO_IDS.projApi, DEMO_IDS.workspace, 'API', 'Core API v2', 'Seeded', 'active', now, now);
    legacy.prepare('INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)').run('user-proj-1', DEMO_IDS.workspace, 'USR', 'User Legacy Project', 'Manual', 'active', now, now);
    legacy.close();

    const repo = new SqliteCadenceRepository(dbPath, { seedIfEmpty: true });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const status = await repo.getDemoDataStatus();
    expect(status.sampleCounts.projects).toBe(1);
    expect(status.userCounts.projects).toBe(1);

    const cleared = await repo.clearSampleData(admin);
    expect(cleared.cleared).toBe(true);
    expect((await repo.listProjects(admin)).map((p) => p.key)).toEqual(['USR']);
    repo.close();
  });

  it('enforces server-side RBAC for demo endpoints and blocks Supabase repository', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: true });
    const member = (await repo.getMemberById(DEMO_IDS.dev2))!;
    const viewer = (await repo.getMemberById(DEMO_IDS.viewer))!;

    await expect(repo.loadSampleData(member)).rejects.toMatchObject({ status: 403 });
    await expect(repo.clearSampleData(member)).rejects.toMatchObject({ status: 403 });
    await expect(repo.loadSampleData(viewer)).rejects.toMatchObject({ status: 403 });
    await expect(repo.clearSampleData(viewer)).rejects.toMatchObject({ status: 403 });
    await expect(
      repo.createMember({ displayName: 'Denied', email: 'deny@local', workspaceRole: 'member' }, member)
    ).rejects.toMatchObject({ status: 403 });
    repo.close();

    const supaRepo = new SupabaseCadenceRepository({} as SupabaseClient);
    await expect(supaRepo.getDemoDataStatus()).rejects.toMatchObject({ status: 403, code: 'DEMO_MODE_DISABLED' });
    await expect(supaRepo.loadSampleData()).rejects.toMatchObject({ status: 403, code: 'DEMO_MODE_DISABLED' });
    await expect(supaRepo.clearSampleData()).rejects.toMatchObject({ status: 403, code: 'DEMO_MODE_DISABLED' });
  });
});
