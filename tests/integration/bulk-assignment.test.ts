import { describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@/db/seed-data';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';
import { assignmentCandidates, buildAssignmentPreview, projectCandidates, validateAssignmentProposal } from '@/domain/bulk-assignment';

describe('bulk missing assignments', () => {
  it('suggests the sole owner and independent gates, keeps existing values, and rejects stale writes', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    try {
      const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
      const paper = await repo.createMember({ displayName: 'Paper', email: 'paper@qa.local', workspaceRole: 'member' }, admin);
      const iced = await repo.createMember({ displayName: 'Iced', email: 'iced@qa.local', workspaceRole: 'member' }, admin);
      const project = await repo.createProject({ key: 'BULK', name: 'Bulk assignments', summary: '' }, admin);
      const roles = await repo.listProjectRoleSlots(project.id);
      const role = (name: string) => roles.find(s => s.name === name)!.id;
      await repo.assignMemberToRoleSlot(project.id, role('Backend'), paper.id, admin);
      await repo.assignMemberToRoleSlot(project.id, role('QA'), iced.id, admin);
      const unowned = await repo.createTask({ projectId: project.id, title: 'Backend task', status: 'backlog', responsibleRoleId: role('Backend') }, admin);
      const assigned = await repo.createTask({ projectId: project.id, title: 'Already owned', status: 'backlog', primaryOwnerId: iced.id, responsibleRoleId: role('Backend') }, admin);
      const workspace = (await repo.getProjectWorkspace(project.id, admin))!;
      const rows = buildAssignmentPreview(workspace);
      const proposal = rows.find(r => r.taskId === unowned.id)!;
      expect(proposal).toMatchObject({ primaryOwnerId: paper.id, reviewerId: admin.id, qaOwnerId: iced.id });
      expect(rows.find(r => r.taskId === assigned.id)?.primaryOwnerId).toBeUndefined();
      const candidates = projectCandidates(workspace);
      expect(assignmentCandidates(unowned, proposal, 'reviewerId', candidates).map(c => c.id)).not.toContain(paper.id);
      expect(validateAssignmentProposal(unowned, { ...proposal, reviewerId: paper.id }, candidates)).toMatch(/eligible|conflicts/);
      expect(validateAssignmentProposal(assigned, { taskId: assigned.id, expectedUpdatedAt: assigned.updatedAt, primaryOwnerId: paper.id }, candidates)).toMatch(/not replaced/);
      expect(validateAssignmentProposal(unowned, proposal, candidates)).toBeNull();
      const { taskId, ...input } = proposal;
      // Ensure distinct timestamp even on coarse clock systems.
      await new Promise(resolve => setTimeout(resolve, 15));
      const updated = await repo.updateTask(taskId, input, admin);
      expect(updated).toMatchObject({ primaryOwnerId: paper.id, reviewerId: admin.id, qaOwnerId: iced.id, status: 'backlog' });
      await expect(repo.updateTask(taskId, { primaryOwnerId: iced.id, expectedUpdatedAt: proposal.expectedUpdatedAt }, admin)).rejects.toThrow(/changed after the preview/);
      expect((await repo.getTaskDetail(taskId, admin))?.primaryOwnerId).toBe(paper.id);
    } finally { repo.close(); }
  });
});
