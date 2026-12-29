'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import type { SessionPayload } from '@/domain/types';
import { actorResourceScope, apiRequest } from '@/lib/api-client';
import { WorkspaceResourceCache, resourceForNavigation } from '@/lib/workspace-resource-cache';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { clearCanvasDrafts } from '@/features/canvas/canvas-drafts';

export type TaskFocusSection = 'extensions' | 'review' | 'dependencies' | 'gates' | null;

interface SessionContextValue {
  session: SessionPayload | null;
  loading: boolean;
  error: string | null;
  dataVersion: number;
  resourceCache: WorkspaceResourceCache;
  resourceScope: string | null;
  prefetchNavigation: (href: string) => void;
  beginSessionChange: () => void;
  refreshSession: () => Promise<void>;
  notifyDataChanged: () => void;
  switchDemoActor: (memberId: string) => Promise<void>;
  openTaskId: string | null;
  openTaskFocusSection: TaskFocusSection;
  openTask: (taskId: string, options?: { focusSection?: TaskFocusSection }) => void;
  closeTask: () => void;
  createTaskModalOpen: boolean;
  createTaskProjectId: string | null;
  createTaskPhaseId: string | null;
  openCreateTask: (projectId?: string | null, phaseId?: string | null) => void;
  closeCreateTask: () => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [resourceCache] = useState(() => new WorkspaceResourceCache(apiRequest, () => {
    window.dispatchEvent(new Event('cadence:session-invalid'));
  }));
  const sessionEpoch = useRef(0);
  const actorRef = useRef<SessionPayload['actor']>(null);
  const resourceScope = actorResourceScope(session?.actor);

  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [openTaskFocusSection, setOpenTaskFocusSection] = useState<TaskFocusSection>(null);
  const [createTaskModalOpen, setCreateTaskModalOpen] = useState(false);
  const [createTaskProjectId, setCreateTaskProjectId] = useState<string | null>(null);
  const [createTaskPhaseId, setCreateTaskPhaseId] = useState<string | null>(null);

  const cancelPendingSession = useCallback(() => { sessionEpoch.current++; }, []);

  const beginSessionChange = useCallback(() => {
    sessionEpoch.current++;
    actorRef.current = null;
    resourceCache.setScope(null);
    clearCanvasDrafts();
    setSession(null);
    setLoading(true);
    setOpenTaskId(null);
    setOpenTaskFocusSection(null);
    setCreateTaskModalOpen(false);
    setCreateTaskProjectId(null);
    setCreateTaskPhaseId(null);
  }, [resourceCache]);

  const refreshSession = useCallback(async () => {
    const sequence = ++sessionEpoch.current;
    try {
      setError(null);
      const data = await apiRequest<SessionPayload>('/api/session');
      if (sequence !== sessionEpoch.current) return;
      const previous = actorResourceScope(actorRef.current);
      const next = actorResourceScope(data.actor);
      if (previous !== next) {
        resourceCache.setScope(next);
        clearCanvasDrafts();
        setOpenTaskId(null);
        setOpenTaskFocusSection(null);
        setCreateTaskModalOpen(false);
      }
      actorRef.current = data.actor;
      setSession(data);
    } catch (err) {
      if (sequence !== sessionEpoch.current) return;
      setError(err instanceof Error ? err.message : 'Unable to load workspace session.');
      if (!actorRef.current) setSession(null);
    } finally {
      if (sequence === sessionEpoch.current) setLoading(false);
    }
  }, [resourceCache]);

  useEffect(() => {
    void Promise.resolve().then(refreshSession);
    const invalid = () => {
      beginSessionChange();
      void refreshSession();
    };
    window.addEventListener('cadence:session-invalid', invalid);
    const mutation = (event: Event) => {
      const url = (event as CustomEvent<string>).detail;
      if (url.startsWith('/api/canvas')) {
        resourceCache.invalidate(key => key === '/api/canvas' || key.startsWith('/api/canvas/task/'));
        return;
      }
      if (url === '/api/inbox') {
        resourceCache.invalidate(key => key === '/api/inbox');
        return;
      }
      if (!/^\/api\/(tasks|projects|members|workspace|demo|templates)(\/|$)/.test(url)) return;
      const directoryChanged = /^\/api\/(members|workspace|demo)(\/|$)/.test(url);
      resourceCache.invalidate(key => directoryChanged || key !== '/api/team?view=directory');
      resourceCache.refreshSubscribed(actorResourceScope(actorRef.current));
    };
    window.addEventListener('cadence:mutation', mutation);
    const sessionStorage = (event: StorageEvent) => {
      if (event.key === 'cadence_demo_session_changed') invalid();
    };
    window.addEventListener('storage', sessionStorage);
    let authSubscription: { unsubscribe: () => void } | undefined;
    let authTimer: number | undefined;
    try {
      const client = createSupabaseBrowserClient();
      authSubscription = client.auth.onAuthStateChange((event, authSession) => {
        if (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && actorRef.current && actorRef.current.authUserId !== authSession?.user.id)) {
          window.clearTimeout(authTimer);
          authTimer = window.setTimeout(invalid, 0);
        }
      }).data.subscription;
    } catch { /* Local demo has no Supabase authentication. */ }
    const checkSession = () => { if (document.visibilityState === 'visible') void refreshSession(); };
    const timer = window.setInterval(checkSession, 60_000);
    document.addEventListener('visibilitychange', checkSession);
    return () => {
      cancelPendingSession();
      authSubscription?.unsubscribe();
      window.clearTimeout(authTimer);
      window.clearInterval(timer);
      window.removeEventListener('cadence:session-invalid', invalid);
      window.removeEventListener('cadence:mutation', mutation);
      window.removeEventListener('storage', sessionStorage);
      document.removeEventListener('visibilitychange', checkSession);
    };
  }, [beginSessionChange, cancelPendingSession, refreshSession, resourceCache]);

  const realtimeWorkspace = session?.mode === 'supabase' ? session.actor?.workspaceId : null;
  useEffect(() => {
    if (!realtimeWorkspace || !resourceScope) return;
    const client = createSupabaseBrowserClient();
    let timer: number | undefined;
    const changed = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        resourceCache.invalidate();
        if (document.visibilityState === 'visible') resourceCache.refreshSubscribed(resourceScope);
      }, 400);
    };
    const memberChanged = () => {
      changed();
      void refreshSession();
    };
    const filter = 'workspace_id=eq.' + realtimeWorkspace;
    const channel = client.channel('cadence-workspace-' + realtimeWorkspace)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'activity_events', filter }, changed)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'tasks', filter }, changed)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'tasks', filter }, changed)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'projects', filter }, changed)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'projects', filter }, changed)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'workspace_members', filter }, memberChanged)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'workspace_members', filter }, memberChanged)
      .subscribe();
    return () => { window.clearTimeout(timer); void client.removeChannel(channel); };
  }, [realtimeWorkspace, resourceScope, resourceCache, refreshSession]);

  const prefetchNavigation = useCallback((href: string) => {
    const url = resourceForNavigation(href);
    if (url && resourceScope && document.visibilityState === 'visible') void resourceCache.load(resourceScope, url);
  }, [resourceCache, resourceScope]);

  const notifyDataChanged = useCallback(() => {
    setDataVersion((v) => v + 1);
  }, []);

  const switchDemoActor = useCallback(
    async (memberId: string) => {
      beginSessionChange();
      try {
        await apiRequest('/api/session/demo-actor', {
          method: 'POST',
          body: JSON.stringify({ memberId }),
        });
        try { localStorage.setItem('cadence_demo_session_changed', String(Date.now())); } catch {}
      } finally {
        await refreshSession();
        setDataVersion((v) => v + 1);
      }
    },
    [beginSessionChange, refreshSession]
  );

  const openTask = useCallback((taskId: string, options?: { focusSection?: TaskFocusSection }) => {
    setOpenTaskId(taskId);
    setOpenTaskFocusSection(options?.focusSection ?? null);
  }, []);
  const closeTask = useCallback(() => {
    setOpenTaskId(null);
    setOpenTaskFocusSection(null);
  }, []);

  const openCreateTask = useCallback((projectId?: string | null, phaseId?: string | null) => {
    setCreateTaskProjectId(projectId ?? null);
    setCreateTaskPhaseId(phaseId ?? null);
    setCreateTaskModalOpen(true);
  }, []);

  const closeCreateTask = useCallback(() => {
    setCreateTaskModalOpen(false);
    setCreateTaskProjectId(null);
    setCreateTaskPhaseId(null);
  }, []);

  return (
    <SessionContext.Provider
      value={{
        session,
        loading,
        error,
        dataVersion,
        resourceCache,
        resourceScope,
        prefetchNavigation,
        beginSessionChange,
        refreshSession,
        notifyDataChanged,
        switchDemoActor,
        openTaskId,
        openTaskFocusSection,
        openTask,
        closeTask,
        createTaskModalOpen,
        createTaskProjectId,
        createTaskPhaseId,
        openCreateTask,
        closeCreateTask,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
