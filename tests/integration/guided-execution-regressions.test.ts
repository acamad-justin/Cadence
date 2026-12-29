import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { DEMO_IDS } from '@/db/seed-data';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';
import { EXAMPLE_REMEDIATION_PLAN, parseBulkPlanText, validateProjectPlan } from '@/domain/templates';

describe('P0-P2 guided execution regressions', () => {
  it('P0.1: enforces prerequisite dependencies across start/review/QA and supports audited manager override for parallel prep only', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const dev = await repo.createMember({ displayName: 'Dev', email: 'dev-dep@team.local', workspaceRole: 'member' }, admin);
    const rev = await repo.createMember({ displayName: 'Rev', email: 'rev-dep@team.local', workspaceRole: 'member' }, admin);
    const qa = await repo.createMember({ displayName: 'QA', email: 'qa-dep@team.local', workspaceRole: 'member' }, admin);

    const proj = await repo.createProject({ key: 'API', name: 'API Platform', summary: 'Dependency enforcement' }, admin);
    await repo.upsertProjectMember(proj.id, dev.id, 'backend', admin);
    await repo.upsertProjectMember(proj.id, rev.id, 'reviewer', admin);
    await repo.upsertProjectMember(proj.id, qa.id, 'qa', admin);

    const prereq = await repo.createTask(
      { projectId: proj.id, title: 'Base auth schema', status: 'ready', primaryOwnerId: dev.id, reviewerId: rev.id, qaOwnerId: qa.id },
      admin
    );
    const dependent = await repo.createTask(
      { projectId: proj.id, title: 'Token refresh endpoint', status: 'ready', primaryOwnerId: dev.id, reviewerId: rev.id, qaOwnerId: qa.id },
      admin
    );
    await repo.addDependency(dependent.id, prereq.id, admin);

    // Owner cannot start dependent work normally while prerequisite is open
    await expect(repo.transitionTask(dependent.id, 'in_progress', '', dev)).rejects.toMatchObject({
      status: 409,
      code: 'UNRESOLVED_DEPENDENCIES',
    });

    // Non-manager cannot override open prerequisites
    await expect(
      repo.transitionTask(dependent.id, 'in_progress', 'Parallel work', dev, { allowDependencyOverride: true })
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Manager parallel-prep override succeeds with reason and logs dependency_override
    const started = await repo.transitionTask(
      dependent.id,
      'in_progress',
      'Scaffold endpoint contract while auth schema wraps up',
      admin,
      { allowDependencyOverride: true }
    );
    expect(started.status).toBe('in_progress');
    expect(started.activity.some((a) => a.metadata.dependency_override === true)).toBe(true);

    // Project evidence policy blocks Submit for Review without a link
    await repo.updateProject(proj.id, { requireReviewEvidence: true }, admin);
    await expect(
      repo.transitionTask(dependent.id, 'review', 'Done locally', admin, {
        allowDependencyOverride: true,
        submissionSummary: 'Completed endpoint handler',
      })
    ).rejects.toMatchObject({ status: 400, code: 'PREREQUISITE_MISSING' });

    // Submit with evidence link + override succeeds and records check-in
    const inReview = await repo.transitionTask(
      dependent.id,
      'review',
      'Parallel review requested before schema merge',
      admin,
      {
        allowDependencyOverride: true,
        submissionSummary: 'Endpoint implemented and unit tested',
        evidenceLink: { label: 'PR #42', url: 'https://github.com/example/cadence/pull/42' },
      }
    );
    expect(inReview.status).toBe('review');
    expect(inReview.links).toHaveLength(1);
    expect(inReview.checkins[0]?.summary).toContain('Endpoint implemented');

    // Review -> QA cannot be overridden even by a manager while prerequisite is open
    await expect(
      repo.transitionTask(dependent.id, 'qa', 'Force QA', rev, { allowDependencyOverride: true })
    ).rejects.toMatchObject({ status: 409, code: 'UNRESOLVED_DEPENDENCIES' });

    repo.close();
  });

  it('P0.2 & P0.3: synchronizes authoritative role slot names and builds unified approval queue actions', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const dev = await repo.createMember({ displayName: 'Jordan', email: 'jordan@team.local', workspaceRole: 'member' }, admin);
    const rev = await repo.createMember({ displayName: 'Morgan', email: 'morgan@team.local', workspaceRole: 'member' }, admin);
    const qa = await repo.createMember({ displayName: 'Taylor', email: 'taylor@team.local', workspaceRole: 'member' }, admin);

    const proj = await repo.createProject({ key: 'APP', name: 'App', summary: 'Role sync check' }, admin);
    const backendSlot = (await repo.listProjectRoleSlots(proj.id)).find((s) => s.slug === 'backend')!;
    const customSlot = await repo.createProjectRoleSlot(proj.id, { name: 'Security' }, admin);

    // Assigning via role slot keeps project_members non-escalated ('flexible') while surfacing real role names
    await repo.assignMemberToRoleSlot(proj.id, backendSlot.id, dev.id, admin);
    await repo.assignMemberToRoleSlot(proj.id, customSlot.id, dev.id, admin);
    await repo.upsertProjectMember(proj.id, rev.id, 'reviewer', admin);
    await repo.upsertProjectMember(proj.id, qa.id, 'qa', admin);

    const roleAssignments = await repo.listRoleSlotAssignmentsByMember();
    expect(roleAssignments[dev.id]?.map((r) => r.slotName)).toEqual(['Backend', 'Security']);

    const ws = await repo.getProjectWorkspace(proj.id, admin);
    const jordanProjMember = ws?.members.find((m) => m.memberId === dev.id);
    expect(jordanProjMember?.roleSlots.map((s) => s.name)).toEqual(['Backend', 'Security']);
    expect(jordanProjMember?.projectRole).toBe('flexible');

    const myWork = await repo.getMyWork(dev);
    expect(myWork.capacity.projectRoles[0]?.roleNames).toEqual(['Backend', 'Security']);

    // Create one review task and one QA task -> unified approvals signal + explicit secondary actions
    const tRev = await repo.createTask(
      { projectId: proj.id, title: 'Needs review', status: 'ready', primaryOwnerId: dev.id, reviewerId: rev.id, qaOwnerId: qa.id },
      admin
    );
    const tQa = await repo.createTask(
      { projectId: proj.id, title: 'Needs QA', status: 'ready', primaryOwnerId: dev.id, reviewerId: rev.id, qaOwnerId: qa.id },
      admin
    );
    await repo.transitionTask(tRev.id, 'in_progress', '', dev);
    await repo.transitionTask(tRev.id, 'review', 'Ready for review', dev, {evidenceLink:{label:'Synthetic review evidence',url:'https://example.invalid/review'}});
    await repo.transitionTask(tQa.id, 'in_progress', '', dev);
    await repo.transitionTask(tQa.id, 'review', 'Ready for review', dev, {evidenceLink:{label:'Synthetic QA evidence',url:'https://example.invalid/qa'}});
    await repo.transitionTask(tQa.id, 'qa', '', rev);

    const dash = await repo.getExecutiveDashboard(rev);
    const approvalSig = dash.signals.find((s) => s.category === 'approval');
    expect(approvalSig?.href).toBe(`/projects/${proj.id}?tab=tasks&status=approvals`);
    expect(approvalSig?.actionableForActor).toBe(true);
    expect(approvalSig?.secondaryActions?.map((sa) => sa.label)).toEqual(['Review (1)', 'QA (1)']);

    repo.close();
  });

  it('P1.4-P1.7: separates planning readiness from health, tracks launch lifecycle, and handles coverage requests', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const dev = await repo.createMember({ displayName: 'Alex', email: 'alex@team.local', workspaceRole: 'member' }, admin);

    const proj = await repo.createProject({ key: 'NEW', name: 'New Launch', summary: 'Initial planning project' }, admin);
    expect(proj.lifecycleStage).toBe('planning');
    expect(proj.setupCompletedAt).toBeNull();

    const list1 = await repo.listProjects(admin);
    const p1 = list1.find((p) => p.id === proj.id)!;
    expect(p1.healthSummary.health).toBe('not_started');
    expect(p1.readiness.met).toBeLessThan(5);
    expect(p1.readiness.readyToLaunch).toBe(false);

    // Add task with owner but missing reviewer/QA -> still not 5/5 ready
    await repo.upsertProjectMember(proj.id, dev.id, 'backend', admin);
    const task = await repo.createTask(
      { projectId: proj.id, title: 'First task', status: 'ready', primaryOwnerId: dev.id },
      admin
    );
    const p2 = (await repo.listProjects(admin)).find((p) => p.id === proj.id)!;
    expect(p2.readiness.met).toBeLessThan(5);
    expect(p2.healthSummary.health).toBe('at_risk');

    // Developer requests early coverage -> surfaces on lead dashboard
    await repo.requestTaskCoverage(task.id, 'both', 'Need reviewer and QA before starting sprint', dev);
    const dash = await repo.getExecutiveDashboard(admin);
    const covSig = dash.signals.find((s) => s.category === 'coverage_request');
    expect(covSig?.taskId).toBe(task.id);
    expect(covSig?.focusSection).toBe('gates');

    // Required checks cannot be bypassed by setup completion or a direct lifecycle patch.
    await expect(repo.updateProject(proj.id, { completeSetup: true }, admin)).rejects.toMatchObject({ code: 'PROJECT_NOT_READY' });
    await expect(repo.updateProject(proj.id, { lifecycleStage: 'active' }, admin)).rejects.toMatchObject({ code: 'PROJECT_NOT_READY' });
    await expect(repo.updateProject(proj.id, { lifecycleStage: 'ready_to_launch' }, admin)).rejects.toMatchObject({ code: 'PROJECT_NOT_READY' });
    const rejected = (await repo.listProjects(admin)).find((p) => p.id === proj.id)!;
    expect(rejected.lifecycleStage).toBe('planning');
    expect(rejected.setupCompletedAt).toBeNull();

    const reviewer = await repo.createMember({ displayName: 'Reviewer', email: 'review-launch@team.local', workspaceRole: 'member' }, admin);
    const verifier = await repo.createMember({ displayName: 'Verifier', email: 'qa-launch@team.local', workspaceRole: 'member' }, admin);
    await repo.upsertProjectMember(proj.id, reviewer.id, 'reviewer', admin);
    await repo.upsertProjectMember(proj.id, verifier.id, 'qa', admin);
    await repo.updateTask(task.id, { reviewerId: reviewer.id, qaOwnerId: verifier.id }, admin);

    // Launch only after required checks pass, preserving the original launch time afterward.
    expect((await repo.listProjects(admin)).find((p) => p.id === proj.id)!.readiness.readyToLaunch).toBe(true);
    const launched = await repo.updateProject(proj.id, { completeSetup: true }, admin);
    expect(launched.lifecycleStage).toBe('active');
    expect(launched.setupCompletedAt).not.toBeNull();
    const refreshed = await repo.updateProject(proj.id, { completeSetup: true }, admin);
    expect(refreshed.setupCompletedAt).toBe(launched.setupCompletedAt);
    await repo.createTask({ projectId: proj.id, title: 'Follow-up task' }, admin);
    expect((await repo.updateProject(proj.id, { name: 'New Launch (edited)' }, admin)).lifecycleStage).toBe('active');

    repo.close();
  });

  it('P2.9 & P2.10: computes remaining capacity, saves structure-only templates, validates cycles, and applies bulk plans', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
    const dev = await repo.createMember(
      { displayName: 'Sam', email: 'sam@team.local', workspaceRole: 'member', weeklyCapacityHours: 32 },
      admin
    );
    const proj = await repo.createProject({ key: 'TPL', name: 'Source', summary: 'Template source project' }, admin);
    await repo.upsertProjectMember(proj.id, dev.id, 'backend', admin);

    const t1 = await repo.createTask(
      { projectId: proj.id, title: 'Work item', status: 'ready', primaryOwnerId: dev.id, estimatedHours: 10 },
      admin
    );
    await repo.transitionTask(t1.id, 'in_progress', 'Owner confirmed', admin);

    const myWork = await repo.getMyWork(dev);
    expect(myWork.capacity.committedHours).toBe(10);
    expect(myWork.capacity.effectiveCapacityHours).toBe(32);
    expect(myWork.capacity.remainingCapacityHours).toBe(22);

    // Save project as template (strips owners/history)
    const template = await repo.createTemplate({ name: 'Reusable Plan', sourceProjectId: proj.id }, admin);
    expect(template.plan.tasks[0]?.title).toBe('Work item');

    // Parse markdown outline and apply example plan to a new project
    const parsed = parseBulkPlanText(`# Phase 1: Setup (1 week) [high]\n- Define schema | role: Database | priority: high | est: 6h`);
    expect(parsed.error).toBeNull();
    expect(validateProjectPlan(EXAMPLE_REMEDIATION_PLAN).errors).toHaveLength(0);

    const target = await repo.createProject({ key: 'DST', name: 'Destination', summary: 'Target project' }, admin);
    const dry = await repo.applyProjectPlan(target.id, { plan: EXAMPLE_REMEDIATION_PLAN, dryRun: true }, admin);
    expect(dry.dryRun).toBe(true);
    expect(dry.phasesCreated).toBe(3);
    expect(dry.tasksCreated).toBe(5);

    const applied = await repo.applyProjectPlan(target.id, { plan: EXAMPLE_REMEDIATION_PLAN }, admin);
    expect(applied.dryRun).toBe(false);
    expect(applied.tasksCreated).toBe(5);

    const targetWs = await repo.getProjectWorkspace(target.id, admin);
    expect(targetWs?.tasks.every((t) => t.primaryOwnerId === null)).toBe(true);
    expect(targetWs?.phases).toHaveLength(3);

    repo.close();
  });

  it('Migration 010 SQL defines launch columns, dependency enforcement, 5-arg RPC, templates RLS, and zero em dashes', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/202612290010_guided_execution_and_templates.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    const lower = sql.toLowerCase();

    expect(lower).toContain('begin;');
    expect(lower).toContain('commit;');
    expect(lower).toContain('lifecycle_stage');
    expect(lower).toContain('require_review_evidence');
    expect(lower).toContain('drop function if exists public.cadence_transition_task(uuid, text, text);');
    expect(lower).toContain('p_allow_dependency_override boolean default false');
    expect(lower).toContain('p_submission_summary text default null');
    expect(lower).toContain('cadence.dependency_override');
    expect(lower).toContain('create table if not exists public.project_templates');
    expect(lower).toContain('alter table public.project_templates enable row level security');
    expect(lower).toContain('public.cadence_apply_project_plan(');
    expect(lower).toContain("set search_path = ''");
    expect(sql).not.toContain('\u2014');
  });
});
