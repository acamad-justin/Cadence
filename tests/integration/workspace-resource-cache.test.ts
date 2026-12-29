import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiRequest } from '@/lib/api-client';
import { WorkspaceResourceCache, resourceForNavigation } from '@/lib/workspace-resource-cache';

const scope = 'workspace:alice:admin';
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
afterEach(() => vi.restoreAllMocks());

describe('workspace navigation cache', () => {
  it('renders the confirmed result on revisits and deduplicates concurrent requests', async () => {
    const result = deferred<{ name: string }>();
    const request = vi.fn(() => result.promise);
    const cache = new WorkspaceResourceCache(request as unknown as typeof apiRequest);
    cache.setScope(scope);
    const first = cache.load(scope, '/api/projects');
    const second = cache.load(scope, '/api/projects');
    expect(first).toBe(second);
    result.resolve({ name: 'Risse' });
    await first;
    expect(cache.snapshot(scope, '/api/projects').data).toEqual({ name: 'Risse' });
    await cache.load(scope, '/api/projects');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps previous confirmed data during a pending background refresh', async () => {
    const next = deferred<string>();
    const request = vi.fn().mockResolvedValueOnce('old').mockImplementationOnce(() => next.promise);
    const cache = new WorkspaceResourceCache(request as unknown as typeof apiRequest);
    cache.setScope(scope);
    await cache.load(scope, '/api/dashboard');
    cache.invalidate();
    const refresh = cache.load(scope, '/api/dashboard');
    expect(cache.snapshot(scope, '/api/dashboard').data).toBe('old');
    next.resolve('new');
    await refresh;
    expect(cache.snapshot(scope, '/api/dashboard').data).toBe('new');
  });

  it('cannot deliver an earlier actor response across account boundaries', async () => {
    const old = deferred<string>();
    const request = vi.fn().mockImplementationOnce(() => old.promise).mockResolvedValueOnce('Bob data');
    const cache = new WorkspaceResourceCache(request as unknown as typeof apiRequest);
    cache.setScope(scope);
    const pending = cache.load(scope, '/api/team');
    await Promise.resolve();
    cache.setScope('workspace:bob:member');
    expect(cache.snapshot(scope, '/api/team').data).toBeNull();
    await cache.load('workspace:bob:member', '/api/team');
    old.resolve('Alice data');
    await pending;
    expect(cache.snapshot('workspace:bob:member', '/api/team').data).toBe('Bob data');
    expect(cache.snapshot(scope, '/api/team').data).toBeNull();
  });

  it('does not allow an in-flight request to overwrite state after mutation invalidation', async () => {
    const old = deferred<string>();
    const request = vi.fn().mockImplementationOnce(() => old.promise).mockResolvedValueOnce('new');
    const cache = new WorkspaceResourceCache(request as unknown as typeof apiRequest);
    cache.setScope(scope);
    const pending = cache.load(scope, '/api/my-work');
    await Promise.resolve();
    cache.invalidate();
    await cache.load(scope, '/api/my-work');
    old.resolve('old');
    await pending;
    expect(cache.snapshot(scope, '/api/my-work').data).toBe('new');
  });

  it('clears protected cached data on permission denial', async () => {
    const request = vi.fn().mockResolvedValueOnce('private').mockRejectedValueOnce(new ApiClientError(403, 'FORBIDDEN', 'Forbidden'));
    const cache = new WorkspaceResourceCache(request as unknown as typeof apiRequest);
    cache.setScope(scope);
    await cache.load(scope, '/api/team');
    await cache.load(scope, '/api/team', true);
    expect(cache.snapshot(scope, '/api/team')).toMatchObject({ data: null, error: 'Forbidden' });
  });

  it('only revalidates subscribed resources on mutation', async () => {
    const request = vi.fn().mockResolvedValue('data');
    const cache = new WorkspaceResourceCache(request as unknown as typeof apiRequest);
    cache.setScope(scope);
    await cache.load(scope, '/api/projects');
    await cache.load(scope, '/api/team');
    const unsubscribe = cache.subscribe(scope, '/api/projects', () => {});
    cache.invalidate();
    cache.refreshSubscribed(scope);
    await cache.load(scope, '/api/projects');
    expect(request.mock.calls.map((call) => call[0])).toEqual(['/api/projects','/api/team','/api/projects']);
    unsubscribe();
  });

  it('rejects responses from a different server-authenticated actor', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: 'wrong' }), { headers: { 'X-Cadence-Scope': 'workspace:bob:member' } }));
    await expect(apiRequest('/api/projects', undefined, scope)).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('maps only supported navigation destinations to data endpoints', () => {
    expect(resourceForNavigation('/projects/abc?tab=tasks')).toBe('/api/projects/abc');
    expect(resourceForNavigation('/settings')).toBe('/api/team?view=directory');
    expect(resourceForNavigation('/login')).toBeNull();
  });
});
