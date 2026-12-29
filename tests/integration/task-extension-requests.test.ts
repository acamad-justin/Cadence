import { describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@/db/seed-data';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';

async function setup() {
  const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
  const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
  const owner = await repo.createMember({ displayName: 'Backend', email: 'backend@example.test', workspaceRole: 'member' }, admin);
  const outsider = await repo.createMember({ displayName: 'Other', email: 'other@example.test', workspaceRole: 'member' }, admin);
  const project = await repo.createProject({ key: 'EXT', name: 'Extension test', summary: 'Deadline test' }, admin);
  await repo.upsertProjectMember(project.id, owner.id, 'backend', admin);
  const task = await repo.createTask({ projectId: project.id, title: 'Backend task', primaryOwnerId: owner.id, status: 'ready', dueDate: '2027-01-06' }, admin);
  return { repo, admin, owner, outsider, project, task };
}

describe('task deadline extensions', () => {
  it('keeps deadline unchanged pending, validates actor and date, and approves exactly once', async () => {
    const { repo, admin, owner, outsider, task } = await setup();
    try {
      expect((await repo.getTaskExtensionState(task.id, owner)).canRequest).toBe(true);
      await expect(repo.requestTaskExtension(task.id, { proposedDueDate: '2027-01-10', reason: 'Need time for testing' }, outsider)).rejects.toMatchObject({ status: 403 });
      await expect(repo.requestTaskExtension(task.id, { proposedDueDate: '2027-01-06', reason: 'Need time for testing' }, owner)).rejects.toMatchObject({ status: 400 });
      await expect(repo.requestTaskExtension(task.id, { proposedDueDate: '2027-02-30', reason: 'Need time for testing' }, owner)).rejects.toMatchObject({ status: 400 });
      await repo.requestTaskExtension(task.id, { proposedDueDate: '2027-01-10', reason: 'Need time for testing' }, owner);
      const state = await repo.getTaskExtensionState(task.id, admin);
      expect(state.canDecide).toBe(true);
      expect((await repo.getExecutiveDashboard(admin)).signals.some((s) => s.taskId === task.id && s.actionLabel === "Review request")).toBe(true);
      expect((await repo.getExecutiveDashboard(owner)).signals.some((s) => s.taskId === task.id && s.actionLabel === "Review request")).toBe(false);
      expect((await repo.getTaskById(task.id))?.dueDate).toBe('2027-01-06');
      expect((await repo.getTaskExtensionState(task.id, owner)).canRequest).toBe(false);
      await expect(repo.requestTaskExtension(task.id, { proposedDueDate: '2027-01-11', reason: 'Duplicate request' }, owner)).rejects.toMatchObject({ status: 409 });
      const decision = { requestId: state.requests[0]!.id, decision: 'approved' as const, reason: '' };
      await expect(repo.decideTaskExtension(task.id, decision, owner)).rejects.toMatchObject({ status: 403 });
      await repo.decideTaskExtension(task.id, decision, admin);
      expect((await repo.getTaskById(task.id))?.dueDate).toBe('2027-01-10');
      expect((await repo.getTaskExtensionState(task.id, owner)).requests[0]?.status).toBe('approved');
      await expect(repo.decideTaskExtension(task.id, decision, admin)).rejects.toMatchObject({ status: 409 });
    } finally { repo.close(); }
  });
  it('rejects stale approval and requires a rejection reason', async () => {
    const { repo, admin, owner, task } = await setup();
    try {
      await repo.requestTaskExtension(task.id, { proposedDueDate: '2027-01-10', reason: 'Additional scope requested' }, owner);
      const requestId = (await repo.getTaskExtensionState(task.id, owner)).requests[0]!.id;
      await repo.updateTask(task.id, { dueDate: '2027-01-07' }, admin);
      await expect(repo.decideTaskExtension(task.id, { requestId, decision: 'approved', reason: '' }, admin)).rejects.toMatchObject({ status: 409 });
      await expect(repo.decideTaskExtension(task.id, { requestId, decision: 'rejected', reason: '' }, admin)).rejects.toMatchObject({ status: 400 });
      await repo.decideTaskExtension(task.id, { requestId, decision: 'rejected', reason: 'Deadline was changed separately' }, admin);
      expect((await repo.getTaskById(task.id))?.dueDate).toBe('2027-01-07');
      expect((await repo.getTaskExtensionState(task.id, owner)).requests[0]?.decisionReason).toBe('Deadline was changed separately');
    } finally { repo.close(); }
  });
});
