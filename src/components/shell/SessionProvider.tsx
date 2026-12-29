'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

import type { SessionPayload } from '@/domain/types';
import { apiRequest } from '@/lib/api-client';

export type TaskFocusSection = 'extensions' | 'review' | 'dependencies' | 'gates' | null;

interface SessionContextValue {
  session: SessionPayload | null;
  loading: boolean;
  error: string | null;
  dataVersion: number;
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

  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [openTaskFocusSection, setOpenTaskFocusSection] = useState<TaskFocusSection>(null);
  const [createTaskModalOpen, setCreateTaskModalOpen] = useState(false);
  const [createTaskProjectId, setCreateTaskProjectId] = useState<string | null>(null);
  const [createTaskPhaseId, setCreateTaskPhaseId] = useState<string | null>(null);

  const refreshSession = useCallback(async () => {
    try {
      setError(null);
      const data = await apiRequest<SessionPayload>('/api/session');
      setSession(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace session.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiRequest<SessionPayload>('/api/session')
      .then((data) => {
        if (!active) return;
        setError(null);
        setSession(data);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load workspace session.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const notifyDataChanged = useCallback(() => {
    setDataVersion((v) => v + 1);
  }, []);

  const switchDemoActor = useCallback(
    async (memberId: string) => {
      await apiRequest('/api/session/demo-actor', {
        method: 'POST',
        body: JSON.stringify({ memberId }),
      });
      await refreshSession();
      setDataVersion((v) => v + 1);
    },
    [refreshSession]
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
