import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { SupabaseCadenceRepository } from '@/db/supabase-repository';
import type { WorkspaceMember } from '@/domain/types';

type Row = Record<string, unknown>;
const actor = { id: 'lead', workspaceId: 'w', workspaceRole: 'admin' } as WorkspaceMember;
const stamp = '2026-12-29T00:00:00.000Z';

function fixture(count: number) {
  const rows: Record<string, Row[]> = {
    workspace_members: [{ id: 'lead', workspace_id: 'w', display_name: 'Lead', workspace_role: 'admin', availability_status: 'available' }],
    projects: [], tasks: [], milestones: [], project_members: [], project_phases: [],
    project_phase_dependencies: [], project_role_slots: [], project_role_assignments: [], task_extension_requests: [],
  };
  for (let i = 0; i < count; i++) {
    const project = 'project-' + i;
    rows.projects!.push({ id: project, workspace_id: 'w', key: 'P' + i, name: 'Project ' + i, summary: 'Synthetic testing plan', status: 'active', lifecycle_stage: 'planning', created_at: stamp, updated_at: stamp });
    rows.tasks!.push({ id: 'task-' + i, project_id: project, workspace_id: 'w', key: 'T'+i, title: 'Task '+i, status: 'ready', priority: 'high', phase_id: 'phase-'+i, responsible_role_id: 'slot-'+i, primary_owner_id: 'lead', created_at: stamp, updated_at: stamp, status_changed_at: stamp });
    rows.project_members!.push({ project_id: project, member_id: 'lead', project_role: 'lead', created_at: stamp });
    rows.project_phases!.push({ id: 'phase-'+i, workspace_id: 'w', project_id: project, title: 'Phase '+i, status: 'planned', priority: 'high', display_order: 0, created_at: stamp, updated_at: stamp });
    rows.project_role_slots!.push({ id: 'slot-'+i, workspace_id: 'w', project_id: project, name: 'Backend', slug: 'backend', display_order: 0, created_at: stamp, updated_at: stamp });
    rows.project_role_assignments!.push({ project_id: project, role_slot_id: 'slot-'+i, member_id: 'lead' });
  }
  const requests: string[] = [];
  const client = {
    from(table: string) {
      let selected = rows[table] ?? [];
      const run = () => { requests.push(table); return Promise.resolve({data: selected, error: null}); };
      const query = {
        select: () => query,
        order: () => query,
        eq: (key: string, value: unknown) => { selected = selected.filter(r=>r[key] === value); return query; },
        not: (key: string) => { selected = selected.filter(r=>r[key] != null); return query; },
        range: (from: number, to: number) => { requests.push(table); return Promise.resolve({ data: selected.slice(from, to + 1), error: null }); },
        then: (ok: (result: {data: Row[];error:null}) => unknown, fail: (error: unknown) => unknown) => run().then(ok,fail),
      };
      return query;
    }
  };
  return { repo: new SupabaseCadenceRepository(client as unknown as SupabaseClient), requests };
}
describe('Supabase planning read batching', () => {
  it('keeps query count constant for small portfolios and preserves project-specific readiness', async () => {
    const single = fixture(1);
    const many = fixture(12);
    const oneProject = await single.repo.listProjects(actor);
    const projects = await many.repo.listProjects(actor);
    expect(projects).toHaveLength(12);
    expect(many.requests.length).toBe(single.requests.length);
    expect(many.requests.length).toBeLessThanOrEqual(12);
    expect(projects.every(p=>p.actorRoleNames.includes('Backend') && p.unownedTaskCount === 0 && p.activePhases[0]?.totalTasks === 1)).toBe(true);
    expect(oneProject[0]?.actorRoleNames).toEqual(['Backend']);
  });
  it('loads inbox state without project planning, capacity, or enrichment queries', async () => {
    const sample = fixture(3);
    const input = await sample.repo.getInboxWork(actor);
    expect(input.myTasks).toHaveLength(3);
    expect(input.reviewQueue).toEqual([]);
    expect(sample.requests.sort()).toEqual(['project_members', 'projects', 'task_extension_requests', 'tasks']);
  });
  it('reads past the default bounded request page without dropping roles or phases', async () => {
    const large = fixture(501);
    const projects = await large.repo.listProjects(actor);
    expect(projects).toHaveLength(501);
    expect(projects[500]?.actorRoleNames).toEqual(['Backend']);
    expect(projects[500]?.activePhases[0]?.totalTasks).toBe(1);
    expect(large.requests.filter(t=>t==='project_role_slots')).toHaveLength(2);
  });
});
