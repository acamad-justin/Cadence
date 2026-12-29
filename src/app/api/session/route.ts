import type { SessionPayload } from '@/domain/types';
import { getSessionContext } from '@/lib/auth';
import { handleApiError, ok } from '@/lib/http';

export async function GET() {
  try {
    const ctx = await getSessionContext();
    if (!ctx.repo) {
      const payload: SessionPayload = {
        mode: ctx.mode,
        authEmail: ctx.authEmail ?? null,
        authEmailVerified: ctx.authEmailVerified ?? false,
        workspace: null,
        actor: null,
        demoActors: [],
        projectRoles: {},
        setupMessage: ctx.setupMessage,
      };
      return ok(payload);
    }

    const [workspace, projectRoles, members, slotMap] = await Promise.all([
      ctx.actor ? ctx.repo.getWorkspace().catch(() => null) : Promise.resolve(null),
      ctx.actor ? ctx.repo.getProjectRolesForMember(ctx.actor.id) : Promise.resolve({}),
      ctx.mode === 'demo' ? ctx.repo.listMembers() : Promise.resolve([]),
      ctx.actor ? ctx.repo.listRoleSlotAssignmentsByMember() : Promise.resolve({} as Record<string, {projectId:string;slotName:string}[]>),
    ]);

    const projectRoleNames: Record<string, string[]> = {};
    for (const slot of (ctx.actor ? slotMap[ctx.actor.id] ?? [] : [])) {
      const roles = projectRoleNames[slot.projectId] ?? [];
      if (!roles.includes(slot.slotName)) roles.push(slot.slotName);
      projectRoleNames[slot.projectId] = roles;
    }
    const payload: SessionPayload = {
      mode: ctx.mode,
      authEmail: ctx.authEmail ?? null,
      authEmailVerified: ctx.authEmailVerified ?? false,
      workspace,
      actor: ctx.actor,
      demoActors:
        ctx.mode === 'demo'
          ? members.map((m) => ({
              id: m.id,
              displayName: m.displayName,
              title: m.title,
              workspaceRole: m.workspaceRole,
              email: m.email,
            }))
          : [],
      projectRoles,
      projectRoleNames,
      setupMessage: ctx.setupMessage,
    };

    return ok(payload);
  } catch (error) {
    return handleApiError(error);
  }
}
