import { beforeEach, describe, expect, it, vi } from 'vitest';
const { runtime, user, rpc } = vi.hoisted(() => ({ runtime: vi.fn(), user: vi.fn(), rpc: vi.fn() }));
vi.mock('@/db', () => ({ getRuntimeMode: runtime }));
vi.mock('@/lib/supabase/server', () => ({ createSupabaseServerClient: async () => ({ auth: { getUser: user }, rpc }) }));
import { GET, POST } from '@/app/api/workspace/onboarding/route';
const input = { action: 'create', workspaceName: 'Team A', displayName: 'Owner' };
const invite = { action: 'join', invitationId: '11111111-1111-4111-8111-111111111111', displayName: 'Member' };
function request(body: object) {
  return new Request('http://localhost/api/workspace/onboarding', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
describe('workspace onboarding API', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    runtime.mockReturnValue('supabase');
    user.mockResolvedValue({ data: { user: { id: 'test', email_confirmed_at: '2026-12-28' } }, error: null });
    rpc.mockResolvedValue({ data: 'workspace-id', error: null });
  });
  it('creates using only workspace and display names', async () => {
    const response = await POST(request(input));
    expect(response.status).toBe(201);
    expect(rpc).toHaveBeenCalledWith('cadence_create_workspace', { p_name: 'Team A', p_display_name: 'Owner' });
    expect(await response.json()).toEqual({ data: { workspaceId: 'workspace-id' } });
  });
  it('rejects injected identity and privileges', async () => {
    for (const extra of [{ role: 'admin' }, { workspaceId: 'other' }, { email: 'other@example.invalid' }]) {
      expect((await POST(request({ ...input, ...extra }))).status).toBe(400);
    }
    expect(rpc).not.toHaveBeenCalled();
  });
  it('rejects anonymous, unverified and demo callers', async () => {
    user.mockResolvedValue({ data: { user: null }, error: null });
    expect((await POST(request(input))).status).toBe(401);
    user.mockResolvedValue({ data: { user: { id: 'test' } }, error: null });
    expect((await POST(request(input))).status).toBe(403);
    runtime.mockReturnValue('demo');
    expect((await GET()).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('lists only verified identity invitations', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    expect((await GET()).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('cadence_my_workspace_invitations');
  });
  it('accepts a specific invitation through RPC', async () => {
    expect((await POST(request(invite))).status).toBe(201);
    expect(rpc).toHaveBeenCalledWith('cadence_accept_workspace_invitation', { p_invitation_id: invite.invitationId, p_display_name: 'Member' });
  });
  it('handles missing migration', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'No function' } });
    const result = await POST(request(input));
    expect(result.status).toBe(503);
    expect((await result.json()).error.code).toBe('MIGRATION_REQUIRED');
  });
  it('handles duplicate membership and invalid invitations', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '23505', message: 'Already belongs' } });
    expect((await POST(request(input))).status).toBe(409);
    rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'Not invited' } });
    expect((await POST(request(invite))).status).toBe(403);
  });
});
