import { describe, expect, it } from 'vitest';
import { soleEligibleRoleHolder } from '@/domain/bulk-assignment';
import type { ProjectRoleSlot } from '@/domain/types';

describe('automatic owner selection', () => {
  const member = (id: string, workspaceRole: 'member' | 'viewer') => ({
    id, workspaceRole, displayName: id, title: '', availabilityStatus: 'available' as const,
  });
  const role = (name: string, assignees: ProjectRoleSlot['assignees']) => ({
    id: 'role', name, assignees,
  } as ProjectRoleSlot);
  it('assigns one eligible delivery holder but does not guess among several', () => {
    expect(soleEligibleRoleHolder(role('Backend', [member('paper', 'member'), member('legacy-viewer', 'viewer')]))).toBe('paper');
    expect(soleEligibleRoleHolder(role('Backend', [member('paper', 'member'), member('iced', 'member')]))).toBe('');
    expect(soleEligibleRoleHolder(role('Backend', [member('paper', 'member')]), ['paper'])).toBe('');
    expect(soleEligibleRoleHolder(role('Backend', [member('legacy-viewer', 'viewer')]))).toBe('');
    expect(soleEligibleRoleHolder(role('Observer', [member('paper', 'member')]))).toBe('');
    expect(soleEligibleRoleHolder(undefined)).toBe('');
  });
});
