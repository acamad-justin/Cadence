import { PROJECT_SETUP_STEPS, type ProjectSetupStep } from '@/domain/types';

export function parseSetupStep(value: string | null): ProjectSetupStep | null {
  return PROJECT_SETUP_STEPS.find(step => step.id === value)?.id ?? null;
}

// A requested step remains authoritative until the router acknowledges it.
// Project refreshes can update readiness but cannot choose a navigation target.
export function resolveWizardStep(requested: ProjectSetupStep | null, urlStep: ProjectSetupStep | null, saved: ProjectSetupStep | undefined): ProjectSetupStep {
  return requested ?? urlStep ?? saved ?? 'details';
}

export function createWizardRequestGuard() {
  let request = 0;
  return {
    start() {
      const generation = ++request;
      return () => request === generation;
    },
    invalidate() { request++; }
  };
}

export function createWizardActionGate() {
  let pending = false;
  return {
    async run<T>(onPending: (value: boolean) => void, action: () => Promise<T>): Promise<T | undefined> {
      if (pending) return;
      pending = true;
      onPending(true);
      try {
        return await action();
      } finally {
        pending = false;
        onPending(false);
      }
    }
  };
}
