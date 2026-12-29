import { z } from 'zod';
import { getRuntimeMode } from '@/db';
import { AppError } from '@/db/errors';
import { created, handleApiError, ok } from '@/lib/http';
import { createSupabaseServerClient } from '@/lib/supabase/server';

const name = z.string().trim().min(2).max(80);
const onboardingSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), workspaceName: name, displayName: name }).strict(),
  z.object({ action: z.literal('join'), invitationId: z.string().uuid(), displayName: name }).strict(),
]);

async function authenticatedClient() {
  if (getRuntimeMode() !== 'supabase') {
    throw new AppError(403, 'ONBOARDING_UNAVAILABLE', 'Workspace onboarding is available in Supabase mode only.');
  }
  const client = await createSupabaseServerClient();
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) throw new AppError(401, 'UNAUTHORIZED', 'Sign in first.');
  if (!user.email_confirmed_at) throw new AppError(403, 'EMAIL_UNVERIFIED', 'Verify your email before setting up a workspace.');
  return client;
}

function checkRpcError(error: { code?: string; message: string } | null) {
  if (!error) return;
  if (error.code === 'PGRST202' || error.code === '42883') {
    throw new AppError(503, 'MIGRATION_REQUIRED', 'Workspace setup is not enabled yet. Apply the Cadence workspace onboarding migration in Supabase.');
  }
  if (error.code === '42501') throw new AppError(403, 'FORBIDDEN', error.message);
  if (error.code === '23505') throw new AppError(409, 'CONFLICT', error.message);
  if (error.code === '22023') throw new AppError(400, 'VALIDATION_ERROR', error.message);
  console.error('[cadence-onboarding]', error);
  throw new AppError(500, 'ONBOARDING_FAILED', 'Workspace setup could not be completed. Try again.');
}

export async function GET() {
  try {
    const client = await authenticatedClient();
    const { data, error } = await client.rpc('cadence_my_workspace_invitations');
    checkRpcError(error);
    return ok(data ?? []);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const client = await authenticatedClient();
    const body = await request.json().catch(() => null);
    const input = onboardingSchema.parse(body);
    const { data, error } = input.action === 'create'
      ? await client.rpc('cadence_create_workspace', { p_name: input.workspaceName, p_display_name: input.displayName })
      : await client.rpc('cadence_accept_workspace_invitation', { p_invitation_id: input.invitationId, p_display_name: input.displayName });
    checkRpcError(error);
    return created({ workspaceId: data });
  } catch (error) {
    return handleApiError(error);
  }
}
