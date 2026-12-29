import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

import { DEMO_IDS } from '@/db/seed-data';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';
import { isProjectSetupStepComplete } from '@/domain/readiness';

describe('launch readiness', () => {
  it('keeps a project in Planning after restart and rejects direct storage bypasses', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadence-launch-'));
    const dbPath = path.join(dir, 'isolated.sqlite');
    let repo: SqliteCadenceRepository | undefined;
    let direct: DatabaseSync | undefined;
    try {
      repo = new SqliteCadenceRepository(dbPath, { seedIfEmpty: false });
      const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
      const project = await repo.createProject({ key: 'LCH', name: 'Launch test', summary: 'Plan a release' }, admin);
      await repo.createTask({ projectId: project.id, title: 'Unstaffed task' }, admin);
      await repo.updateProject(project.id, { setupStep: 'launch' }, admin);
      repo.close();
      repo = undefined;

      direct = new DatabaseSync(dbPath);
      expect(() => direct!.prepare("UPDATE projects SET lifecycle_stage = 'active', setup_step = 'launch', setup_completed_at = datetime('now') WHERE id = ?").run(project.id)).toThrow(/Assign all open task owners/);
      expect(() => direct!.prepare("UPDATE projects SET setup_completed_at = datetime('now') WHERE id = ?").run(project.id)).toThrow(/Planning projects cannot have a completed setup/);
      expect(() => direct!.prepare("UPDATE projects SET lifecycle_stage = 'ready_to_launch' WHERE id = ?").run(project.id)).toThrow(/Assign all open task owners/);
      direct.close();
      direct = undefined;

      repo = new SqliteCadenceRepository(dbPath, { seedIfEmpty: false });
      const afterRestart = (await repo.listProjects(admin)).find((p) => p.id === project.id)!;
      expect(afterRestart.lifecycleStage).toBe('planning');
      expect(afterRestart.setupCompletedAt).toBeNull();
      expect(afterRestart.setupStep).toBe('launch');
      expect(isProjectSetupStepComplete('details', afterRestart, afterRestart.readiness, 0)).toBe(true);
      expect(isProjectSetupStepComplete('phases', afterRestart, afterRestart.readiness, 0)).toBe(false);
      expect(isProjectSetupStepComplete('tasks', afterRestart, afterRestart.readiness, 0)).toBe(false);
      expect(isProjectSetupStepComplete('readiness', afterRestart, afterRestart.readiness, 0)).toBe(false);
      expect(isProjectSetupStepComplete('launch', afterRestart, afterRestart.readiness, 0)).toBe(false);
    } finally {
      direct?.close();
      repo?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
