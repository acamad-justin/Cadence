import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { DEMO_IDS } from '@/db/seed-data';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';

const tempPaths: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadence-test-'));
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

describe('SqliteCadenceRepository integration and persistence', () => {
  it('persists tasks, transitions, blockers, links, and invitations across repository restarts', async () => {
    const dbPath = createTempDbPath();
    const repo1 = new SqliteCadenceRepository(dbPath);
    const admin = (await repo1.getMemberById(DEMO_IDS.leadDev))!;
    const viewer = (await repo1.getMemberById(DEMO_IDS.viewer))!;
    const dev2 = (await repo1.getMemberById(DEMO_IDS.dev2))!;
    const dev3 = (await repo1.getMemberById(DEMO_IDS.dev3))!;
    const dev4 = (await repo1.getMemberById(DEMO_IDS.dev4))!;
    const dev1 = (await repo1.getMemberById(DEMO_IDS.dev1))!;

    // Viewer cannot create projects, tasks, or invitations
    await expect(
      repo1.createProject({ key: 'DENY', name: 'Denied', summary: 'Should fail' }, viewer)
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      repo1.createTask(
        { projectId: DEMO_IDS.projApi, title: 'Denied task', estimatedHours: 2 },
        viewer
      )
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      repo1.createInvitation({ email: 'nope@demo.cadence.local', workspaceRole: 'member' }, viewer)
    ).rejects.toMatchObject({ status: 403 });

    // Create task and run through lifecycle with independent eligible reviewer (admin) and QA owner (dev4)
    const created = await repo1.createTask(
      {
        projectId: DEMO_IDS.projApi,
        title: 'Integration test workflow task',
        description: 'Verifies persistence and transition history.',
        acceptanceCriteria: 'Survives restart and logs rejections.',
        status: 'ready',
        priority: 'high',
        primaryOwnerId: dev3.id,
        reviewerId: admin.id,
        qaOwnerId: dev4.id,
        estimatedHours: 6,
      },
      admin
    );

    await repo1.transitionTask(created.id, 'in_progress', '', dev3);

    // Ordinary project member cannot reassign reviewerId or qaOwnerId
    await expect(
      repo1.updateTask(created.id, { reviewerId: dev3.id }, dev3)
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      repo1.updateTask(created.id, { qaOwnerId: dev3.id }, dev3)
    ).rejects.toMatchObject({ status: 403 });

    // Non-project member (dev2 is not on API) cannot be assigned reviewer
    await expect(
      repo1.updateTask(created.id, { reviewerId: dev2.id }, admin)
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_APPROVER' });

    // Reviewer and QA cannot be the same person
    await expect(
      repo1.updateTask(created.id, { qaOwnerId: admin.id }, admin)
    ).rejects.toMatchObject({ status: 400, code: 'APPROVAL_CONFLICT' });

    // Authorized reassignment by Admin logs approval_gate_reassigned
    await repo1.updateTask(created.id, { reviewerId: dev1.id }, admin);
    await repo1.updateTask(created.id, { reviewerId: admin.id }, admin);

    await repo1.transitionTask(created.id, 'review', 'Ready for review', dev3);
    // Primary owner cannot approve own review
    await expect(repo1.transitionTask(created.id, 'qa', 'Self approve', dev3)).rejects.toMatchObject({
      status: 403,
    });
    // Review rejection requires reason
    await expect(repo1.transitionTask(created.id, 'in_progress', '', admin)).rejects.toMatchObject({
      status: 400,
    });
    await repo1.transitionTask(created.id, 'in_progress', 'Needs clearer error message', admin);
    await repo1.transitionTask(created.id, 'review', 'Updated error message', dev3);
    await repo1.transitionTask(created.id, 'qa', 'Looks good', admin);
    // Reviewer cannot pass QA on the same task
    await expect(repo1.transitionTask(created.id, 'done', 'Self QA', admin)).rejects.toMatchObject({
      status: 403,
    });
    await repo1.transitionTask(created.id, 'in_progress', 'QA found focus issue', dev4);
    await repo1.transitionTask(created.id, 'review', 'Fixed focus ring', dev3);
    await repo1.transitionTask(created.id, 'qa', 'Re-approved', admin);

    // Flag blocker -> cannot mark Done
    await repo1.updateBlocker(
      created.id,
      {
        isBlocked: true,
        reason: 'Waiting on staging DB snapshot',
        ownerId: admin.id,
        nextAction: 'Refresh snapshot before sign-off',
      },
      admin
    );
    await expect(repo1.transitionTask(created.id, 'done', '', dev4)).rejects.toMatchObject({
      status: 409,
    });

    // Clear blocker, add evidence link, complete task
    await repo1.updateBlocker(created.id, { isBlocked: false, resolutionNote: 'Snapshot refreshed' }, admin);
    await repo1.addLink(
      created.id,
      { label: 'PR #200', url: 'https://github.com/example/cadence-demo/pull/200' },
      admin
    );
    await repo1.transitionTask(created.id, 'done', 'All checks passed', dev4);

    // Invitation create + revoke
    const inv = await repo1.createInvitation(
      { email: 'new-dev@demo.cadence.local', workspaceRole: 'member' },
      admin
    );
    await repo1.revokeInvitation(inv.id, admin);

    // Check-in post
    await repo1.createCheckin(
      created.id,
      {
        summary: 'Completed QA pass and linked PR.',
        nextAction: 'Monitor staging logs.',
      },
      admin
    );

    repo1.close();

    // Reopen from disk to prove real SQLite persistence
    const repo2 = new SqliteCadenceRepository(dbPath, { seedIfEmpty: true });
    try {
      const persisted = await repo2.getTaskDetail(created.id, admin);
      expect(persisted).not.toBeNull();
      expect(persisted?.status).toBe('done');
      expect(persisted?.links[0]?.kind).toBe('github_pr');
      // 3 review submission summaries + 1 explicit check-in
      expect(persisted?.checkins).toHaveLength(4);
      const actions = persisted?.activity.map((a) => a.action) ?? [];
      expect(actions).toContain('review_changes_requested');
      expect(actions).toContain('approval_gate_reassigned');
      expect(actions).toContain('qa_rejected');
      expect(actions).toContain('blocker_flagged');
      expect(actions).toContain('blocker_cleared');
      expect(actions).toContain('qa_passed');

      const invites = await repo2.listInvitations();
      expect(invites.find((i) => i.id === inv.id)?.status).toBe('revoked');

      // Dependency cycle guard on persisted DB
      const taskA = await repo2.createTask({ projectId: DEMO_IDS.projRel, title: 'Dep A', estimatedHours: 2 }, admin);
      const taskB = await repo2.createTask({ projectId: DEMO_IDS.projRel, title: 'Dep B', estimatedHours: 2 }, admin);
      await repo2.addDependency(taskA.id, taskB.id, admin);
      await expect(repo2.addDependency(taskB.id, taskA.id, admin)).rejects.toMatchObject({ status: 409 });
    } finally {
      repo2.close();
    }
  });

  it('seeds 10 delivery members, 1 viewer, and 3 demo projects with realistic health states', async () => {
    const repo = new SqliteCadenceRepository(':memory:');
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const dash = await repo.getExecutiveDashboard(admin);

    expect(dash.workspace.isDemo).toBe(true);
    expect(dash.capacity).toHaveLength(10);
    expect(dash.projects).toHaveLength(3);
    expect(dash.projects.map((p) => p.healthSummary.health).sort()).toEqual([
      'at_risk',
      'blocked',
      'on_track',
    ]);
    repo.close();
  });

  it('supports nullable estimates, dynamic roles, prerequisite gates, waitingFor, and legacy SQLite migration', async () => {
    const repo = new SqliteCadenceRepository(':memory:');
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const dev3 = (await repo.getMemberById(DEMO_IDS.dev3))!;
    const dev4 = (await repo.getMemberById(DEMO_IDS.dev4))!;

    await repo.upsertProjectMember(DEMO_IDS.projApi, dev3.id, 'backend', admin);
    await repo.upsertProjectMember(DEMO_IDS.projApi, dev4.id, 'qa', admin);

    // Quick task with no estimate (null) and no approvers yet
    const quick = await repo.createTask(
      {
        projectId: DEMO_IDS.projApi,
        title: 'Quick unestimated task',
        status: 'ready',
        primaryOwnerId: dev3.id,
        estimatedHours: null,
      },
      admin
    );
    expect(quick.estimatedHours).toBeNull();
    await repo.transitionTask(quick.id, 'in_progress', '', dev3);

    // Cannot submit to review without reviewer
    await expect(
      repo.transitionTask(quick.id, 'review', '', dev3)
    ).rejects.toMatchObject({ status: 400, code: 'PREREQUISITE_MISSING' });

    // Assign independent reviewer, move to review -> shows up in dev3's waitingFor
    await repo.updateTask(quick.id, { reviewerId: admin.id }, admin);
    await repo.transitionTask(quick.id, 'review', 'Ready for review pass', dev3);

    const myWork = await repo.getMyWork(dev3);
    expect(myWork.waitingFor.some((t) => t.id === quick.id)).toBe(true);
    expect(myWork.capacity.unestimatedActiveCount).toBeGreaterThanOrEqual(1);

    // Cannot approve to QA without QA owner
    await expect(
      repo.transitionTask(quick.id, 'qa', '', admin)
    ).rejects.toMatchObject({ status: 400, code: 'PREREQUISITE_MISSING' });

    await repo.updateTask(quick.id, { qaOwnerId: dev4.id }, admin);
    await repo.transitionTask(quick.id, 'qa', '', admin);
    await repo.transitionTask(quick.id, 'done', '', dev4);
    repo.close();

    // Legacy schema migration preserves existing rows verbatim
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
      INSERT INTO workspaces VALUES ('w-legacy', 'Legacy', 'legacy', 0, '2026-12-01T00:00:00Z');
      INSERT INTO workspace_members VALUES ('m-legacy', 'w-legacy', NULL, 'lead@example.org', 'Legacy Lead', 'Lead', 'admin', 'available', 32, '', 0, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
      INSERT INTO projects VALUES ('p-legacy', 'w-legacy', 'LEG', 'Legacy Project', 'Preserved project', 'active', NULL, 0, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
      INSERT INTO project_members VALUES ('p-legacy', 'm-legacy', 'project_lead', '2026-12-01T00:00:00Z');
      INSERT INTO tasks VALUES ('t-legacy', 'w-legacy', 'p-legacy', 'LEG-101', NULL, 'Existing task', '', '', 'ready', 'medium', 'm-legacy', NULL, NULL, 6, NULL, 0, NULL, NULL, NULL, NULL, '2026-12-01T00:00:00Z', NULL, 0, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
    `);
    legacy.close();

    const migrated = new SqliteCadenceRepository(dbPath);
    const legacyAdmin = (await migrated.getMemberById('m-legacy'))!;
    const preservedTask = await migrated.getTaskDetail('t-legacy', legacyAdmin);
    expect(preservedTask?.title).toBe('Existing task');
    expect(preservedTask?.estimatedHours).toBe(6);

    // Can now assign new role and create unestimated task on migrated DB
    await migrated.upsertProjectMember('p-legacy', 'm-legacy', 'flexible', legacyAdmin);
    const newTask = await migrated.createTask(
      { projectId: 'p-legacy', title: 'After migration', estimatedHours: null },
      legacyAdmin
    );
    expect(newTask.estimatedHours).toBeNull();
    migrated.close();
  });
});
