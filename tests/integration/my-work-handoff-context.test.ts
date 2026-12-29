import { describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@/db/seed-data';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';

describe('My Work handoff context', () => {
  it('exposes open prerequisite context and keeps recently finished work personal', async () => {
    const repo = new SqliteCadenceRepository(':memory:');
    try {
      const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
      const owner = (await repo.getMemberById(DEMO_IDS.dev3))!;
      const qa = (await repo.getMemberById(DEMO_IDS.dev4))!;
      const other = (await repo.getMemberById(DEMO_IDS.dev2))!;
      const task = await repo.createTask({
        projectId: DEMO_IDS.projApi, title: 'Synthetic handoff context', status: 'ready',
        primaryOwnerId: owner.id, reviewerId: admin.id, qaOwnerId: qa.id,
      }, admin);
      const initial = await repo.getMyWork(owner);
      expect(initial.dependencyContext?.map((t) => t.id)).toContain(task.id);
      expect(initial.recentCompletedTasks?.map((t) => t.id)).not.toContain(task.id);
      await repo.transitionTask(task.id, 'in_progress', '', owner);
      await repo.transitionTask(task.id, 'review', 'Synthetic check', owner, {
        evidenceLink: { label: 'Fixture', url: 'https://example.invalid/fixture' },
      });
      await repo.transitionTask(task.id, 'qa', 'Synthetic review pass', admin);
      await repo.transitionTask(task.id, 'done', 'Synthetic QA pass', qa);
      for (const actor of [owner, admin, qa]) {
        const work = await repo.getMyWork(actor);
        expect(work.dependencyContext?.map((t) => t.id)).not.toContain(task.id);
        expect(work.recentCompletedTasks?.map((t) => t.id)).toContain(task.id);
        expect(work.recentCompletedTasks?.length).toBeLessThanOrEqual(10);
      }
      expect((await repo.getMyWork(other)).recentCompletedTasks?.map((t) => t.id)).not.toContain(task.id);
    } finally {
      repo.close();
    }
  });
});
