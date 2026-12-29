import { describe, expect, it, vi } from 'vitest';
import { createWizardActionGate, createWizardRequestGuard, parseSetupStep, resolveWizardStep } from '@/features/projects/wizard-navigation';

describe('guided project navigation', () => {
  it('keeps the clicked Next target during stale task refresh and router acknowledgment', () => {
    const guard = createWizardRequestGuard();
    const staleTaskRefresh = guard.start();
    const freshReadinessRefresh = guard.start();
    expect(staleTaskRefresh()).toBe(false);
    expect(freshReadinessRefresh()).toBe(true);
    expect(resolveWizardStep('readiness', 'tasks', 'tasks')).toBe('readiness');
    expect(resolveWizardStep('readiness', 'readiness', 'tasks')).toBe('readiness');
    expect(resolveWizardStep(null, 'readiness', 'tasks')).toBe('readiness');
    expect(resolveWizardStep(null, null, 'tasks')).toBe('tasks');
    expect(resolveWizardStep(null, parseSetupStep('invalid'), undefined)).toBe('details');
    guard.invalidate();
    expect(freshReadinessRefresh()).toBe(false);
  });

  it('runs a single save for repeated Next clicks while pending and permits retry after failure', async () => {
    const gate = createWizardActionGate();
    const onPending = vi.fn();
    let finish!: () => void;
    const save = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const first = gate.run(onPending, save);
    await gate.run(onPending, save);
    expect(save).toHaveBeenCalledTimes(1);
    expect(onPending.mock.calls).toEqual([[true]]);
    finish();
    await first;
    expect(onPending.mock.calls).toEqual([[true], [false]]);
    await expect(gate.run(onPending, async () => { throw new Error('unavailable'); })).rejects.toThrow('unavailable');
    await gate.run(onPending, async () => 'retry');
    expect(onPending.mock.calls).toEqual([[true], [false], [true], [false], [true], [false]]);
  });
});
