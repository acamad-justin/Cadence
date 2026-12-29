import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { DEMO_IDS } from '@/db/seed-data';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';
import { SupabaseCadenceRepository } from '@/db/supabase-repository';
import type { WorkspaceMember } from '@/domain/types';

function makeActor(overrides: Partial<WorkspaceMember> = {}): WorkspaceMember {
  return {
    id: 'm-admin',
    workspaceId: 'w-1',
    authUserId: 'u-1',
    email: 'admin@example.org',
    displayName: 'Workspace Admin',
    title: 'Lead',
    workspaceRole: 'admin',
    availabilityStatus: 'available',
    weeklyCapacityHours: 32,
    availabilityNote: '',
    isDemo: false,
    createdAt: '2026-12-28T00:00:00Z',
    updatedAt: '2026-12-28T00:00:00Z',
    ...overrides,
  };
}

describe('workflow, phase, dependency, atomic RPC, and invitation integrity regressions', () => {
  it('Defect 1: blocks skipped transitions (ready -> done), self-approval, and unauthorized reassignment while allowing rejection & reopen', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const dev = await repo.createMember(
      { displayName: 'Dev One', email: 'dev1@team.local', workspaceRole: 'member' },
      admin
    );
    const rev = await repo.createMember(
      { displayName: 'Rev One', email: 'rev1@team.local', workspaceRole: 'member' },
      admin
    );
    const qa = await repo.createMember(
      { displayName: 'QA One', email: 'qa1@team.local', workspaceRole: 'member' },
      admin
    );
    const proj = await repo.createProject({ key: 'SEC', name: 'Security', summary: 'Hardening work' }, admin);
    await repo.upsertProjectMember(proj.id, dev.id, 'backend', admin);
    await repo.upsertProjectMember(proj.id, rev.id, 'reviewer', admin);
    await repo.upsertProjectMember(proj.id, qa.id, 'qa', admin);

    const task = await repo.createTask(
      {
        projectId: proj.id,
        title: 'Harden trigger rules',
        status: 'ready',
        primaryOwnerId: dev.id,
        reviewerId: rev.id,
        qaOwnerId: qa.id,
      },
      admin
    );

    // Ready -> Done directly is rejected
    await expect(repo.transitionTask(task.id, 'done', '', dev)).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_TRANSITION',
    });

    // Ordinary member cannot reassign reviewer
    await expect(repo.updateTask(task.id, { reviewerId: admin.id }, dev)).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    await expect(repo.transitionTask(task.id, 'in_progress', '', rev)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(repo.transitionTask(task.id, 'in_progress', '', admin)).rejects.toMatchObject({ status: 400, code: 'NOTE_REQUIRED' });
    await expect(repo.updateTask(task.id, { primaryOwnerId: rev.id }, dev)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await repo.transitionTask(task.id, 'in_progress', 'Owner confirmed work started', admin);
    expect(proj.requireReviewEvidence).toBe(true);
    await expect(repo.transitionTask(task.id, 'review', 'Ready for initial review', dev)).rejects.toMatchObject({code:'PREREQUISITE_MISSING'});
    await repo.transitionTask(task.id, 'review', 'Ready for initial review', dev, {evidenceLink:{label:'Synthetic test evidence',url:'https://example.invalid/initial-review'}});

    // Self-review rejected
    await expect(repo.transitionTask(task.id, 'qa', '', dev)).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    // Legitimate review rejection works with note
    const changesRequested = await repo.transitionTask(task.id, 'in_progress', 'Missing edge test', rev);
    expect(changesRequested.status).toBe('in_progress');

    // Submit again, approve to QA, reject reviewer doing QA, then pass QA
    await repo.transitionTask(task.id, 'review', 'Added missing edge test', dev);
    await repo.transitionTask(task.id, 'qa', '', rev);
    await expect(repo.transitionTask(task.id, 'done', '', rev)).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    // QA rejection returns task to in_progress
    const qaRejected = await repo.transitionTask(task.id, 'in_progress', 'Fails on empty state', qa);
    expect(qaRejected.status).toBe('in_progress');

    await repo.transitionTask(task.id, 'review', 'Fixed empty state issue', dev);
    await repo.transitionTask(task.id, 'qa', '', rev);
    const done = await repo.transitionTask(task.id, 'done', '', qa);
    expect(done.status).toBe('done');

    // Reopening requires a reason and succeeds legitimately
    await expect(repo.transitionTask(task.id, 'in_progress', '', dev)).rejects.toMatchObject({
      status: 400,
      code: 'NOTE_REQUIRED',
    });
    const reopened = await repo.transitionTask(task.id, 'in_progress', 'Regression reported in pilot', dev);
    expect(reopened.status).toBe('in_progress');
    expect(reopened.completedAt).toBeNull();
    repo.close();
  });

  it('Defect 2: enforces phase & project completion rules and auto-reopens completed phases/projects on task reopen', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const dev = await repo.createMember({ displayName: 'Dev Two', email: 'dev2@team.local', workspaceRole: 'member' }, admin);
    const qa = await repo.createMember({ displayName: 'QA Two', email: 'qa2@team.local', workspaceRole: 'member' }, admin);
    const proj = await repo.createProject({ key: 'REL', name: 'Release', summary: 'Completion rules' }, admin);
    await repo.upsertProjectMember(proj.id, dev.id, 'backend', admin);
    await repo.upsertProjectMember(proj.id, qa.id, 'qa', admin);

    // Cannot create an empty phase as completed
    await expect(
      repo.createProjectPhase(proj.id, { title: 'Phase A', status: 'completed' }, admin)
    ).rejects.toMatchObject({ status: 400, code: 'PHASE_INCOMPLETE' });

    const phA = await repo.createProjectPhase(proj.id, { title: 'Phase A', status: 'active' }, admin);
    const phB = await repo.createProjectPhase(
      proj.id,
      { title: 'Phase B', status: 'planned', dependsOnPhaseIds: [phA.id] },
      admin
    );

    const tA = await repo.createTask(
      {
        projectId: proj.id,
        phaseId: phA.id,
        title: 'Task A',
        status: 'ready',
        primaryOwnerId: dev.id,
        reviewerId: admin.id,
        qaOwnerId: qa.id,
      },
      admin
    );
    const tB = await repo.createTask(
      {
        projectId: proj.id,
        phaseId: phB.id,
        title: 'Task B',
        status: 'ready',
        primaryOwnerId: dev.id,
        reviewerId: admin.id,
        qaOwnerId: qa.id,
      },
      admin
    );

    await repo.transitionTask(tA.id, 'in_progress', '', dev);
    await repo.transitionTask(tB.id, 'in_progress', '', dev);

    // Cannot complete Phase A while Task A is unfinished
    await expect(
      repo.updateProjectPhase(proj.id, phA.id, { status: 'completed' }, admin)
    ).rejects.toMatchObject({ status: 409, code: 'PHASE_INCOMPLETE' });

    // Complete Task B first: Phase B still cannot complete because prerequisite Phase A is incomplete
    await repo.transitionTask(tB.id, 'review', 'Completed Task B changes', dev, {evidenceLink:{label:'Synthetic test evidence',url:'https://example.invalid/task-b'}});
    await repo.transitionTask(tB.id, 'qa', '', admin);
    await repo.transitionTask(tB.id, 'done', '', qa);
    await expect(
      repo.updateProjectPhase(proj.id, phB.id, { status: 'completed' }, admin)
    ).rejects.toMatchObject({ status: 409, code: 'PHASE_INCOMPLETE' });

    // Complete Task A -> Phase A & Phase B can complete -> Project can complete
    await repo.transitionTask(tA.id, 'review', 'Completed Task A changes', dev, {evidenceLink:{label:'Synthetic test evidence',url:'https://example.invalid/task-a'}});
    await repo.transitionTask(tA.id, 'qa', '', admin);
    await repo.transitionTask(tA.id, 'done', '', qa);

    await expect(
      repo.updateProject(proj.id, { status: 'completed' }, admin)
    ).rejects.toMatchObject({ status: 409, code: 'PROJECT_INCOMPLETE' });

    const phADone = await repo.updateProjectPhase(proj.id, phA.id, { status: 'completed' }, admin);
    expect(phADone.status).toBe('completed');
    const phBDone = await repo.updateProjectPhase(proj.id, phB.id, { status: 'completed' }, admin);
    expect(phBDone.status).toBe('completed');

    const projDone = await repo.updateProject(proj.id, { status: 'completed' }, admin);
    expect(projDone.status).toBe('completed');

    // Reopening Task A automatically reopens Phase A AND the Project
    await repo.transitionTask(tA.id, 'in_progress', 'Found regression', dev);
    const phasesAfter = await repo.listProjectPhases(proj.id);
    expect(phasesAfter.find((p) => p.id === phA.id)?.status).toBe('active');
    const projectsAfter = await repo.listProjects(admin);
    expect(projectsAfter.find((p) => p.id === proj.id)?.status).toBe('active');
    repo.close();
  });

  it('Defect 3: prevents self, direct, 3-node indirect, and cross-project phase dependencies', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const p1 = await repo.createProject({ key: 'P1', name: 'One', summary: 'First project' }, admin);
    const p2 = await repo.createProject({ key: 'P2', name: 'Two', summary: 'Second project' }, admin);

    const a = await repo.createProjectPhase(p1.id, { title: 'Phase A' }, admin);
    const b = await repo.createProjectPhase(p1.id, { title: 'Phase B', dependsOnPhaseIds: [a.id] }, admin);
    const c = await repo.createProjectPhase(p1.id, { title: 'Phase C', dependsOnPhaseIds: [b.id] }, admin);
    const other = await repo.createProjectPhase(p2.id, { title: 'Other Phase' }, admin);

    await expect(
      repo.updateProjectPhase(p1.id, a.id, { dependsOnPhaseIds: [a.id] }, admin)
    ).rejects.toMatchObject({ status: 409, code: 'PHASE_DEPENDENCY_CYCLE' });

    await expect(
      repo.updateProjectPhase(p1.id, a.id, { dependsOnPhaseIds: [b.id] }, admin)
    ).rejects.toMatchObject({ status: 409, code: 'PHASE_DEPENDENCY_CYCLE' });

    await expect(
      repo.updateProjectPhase(p1.id, a.id, { dependsOnPhaseIds: [c.id] }, admin)
    ).rejects.toMatchObject({ status: 409, code: 'PHASE_DEPENDENCY_CYCLE' });

    await expect(
      repo.updateProjectPhase(p1.id, a.id, { dependsOnPhaseIds: [other.id] }, admin)
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_PHASE' });
    repo.close();
  });

  it('Defect 4: Supabase repository invokes atomic RPCs and surfaces MIGRATION_REQUIRED on PGRST202', async () => {
    const rpc = vi.fn(async (fn: string) => {
      if (fn === 'cadence_create_project') {
        return {
          data: {
            id: 'proj-1',
            workspace_id: 'w-1',
            key: 'ATM',
            name: 'Atomic',
            summary: 'Atomic create',
            status: 'active',
            target_date: null,
            is_demo: false,
            created_at: '2026-12-28T00:00:00Z',
            updated_at: '2026-12-28T00:00:00Z',
          },
          error: null,
        };
      }
      return { data: null, error: { code: 'PGRST202', message: 'Function missing' } };
    });

    const mockClient = {
      rpc,
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { project_role: 'project_lead' }, error: null }),
            }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    const repo = new SupabaseCadenceRepository(mockClient);
    const admin = makeActor();

    const project = await repo.createProject({ key: 'ATM', name: 'Atomic', summary: 'Atomic create' }, admin);
    expect(project.key).toBe('ATM');
    expect(rpc).toHaveBeenCalledWith('cadence_create_project', {
      p_key: 'ATM',
      p_name: 'Atomic',
      p_summary: 'Atomic create',
      p_target_date: null,
    });

    vi.spyOn(repo,'listProjectRoleSlots').mockResolvedValue([{id:'slot-1', workspaceId:'w-1',projectId:'proj-1',name:'Backend',slug:'backend',description:'',displayOrder:0,isDefaultSlot:true,assignees:[],waitingTasks:[],taskCount:0,openTaskCount:0,createdAt:'2026-12-28T00:00:00Z',updatedAt:'2026-12-28T00:00:00Z'}]);
    vi.spyOn(repo,'getMemberById').mockResolvedValue(makeActor({id:'m-2',workspaceRole:'member'}));
    await expect(repo.assignMemberToRoleSlot('proj-1', 'slot-1', 'm-2', admin)).rejects.toMatchObject({
      status: 503,
      code: 'MIGRATION_REQUIRED',
    });

    await expect(repo.reorderProjectPhases('proj-1', ['ph-2', 'ph-1'], admin)).rejects.toMatchObject({
      status: 503,
      code: 'MIGRATION_REQUIRED',
    });

    await expect(repo.assignRoleSlotTasks('proj-1', 'slot-1', 'm-2', ['t-1'], admin)).rejects.toMatchObject({
      status: 503,
      code: 'MIGRATION_REQUIRED',
    });
  });

  it('Defect 5 & guided assignment: invitations report no email delivery and role filling assigns waiting tasks deliberately', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const dev = await repo.createMember({ displayName: 'New Backend', email: 'be@team.local', workspaceRole: 'member' }, admin);
    const proj = await repo.createProject({ key: 'INV', name: 'Invites', summary: 'Test invites and waiting tasks' }, admin);

    const invite = await repo.createInvitation({ email: 'guest@example.org', workspaceRole: 'member' }, admin);
    expect(invite.status).toBe('pending');
    expect(invite.deliveryStatus).toBe('recorded_no_email');

    const backendSlot = (await repo.listProjectRoleSlots(proj.id)).find((s) => s.slug === 'backend')!;
    const t1 = await repo.createTask({ projectId: proj.id, title: 'Waiting 1', responsibleRoleId: backendSlot.id, status: 'ready' }, admin);
    const t2 = await repo.createTask({ projectId: proj.id, title: 'Waiting 2', responsibleRoleId: backendSlot.id, status: 'backlog' }, admin);

    // Assigning member to role does NOT silently take over waiting tasks
    const afterAssign = await repo.assignMemberToRoleSlot(proj.id, backendSlot.id, dev.id, admin);
    expect(afterAssign.waitingTasks.map((w) => w.id).sort()).toEqual([t1.id, t2.id].sort());

    // Deliberate assignment updates only the selected task
    const assigned = await repo.assignRoleSlotTasks(proj.id, backendSlot.id, dev.id, [t1.id], admin);
    expect(assigned.assignedCount).toBe(1);
    expect((await repo.getTaskById(t1.id))?.primaryOwnerId).toBe(dev.id);
    expect((await repo.getTaskById(t2.id))?.primaryOwnerId).toBeNull();
    repo.close();
  });

  it('Migration 007 SQL defines all required integrity triggers, locks, and atomic RPCs with search_path pinned', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/202612290007_workflow_integrity_and_atomic_ops.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8').toLowerCase();

    expect(sql).toContain('cadence_internal.enforce_task_approval_integrity()');
    expect(sql).toContain('cadence_internal.enforce_phase_completion_integrity()');
    expect(sql).toContain('cadence_internal.enforce_project_completion_integrity()');
    expect(sql).toContain('cadence_internal.sync_phase_and_project_on_task_change()');
    expect(sql).toContain('cadence_internal.enforce_phase_dependency_integrity()');
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain('with recursive');
    expect(sql).toContain('public.cadence_create_project(');
    expect(sql).toContain('public.cadence_assign_member_to_role_slot(');
    expect(sql).toContain('public.cadence_assign_role_slot_tasks(');
    expect(sql).toContain('public.cadence_save_project_phase(');
    expect(sql).toContain('public.cadence_reorder_project_phases(');
    expect(sql).toContain('public.cadence_transition_task(');
    expect(sql).toContain("set search_path = ''");
    expect(sql).not.toContain('\u2014');
  });
});
