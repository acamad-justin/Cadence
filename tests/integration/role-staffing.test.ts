import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';
import { DEMO_IDS } from '@/db/seed-data';
import { isDeliveryRoleStaffed } from '@/domain/role-staffing';

describe('eligible delivery staffing', () => {
  it('preserves multi-role assignments and legacy observers but does not count viewers as delivery staffing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadence-staffing-'));
    const dbPath = path.join(dir, 'isolated.sqlite');
    let repo = new SqliteCadenceRepository(dbPath, { seedIfEmpty: false });
    let direct: DatabaseSync | undefined;
    try {
      const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
      const teammate = await repo.createMember({ displayName: 'Teammate', email: 'team@staffing.local', workspaceRole: 'member' }, admin);
      const viewer = await repo.createMember({ displayName: 'Observer', email: 'viewer@staffing.local', workspaceRole: 'viewer' }, admin);
      const project = await repo.createProject({ key: 'STF', name: 'Staffing check', summary: 'Verify eligible staffing' }, admin);
      const roles = await repo.listProjectRoleSlots(project.id);
      const frontend = roles.find(s => s.name === 'Frontend')!;
      const backend = roles.find(s => s.name === 'Backend')!;
      const observer = await repo.createProjectRoleSlot(project.id, { name: 'Stakeholder' }, admin);
      await repo.assignMemberToRoleSlot(project.id, frontend.id, teammate.id, admin);
      await repo.assignMemberToRoleSlot(project.id, backend.id, teammate.id, admin);
      await repo.assignMemberToRoleSlot(project.id, observer.id, viewer.id, admin);
      await expect(repo.assignMemberToRoleSlot(project.id, frontend.id, viewer.id, admin)).rejects.toThrow(/Read-only viewers/);
      await expect(repo.updateProjectRoleSlot(project.id, observer.id, { name: 'Security' }, admin)).rejects.toThrow(/Remove read-only viewers/);
      const staffed = await repo.listProjectRoleSlots(project.id);
      expect(staffed.filter(s => s.assignees.some(a => a.id === teammate.id)).map(s => s.name).sort()).toEqual(['Backend', 'Frontend']);
      expect(isDeliveryRoleStaffed(staffed.find(s => s.id === observer.id)!)).toBe(false);
      expect(isDeliveryRoleStaffed(staffed.find(s => s.id === frontend.id)!)).toBe(true);
      await repo.createTask({ projectId: project.id, title: 'Frontend delivery', responsibleRoleId: frontend.id, primaryOwnerId: teammate.id }, admin);
      direct = new DatabaseSync(dbPath);
      expect(() => direct!.prepare('INSERT INTO project_role_assignments(role_slot_id, project_id, member_id, created_at) VALUES (?, ?, ?, ?)').run(frontend.id, project.id, viewer.id, new Date().toISOString())).toThrow(/Read-only viewers/);
      // Existing assignments remain visible after workspace downgrade. They no longer count as staffing.
      direct.prepare("UPDATE workspace_members SET workspace_role='viewer' WHERE id=?").run(teammate.id);
      const current = await repo.listProjectRoleSlots(project.id);
      expect(current.find(s => s.id === frontend.id)!.assignees).toHaveLength(1);
      expect(current.find(s => s.id === frontend.id)!.assignees[0]!.workspaceRole).toBe('viewer');
      expect(isDeliveryRoleStaffed(current.find(s => s.id === frontend.id)!)).toBe(false);
      const workspace = (await repo.getProjectWorkspace(project.id, admin))!;
      expect(workspace.tasks[0]!.responsibleRoleVacant).toBe(true);
      expect(workspace.project.readiness.checks.find(c => c.id === 'staffing')?.met).toBe(false);
      expect(() => direct!.prepare("UPDATE projects SET lifecycle_stage='active', setup_step='launch', setup_completed_at=datetime('now') WHERE id=?").run(project.id)).toThrow(/Staff project roles/);
      direct.close(); direct = undefined;
      repo.close();
      repo = new SqliteCadenceRepository(dbPath, { seedIfEmpty: false });
      const reopened = await repo.listProjectRoleSlots(project.id);
      expect(reopened.find(s => s.id === frontend.id)!.assignees[0]!.workspaceRole).toBe('viewer');
      expect(isDeliveryRoleStaffed(reopened.find(s => s.id === frontend.id)!)).toBe(false);
    } finally {
      direct?.close();
      repo.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
