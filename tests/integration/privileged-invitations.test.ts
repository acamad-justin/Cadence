import { describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@/db/seed-data';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';
import { allowedWorkspaceRoles } from '@/domain/permissions';

describe('privileged workspace invitations and planning profiles', () => {
  it('limits grants and management by access tier, preserving the administrator and profile reuse', async () => {
    const repo = new SqliteCadenceRepository(':memory:', { seedIfEmpty: false });
    try {
      const admin = (await repo.getMemberById(DEMO_IDS.leadDev))!;
      const lead = await repo.createMember({ displayName: 'Lead', email: 'lead@qa.local', workspaceRole: 'lead' }, admin);
      const privileged = await repo.createMember({ displayName: 'Admin', email: 'admin@qa.local', workspaceRole: 'admin' }, admin);
      const member = await repo.createMember({ displayName: 'Member', email: 'member@qa.local', workspaceRole: 'member' }, lead);
      expect(allowedWorkspaceRoles(admin)).toEqual(['admin', 'lead', 'member', 'viewer']);
      expect(allowedWorkspaceRoles(lead)).toEqual(['member', 'viewer']);
      expect(allowedWorkspaceRoles(member)).toEqual([]);
      for (const role of ['admin', 'lead'] as const) {
        await expect(repo.createMember({displayName: 'Invalid', email: role + '@bad.local', workspaceRole: role}, lead)).rejects.toMatchObject({status: 403});
        await expect(repo.createInvitation({email: role + '@bad.local', workspaceRole: role}, lead)).rejects.toMatchObject({status: 403});
        await expect(repo.updatePlanningMember(member.id, {workspaceRole: role}, lead)).rejects.toMatchObject({status: 403});
      }
      await expect(repo.updatePlanningMember(privileged.id, {displayName: 'Changed', workspaceRole: 'member'}, lead)).rejects.toMatchObject({status: 403});
      await expect(repo.deletePlanningMember(privileged.id, lead)).rejects.toMatchObject({status: 403});
      await expect(repo.createInvitation({email: privileged.email, workspaceRole: 'member'}, lead)).rejects.toMatchObject({status: 403});
      await expect(repo.createInvitation({email: 'other@qa.local', workspaceRole: 'member'}, member)).rejects.toMatchObject({status: 403});

      const high = await repo.createInvitation({email: privileged.email, workspaceRole: 'admin'}, admin);
      await expect(repo.revokeInvitation(high.id, lead)).rejects.toMatchObject({status: 403});
      expect((await repo.revokeInvitation(high.id, admin)).status).toBe('revoked');
      const low = await repo.createInvitation({email: ' MEMBER@qa.local ', workspaceRole: 'member'}, lead);
      expect(low.email).toBe(member.email);
      expect((await repo.revokeInvitation(low.id, lead)).status).toBe('revoked');
      expect((await repo.updatePlanningMember(member.id, {workspaceRole: 'viewer'}, lead)).workspaceRole).toBe('viewer');
      expect((await repo.getMemberById(admin.id))?.workspaceRole).toBe('admin');
    } finally {
      repo.close();
    }
  });
});
