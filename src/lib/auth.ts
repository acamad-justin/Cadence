import { cookies } from 'next/headers';

import { getRepository } from '@/db';
import { AppError } from '@/db/errors';
import type { CadenceRepository } from '@/db/repository';
import type { RuntimeMode, WorkspaceMember } from '@/domain/types';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const DEMO_ACTOR_COOKIE = 'cadence_demo_actor';

export interface SessionContext {
  mode: RuntimeMode;
  repo: CadenceRepository | null;
  actor: WorkspaceMember | null;
  setupMessage: string | null;
  authEmail?: string | null;
  authEmailVerified?: boolean;
}

export async function getSessionContext(): Promise<SessionContext> {
  const { mode, repo } = await getRepository();

  if (mode === 'unconfigured' || !repo) {
    return {
      mode: 'unconfigured',
      repo: null,
      actor: null,
      setupMessage:
        'Cadence is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY for a private workspace, or set CADENCE_DEMO_MODE=true for local synthetic demo mode.',
    };
  }

  if (mode === 'supabase') {
    const supabase = await createSupabaseServerClient();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (error || !user) {
      return { mode: 'supabase', repo, actor: null, setupMessage: null };
    }

    const member = await repo.getMemberByAuthUserId(user.id);
    if (!member) {
      return {
        mode: 'supabase',
        repo,
        actor: null,
        setupMessage: 'Create a new workspace or accept an invitation.',
        authEmail: user.email ?? null,
        authEmailVerified: Boolean(user.email_confirmed_at),
      };
    }

    return { mode: 'supabase', repo, actor: member, setupMessage: null, authEmail: user.email ?? null, authEmailVerified: Boolean(user.email_confirmed_at) };
  }

  // Local synthetic demo mode (enabled only when Supabase env vars are absent AND CADENCE_DEMO_MODE=true)
  const cookieStore = await cookies();
  const preferredId = cookieStore.get(DEMO_ACTOR_COOKIE)?.value;
  let actor: WorkspaceMember | null = null;

  if (preferredId) {
    actor = await repo.getMemberById(preferredId);
  }
  if (!actor) {
    const members = await repo.listMembers();
    actor = members.find((m) => m.workspaceRole === 'admin') ?? members[0] ?? null;
  }

  return { mode: 'demo', repo, actor, setupMessage: null };
}

export async function requireAuthenticatedContext(): Promise<{
  mode: RuntimeMode;
  repo: CadenceRepository;
  actor: WorkspaceMember;
}> {
  const ctx = await getSessionContext();
  if (ctx.mode === 'unconfigured' || !ctx.repo) {
    throw new AppError(
      503,
      'NOT_CONFIGURED',
      ctx.setupMessage ?? 'Workspace storage and authentication are not configured.'
    );
  }
  if (!ctx.actor) {
    throw new AppError(401, 'UNAUTHORIZED', ctx.setupMessage ?? 'Sign in with an invited workspace account to continue.');
  }
  return { mode: ctx.mode, repo: ctx.repo, actor: ctx.actor };
}
