import { describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@/db/seed-data';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';
import type { ProjectPlanPayload } from '@/domain/types';

describe('import owner defaults', () => {
  it('assigns sole eligible role teammates without overwriting other tasks or approvals', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    try {
      const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
      const paper = await repo.createMember({ displayName: 'Paper', email: 'paper@qa.local', workspaceRole: 'member' }, admin);
      const iced = await repo.createMember({ displayName: 'Iced', email: 'iced@qa.local', workspaceRole: 'member' }, admin);
      const viewer = await repo.createMember({ displayName: 'Observer', email: 'viewer@qa.local', workspaceRole: 'viewer' }, admin);
      const project = await repo.createProject({ key: 'IMPT', name: 'Import owner defaults', summary: '' }, admin);
      const roles = await repo.listProjectRoleSlots(project.id);
      const role = (name: string) => roles.find(s => s.name === name)!.id;
      await repo.assignMemberToRoleSlot(project.id, role('Backend'), paper.id, admin);
      await repo.assignMemberToRoleSlot(project.id, role('Frontend'), iced.id, admin);
      await repo.assignMemberToRoleSlot(project.id, role('Frontend'), paper.id, admin);
      await expect(repo.assignMemberToRoleSlot(project.id, role('QA'), viewer.id, admin)).rejects.toThrow(/Read-only viewers/);
      const existing = await repo.createTask({ projectId: project.id, title: 'Existing unowned task', status: 'backlog', responsibleRoleId: role('Backend') }, admin);
      const plan: ProjectPlanPayload = { roles: [{ name: 'Custom vacant role' }], phases: [], tasks: [
        { title: 'Backend first', responsibleRole: ' backend ' },
        { title: 'Backend second', responsibleRole: 'Backend' },
        { title: 'Shared frontend', responsibleRole: 'Frontend' },
        { title: 'Vacant database', responsibleRole: 'Database' },
        { title: 'Unstaffed QA', responsibleRole: 'QA' },
        { title: 'New vacant role', responsibleRole: 'Custom vacant role' },
        { title: 'Unspecified discipline' },
      ] };
      const preview = await repo.applyProjectPlan(project.id, { plan, dryRun: true }, admin);
      expect(preview.errors).toEqual([]);
      expect(preview.autoAssignedTasks).toBe(2);
      expect(preview.suggestedOwners).toEqual([{ roleName: 'Backend', ownerName: 'Paper' }]);
      expect((await repo.getProjectWorkspace(project.id, admin))?.tasks).toHaveLength(1);
      const applied = await repo.applyProjectPlan(project.id, { plan }, admin);
      expect(applied.autoAssignedTasks).toBe(2);
      const tasks = (await repo.getProjectWorkspace(project.id, admin))!.tasks;
      expect(tasks.filter(t => t.primaryOwnerId === paper.id).map(t => t.title).sort()).toEqual(['Backend first', 'Backend second']);
      expect(tasks.filter(t => t.primaryOwnerId === null)).toHaveLength(6);
      expect(tasks.every(t => t.reviewerId === null && t.qaOwnerId === null)).toBe(true);
      expect(tasks.find(t => t.id === existing.id)?.primaryOwnerId).toBeNull();
      const first = tasks.find(t => t.title === 'Backend first')!;
      await repo.updateTask(first.id, { primaryOwnerId: iced.id }, admin);
      expect((await repo.getProjectWorkspace(project.id, admin))!.tasks.find(t => t.id === first.id)?.primaryOwnerId).toBe(iced.id);
    } finally { repo.close(); }
  });
});
