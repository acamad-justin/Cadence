'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useSession } from '@/components/shell/SessionProvider';
import type { ResourceSnapshot } from './workspace-resource-cache';

const EMPTY = { data: null, error: null, updatedAt: 0 } as const;

export function useWorkspaceResource<T>(url: string) {
  const { resourceCache, resourceScope, dataVersion, loading: sessionLoading } = useSession();
  const subscribe = useCallback((callback: () => void) =>
    resourceCache.subscribe(resourceScope, url, callback), [resourceCache, resourceScope, url]);
  const snapshot = useCallback(() => resourceCache.snapshot<T>(resourceScope, url), [resourceCache, resourceScope, url]);
  const state = useSyncExternalStore<ResourceSnapshot<T>>(subscribe, snapshot, () => EMPTY);
  const load = useCallback(() => resourceCache.load(resourceScope, url, true), [resourceCache, resourceScope, url]);

  useEffect(() => {
    if (!resourceScope) return;
    const refresh = () => { if (document.visibilityState === 'visible') void resourceCache.load(resourceScope, url); };
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [resourceCache, resourceScope, url, dataVersion]);

  return { data: state.data, loading: sessionLoading || (state.data === null && !state.error), error: state.error, load };
}
